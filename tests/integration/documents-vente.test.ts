/** Devis → commande → facture, bon de livraison et avoir. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { newTenant, purgeTenant, uid } from "../helpers";
import { db } from "@/db";
import { tenants } from "@/db/schema";
import * as acc from "@/server/modules/accounting";
import * as exp from "@/server/modules/exports";
import * as fin from "@/server/modules/finance";
import * as master from "@/server/modules/master";
import * as sales from "@/server/modules/sales";
import * as stock from "@/server/modules/stock";
import { today } from "@/server/lib/core";

let t: Awaited<ReturnType<typeof newTenant>>; let p: string; let c: string; let cash: string;
const past = `${Number(today().slice(0, 4)) - 1}-02-01`; const future = `${Number(today().slice(0, 4)) + 1}-12-31`;
const quote = async (x: Record<string, unknown> = {}) => (await sales.createSale(t.ctx, sales.saleSchema.parse({ mode: "quote", customerId: c, items: [{ productId: p, qty: 4, unitPrice: 10 }], ...x }))) as { id: string; number: string; status: string };
const qty = async () => (await stock.stockLevels(t.ctx, {})).find((s) => s.id === p)!.totalQty;
beforeAll(async () => {
  t = await newTenant("Documents"); cash = (await fin.createAccount(t.ctx, fin.accountSchema.parse({ name: "Caisse", type: "cash", currency: "USD", openingBalance: 100 }))).id;
  p = (await master.createProduct(t.ctx, master.productSchema.parse({ name: "Pâte d'arachide", sku: uid(), kind: "finished", salePrice: 10 }))).id;
  c = (await master.createCustomer(t.ctx, master.customerSchema.parse({ name: "Hôtel" }))).id;
  await stock.adjustStock(t.ctx, stock.adjustSchema.parse({ type: "opening", productId: p, qty: 50, unitCost: 4, reason: "Stock initial de test" }));
});
afterAll(async () => { await purgeTenant(t.tenantId); });

describe("Devis", () => {
  it("n'a aucun effet sur le stock, les ventes ou la comptabilité, et ne se facture pas directement", async () => {
    const entries = (await acc.listEntries(t.ctx, {})).length; const q = await quote({ validUntil: future });
    expect(q.status).toBe("quote"); expect(q.number).toMatch(/^DEV/);
    expect(await qty()).toBe(50); expect((await acc.listEntries(t.ctx, {})).length).toBe(entries);
    await expect(sales.validateOrder(t.ctx, q.id as string, {})).rejects.toThrow(/devis/i);
    expect((await exp.invoicePdf(t.ctx, q.id as string)).subarray(0, 4).toString()).toBe("%PDF");
  });
  it("accepté, devient une commande puis une facture au taux du jour ; il garde son numéro de devis", async () => {
    const q = await quote({ currency: "CDF", items: [{ productId: p, qty: 4, unitPrice: 28000 }], validUntil: future });
    await db.update(tenants).set({ fxRate: "2500" }).where(eq(tenants.id, t.tenantId));
    const order = await sales.acceptQuote(t.ctx, q.id as string); expect(order.number).toMatch(/^VTE/);
    await expect(sales.acceptQuote(t.ctx, q.id as string)).rejects.toThrow(/devis/i);
    await sales.validateOrder(t.ctx, q.id as string, {});
    const { sale } = await sales.getSale(t.ctx, q.id as string);
    expect(sale).toMatchObject({ status: "validated", quoteNumber: q.number, saleDate: today() }); expect(Number(sale.fxRate)).toBe(2500);
    expect(await qty()).toBe(46);
  });
  it("un devis expiré doit être refait, un devis sans client est refusé", async () => {
    const q = await quote({ validUntil: past, saleDate: past });
    await expect(sales.acceptQuote(t.ctx, q.id as string)).rejects.toThrow(/expiré/);
    await expect(quote({ customerId: null })).rejects.toThrow(/client/);
    await sales.cancelSale(t.ctx, q.id as string, "Client non intéressé");
    expect((await sales.getSale(t.ctx, q.id as string)).sale.status).toBe("cancelled");
  });
  it("une commande ancienne est facturée à la date de sa validation", async () => {
    const o = await sales.createSale(t.ctx, sales.saleSchema.parse({ mode: "order", customerId: c, saleDate: past, items: [{ productId: p, qty: 1, unitPrice: 10 }] }));
    await sales.validateOrder(t.ctx, o.id as string, {});
    expect((await sales.getSale(t.ctx, o.id as string)).sale.saleDate).toBe(today());
  });
});
describe("Bon de livraison et avoir", () => {
  it("se produisent à partir de la vente et du retour, pour les seules personnes autorisées", async () => {
    const s = await sales.createSale(t.ctx, sales.saleSchema.parse({ customerId: c, items: [{ productId: p, qty: 3, unitPrice: 10 }], payment: { accountId: cash, amount: 30 } })); const id = s.id as string;
    const line = (await sales.getSale(t.ctx, id)).items[0] as { id: string };
    const r = await sales.createReturn(t.ctx, id, sales.returnSchema.parse({ reason: "Pot abîmé", items: [{ saleItemId: line.id, qty: 1 }], refundAccountId: cash })) as { id: string };
    expect((await exp.deliveryNotePdf(t.ctx, id)).subarray(0, 4).toString()).toBe("%PDF");
    expect((await exp.creditNotePdf(t.ctx, r.id)).subarray(0, 4).toString()).toBe("%PDF");
    const other = { ...t.ctx, role: "marketer", userId: "00000000-0000-0000-0000-000000000001" } as typeof t.ctx;
    await expect(exp.deliveryNotePdf(other, id)).rejects.toThrow(/introuvable/); await expect(exp.creditNotePdf(other, r.id)).rejects.toThrow(/introuvable/);
    const q = await quote(); await expect(exp.deliveryNotePdf(t.ctx, q.id as string)).rejects.toThrow(/validée/);
  });
});
