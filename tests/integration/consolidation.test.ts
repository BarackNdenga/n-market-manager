/**
 * Tests de consolidation : chaque cas décrit un défaut constaté lors de l'audit (docs/AUDIT_TECHNIQUE_FONCTIONNEL.md)
 * et le comportement attendu. PostgreSQL réel, données de test uniquement.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { newTenant, purgeTenant, uid } from "../helpers";
import { db } from "@/db";
import { tenants, users } from "@/db/schema";
import { withTenant } from "@/server/db/tx";
import * as master from "@/server/modules/master";
import * as fin from "@/server/modules/finance";
import * as stock from "@/server/modules/stock";
import * as sales from "@/server/modules/sales";
import * as purchasing from "@/server/modules/purchasing";
import * as prod from "@/server/modules/production";
import * as marketers from "@/server/modules/marketers";
import * as training from "@/server/modules/training";
import * as acc from "@/server/modules/accounting";
import * as reports from "@/server/modules/reports";
import { today, type Ctx } from "@/server/lib/core";

const OPENING = "opening";
type T = Awaited<ReturnType<typeof newTenant>>;
const created: string[] = [];
const fresh = async (label: string): Promise<T> => { const t = await newTenant(label); created.push(t.tenantId); return t; };
const setRate = (t: T, rate: number) => db.update(tenants).set({ fxRate: String(rate) }).where(eq(tenants.id, t.tenantId));
const gl = async (ctx: Ctx, code: string) => (await acc.trialBalance(ctx, null, null)).rows.find((r) => r.code === code)?.balance ?? 0;
const balanceOf = async (ctx: Ctx, id: string) => (await fin.listAccounts(ctx)).find((a) => a.id === id)!.balance;
const result = (t: T) => withTenant(t.tenantId, t.workspaceId, (tx) => reports.periodResult(tx, t.tenantId, "2000-01-01", today()));
const account = async (ctx: Ctx, p: Partial<{ name: string; type: "cash" | "bank" | "mobile_money"; currency: "USD" | "CDF"; openingBalance: number }> = {}) =>
  (await fin.createAccount(ctx, fin.accountSchema.parse({ name: `Compte ${uid()}`, type: "cash", currency: "USD", openingBalance: 0, ...p }))).id;
const product = async (ctx: Ctx, p: Record<string, unknown> = {}) =>
  (await master.createProduct(ctx, master.productSchema.parse({ name: `Produit ${uid()}`, sku: uid(), kind: "finished", salePrice: 10, costPrice: 4, ...p }))).id;
const stockIn = (ctx: Ctx, productId: string, qty: number, unitCost: number) =>
  stock.adjustStock(ctx, stock.adjustSchema.parse({ type: OPENING, productId, qty, unitCost, reason: "Stock initial de test" }));

afterAll(async () => { for (const id of created) await purgeTenant(id); });

describe("Devises : le compte client/fournisseur est soldé quand la facture est payée", () => {
  let t: T; let cdf: string; let p: string;
  beforeAll(async () => { t = await fresh("Devises"); cdf = await account(t.ctx, { currency: "CDF", openingBalance: 1_000_000 }); p = await product(t.ctx); await stockIn(t.ctx, p, 100, 4); });
  it("facture client en CDF payée après variation du taux : 411 à zéro, écart de change constaté", async () => {
    await setRate(t, 2800);
    const c = (await master.createCustomer(t.ctx, master.customerSchema.parse({ name: "Client CDF" }))).id;
    const s = await sales.createSale(t.ctx, sales.saleSchema.parse({ customerId: c, currency: "CDF", items: [{ productId: p, qty: 1, unitPrice: 28000 }] })) as { id: string };
    expect(await gl(t.ctx, "411")).toBe(10);
    await setRate(t, 2500);
    await sales.paySale(t.ctx, s.id, { accountId: cdf, amount: 28000 });
    expect(await gl(t.ctx, "411")).toBe(0);
    expect((await acc.trialBalance(t.ctx, null, null)).balanced).toBe(true);
  });
  it("facture fournisseur en CDF payée après variation du taux : 401 à zéro", async () => {
    await setRate(t, 2800);
    const sup = (await master.createSupplier(t.ctx, master.supplierSchema.parse({ name: "Fournisseur CDF" }))).id;
    const raw = await product(t.ctx, { kind: "raw_material" });
    const po = await purchasing.createOrder(t.ctx, purchasing.orderSchema.parse({ supplierId: sup, currency: "CDF", items: [{ productId: raw, qty: 1, unitPrice: 28000 }] }));
    const line = ((await purchasing.getOrder(t.ctx, po.id)).items as { id: string }[])[0];
    const r = await purchasing.receiveOrder(t.ctx, po.id, purchasing.receiveSchema.parse({ items: [{ orderItemId: line.id, qty: 1 }] })) as { invoiceId: string };
    await setRate(t, 3000);
    await purchasing.paySupplierInvoice(t.ctx, r.invoiceId, { accountId: cdf, amount: 28000 });
    expect(await gl(t.ctx, "401")).toBeCloseTo(0, 2);
  });
  it("change documenté entre deux devises : ni recette ni dépense, taux conservé", async () => {
    await setRate(t, 2800);
    const usd = await account(t.ctx, { openingBalance: 100 });
    const before = await result(t);
    await fin.createTransfer(t.ctx, fin.transferSchema.parse({ fromAccountId: usd, toAccountId: cdf, amount: 10, receivedAmount: 28000, idempotencyKey: uid() }));
    expect(await balanceOf(t.ctx, usd)).toBe(90);
    const after = await result(t);
    expect(after.revenue).toBe(before.revenue); expect(after.expensesTotal).toBe(before.expensesTotal);
    await expect(fin.createTransfer(t.ctx, fin.transferSchema.parse({ fromAccountId: usd, toAccountId: cdf, amount: 10 }))).rejects.toThrow(/montant reçu/i);
  });
});

describe("Trésorerie : concurrence et doubles envois", () => {
  it("deux dépenses simultanées ne peuvent pas rendre la caisse négative", async () => {
    const t = await fresh("Concurrence"); const cash = await account(t.ctx, { openingBalance: 100 });
    const spend = () => fin.createExpense(t.ctx, fin.expenseSchema.parse({ category: "other", description: "Concurrent", amount: 80, accountId: cash }));
    const r = await Promise.allSettled([spend(), spend(), spend()]);
    expect(r.filter((x) => x.status === "fulfilled").length).toBe(1);
    expect(await balanceOf(t.ctx, cash)).toBe(20);
  });
  it("recette et transfert renvoyés avec la même clé ne sont comptés qu'une fois", async () => {
    const t = await fresh("Doublons"); const a = await account(t.ctx, { openingBalance: 100 }); const b = await account(t.ctx, { type: "bank" });
    const inc = fin.incomeSchema.parse({ description: "Recette test", amount: 10, accountId: a, idempotencyKey: "inc-1" });
    await fin.createIncome(t.ctx, inc); await fin.createIncome(t.ctx, inc);
    const tr = fin.transferSchema.parse({ fromAccountId: a, toAccountId: b, amount: 5, idempotencyKey: "trf-1" });
    await fin.createTransfer(t.ctx, tr); await fin.createTransfer(t.ctx, tr);
    expect(await balanceOf(t.ctx, a)).toBe(105); expect(await balanceOf(t.ctx, b)).toBe(5);
  });
  it("une annulation à une date clôturée est refusée", async () => {
    const t = await fresh("Clôture"); const cash = await account(t.ctx, { openingBalance: 100 });
    const e = await fin.createExpense(t.ctx, fin.expenseSchema.parse({ category: "other", description: "Avant clôture", amount: 10, accountId: cash })) as { id: string };
    await fin.closeDay(t.ctx, { accountId: cash, countedBalance: 90 });
    await expect(fin.cancelExpense(t.ctx, e.id, "Annulation après clôture")).rejects.toThrow(/clôtur/);
  });
});

describe("Résultat : le tableau de bord et la comptabilité disent la même chose", () => {
  it("le stock initial et le solde d'ouverture ne sont pas un bénéfice, et figurent au bilan", async () => {
    const t = await fresh("Ouverture"); await account(t.ctx, { openingBalance: 500 });
    await stockIn(t.ctx, await product(t.ctx), 100, 4);
    expect((await result(t)).netResult).toBe(0);
    expect(await gl(t.ctx, "659")).toBe(0);
    expect(await gl(t.ctx, "571")).toBe(500);
    const bs = await acc.balanceSheet(t.ctx, null);
    expect(bs.balanced).toBe(true);
  });
  it("formations, autres recettes et commissions entrent dans le résultat", async () => {
    const t = await fresh("Résultat"); const cash = await account(t.ctx, { openingBalance: 0 });
    const b = await training.createBeneficiary(t.ctx, training.beneficiarySchema.parse({ fullName: "Bénéficiaire test", agreedFee: 100 }));
    await training.payBeneficiary(t.ctx, b.id, training.benefPaySchema.parse({ accountId: cash, amount: 100, idempotencyKey: "b1" }));
    await training.payBeneficiary(t.ctx, b.id, training.benefPaySchema.parse({ accountId: cash, amount: 100, idempotencyKey: "b1" }));
    await fin.createIncome(t.ctx, fin.incomeSchema.parse({ description: "Divers", amount: 20, accountId: cash }));
    const r = await result(t);
    const is = await acc.incomeStatement(t.ctx, null, null) as { result?: number; netResult?: number; resultat?: number };
    expect(r.netResult).toBe(120);
    expect(is.result ?? is.netResult ?? is.resultat).toBe(r.netResult);
    expect(await balanceOf(t.ctx, cash)).toBe(120);
  });
});

describe("Marketeurs : commission due sur l'encaissé, jamais payée deux fois", () => {
  it("calcule sur l'encaissé, refuse le trop-payé et ne change pas le passé quand le taux change", async () => {
    const t = await fresh("Marketeur"); const cash = await account(t.ctx, { openingBalance: 1000 });
    const p = await product(t.ctx); await stockIn(t.ctx, p, 100, 4);
    const [u] = await db.insert(users).values({ tenantId: t.tenantId, workspaceId: t.workspaceId, email: `m-${uid()}@test.local`, name: "Agent", passwordHash: "x", role: "marketer" }).returning();
    const m = await marketers.createMarketer(t.ctx, marketers.marketerSchema.parse({ userId: u.id, commissionType: "fixed_unit", commissionValue: 1 }));
    await marketers.deliver(t.ctx, marketers.deliverySchema.parse({ marketerId: m.id, items: [{ productId: p, qty: 20 }] }));
    const c = (await master.createCustomer(t.ctx, master.customerSchema.parse({ name: "Client agent" }))).id;
    await sales.createSale(t.ctx, sales.saleSchema.parse({ marketerId: m.id, customerId: c, items: [{ productId: p, qty: 10, unitPrice: 10 }], payment: { accountId: cash, amount: 50 } }));
    const row = async () => (await marketers.listMarketers(t.ctx))[0];
    expect((await row()).commission_due).toBe(5); // 10 unités × 1 $, encaissées à 50 %
    await expect(marketers.settle(t.ctx, marketers.settlementSchema.parse({ marketerId: m.id, accountId: cash, amount: 6 }))).rejects.toThrow(/commission/i);
    const pay = marketers.settlementSchema.parse({ marketerId: m.id, accountId: cash, amount: 5, idempotencyKey: "set-1" });
    await marketers.settle(t.ctx, pay); await marketers.settle(t.ctx, pay);
    expect((await row()).settled).toBe(5);
    expect((await result(t)).netResult).toBe(100 - 40 - 5);
  });
});

describe("Production : la recette d'un ordre est figée", () => {
  it("modifier une recette ne change ni un ordre déjà planifié ni l'historique", async () => {
    const t = await fresh("Recettes");
    const raw = await product(t.ctx, { kind: "raw_material" }); const out = await product(t.ctx);
    await stockIn(t.ctx, raw, 100, 1);
    const rec = await prod.createRecipe(t.ctx, prod.recipeSchema.parse({ name: "R1", productId: out, outputQty: 10, items: [{ productId: raw, qty: 10 }] }));
    const o = await prod.createProduction(t.ctx, { recipeId: rec.id, plannedQty: 10 });
    await prod.updateRecipe(t.ctx, rec.id, prod.recipePatchSchema.parse({ items: [{ productId: raw, qty: 50 }] }));
    await prod.completeProduction(t.ctx, o.id, prod.completeSchema.parse({ obtainedQty: 10, sellableQty: 10 }));
    const lv = (await stock.stockLevels(t.ctx, {})).find((x) => x.id === raw)!;
    expect(lv.totalQty).toBe(90);
    expect(Number((( await prod.getProduction(t.ctx, o.id)).recipeItems[0] as { qty: string }).qty)).toBe(10);
  });
});
