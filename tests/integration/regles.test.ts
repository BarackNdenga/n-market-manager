/** Règles de gestion configurables et cloisonnement : un paramètre affiché doit réellement changer le comportement. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newTenant, purgeTenant, uid } from "../helpers";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { accounts, users } from "@/db/schema";
import { DEFAULT_ROLE_PERMISSIONS } from "@/lib/permissions";
import { withTenant } from "@/server/db/tx";
import * as admin from "@/server/modules/admin";
import * as master from "@/server/modules/master";
import * as fin from "@/server/modules/finance";
import * as stock from "@/server/modules/stock";
import * as sales from "@/server/modules/sales";
import * as purchasing from "@/server/modules/purchasing";
import * as prod from "@/server/modules/production";
import * as marketers from "@/server/modules/marketers";
import * as acc from "@/server/modules/accounting";
import * as tax from "@/server/modules/tax";
import * as reports from "@/server/modules/reports";
import { receiptPdf } from "@/server/modules/exports";
import { today, type Ctx } from "@/server/lib/core";

type T = Awaited<ReturnType<typeof newTenant>>;
const created: string[] = [];
const fresh = async (label: string): Promise<T> => { const t = await newTenant(label); created.push(t.tenantId); return t; };
const addDays = (n: number) => { const d = new Date(`${today()}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const without = (ctx: Ctx, ...perms: string[]): Ctx => ({ ...ctx, role: "stock_manager", permissions: ctx.permissions.filter((p) => !perms.includes(p)) });
const config = (t: T, operationalConfig: Record<string, unknown>) => admin.updateSettings(t.ctx, admin.settingsSchema.parse({ operationalConfig }));
const account = async (ctx: Ctx, p: Record<string, unknown> = {}) =>
  (await fin.createAccount(ctx, fin.accountSchema.parse({ name: `Compte ${uid()}`, type: "cash", currency: "USD", openingBalance: 1000, ...p }))).id;
const product = async (ctx: Ctx, p: Record<string, unknown> = {}) =>
  (await master.createProduct(ctx, master.productSchema.parse({ name: `Produit ${uid()}`, sku: uid(), kind: "finished", salePrice: 10, costPrice: 4, ...p }))).id;
const stockIn = (ctx: Ctx, productId: string, qty: number, unitCost = 4) =>
  stock.adjustStock(ctx, stock.adjustSchema.parse({ type: "opening", productId, qty, unitCost, reason: "Stock initial de test" }));
const customer = async (ctx: Ctx, p: Record<string, unknown> = {}) => (await master.createCustomer(ctx, master.customerSchema.parse({ name: `Client ${uid()}`, ...p }))).id;
const agent = async (t: T) => {
  const [u] = await db.insert(users).values({ tenantId: t.tenantId, workspaceId: t.workspaceId, email: `m-${uid()}@test.local`, name: `Agent ${uid()}`, passwordHash: "x", role: "marketer" }).returning();
  const ctx: Ctx = { ...t.ctx, userId: u.id, userName: u.name, role: "marketer", permissions: DEFAULT_ROLE_PERMISSIONS.marketer };
  return { user: u, ctx };
};
afterAll(async () => { for (const id of created) await purgeTenant(id); });

describe("Marketeur : ne voit et ne touche que ses propres ventes et clients", () => {
  let t: T; let cash: string; let p: string; let a: Awaited<ReturnType<typeof agent>>; let foreignSale: string; let foreignPayment: string; let foreignCustomer: string;
  beforeAll(async () => {
    t = await fresh("Cloisonnement"); cash = await account(t.ctx); p = await product(t.ctx); await stockIn(t.ctx, p, 100); a = await agent(t);
    foreignCustomer = await customer(t.ctx, { name: "Client de la direction", phone: "+243 990 000 001" });
    const s = await sales.createSale(t.ctx, sales.saleSchema.parse({ customerId: foreignCustomer, items: [{ productId: p, qty: 2, unitPrice: 10 }], payment: { accountId: cash, amount: 5 } })) as { id: string };
    foreignSale = s.id;
    foreignPayment = String((await sales.getSale(t.ctx, foreignSale)).payments[0].id);
  });
  it("la vente d'un autre vendeur est introuvable, impossible à encaisser ou à valider", async () => {
    await expect(sales.getSale(a.ctx, foreignSale)).rejects.toThrow(/introuvable/);
    await expect(sales.paySale(a.ctx, foreignSale, { accountId: cash, amount: 1 })).rejects.toThrow(/introuvable/);
    await expect(sales.validateOrder(a.ctx, foreignSale, {})).rejects.toThrow(/introuvable/);
  });
  it("le reçu d'un paiement qui n'est pas le sien est introuvable", async () => {
    await expect(receiptPdf(a.ctx, foreignPayment)).rejects.toThrow(/introuvable/);
  });
  it("il ne liste que ses clients et ne peut pas encaisser la dette d'un autre client", async () => {
    const mine = await customer(a.ctx, { name: "Client du marketeur" });
    const list = await master.listCustomers(a.ctx, {});
    expect(list.map((c) => c.id)).toEqual([mine]);
    await expect(sales.payCustomer(a.ctx, foreignCustomer, { accountId: cash, amount: 1 })).rejects.toThrow(/introuvable/);
  });
});

describe("Seuils de validation : bloquants pour qui n'a pas le droit de valider", () => {
  let t: T; let cash: string; let p: string; let clerk: Ctx;
  beforeAll(async () => {
    t = await fresh("Seuils"); cash = await account(t.ctx); p = await product(t.ctx); await stockIn(t.ctx, p, 100); clerk = without(t.ctx, "approvals.manage", "sales.discount");
    await config(t, { approvalThresholds: { purchase: 50, adjustment: 20, loss: 20 }, expenseApprovalThreshold: 30, expenseReceiptThreshold: 10, saleDiscountMaxPct: 10 });
  });
  it("dépense au-dessus du seuil refusée, puis acceptée avec le droit de valider", async () => {
    const e = fin.expenseSchema.parse({ category: "other", description: "Grosse dépense", amount: 40, accountId: cash, receiptRef: "FACT-9" });
    await expect(fin.createExpense(clerk, e)).rejects.toThrow(/validation/i);
    await expect(fin.createExpense(t.ctx, e)).resolves.toMatchObject({ receiptRef: "FACT-9" });
  });
  it("dépense au-dessus du seuil de justificatif sans référence de pièce refusée", async () => {
    await expect(fin.createExpense(t.ctx, fin.expenseSchema.parse({ category: "other", description: "Sans pièce", amount: 15, accountId: cash }))).rejects.toThrow(/justificatif/i);
  });
  it("perte et ajustement de stock au-dessus du seuil refusés", async () => {
    await expect(stock.adjustStock(clerk, stock.adjustSchema.parse({ type: "loss", productId: p, qty: 10, reason: "Casse" }))).rejects.toThrow(/validation/i);
    await expect(stock.adjustStock(clerk, stock.adjustSchema.parse({ type: "loss", productId: p, qty: 2, reason: "Casse" }))).resolves.toMatchObject({ ok: true });
  });
  it("bon de commande au-dessus du seuil refusé", async () => {
    const sup = (await master.createSupplier(t.ctx, master.supplierSchema.parse({ name: "Fournisseur seuil" }))).id;
    const raw = await product(t.ctx, { kind: "raw_material" });
    await expect(purchasing.createOrder(clerk, purchasing.orderSchema.parse({ supplierId: sup, items: [{ productId: raw, qty: 6, unitPrice: 10 }] }))).rejects.toThrow(/validation/i);
  });
  it("remise au-dessus du maximum refusée, y compris par un prix abaissé", async () => {
    const sale = (x: Record<string, unknown>, ctx = clerk) => sales.createSale(ctx, sales.saleSchema.parse({ items: [{ productId: p, qty: 1, unitPrice: 10, ...x }], payment: { accountId: cash, amount: Number(x.unitPrice ?? 10) - Number(x.discount ?? 0) } }));
    await expect(sale({ discount: 2 })).rejects.toThrow(/remise/i);
    await expect(sale({ unitPrice: 7 })).rejects.toThrow(/remise/i);
    await expect(sale({ discount: 1 })).resolves.toMatchObject({ status: "validated" });
    await expect(sale({ discount: 2 }, t.ctx)).resolves.toMatchObject({ status: "validated" });
  });
  it("modifier un seul paramètre conserve les autres", async () => {
    await config(t, { saleDiscountMaxPct: 15 });
    const c = (await admin.getSettings(t.ctx)).operationalConfig as Record<string, unknown>;
    expect(c.saleDiscountMaxPct).toBe(15); expect(c.expenseApprovalThreshold).toBe(30); expect((c.approvalThresholds as { purchase: number }).purchase).toBe(50);
  });
});

describe("Dates et taux", () => {
  it("une vente antidatée utilise le taux en vigueur à sa date", async () => {
    const t = await fresh("Taux"); const cdf = await account(t.ctx, { currency: "CDF", openingBalance: 0 }); const p = await product(t.ctx); await stockIn(t.ctx, p, 10);
    await admin.updateSettings(t.ctx, { fxRate: 2500 });
    const sell = async (saleDate: string, unitPrice: number) => { const s = await sales.createSale(t.ctx, sales.saleSchema.parse({ saleDate, currency: "CDF", items: [{ productId: p, qty: 1, unitPrice }], payment: { accountId: cdf, amount: unitPrice } })) as { id: string }; return Number((await sales.getSale(t.ctx, s.id)).sale.fxRate); };
    expect(await sell(addDays(-1), 28000)).toBe(2800);
    expect(await sell(today(), 25000)).toBe(2500);
  });
  it("aucune opération n'est acceptée dans le futur", async () => {
    const t = await fresh("Futur"); const cash = await account(t.ctx);
    await expect(fin.createExpense(t.ctx, fin.expenseSchema.parse({ date: addDays(1), category: "other", description: "Demain", amount: 1, accountId: cash }))).rejects.toThrow(/futur/i);
  });
});

describe("Comptabilité configurable", () => {
  it("une règle d'imputation modifiée s'applique aux nouvelles écritures seulement", async () => {
    const t = await fresh("Règles"); const cash = await account(t.ctx);
    const spend = () => fin.createExpense(t.ctx, fin.expenseSchema.parse({ category: "rent", description: "Loyer", amount: 10, accountId: cash }));
    await spend();
    await acc.addGlAccount(t.ctx, acc.glAccountSchema.parse({ code: "6222", label: "Loyers bâtiments" }));
    await acc.setPostingRule(t.ctx, "expense.rent", "6222");
    await spend();
    const b = (await acc.trialBalance(t.ctx, null, null)).rows;
    expect(b.find((r) => r.code === "622")?.balance).toBe(10); expect(b.find((r) => r.code === "6222")?.balance).toBe(10);
    await expect(acc.setPostingRule(t.ctx, "expense.rent", "99999")).rejects.toThrow(/plan comptable/);
  });
  it("les anciens soldes d'ouverture sans écriture sont repris une seule fois", async () => {
    const t = await fresh("Reprise");
    await withTenant(t.tenantId, t.workspaceId, (tx) => tx.insert(accounts).values({ tenantId: t.tenantId, name: "Ancienne caisse", type: "cash", currency: "USD", openingBalance: "300" }));
    expect((await acc.postMissingOpenings(t.ctx)).count).toBe(1);
    expect((await acc.postMissingOpenings(t.ctx)).count).toBe(0);
    expect((await acc.trialBalance(t.ctx, null, null)).rows.find((r) => r.code === "571")?.balance).toBe(300);
  });
  it("un impôt payé depuis une caisse diminue la caisse et passe en comptabilité", async () => {
    const t = await fresh("Impôt"); const cash = await account(t.ctx);
    const o = await tax.createObligation(t.ctx, tax.obligationSchema.parse({ taxType: "OTHER", periodFrom: addDays(-30), periodTo: addDays(-1), dueDate: today(), currency: "USD" })) as { id: string };
    await tax.declareObligation(t.ctx, o.id, tax.declareSchema.parse({ amount: 60, reference: "DECL-1" }));
    await tax.recordTaxPayment(t.ctx, o.id, tax.paymentSchema.parse({ amount: 60, paymentDate: today(), accountId: cash }));
    expect((await fin.listAccounts(t.ctx)).find((a) => a.id === cash)!.balance).toBe(940);
    const r = await withTenant(t.tenantId, t.workspaceId, (tx) => reports.periodResult(tx, t.tenantId, "2000-01-01", today()));
    expect(r.netResult).toBe((await acc.incomeStatement(t.ctx, null, null)).result);
  });
});

describe("Marketeurs : règle figée et annulation", () => {
  it("changer le taux ne modifie pas les commissions passées ; un versement annulé redevient dû", async () => {
    const t = await fresh("Commission"); const cash = await account(t.ctx); const p = await product(t.ctx); await stockIn(t.ctx, p, 100); const a = await agent(t);
    await config(t, { marketer: { stockLimit: 500, commissionType: "percentage", commissionValue: 10 } });
    const m = await marketers.createMarketer(t.ctx, marketers.marketerSchema.parse({ userId: a.user.id }));
    expect(Number(m.commissionValue)).toBe(10); expect(Number(m.stockLimit)).toBe(500);
    await marketers.deliver(t.ctx, marketers.deliverySchema.parse({ marketerId: m.id, items: [{ productId: p, qty: 20 }] }));
    const sell = () => sales.createSale(a.ctx, sales.saleSchema.parse({ items: [{ productId: p, qty: 1, unitPrice: 10 }], payment: { accountId: cash, amount: 10 } }));
    await sell();
    await marketers.updateMarketer(t.ctx, m.id, { commissionValue: 50 });
    const row = async () => (await marketers.listMarketers(t.ctx))[0];
    expect((await row()).commission_due).toBe(1);
    await sell();
    expect((await row()).commission_due).toBe(6);
    const s = await marketers.settle(t.ctx, marketers.settlementSchema.parse({ marketerId: m.id, accountId: cash, amount: 6 }));
    expect((await row()).commission_remaining).toBe(0);
    await marketers.cancelSettlement(t.ctx, s.id, "Versement saisi par erreur");
    expect((await row()).commission_remaining).toBe(6);
    expect((await fin.listAccounts(t.ctx)).find((x) => x.id === cash)!.balance).toBe(1020);
    await expect(marketers.cancelSettlement(t.ctx, s.id, "Deuxième annulation")).rejects.toThrow(/déjà/);
  });
});

describe("Clients", () => {
  it("enregistre WhatsApp et le type libre, et avertit d'un doublon probable sans bloquer définitivement", async () => {
    const t = await fresh("Clients");
    await expect(customer(t.ctx, { type: "other" })).rejects.toThrow();
    const id = await customer(t.ctx, { name: "Maman Rose", type: "other", typeLabel: "Restaurant", whatsapp: "+243 81 234 56 78" });
    expect((await master.listCustomers(t.ctx, {})).find((c) => c.id === id)).toMatchObject({ whatsapp: "+243 81 234 56 78", type: "other", typeLabel: "Restaurant" });
    await expect(customer(t.ctx, { name: "Rose M.", phone: "0812345678" })).rejects.toThrow(/Maman Rose/);
    await expect(customer(t.ctx, { name: "Rose M.", phone: "0812345678", allowDuplicate: true })).resolves.toBeTruthy();
  });
});

describe("Production : besoins, annulation, versions", () => {
  it("calcule les besoins et les manques, puis propose le bon de commande", async () => {
    const t = await fresh("Besoins"); const raw = await product(t.ctx, { kind: "raw_material" }); const out = await product(t.ctx); await stockIn(t.ctx, raw, 30, 1);
    const rec = await prod.createRecipe(t.ctx, prod.recipeSchema.parse({ name: "Recette test", productId: out, outputQty: 10, items: [{ productId: raw, qty: 10 }] }));
    const o = await prod.createProduction(t.ctx, { recipeId: rec.id, plannedQty: 50 });
    const n = await prod.productionNeeds(t.ctx, o.id);
    expect(n.lines[0]).toMatchObject({ productId: raw, required: 50, available: 30, missing: 20 }); expect(n.ready).toBe(false);
    await expect(prod.startProduction(t.ctx, o.id, { params: {} })).rejects.toThrow(/insuffisant/i);
    await prod.cancelProduction(t.ctx, o.id, "Matière indisponible");
    expect((await prod.getProduction(t.ctx, o.id)).production.status).toBe("cancelled");
    await expect(prod.startProduction(t.ctx, o.id, { params: {} })).rejects.toThrow(/planifiée/);
  });
  it("chaque modification de recette crée une version consultable", async () => {
    const t = await fresh("Versions"); const raw = await product(t.ctx, { kind: "raw_material" }); const out = await product(t.ctx);
    const rec = await prod.createRecipe(t.ctx, prod.recipeSchema.parse({ name: "Recette test", productId: out, outputQty: 10, items: [{ productId: raw, qty: 10 }] }));
    await prod.updateRecipe(t.ctx, rec.id, prod.recipePatchSchema.parse({ items: [{ productId: raw, qty: 12 }] }));
    await prod.updateRecipe(t.ctx, rec.id, prod.recipePatchSchema.parse({ active: false }));
    const v = await prod.recipeVersionsList(t.ctx, rec.id);
    expect(v.map((x) => [x.version, Number(x.snapshot.items[0].qty)])).toEqual([[2, 12], [1, 10]]);
  });
});

describe("Entrepôts", () => {
  it("un entrepôt ajouté reçoit des transferts sans prendre la place du principal", async () => {
    const t = await fresh("Entrepôts"); const p = await product(t.ctx);
    const [main] = (await stock.listLocations(t.ctx)).filter((l) => l.type === "warehouse");
    const second = await stock.createWarehouse(t.ctx, { name: "Dépôt Limete" });
    await expect(stock.createWarehouse(t.ctx, { name: "dépôt limete" })).rejects.toThrow(/existe déjà/);
    await stockIn(t.ctx, p, 10); // sans emplacement : va au principal
    await stock.transferStock(t.ctx, stock.transferSchema.parse({ productId: p, fromLocationId: main.id, toLocationId: second.id, qty: 4, idempotencyKey: crypto.randomUUID() }));
    const at = async (id: string) => Number((await withTenant(t.tenantId, t.workspaceId, (tx) => tx.execute(sql`select coalesce(sum(qty), 0) as q from stock_movements where product_id = ${p} and location_id = ${id}`))).rows[0].q);
    expect(await at(main.id)).toBe(6); expect(await at(second.id)).toBe(4);
  });
});
