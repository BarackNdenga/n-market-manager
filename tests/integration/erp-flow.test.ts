/**
 * Test d'intégration transactionnel (PostgreSQL réel) : achat → stock → production → qualité → vente →
 * paiement → dépense → trésorerie → traçabilité → points de vente → comptabilité → isolation multi-entreprises.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { newTenant, purgeTenant } from "../helpers";
import { withTenant } from "@/server/db/tx";
import * as master from "@/server/modules/master";
import * as fin from "@/server/modules/finance";
import * as purchasing from "@/server/modules/purchasing";
import * as prod from "@/server/modules/production";
import * as stock from "@/server/modules/stock";
import * as sales from "@/server/modules/sales";
import * as pos from "@/server/modules/pos";
import * as trace from "@/server/modules/traceability";
import * as acc from "@/server/modules/accounting";
import * as reports from "@/server/modules/reports";
import * as exp from "@/server/modules/exports";
import { today } from "@/server/lib/core";
import type { Ctx } from "@/server/lib/core";

let A: { tenantId: string; workspaceId: string; ctx: Ctx }, B: { tenantId: string; workspaceId: string; ctx: Ctx };
const ids: Record<string, string> = {};
const n = (v: unknown) => Number(v);
const levels = async (ctx: Ctx) => Object.fromEntries((await stock.stockLevels(ctx, {})).map((l) => [l.name, l]));

beforeAll(async () => { A = await newTenant("Néhémie"); B = await newTenant("Autre"); });
afterAll(async () => { await purgeTenant(A.tenantId); await purgeTenant(B.tenantId); });

describe("1. Produits", () => {
  it("crée les produits (matière, emballage, produit fini) — test 1", async () => {
    const mk = (p: Partial<Parameters<typeof master.createProduct>[1]> & { name: string; sku: string }) => master.createProduct(A.ctx, master.productSchema.parse(p));
    ids.sugar = (await mk({ name: "Sucre", sku: "SUC", kind: "raw_material", unit: "kg" })).id;
    ids.jar = (await mk({ name: "Pot 250g", sku: "POT", kind: "packaging" })).id;
    ids.jam = (await mk({ name: "Confiture", sku: "CONF", kind: "finished", salePrice: 3, minStock: 10 })).id;
    expect((await master.listProducts(A.ctx, {})).length).toBe(3);
  });
  it("refuse une durée de conservation non validée par un responsable qualité", async () => {
    expect(() => master.productSchema.parse({ name: "X", sku: "XX", shelfLifeDays: 90 })).toThrow();
  });
  it("refuse un SKU en doublon", async () => {
    await expect(master.createProduct(A.ctx, master.productSchema.parse({ name: "Dup", sku: "suc" }))).rejects.toThrow();
  });
});

describe("2. Achats, stock, dette fournisseur", () => {
  it("réceptionne un achat : stock augmenté, dette créée, historique de prix — tests 2 et 3", async () => {
    ids.supplier = (await master.createSupplier(A.ctx, master.supplierSchema.parse({ name: "Fournisseur Kin" }))).id;
    ids.cash = (await fin.createAccount(A.ctx, fin.accountSchema.parse({ name: "Caisse test", type: "cash", currency: "USD", openingBalance: 500 }))).id;
    const po = await purchasing.createOrder(A.ctx, purchasing.orderSchema.parse({ supplierId: ids.supplier, items: [{ productId: ids.sugar, qty: 100, unitPrice: 2 }, { productId: ids.jar, qty: 200, unitPrice: 0.5 }] }));
    const detail = await purchasing.getOrder(A.ctx, po.id);
    const items = detail.items as { id: string; product_id: string }[];
    const exp1 = new Date(); exp1.setDate(exp1.getDate() + 200);
    const r = await purchasing.receiveOrder(A.ctx, po.id, purchasing.receiveSchema.parse({
      deliveryRef: "BL-1", idempotencyKey: "rec-1",
      items: items.map((i) => ({ orderItemId: i.id, qty: i.product_id === ids.sugar ? 100 : 200, supplierLotRef: i.product_id === ids.sugar ? "SUP-LOT-77" : "POT-1", expiryDate: exp1.toISOString().slice(0, 10) })),
    }));
    expect((r as { invoiceTotal: number }).invoiceTotal).toBe(300);
    const lv = await levels(A.ctx);
    expect(lv["Sucre"].totalQty).toBe(100); expect(lv["Pot 250g"].totalQty).toBe(200);
    expect(lv["Sucre"].value).toBe(200);
    // idempotence : la même clé ne ré-entre pas le stock
    await purchasing.receiveOrder(A.ctx, po.id, purchasing.receiveSchema.parse({ idempotencyKey: "rec-1", items: [{ orderItemId: items[0].id, qty: 1 }] }));
    expect((await levels(A.ctx))["Sucre"].totalQty).toBe(100);
    expect((await purchasing.getOrder(A.ctx, po.id)).order.status).toBe("received");
    ids.invoice = (r as { invoiceId: string }).invoiceId;
    const d = await master.supplierDetail(A.ctx, ids.supplier);
    expect(d.prices.length).toBe(2);
    expect((await fin.payables(A.ctx)).length).toBe(1);
  });
  it("paiement partiel fournisseur : dette et trésorerie", async () => {
    await purchasing.paySupplierInvoice(A.ctx, ids.invoice, { accountId: ids.cash, amount: 100 });
    const pay = (await fin.payables(A.ctx))[0] as { balance: string };
    expect(n(pay.balance)).toBe(200);
    await expect(purchasing.paySupplierInvoice(A.ctx, ids.invoice, { accountId: ids.cash, amount: 500 })).rejects.toThrow(/dépasse/);
    const acct = (await fin.listAccounts(A.ctx)).find((a) => a.id === ids.cash)!;
    expect(acct.balance).toBe(400);
  });
  it("capitalise les frais annexes au coût des lots et répartit les réceptions partielles — exemple 10 sacs", async () => {
    const product = await master.createProduct(A.ctx, master.productSchema.parse({ name: "Arachides frais capitalisés", sku: "ARACH-FRAIS", kind: "raw_material", unit: "sac" }));
    const po = await purchasing.createOrder(A.ctx, purchasing.orderSchema.parse({
      supplierId: ids.supplier, ancillaryCosts: 20, items: [{ productId: product.id, qty: 10, unitPrice: 50 }],
    }));
    expect(n(po.total)).toBe(520);
    const orderLine = ((await purchasing.getOrder(A.ctx, po.id)).items as { id: string }[])[0];
    const first = await purchasing.receiveOrder(A.ctx, po.id, purchasing.receiveSchema.parse({
      idempotencyKey: "fee-receipt-1", items: [{ orderItemId: orderLine.id, qty: 3 }],
    }));
    expect(first.ancillaryCosts).toBe(6);
    expect(first.invoiceTotal).toBe(156);
    const second = await purchasing.receiveOrder(A.ctx, po.id, purchasing.receiveSchema.parse({
      idempotencyKey: "fee-receipt-2", items: [{ orderItemId: orderLine.id, qty: 7 }],
    }));
    expect(second.ancillaryCosts).toBe(14);
    expect(second.invoiceTotal).toBe(364);
    const value = await withTenant(A.tenantId, A.workspaceId, (tx) => tx.execute(sql`select sum(qty * unit_cost) as value, min(unit_cost) as unit_cost from stock_movements where product_id = ${product.id} and type = 'receipt'`));
    expect(n((value.rows[0] as { value: string }).value)).toBe(520);
    const lots = await withTenant(A.tenantId, A.workspaceId, (tx) => tx.execute(sql`select distinct unit_cost from lots where product_id = ${product.id}`));
    expect(n((lots.rows[0] as { unit_cost: string }).unit_cost)).toBe(52);
  });
  it("un retry de transfert ou d’inventaire ne duplique aucun mouvement", async () => {
    const warehouse = (await stock.listLocations(A.ctx)).find((l) => l.type === "warehouse")!;
    const posRecord = await master.createPos(A.ctx, master.posSchema.parse({ name: `PDV ${Date.now()}` }));
    const destination = (await stock.listLocations(A.ctx)).find((l) => l.posId === posRecord.id)!;
    const transferInput = stock.transferSchema.parse({ productId: ids.sugar, fromLocationId: warehouse.id, toLocationId: destination.id, qty: 2, idempotencyKey: crypto.randomUUID() });
    const first = await stock.transferStock(A.ctx, transferInput);
    const retry = await stock.transferStock(A.ctx, transferInput);
    expect(retry.replay).toBe(true);
    expect(retry.id).toBe(first.id);
    await stock.transferStock(A.ctx, stock.transferSchema.parse({ productId: ids.sugar, fromLocationId: destination.id, toLocationId: warehouse.id, qty: 2, idempotencyKey: crypto.randomUUID() }));
    const beforeInventory = (await levels(A.ctx)).Sucre.totalQty;
    const sugarLot = (await stock.lotsList(A.ctx, { productId: ids.sugar, withStockOnly: true }))[0];
    const inventoryInput = stock.inventorySchema.parse({ locationId: warehouse.id, lines: [{ productId: ids.sugar, lotId: sugarLot.id, countedQty: 100 }], idempotencyKey: crypto.randomUUID() });
    const inv = await stock.recordInventory(A.ctx, inventoryInput);
    const invRetry = await stock.recordInventory(A.ctx, inventoryInput);
    expect(invRetry.replay).toBe(true);
    expect(invRetry.id).toBe(inv.id);
    expect((await levels(A.ctx)).Sucre.totalQty).toBe(beforeInventory);
  });
});

describe("3. Production, coût, qualité", () => {
  it("planifie, démarre et valide une production — tests 4, 5, 6", async () => {
    const rec = await prod.createRecipe(A.ctx, prod.recipeSchema.parse({ name: "Confiture fraise", productId: ids.jam, outputQty: 50, items: [{ productId: ids.sugar, qty: 20 }, { productId: ids.jar, qty: 50 }] }));
    const p = await prod.createProduction(A.ctx, { recipeId: rec.id, plannedQty: 100 });
    ids.prod1 = p.id;
    await prod.startProduction(A.ctx, p.id, { params: { temperature: 85 } });
    const r = await prod.completeProduction(A.ctx, p.id, prod.completeSchema.parse({ obtainedQty: 98, sellableQty: 95, costs: { labor: 10 } }));
    expect(r.totalCost).toBe(140); // 40 kg × 2 + 100 pots × 0.5 + 10
    expect(r.unitCost).toBe(1.4737);
    const lv = await levels(A.ctx);
    expect(lv["Sucre"].totalQty).toBe(60); expect(lv["Pot 250g"].totalQty).toBe(100); expect(lv["Confiture"].totalQty).toBe(95);
    ids.jamLot = r.lotId!;
    // double validation refusée
    await expect(prod.completeProduction(A.ctx, p.id, prod.completeSchema.parse({ obtainedQty: 1, sellableQty: 1 }))).rejects.toThrow(/déjà/);
  });
  it("un lot non contrôlé n'est pas commercialisable", async () => {
    await expect(sales.createSale(A.ctx, sales.saleSchema.parse({ items: [{ productId: ids.jam, qty: 1, unitPrice: 3 }], payment: { accountId: ids.cash, amount: 3 } }))).rejects.toThrow(/Stock insuffisant/);
  });
  it("refuse l'approbation avec un contrôle hors limites, accepte un contrôle conforme", async () => {
    await expect(prod.controlProduction(A.ctx, ids.prod1, prod.controlSchema.parse({ decision: "approve", checks: [{ parameter: "pH", valueNum: 5.2, minValue: 3, maxValue: 4 }] }))).rejects.toThrow(/non conforme/);
    await prod.controlProduction(A.ctx, ids.prod1, prod.controlSchema.parse({ decision: "approve", checks: [{ parameter: "pH", valueNum: 3.5, minValue: 3, maxValue: 4, unit: "pH" }, { parameter: "Organoleptique", passed: true }] }));
    expect((await prod.getProduction(A.ctx, ids.prod1)).production.status).toBe("controlled");
  });
  it("une production rejetée n'est jamais commercialisable", async () => {
    const rec = (await prod.listRecipes(A.ctx))[0] as { id: string };
    const p = await prod.createProduction(A.ctx, { recipeId: rec.id, plannedQty: 50 });
    const r = await prod.completeProduction(A.ctx, p.id, prod.completeSchema.parse({ obtainedQty: 50, sellableQty: 50 }));
    await prod.controlProduction(A.ctx, p.id, prod.controlSchema.parse({ decision: "reject", rejectionReason: "pH hors limite", checks: [] }));
    const lots = await stock.lotsList(A.ctx, { status: "rejected" });
    expect(lots.some((l) => l.id === r.lotId)).toBe(true);
    await expect(stock.setLotQuality(A.ctx, r.lotId!, { status: "approved", reason: "Tentative de réactivation" })).rejects.toThrow(/ne peut pas être réactivé/);
    const lv = await levels(A.ctx);
    expect(lv["Confiture"].totalQty).toBe(145); // en stock mais non vendable
    await expect(sales.createSale(A.ctx, sales.saleSchema.parse({ items: [{ productId: ids.jam, qty: 100, unitPrice: 3 }], payment: { accountId: ids.cash, amount: 300 } }))).rejects.toThrow(/Stock insuffisant/);
  });
  it("refuse d’écrire un lot dans le stock d’un autre produit", async () => {
    const warehouse = (await stock.listLocations(A.ctx)).find((l) => l.type === "warehouse")!;
    await expect(stock.adjustStock(A.ctx, stock.adjustSchema.parse({ type: "loss", productId: ids.sugar, lotId: ids.jamLot, locationId: warehouse.id, qty: 1, reason: "Test de cohérence lot-produit" }))).rejects.toThrow(/n’appartient pas au produit/);
  });
});

describe("4. Ventes, paiements, créances", () => {
  it("vente à crédit avec paiement partiel — tests 7, 8, 9, 10", async () => {
    ids.cust = (await master.createCustomer(A.ctx, master.customerSchema.parse({ name: "Client Marie", phone: "+243810000000", creditLimit: 100 }))).id;
    const s = await sales.createSale(A.ctx, sales.saleSchema.parse({ customerId: ids.cust, idempotencyKey: "sale-1", items: [{ productId: ids.jam, qty: 10, unitPrice: 3 }], payment: { accountId: ids.cash, amount: 12 } }));
    ids.sale1 = (s as { id: string }).id;
    const again = await sales.createSale(A.ctx, sales.saleSchema.parse({ customerId: ids.cust, idempotencyKey: "sale-1", items: [{ productId: ids.jam, qty: 10, unitPrice: 3 }] }));
    expect((again as { replay?: boolean }).replay).toBe(true);
    const d = await sales.getSale(A.ctx, ids.sale1);
    expect(d.sale.invoiceNumber).toMatch(/^FAC-\d{4}-\d{6}$/);
    expect(n(d.sale.total)).toBe(30); expect(n(d.sale.paid)).toBe(12); expect(n(d.sale.balance)).toBe(18);
    expect(((d.items[0] as { lots: unknown[] }).lots).length).toBeGreaterThan(0);
    expect((await levels(A.ctx))["Confiture"].totalQty).toBe(135);
    const c = (await master.listCustomers(A.ctx, {})).find((x) => x.id === ids.cust)!;
    expect(c.balanceUsd).toBe(18);
  });
  it("refuse la vente à crédit au-delà du plafond et sans client", async () => {
    await expect(sales.createSale(A.ctx, sales.saleSchema.parse({ items: [{ productId: ids.jam, qty: 1, unitPrice: 3 }] }))).rejects.toThrow(/client/);
    await expect(sales.createSale(A.ctx, sales.saleSchema.parse({ customerId: ids.cust, items: [{ productId: ids.jam, qty: 40, unitPrice: 3 }] }))).rejects.toThrow(/crédit/);
  });
  it("règlement client : solde recalculé, trésorerie augmentée", async () => {
    const r = await sales.payCustomer(A.ctx, ids.cust, { accountId: ids.cash, amount: 18 });
    expect((r as { receipts: string[] }).receipts.length).toBe(1);
    const c = (await master.listCustomers(A.ctx, {})).find((x) => x.id === ids.cust)!;
    expect(c.balanceUsd).toBe(0);
    await expect(sales.paySale(A.ctx, ids.sale1, { accountId: ids.cash, amount: 1 })).rejects.toThrow(/dépasse/);
  });
  it("stock insuffisant refusé", async () => {
    const c2 = await master.createCustomer(A.ctx, master.customerSchema.parse({ name: "Client sans plafond" }));
    await expect(sales.createSale(A.ctx, sales.saleSchema.parse({ customerId: c2.id, items: [{ productId: ids.jam, qty: 9999, unitPrice: 3 }], payment: { accountId: ids.cash, amount: 1 } }))).rejects.toThrow(/Stock insuffisant/);
  });
});

describe("5. Dépenses et trésorerie", () => {
  it("dépense validée diminue la trésorerie ; transfert interne n'est ni recette ni dépense — tests 11, 12", async () => {
    const expense = await fin.createExpense(A.ctx, fin.expenseSchema.parse({ category: "transport", description: "Livraison", amount: 20, accountId: ids.cash }));
    const filtered = await fin.listExpenses(A.ctx, { category: "transport", accountId: ids.cash, status: "validated", createdBy: A.ctx.userId });
    expect(filtered.some((e) => e.id === expense.id)).toBe(true);
    expect((await fin.listExpenses(A.ctx, { accountId: ids.cash, status: "cancelled" })).some((e) => e.id === expense.id)).toBe(false);
    expect((await fin.listAccounts(A.ctx)).find((a) => a.id === ids.cash)!.balance).toBe(410); // 500 −100 +12 +18 −20
    ids.bank = (await fin.createAccount(A.ctx, fin.accountSchema.parse({ name: "Banque test", type: "bank", currency: "USD" }))).id;
    const before = await withTenant(A.tenantId, A.workspaceId, (tx) => reports.periodResult(tx, A.tenantId, "2000-01-01", today()));
    await fin.createTransfer(A.ctx, { fromAccountId: ids.cash, toAccountId: ids.bank, amount: 50 });
    const after = await withTenant(A.tenantId, A.workspaceId, (tx) => reports.periodResult(tx, A.tenantId, "2000-01-01", today()));
    expect(after.expensesTotal).toBe(before.expensesTotal); expect(after.revenue).toBe(before.revenue);
    const accs = await fin.listAccounts(A.ctx);
    expect(accs.find((a) => a.id === ids.cash)!.balance).toBe(360); expect(accs.find((a) => a.id === ids.bank)!.balance).toBe(50);
  });
  it("refuse un décaissement supérieur au solde de caisse et une clôture avec écart non expliqué", async () => {
    await expect(fin.createExpense(A.ctx, fin.expenseSchema.parse({ category: "other", description: "Trop", amount: 100000, accountId: ids.cash }))).rejects.toThrow(/insuffisant/);
    await expect(fin.closeDay(A.ctx, { accountId: ids.cash, countedBalance: 300 })).rejects.toThrow(/Écart/);
  });
  it("annulation d'une dépense = contre-passation traçable", async () => {
    const e = await fin.createExpense(A.ctx, fin.expenseSchema.parse({ category: "other", description: "Erreur", amount: 5, accountId: ids.cash }));
    await fin.cancelExpense(A.ctx, (e as { id: string }).id, "Saisie erronée");
    expect((await fin.listAccounts(A.ctx)).find((a) => a.id === ids.cash)!.balance).toBe(360);
    await expect(fin.cancelExpense(A.ctx, (e as { id: string }).id, "Encore une fois")).rejects.toThrow();
  });
});

describe("6. Traçabilité et rappel de lot", () => {
  it("retrouve l'origine du lot et les clients destinataires — tests 13, 14", async () => {
    const t = await trace.lotTrace(A.ctx, ids.jamLot);
    expect((t.consumptions as { supplier_name: string; supplier_lot_ref: string | null }[]).some((c) => c.supplier_name === "Fournisseur Kin" && c.supplier_lot_ref === "SUP-LOT-77")).toBe(true);
    expect((t.checks as unknown[]).length).toBe(2);
    expect(t.quantities.produced).toBe(95); expect(t.quantities.sold).toBe(10);
    expect((t.recipients as { customer_name: string }[])[0].customer_name).toBe("Client Marie");
    const supplierLot = (await stock.lotsList(A.ctx, { search: "SUP-LOT-77" }))[0];
    const recall = await trace.lotRecall(A.ctx, supplierLot.id);
    expect(recall.customers.length).toBe(1);
    expect((recall.customers[0] as { customer_name: string }).customer_name).toBe("Client Marie");
    expect(recall.lots.length).toBeGreaterThanOrEqual(2);
  });
});

describe("7. Points de vente", () => {
  it("livre, vend depuis le PDV, calcule performances — test 15", async () => {
    const p = await master.createPos(A.ctx, master.posSchema.parse({ name: "Boutique Gombe" }));
    ids.pos = p.id;
    await pos.createDelivery(A.ctx, pos.deliverySchema.parse({ posId: p.id, items: [{ productId: ids.jam, qty: 20 }] }));
    let lv = await levels(A.ctx);
    expect(lv["Confiture"].posQty).toBe(20); expect(lv["Confiture"].warehouseQty).toBe(115);
    await sales.createSale(A.ctx, sales.saleSchema.parse({ posId: p.id, items: [{ productId: ids.jam, qty: 5, unitPrice: 3 }], payment: { accountId: ids.cash, amount: 15 } }));
    await expect(sales.createSale(A.ctx, sales.saleSchema.parse({ posId: p.id, items: [{ productId: ids.jam, qty: 16, unitPrice: 3 }], payment: { accountId: ids.cash, amount: 48 } }))).rejects.toThrow(/Stock insuffisant/);
    const perf = (await pos.posPerformance(A.ctx, {})).find((x) => x.id === p.id)!;
    expect(perf.delivered).toBe(20); expect(perf.sold).toBe(5); expect(perf.remaining).toBe(15); expect(perf.revenueUsd).toBe(15); expect(perf.rank).toBe(1);
    lv = await levels(A.ctx);
    expect(lv["Confiture"].totalQty).toBe(130);
  });
});

describe("8. Retours, annulations, comptabilité, rapports", () => {
  it("retour partiel avec remise en stock et remboursement", async () => {
    const d = await sales.getSale(A.ctx, ids.sale1);
    const item = d.items[0] as { id: string };
    const r = await sales.createReturn(A.ctx, ids.sale1, sales.returnSchema.parse({ reason: "Pots endommagés", items: [{ saleItemId: item.id, qty: 2 }], refundAccountId: ids.cash }));
    expect((r as { returnValue: number }).returnValue).toBe(6);
    expect((r as { refund: number }).refund).toBe(6); // vente soldée : remboursement dû
    const s = (await sales.getSale(A.ctx, ids.sale1)).sale;
    expect(n(s.returnedTotal)).toBe(6); expect(n(s.balance)).toBe(0);
    await expect(sales.cancelSale(A.ctx, ids.sale1, "Annulation après retour")).rejects.toThrow(/retours/);
  });
  it("annulation justifiée : stock et trésorerie restaurés, jamais de suppression", async () => {
    const s = await sales.createSale(A.ctx, sales.saleSchema.parse({ items: [{ productId: ids.jam, qty: 4, unitPrice: 3 }], payment: { accountId: ids.cash, amount: 12 } }));
    const before = (await levels(A.ctx))["Confiture"].totalQty;
    expect(() => sales.cancelSaleSchema.parse({ reason: "x" })).toThrow(); // motif justifié obligatoire
    await sales.cancelSale(A.ctx, (s as { id: string }).id, "Erreur de saisie du caissier");
    expect((await levels(A.ctx))["Confiture"].totalQty).toBe(before + 4);
    expect((await sales.getSale(A.ctx, (s as { id: string }).id)).sale.status).toBe("cancelled");
  });
  it("les mouvements de stock sont immuables", async () => {
    await expect(withTenant(A.tenantId, A.workspaceId, (tx) => tx.execute(sql`update stock_movements set qty = 999`))).rejects.toThrow();
    await expect(withTenant(A.tenantId, A.workspaceId, (tx) => tx.execute(sql`delete from fin_transactions`))).rejects.toThrow();
  });
  it("la balance est équilibrée et refuse toute écriture déséquilibrée", async () => {
    const tb = await acc.trialBalance(A.ctx, null, null);
    expect(tb.balanced).toBe(true); expect(tb.totalDebit).toBeGreaterThan(0);
    await expect(acc.createManualEntry(A.ctx, acc.manualEntrySchema.parse({ date: today(), label: "Déséquilibrée", lines: [{ account: "571", debit: 10 }, { account: "702", credit: 9 }] }))).rejects.toThrow(/déséquilibrée/);
    const dbErr = await withTenant(A.tenantId, A.workspaceId, async (tx) => {
      const e = await tx.execute(sql`insert into journal_entries (tenant_id, number, journal_code, entry_date, label) values (${A.tenantId}, 'X-1', 'OD', ${today()}::date, 'x') returning id`);
      const id = (e.rows[0] as { id: string }).id;
      await tx.execute(sql`insert into journal_lines (tenant_id, entry_id, account_code, debit, credit) values (${A.tenantId}, ${id}, '571', 5, 0)`);
    }).then(() => null, (e: { cause?: { message?: string }; message: string }) => e.cause?.message ?? e.message);
    expect(dbErr).toMatch(/déséquilibrée/);
    const bs = await acc.balanceSheet(A.ctx, null);
    expect(bs.balanced).toBe(true);
  });
  it("cohérence des rapports : tableau de bord = rapport ventes = compte 702 — test 20", async () => {
    const to = today();
    const dash = await reports.dashboard(A.ctx, "2000-01-01", to);
    const rep = await reports.buildReport(A.ctx, "sales", "2000-01-01", to);
    const is = await acc.incomeStatement(A.ctx, null, null);
    const rev702 = is.produits.find((p) => p.code === "702")!.amount - 0;
    expect(dash.kpis.revenue).toBe(n(rep.totals!.net_usd));
    expect(rev702).toBe(dash.kpis.revenue); // 702 net des retours = CA net
    expect(dash.margins.grossMargin).toBe(Math.round((dash.kpis.revenue - dash.margins.cogs) * 100) / 100);
    // la trésorerie comptable (classe 5) correspond aux soldes des comptes
    const tb = await acc.trialBalance(A.ctx, null, null);
    const class5 = tb.rows.filter((r) => r.code.startsWith("5")).reduce((s, r) => s + r.balance, 0);
    const accs = await fin.listAccounts(A.ctx);
    // soldes d'ouverture compris : ils ont désormais leur écriture comptable
    expect(Math.round(class5 * 100) / 100).toBe(Math.round(accs.reduce((s, a) => s + a.balanceUsd, 0) * 100) / 100);
  });
});

describe("9. Exports PDF / Excel — tests 18, 19", () => {
  it("génère facture, fiche de traçabilité, rapports PDF et Excel", async () => {
    const inv = await exp.invoicePdf(A.ctx, ids.sale1);
    expect(inv.subarray(0, 4).toString()).toBe("%PDF");
    const sheet = await exp.lotSheetPdf(A.ctx, ids.jamLot, "http://localhost:3000");
    expect(sheet.subarray(0, 4).toString()).toBe("%PDF");
    const rep = await reports.buildReport(A.ctx, "sales", "2000-01-01", today());
    expect((await exp.reportPdf(A.ctx, rep)).subarray(0, 4).toString()).toBe("%PDF");
    const x = await exp.reportXlsx(A.ctx, rep);
    expect(x.subarray(0, 2).toString()).toBe("PK");
    for (const t of reports.REPORT_TYPES) expect((await reports.buildReport(A.ctx, t, "2000-01-01", today())).columns.length).toBeGreaterThan(0);
  });
});

describe("10. Isolation entre entreprises — test 16", () => {
  it("l'entreprise B ne voit aucune donnée de A", async () => {
    expect((await master.listProducts(B.ctx, {})).length).toBe(0);
    expect((await master.listCustomers(B.ctx, {})).length).toBe(0);
    expect((await stock.stockLevels(B.ctx, {})).length).toBe(0);
    await expect(sales.getSale(B.ctx, ids.sale1)).rejects.toThrow(/introuvable/);
    await expect(trace.lotTrace(B.ctx, ids.jamLot)).rejects.toThrow(/introuvable/);
    await expect(sales.createSale(B.ctx, sales.saleSchema.parse({ items: [{ productId: ids.jam, qty: 1, unitPrice: 1 }] }))).rejects.toThrow();
  });
  it("la sécurité au niveau des lignes PostgreSQL (RLS) bloque l'accès direct", async () => {
    const rows = await withTenant(B.tenantId, B.workspaceId, (tx) => tx.execute(sql`select * from products`));
    expect(rows.rows.length).toBe(0);
    const own = await withTenant(A.tenantId, A.workspaceId, (tx) => tx.execute(sql`select * from products`));
    expect(own.rows.length).toBeGreaterThan(0);
    expect(own.rows.every((r) => r.tenant_id === A.tenantId)).toBe(true);
    await expect(withTenant(B.tenantId, B.workspaceId, (tx) => tx.execute(sql`insert into customers (tenant_id, code, name) values (${A.tenantId}, 'HACK', 'hack')`))).rejects.toThrow();
  });
});
