/** Taxes sur facture : aucun taux par défaut, activation contrôlée, chiffre d'affaires toujours hors taxes. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newTenant, purgeTenant } from "../helpers";
import { computeTaxes } from "@/lib/taxes";
import * as acc from "@/server/modules/accounting";
import * as fin from "@/server/modules/finance";
import * as invoiceTaxes from "@/server/modules/invoice-taxes";
import * as master from "@/server/modules/master";
import * as reports from "@/server/modules/reports";
import * as sales from "@/server/modules/sales";
import * as tax from "@/server/modules/tax";
import { adjustStock, adjustSchema } from "@/server/modules/stock";
import { today } from "@/server/lib/core";

const T = (ratePct: number, includedInPrice: boolean, code = "T1") => ({ code, label: `Taxe ${code}`, ratePct, includedInPrice });
describe("Calcul des taxes", () => {
  it("ajoute une taxe hors prix après la remise globale", () => {
    expect(computeTaxes([{ amount: 100 }, { amount: 100 }], 20, [T(16, false)])).toMatchObject({ base: 180, taxTotal: 28.8, added: 28.8, total: 208.8 });
  });
  it("extrait une taxe comprise dans le prix sans changer le total", () => {
    expect(computeTaxes([{ amount: 116 }], 0, [T(16, true)])).toMatchObject({ base: 100, taxTotal: 16, added: 0, total: 116 });
  });
  it("ne taxe pas un produit exonéré et répartit la taxe ligne par ligne", () => {
    const r = computeTaxes([{ amount: 50 }, { amount: 30, exempt: true }, { amount: 25 }], 0, [T(10, false)]);
    expect(r).toMatchObject({ base: 105, taxTotal: 7.5, total: 112.5 }); expect(r.lines[0].base).toBe(75); expect(r.perLine.map((l) => l.tax)).toEqual([5, 0, 2.5]);
  });
  it("sans taxe active, rien ne change", () => { expect(computeTaxes([{ amount: 40 }], 5, [])).toMatchObject({ base: 35, taxTotal: 0, total: 35, lines: [] }); });
});

describe("Taxes appliquées aux ventes", () => {
  let t: Awaited<ReturnType<typeof newTenant>>; let cash: string, juice: string, exempt: string, customer: string;
  const activate = (taxes: ReturnType<typeof T>[]) => invoiceTaxes.saveInvoiceTaxes(t.ctx, invoiceTaxes.invoiceTaxesSchema.parse({ enabled: true, taxes, validatedBy: "Cabinet test", reference: "Texte test" }));
  const sell = (items: { productId: string; qty: number; unitPrice: number }[], extra = {}) => sales.createSale(t.ctx, sales.saleSchema.parse({ customerId: customer, items, ...extra }));
  const income = async () => (await acc.incomeStatement(t.ctx, today(), today())).produits.find((p) => p.code === "702")?.amount ?? 0;
  const balanceOf = async (code: string) => (await acc.trialBalance(t.ctx, null, null)).rows.find((r) => r.code === code)?.balance ?? 0;
  beforeAll(async () => {
    t = await newTenant("Taxes");
    cash = (await fin.createAccount(t.ctx, fin.accountSchema.parse({ name: "Caisse", type: "cash", currency: "USD", openingBalance: 500 }))).id;
    customer = (await master.createCustomer(t.ctx, master.customerSchema.parse({ name: "Client taxé" }))).id;
    const product = async (name: string, taxExempt: boolean) => {
      const p = await master.createProduct(t.ctx, master.productSchema.parse({ sku: name, name, kind: "finished", unit: "pièce", salePrice: 10, taxExempt }));
      await adjustStock(t.ctx, adjustSchema.parse({ type: "opening", productId: p.id, qty: 100, unitCost: 4, reason: "Stock de test initial", expiryDate: "2099-01-01" })); return p.id;
    };
    juice = await product("Jus", false); exempt = await product("Livre", true);
  });
  afterAll(async () => { await purgeTenant(t.tenantId); });

  it("n'applique rien tant que l'administrateur principal n'a pas activé", async () => {
    const s = await sell([{ productId: juice, qty: 1, unitPrice: 10 }], { mode: "quote" });
    expect((await sales.getSale(t.ctx, s.id!)).sale).toMatchObject({ total: "10.00", taxTotal: "0.00", taxLines: [] });
  });
  it("refuse une activation sans statut TVA confirmé ni validation comptable", async () => {
    await expect(activate([T(16, false, "TVA")])).rejects.toThrow(/assujetti/i);
    expect(() => invoiceTaxes.invoiceTaxesSchema.parse({ enabled: true, taxes: [T(16, false)], validatedBy: "", reference: "" })).toThrow();
    const other = { ...t.ctx, role: "accountant" };
    await expect(invoiceTaxes.saveInvoiceTaxes(other, { enabled: false, taxes: [] })).rejects.toThrow(/administrateur principal/);
  });
  it("facture la taxe, la porte en dette envers l'État et garde le chiffre d'affaires hors taxes", async () => {
    const { profile: p } = await tax.overview(t.ctx);
    await tax.updateProfile(t.ctx, tax.profileSchema.parse({ legalName: p.legalName, legalForm: "SARLU", regimeStatus: "confirmed", accountingCurrency: "CDF", commercialCurrencies: ["USD", "CDF"], activities: [], nifStatus: "in_progress", vatStatus: "subject" }));
    await activate([T(16, false, "TVA")]);
    const before = await income();
    const s = await sell([{ productId: juice, qty: 10, unitPrice: 10 }, { productId: exempt, qty: 5, unitPrice: 10 }], { payment: { accountId: cash, amount: 166 } });
    const d = (await sales.getSale(t.ctx, s.id!)).sale;
    expect(d).toMatchObject({ total: "166.00", taxTotal: "16.00", balance: "0.00", netRevenue: "150.00" });
    expect(d.taxLines).toEqual([{ code: "TVA", label: "Taxe TVA", ratePct: 16, base: 100, amount: 16 }]);
    expect(await income() - before).toBeCloseTo(150, 2); expect(await balanceOf("443")).toBe(-16);
    expect((await reports.dashboard(t.ctx, today(), today())).kpis.revenue).toBeCloseTo(await income(), 2);
  });
  it("un retour rend la taxe du produit rendu, au centime près", async () => {
    const s = await sell([{ productId: juice, qty: 3, unitPrice: 3.33 }, { productId: exempt, qty: 1, unitPrice: 10 }]);
    const d = await sales.getSale(t.ctx, s.id!); const it1 = (d.items as { id: string; product_name: string }[]).find((x) => x.product_name === "Jus")!;
    const debt = await balanceOf("443");
    await sales.createReturn(t.ctx, s.id!, sales.returnSchema.parse({ reason: "Produit abîmé", items: [{ saleItemId: it1.id, qty: 1 }] }));
    expect((await sales.getSale(t.ctx, s.id!)).sale).toMatchObject({ returnedTotal: "3.86", returnedTax: "0.53" }); // 3,33 + 0,53
    expect(await balanceOf("443") - debt).toBeCloseTo(0.53, 2);
    const it2 = (d.items as { id: string; product_name: string }[]).find((x) => x.product_name === "Livre")!;
    await sales.createReturn(t.ctx, s.id!, sales.returnSchema.parse({ reason: "Retour du reste", items: [{ saleItemId: it1.id, qty: 2 }, { saleItemId: it2.id, qty: 1 }] }));
    expect((await sales.getSale(t.ctx, s.id!)).sale).toMatchObject({ balance: "0.00", netRevenue: "0.00", returnedTotal: d.sale.total });
  });
  it("une taxe comprise dans le prix ne change pas ce que paie le client", async () => {
    await activate([T(16, true, "TVA")]);
    const s = await sell([{ productId: juice, qty: 2, unitPrice: 11.6 }]);
    expect((await sales.getSale(t.ctx, s.id!)).sale).toMatchObject({ total: "23.20", taxTotal: "3.20", netRevenue: "20.00" });
    await sales.cancelSale(t.ctx, s.id!, "Erreur de saisie");
  });
  it("un devis garde la taxe du jour où il a été établi", async () => {
    const q = await sell([{ productId: juice, qty: 1, unitPrice: 11.6 }], { mode: "quote" });
    await invoiceTaxes.saveInvoiceTaxes(t.ctx, { enabled: false, taxes: [T(16, true, "TVA")] });
    await sales.acceptQuote(t.ctx, q.id!); await sales.validateOrder(t.ctx, q.id!, {});
    expect((await sales.getSale(t.ctx, q.id!)).sale.taxTotal).toBe("1.60");
  });
});
