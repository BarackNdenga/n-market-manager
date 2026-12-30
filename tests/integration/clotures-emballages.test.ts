/** Clôtures (scénario obligatoire 18) et emballages consignés. PostgreSQL réel, données de test uniquement. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newTenant, purgeTenant, uid } from "../helpers";
import { withTenant } from "@/server/db/tx";
import * as acc from "@/server/modules/accounting";
import * as assets from "@/server/modules/assets";
import * as closures from "@/server/modules/closures";
import * as fin from "@/server/modules/finance";
import * as master from "@/server/modules/master";
import * as packaging from "@/server/modules/packaging";
import * as prod from "@/server/modules/production";
import * as purchasing from "@/server/modules/purchasing";
import * as reports from "@/server/modules/reports";
import * as sales from "@/server/modules/sales";
import { today, type Ctx } from "@/server/lib/core";

type T = Awaited<ReturnType<typeof newTenant>>;
const created: string[] = [];
const fresh = async (label: string): Promise<T> => { const t = await newTenant(label); created.push(t.tenantId); return t; };
afterAll(async () => { for (const id of created) await purgeTenant(id); });
const y = Number(today().slice(0, 4)) - 1;
const account = async (ctx: Ctx, name: string, openingBalance = 0) => (await fin.createAccount(ctx, fin.accountSchema.parse({ name, type: "cash", currency: "USD", openingBalance }))).id;
const expense = (ctx: Ctx, accountId: string, date: string, amount = 10) => fin.createExpense(ctx, fin.expenseSchema.parse({ category: "transport", description: "Course", amount, accountId, date }));

describe("Clôture comptable d'une période", () => {
  let t: T; let cash: string;
  beforeAll(async () => { t = await fresh("Clôture"); cash = await account(t.ctx, "Caisse", 500); });
  it("refuse un mois non terminé et signale ce qui reste à faire avant de clôturer", async () => {
    await expect(closures.closePeriod(t.ctx, { period: `${y + 2}-01` })).rejects.toThrow(/terminé/);
    await assets.createAsset(t.ctx, assets.assetSchema.parse({ name: "Frigo", acquisitionDate: `${y}-01-01`, cost: 120, months: 12, accountId: cash }));
    expect((await closures.closingChecks(t.ctx, `${y}-06`)).map((c) => c.key)).toContain("depreciation");
    await assets.postDepreciation(t.ctx, `${y}-06`);
    expect((await closures.closingChecks(t.ctx, `${y}-06`)).map((c) => c.key)).not.toContain("depreciation");
  });
  it("plus aucune opération ne peut entrer dans la période clôturée, quel que soit le module", async () => {
    const e = await expense(t.ctx, cash, `${y}-06-10`);
    await closures.closePeriod(t.ctx, { period: `${y}-06` });
    await expect(expense(t.ctx, cash, `${y}-06-30`)).rejects.toThrow(/clôturée/);
    await expect(acc.createManualEntry(t.ctx, acc.manualEntrySchema.parse({ date: `${y}-05-01`, label: "Tardive", lines: [{ account: "658", debit: 5 }, { account: "471", credit: 5 }] }))).rejects.toThrow(/clôturée/);
    await expense(t.ctx, cash, `${y}-07-01`);
    await fin.cancelExpense(t.ctx, e.id as string, "Dépense erronée"); // la correction porte la date du jour
    expect((await acc.listEntries(t.ctx, { from: `${y}-06-10`, to: `${y}-06-10` })).length).toBe(1);
    await expect(closures.closePeriod(t.ctx, { period: `${y}-05` })).rejects.toThrow(/déjà/);
  });
  it("la réouverture exige l'autorisation, un motif, et reste tracée", async () => {
    const [last] = (await closures.listPeriodClosures(t.ctx)).closures;
    await expect(closures.reopenPeriod({ ...t.ctx, permissions: ["accounting.manage"] }, last.id, "Facture oubliée")).rejects.toThrow(/validation/);
    await closures.reopenPeriod(t.ctx, last.id, "Facture oubliée");
    await expense(t.ctx, cash, `${y}-06-30`);
    const after = await closures.listPeriodClosures(t.ctx);
    expect(after.lockedUntil).toBeNull();
    expect(after.closures[0]).toMatchObject({ reopenReason: "Facture oubliée", active: false });
  });
});

describe("Clôture de caisse : détail depuis la clôture précédente", () => {
  it("ouverture, encaissements, décaissements et transferts expliquent le solde théorique", async () => {
    const t = await fresh("Caisse"); const a = await account(t.ctx, "Caisse A", 100); const b = await account(t.ctx, "Caisse B");
    await expense(t.ctx, a, `${y}-03-01`, 10);
    await fin.closeDay(t.ctx, { accountId: a, date: `${y}-03-01`, countedBalance: 90 });
    await expense(t.ctx, a, `${y}-03-05`, 20);
    await fin.createIncome(t.ctx, fin.incomeSchema.parse({ description: "Location", amount: 50, accountId: a, date: `${y}-03-06` }));
    await fin.createTransfer(t.ctx, fin.transferSchema.parse({ fromAccountId: a, toAccountId: b, amount: 30, date: `${y}-03-07` }));
    expect(await fin.closurePreview(t.ctx, a, `${y}-03-08`)).toMatchObject({ opening: 90, inflows: 50, outflows: 20, transfersIn: 0, transfersOut: 30, expected: 90 });
    await fin.closeDay(t.ctx, { accountId: a, date: `${y}-03-08`, countedBalance: 88, notes: "Monnaie rendue en trop" });
    expect((await fin.listClosures(t.ctx))[0]).toMatchObject({ opening: 90, inflows: 50, outflows: 20, transfersOut: 30, difference: "-2.00" });
  });
});

describe("Emballages consignés", () => {
  let t: T; let cash: string; let bottle: string; let juice: string; let client: string;
  const product = async (p: Record<string, unknown>) => (await master.createProduct(t.ctx, master.productSchema.parse({ name: `Article ${uid()}`, sku: uid(), salePrice: 2, ...p }))).id;
  const item = async () => (await packaging.packagingOverview(t.ctx)).items.find((x) => x.id === bottle)!;
  const sell = (qty: number, customerId: string | null) => sales.createSale(t.ctx, sales.saleSchema.parse({ customerId, items: [{ productId: juice, qty, unitPrice: 2 }], payment: { accountId: cash, amount: qty * 2 } }));
  beforeAll(async () => {
    t = await fresh("Bouteilles"); cash = await account(t.ctx, "Caisse", 1000);
    bottle = await product({ name: "Bouteille verre", kind: "packaging", unit: "pièce", returnableSince: `${y}-01-01` }); juice = await product({ name: "Jus", kind: "finished" });
    const supplier = (await master.createSupplier(t.ctx, master.supplierSchema.parse({ name: "Verrerie" }))).id;
    const po = await purchasing.createOrder(t.ctx, purchasing.orderSchema.parse({ supplierId: supplier, items: [{ productId: bottle, qty: 100, unitPrice: 0.5 }] }));
    const detail = await purchasing.getOrder(t.ctx, po.id as string) as unknown as { items: { id: string }[] };
    await purchasing.receiveOrder(t.ctx, po.id as string, purchasing.receiveSchema.parse({ items: [{ orderItemId: detail.items[0].id, qty: 100 }] }));
    const recipe = await prod.createRecipe(t.ctx, prod.recipeSchema.parse({ name: "Recette jus", productId: juice, outputQty: 10, items: [{ productId: bottle, qty: 10 }] }));
    const order = await prod.createProduction(t.ctx, prod.productionSchema.parse({ recipeId: recipe.id, plannedQty: 40 }));
    expect(await item()).toMatchObject({ purchased: 100, available: 100, assigned: 40, consumed: 0 });
    const done = await prod.completeProduction(t.ctx, order.id, prod.completeSchema.parse({ obtainedQty: 40, sellableQty: 40 }));
    expect(done).toHaveProperty("lotId");
    await prod.controlProduction(t.ctx, order.id, prod.controlSchema.parse({ decision: "approve", checks: [{ parameter: "Aspect", value: "Conforme", passed: true }] }));
    client = (await master.createCustomer(t.ctx, master.customerSchema.parse({ name: "Dépôt Ngaba" }))).id;
  });
  it("les bouteilles livrées se déduisent des ventes, sans seconde saisie", async () => {
    await sell(12, client); await sell(3, null);
    expect(await item()).toMatchObject({ available: 60, assigned: 0, consumed: 40, delivered: 15, returned: 0, atCustomers: 15 });
    expect((await packaging.packagingOverview(t.ctx)).holders).toEqual(expect.arrayContaining([expect.objectContaining({ customerId: client, remaining: 12 }), expect.objectContaining({ customerId: null, remaining: 3 })]));
  });
  it("un retour de bouteilles vides revient en stock sans vente ni entrée d'argent", async () => {
    const before = { cash: (await fin.listAccounts(t.ctx)).find((a) => a.id === cash)!.balance, sales: (await sales.listSales(t.ctx, {})).length, tb: (await acc.trialBalance(t.ctx, null, null)).totalDebit };
    const result = () => withTenant(t.tenantId, t.workspaceId, (tx) => reports.periodResult(tx, t.tenantId, `${y}-01-01`, today()));
    const net = (await result()).netResult;
    const input = packaging.packagingSchema.parse({ productId: bottle, customerId: client, type: "returned", qty: 8, idempotencyKey: "r1" });
    await packaging.recordPackaging(t.ctx, input); await packaging.recordPackaging(t.ctx, input);
    expect(await item()).toMatchObject({ available: 68, returned: 8, atCustomers: 7 });
    expect({ cash: (await fin.listAccounts(t.ctx)).find((a) => a.id === cash)!.balance, sales: (await sales.listSales(t.ctx, {})).length, tb: (await acc.trialBalance(t.ctx, null, null)).totalDebit }).toEqual(before);
    expect((await result()).netResult).toBe(net);
  });
  it("refuse plus de retours que de bouteilles chez le client, même en simultané", async () => {
    await expect(packaging.recordPackaging(t.ctx, packaging.packagingSchema.parse({ productId: bottle, customerId: client, type: "returned", qty: 5 }))).rejects.toThrow(/reste 4/);
    const both = await Promise.allSettled([1, 2].map(() => packaging.recordPackaging(t.ctx, packaging.packagingSchema.parse({ productId: bottle, customerId: client, type: "broken", qty: 3 }))));
    expect(both.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await item()).toMatchObject({ available: 68, broken: 3, atCustomers: 4 });
  });
  it("une vente annulée ne laisse pas de bouteilles chez le client ; un retour erroné s'annule", async () => {
    const s = await sell(5, client); expect((await item()).atCustomers).toBe(9);
    await sales.cancelSale(t.ctx, s.id as string, "Vente saisie deux fois"); expect((await item()).atCustomers).toBe(4);
    const { movements } = await packaging.packagingOverview(t.ctx); const ret = movements.find((m) => m.type === "returned")!;
    await packaging.cancelPackaging(t.ctx, ret.id, "Mauvais client");
    expect(await item()).toMatchObject({ available: 60, returned: 0, atCustomers: 12 });
    await expect(packaging.cancelPackaging(t.ctx, ret.id, "Mauvais client")).rejects.toThrow(/déjà/);
  });
  it("les bouteilles déjà chez un client au démarrage se saisissent une fois ; un emballage jetable n'est pas suivi", async () => {
    await packaging.recordPackaging(t.ctx, packaging.packagingSchema.parse({ productId: bottle, customerId: client, type: "opening", qty: 20 }));
    expect((await item()).atCustomers).toBe(32);
    const bag = await product({ kind: "packaging" });
    await expect(packaging.recordPackaging(t.ctx, packaging.packagingSchema.parse({ productId: bag, customerId: client, type: "returned", qty: 1 }))).rejects.toThrow(/consigné/);
    expect(() => master.productSchema.parse({ name: "Jus", sku: "X1", kind: "finished", returnableSince: `${y}-01-01` })).toThrow(/emballage/);
  });
});
