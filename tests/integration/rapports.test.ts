import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newTenant, purgeTenant } from "../helpers";
import * as fin from "@/server/modules/finance";
import * as master from "@/server/modules/master";
import * as sales from "@/server/modules/sales";
import * as reports from "@/server/modules/reports";
import { analysis } from "@/server/modules/analysis";
import { adjustSchema, adjustStock } from "@/server/modules/stock";
import { reportPdf, reportXlsx } from "@/server/modules/exports";
import { REPORTS, allowedReports } from "@/lib/reports";
import { DEFAULT_ROLE_PERMISSIONS } from "@/lib/permissions";
import { today } from "@/server/lib/core";

let t: Awaited<ReturnType<typeof newTenant>>; let usd: string, cdf: string, a: string, b: string, client: string;
const d = today(), from = "2000-01-01";
const report = (k: string, f: reports.ReportFilters = {}, ctx = t.ctx) => reports.buildReport(ctx, k, from, d, f);
const sum = (rows: Record<string, unknown>[], k: string) => Math.round(rows.reduce((s, r) => s + Number(r[k]), 0) * 100) / 100;
beforeAll(async () => {
  t = await newTenant("Rapports");
  usd = (await fin.createAccount(t.ctx, fin.accountSchema.parse({ name: "Caisse USD", type: "cash", currency: "USD", openingBalance: 100 }))).id;
  cdf = (await fin.createAccount(t.ctx, fin.accountSchema.parse({ name: "Caisse CDF", type: "cash", currency: "CDF" }))).id;
  client = (await master.createCustomer(t.ctx, master.customerSchema.parse({ name: "Mama Rose" }))).id;
  const mk = async (sku: string, cost: number, price: number) => {
    const id = (await master.createProduct(t.ctx, master.productSchema.parse({ sku, name: sku, unit: "L", salePrice: price, minStock: 5 }))).id;
    await adjustStock(t.ctx, adjustSchema.parse({ type: "opening", productId: id, qty: 100, unitCost: cost, reason: "Stock initial", expiryDate: "2099-01-01" })); return id;
  };
  a = await mk("Jus", 1, 3); b = await mk("Lait", 2, 5);
  const sale = (x: object) => sales.createSale(t.ctx, sales.saleSchema.parse({ idempotencyKey: crypto.randomUUID(), ...x }));
  await sale({ customerId: client, items: [{ productId: a, qty: 10, unitPrice: 3 }, { productId: b, qty: 2, unitPrice: 5 }], payment: { accountId: usd, amount: 20 } }); // 40 USD, coût 14
  const s2 = await sale({ items: [{ productId: a, qty: 4, unitPrice: 9000 }], currency: "CDF", payment: { accountId: cdf, amount: 36000 } }); // 36 000 CDF
  const s3 = await sale({ customerId: client, items: [{ productId: b, qty: 4, unitPrice: 5 }], payment: { accountId: usd, amount: 20 } });
  const item = (await sales.getSale(t.ctx, s3.id!)).items[0] as { id: string };
  await sales.createReturn(t.ctx, s3.id!, sales.returnSchema.parse({ items: [{ saleItemId: item.id, qty: 2, restock: true }], reason: "Trop livré", refundAccountId: usd }));
  expect(s2.id).toBeTruthy();
});
afterAll(async () => { await purgeTenant(t.tenantId); });

describe("Centre de rapports", () => {
  it("chaque rapport s'ouvre et s'exporte en PDF et en Excel", async () => {
    for (const r of REPORTS) {
      const data = await report(r.key); expect(data.columns.length, r.key).toBeGreaterThan(1);
      expect((await reportPdf(t.ctx, data)).subarray(0, 4).toString(), r.key).toBe("%PDF"); expect((await reportXlsx(t.ctx, data)).subarray(0, 2).toString(), r.key).toBe("PK");
    }
  });
  it("les ventes par jour, produit, client, commercial et point de vente donnent le même total que le tableau de bord", async () => {
    const k = (await reports.dashboard(t.ctx, from, d)).kpis;
    for (const key of ["sales_day", "sales_month", "sales_year", "sales_product", "sales_customer", "sales_seller", "sales_pos"]) {
      const r = await report(key); expect(sum(r.rows, "revenue"), key).toBeCloseTo(k.revenue, 1); expect(sum(r.rows, "margin"), key).toBeCloseTo(k.grossMargin, 1);
    }
  });
  it("filtre par produit, et par devise sans conversion", async () => {
    const lait = await report("sales_product", { productId: b }); expect(lait.rows).toHaveLength(1); expect(lait.rows[0]).toMatchObject({ name: "Lait", qty: 4, revenue: 20, margin: 12 });
    const francs = await report("sales_day", { currency: "CDF" }); expect(francs.currency).toBe("CDF"); expect(sum(francs.rows, "revenue")).toBe(36000);
    expect(sum((await report("sales_day", { currency: "USD" })).rows, "revenue")).toBe(50);
  });
  it("filtre par établissement et par activité", async () => {
    const p = await master.createPos(t.ctx, master.posSchema.parse({ name: "Kiosque" }));
    expect((await report("sales_day", { posId: p.id })).rows).toHaveLength(0); expect((await report("sales_day", { posId: "warehouse" })).rows.length).toBeGreaterThan(0);
    expect((await report("sales_day", { activity: "production" })).rows).toHaveLength(0); expect((await report("sales_day", { activity: "resale" })).rows.length).toBeGreaterThan(0);
  });
  it("les créances et la trésorerie correspondent aux soldes réels", async () => {
    expect(sum((await report("receivables")).rows, "balance_usd")).toBe(20);
    const c = (await report("treasury")).rows.find((r) => r.name === "Caisse USD")!; expect(c).toMatchObject({ received: 40, spent: 10, closing: 130 });
  });
  it("refuse un rapport hors des droits de la personne", async () => {
    const seller = { ...t.ctx, permissions: DEFAULT_ROLE_PERMISSIONS.sales };
    expect(allowedReports(seller.permissions).map((r) => r.key)).not.toContain("treasury");
    await expect(report("treasury", {}, seller)).rejects.toMatchObject({ status: 403 }); await expect(report("sales_day", {}, seller)).resolves.toBeTruthy();
  });
});

describe("Analyse du tableau de bord", () => {
  it("donne le chiffre d'affaires du jour, de la semaine, du mois et de l'année", async () => {
    const k = (await reports.dashboard(t.ctx, d, d)).kpis; expect(k.revenueDay).toBe(k.revenue); expect(k.revenueYear).toBe(k.revenue); expect(k.unpaidInvoices).toBe(1);
  });
  it("applique les filtres à toutes les ventilations", async () => {
    const x = await analysis(t.ctx, from, d, { productId: a, currency: "USD" });
    expect(x.totals).toMatchObject({ revenue: 30, cost: 10, margin: 20, qty: 10, sales: 1 }); expect(x.byProduct).toHaveLength(1); expect(x.byActivity[0]).toMatchObject({ name: "Achat et revente", margin: 20 });
  });
});
