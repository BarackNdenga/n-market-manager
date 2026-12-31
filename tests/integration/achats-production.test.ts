/** Unités de conversion, demandes d'achat, rapprochement de facture, retours fournisseur, étapes de production, équipements. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newTenant, purgeTenant, uid } from "../helpers";
import * as acc from "@/server/modules/accounting";
import * as admin from "@/server/modules/admin";
import * as equip from "@/server/modules/equipment";
import * as fin from "@/server/modules/finance";
import * as master from "@/server/modules/master";
import * as prod from "@/server/modules/production";
import * as buy from "@/server/modules/purchasing";
import * as req from "@/server/modules/purchase-requests";
import * as sales from "@/server/modules/sales";
import * as stock from "@/server/modules/stock";
import { listNotifications } from "@/server/modules/notifications";
import { today } from "@/server/lib/core";

type R = Record<string, any>;  
let t: Awaited<ReturnType<typeof newTenant>>; let clerk: typeof t.ctx;
let nut: string, jar: string, paste: string, sup: string, cash: string, recipe: string;
const level = async (id: string) => (await stock.stockLevels(t.ctx, {})).find((s) => s.id === id)!;
const balanceOf = async (code: string) => Number(((await acc.trialBalance(t.ctx, `${today().slice(0, 4)}-01-01`, today())) as R).rows.find((r: R) => r.code === code)?.balance ?? 0);
const order = async (x: R) => (await buy.createOrder(t.ctx, buy.orderSchema.parse({ supplierId: sup, ...x }))) as R;
const receive = async (o: R, qty: number, x: R = {}) => {
  const d = (await buy.getOrder(t.ctx, o.id)) as R;
  return (await buy.receiveOrder(t.ctx, o.id, buy.receiveSchema.parse({ items: [{ orderItemId: d.items[0].id, qty }], ...x }))) as R;
};
const invoice = async (id: string) => ((await buy.listSupplierInvoices(t.ctx, {})) as R[]).find((i) => i.id === id)!;
const plan = async (qty: number, x: R = {}) => (await prod.createProduction(t.ctx, prod.productionSchema.parse({ recipeId: recipe, plannedQty: qty, ...x }))) as R;
const status = async (id: string) => ((await prod.getProduction(t.ctx, id)) as R).production.status;

beforeAll(async () => {
  t = await newTenant("Achats"); clerk = { ...t.ctx, permissions: t.ctx.permissions.filter((p) => p !== "approvals.manage") };
  const p = async (name: string, kind: string, x: R = {}) => (await master.createProduct(t.ctx, master.productSchema.parse({ name, sku: uid(), kind, ...x }))).id;
  nut = await p("Arachide", "raw_material", { unit: "kg", minStock: 5, maxStock: 200 }); jar = await p("Bocal", "packaging"); paste = await p("Pâte", "finished", { salePrice: 6 });
  sup = (await master.createSupplier(t.ctx, master.supplierSchema.parse({ name: "Coopérative" }))).id;
  cash = (await fin.createAccount(t.ctx, fin.accountSchema.parse({ name: "Caisse", type: "cash", currency: "USD", openingBalance: 5000 }))).id;
  await master.setProductUnits(t.ctx, nut, { units: [{ unit: "sac", factor: 50 }, { unit: "kopo", factor: 0.75 }] });
  await master.setProductUnits(t.ctx, paste, { units: [{ unit: "carton", factor: 12 }] });
  recipe = (await prod.createRecipe(t.ctx, prod.recipeSchema.parse({ name: "Pâte", productId: paste, outputQty: 10, items: [{ productId: nut, qty: 8, unit: "kopo" }, { productId: jar, qty: 10 }] }))).id;
});
afterAll(async () => { await purgeTenant(t.tenantId); });

describe("Unités de conversion par produit", () => {
  it("convertit une commande en sacs vers des kilos, au même montant", async () => {
    const o = await order({ items: [{ productId: nut, qty: 2, unit: "sac", unitPrice: 47 }] });
    expect(Number(o.total)).toBe(94);
    const d = (await buy.getOrder(t.ctx, o.id)) as R; expect(Number(d.items[0].qty)).toBe(100); expect(d.items[0]).toMatchObject({ entered_unit: "sac" }); expect(Number(d.items[0].entered_qty)).toBe(2);
    const r = await receive(o, 100); expect(r.invoiceTotal).toBe(94); expect((await level(nut)).totalQty).toBe(100);
  });
  it("garde le montant exact quand le prix par kilo ne tombe pas juste", async () => {
    await master.setProductUnits(t.ctx, jar, { units: [{ unit: "palette", factor: 700 }] });
    const o = await order({ items: [{ productId: jar, qty: 3, unit: "palette", unitPrice: 100 }] });
    expect((await receive(o, 2100)).invoiceTotal).toBe(300);
  });
  it("convertit la recette et la vente, refuse une unité inconnue", async () => {
    const [r] = (await prod.listRecipes(t.ctx)) as R[]; expect(Number(r.items.find((i: R) => i.productId === nut).qty)).toBe(6);
    await stock.adjustStock(t.ctx, stock.adjustSchema.parse({ type: "opening", productId: paste, qty: 24, unitCost: 3, reason: "Stock initial" }));
    const s = (await sales.createSale(t.ctx, sales.saleSchema.parse({ items: [{ productId: paste, qty: 1, unit: "carton", unitPrice: 65 }], payment: { accountId: cash, amount: 65 } }))) as R;
    expect((await level(paste)).totalQty).toBe(12); expect(Number(((await sales.getSale(t.ctx, s.id)) as R).sale.total)).toBe(65);
    await expect(order({ items: [{ productId: nut, qty: 1, unit: "tonne", unitPrice: 1 }] })).rejects.toThrow(/tonne/);
    await expect(master.setProductUnits(t.ctx, nut, { units: [{ unit: "KG", factor: 2 }] })).rejects.toThrow(/unité de base/);
  });
  it("signale un stock au-dessus du maximum", async () => {
    expect((await level(nut)).over).toBe(false);
    const o = await order({ items: [{ productId: nut, qty: 150, unitPrice: 1 }] }); await receive(o, 150);
    expect((await level(nut)).over).toBe(true);
    expect((await listNotifications(t.ctx)).items.some((n) => n.title.includes("maximum"))).toBe(true);
    expect(() => master.productSchema.parse({ name: "Sel", sku: uid(), kind: "raw_material", minStock: 10, maxStock: 5 })).toThrow(/maximum/);
    await expect(master.updateProduct(t.ctx, nut, { maxStock: 1 })).rejects.toThrow(/maximum/);
  });
});

describe("Demandes d'achat", () => {
  it("suit demande, validation par un responsable, puis bon de commande", async () => {
    const d = (await req.createRequest(clerk, req.requestSchema.parse({ reason: "Réassort", items: [{ productId: nut, qty: 1, unit: "sac" }] }))) as R;
    expect(d).toMatchObject({ status: "pending" }); expect(d.number).toMatch(/^DA/);
    const lines = { supplierId: sup, items: [{ productId: nut, qty: 50, unitPrice: 0.9 }] };
    await expect(req.orderRequest(t.ctx, d.id, req.orderRequestSchema.parse(lines))).rejects.toThrow(/validée/);
    await req.decideRequest(t.ctx, d.id, { decision: "approve" });
    await expect(req.decideRequest(t.ctx, d.id, { decision: "reject", reason: "Trop tard" })).rejects.toThrow();
    const o = (await req.orderRequest(t.ctx, d.id, req.orderRequestSchema.parse(lines))) as R; expect(o.number).toMatch(/^BC/);
    const after = ((await req.listRequests(t.ctx, {})) as R[]).find((x) => x.id === d.id)!; expect(after).toMatchObject({ status: "ordered", order_number: o.number });
    await expect(req.orderRequest(t.ctx, d.id, req.orderRequestSchema.parse(lines))).rejects.toThrow();
  });
  it("un refus exige un motif", async () => {
    const d = (await req.createRequest(t.ctx, req.requestSchema.parse({ reason: "Réassort", items: [{ productId: nut, qty: 5 }] }))) as R;
    await expect(req.decideRequest(t.ctx, d.id, { decision: "reject" })).rejects.toThrow(/motif/);
    await req.decideRequest(t.ctx, d.id, { decision: "reject", reason: "Stock suffisant" });
    expect(((await req.listRequests(t.ctx, { status: "rejected" })) as R[]).length).toBe(1);
  });
});

describe("Facture fournisseur et retours", () => {
  it("bloque le paiement d'une facture qui ne correspond pas à la réception", async () => {
    const o = await order({ items: [{ productId: nut, qty: 10, unitPrice: 10 }] }); const r = await receive(o, 10);
    await admin.updateSettings(t.ctx, { operationalConfig: { threeWayMatchTolerancePct: 2 } });
    expect(await buy.matchInvoice(clerk, r.invoiceId, buy.matchSchema.parse({ supplierRef: "F-1", invoicedTotal: 120 }))).toMatchObject({ status: "disputed" });
    await expect(buy.paySupplierInvoice(t.ctx, r.invoiceId, { accountId: cash, amount: 10 })).rejects.toThrow(/écart/i);
    await expect(buy.matchInvoice(clerk, r.invoiceId, buy.matchSchema.parse({ supplierRef: "F-1", invoicedTotal: 120, accept: true, reason: "Hausse du prix" }))).rejects.toThrow(/responsable/);
    const debt = await balanceOf("401");
    expect(await buy.matchInvoice(t.ctx, r.invoiceId, buy.matchSchema.parse({ supplierRef: "F-1", invoicedTotal: 120, accept: true, reason: "Hausse du prix" }))).toMatchObject({ status: "matched" });
    expect(Math.abs((await balanceOf("401")) - debt)).toBeCloseTo(20, 2);
    await buy.paySupplierInvoice(t.ctx, r.invoiceId, { accountId: cash, amount: 120 });
    expect(await invoice(r.invoiceId)).toMatchObject({ status: "paid", match_status: "matched", supplier_ref: "F-1" });
  });
  it("accepte seul un écart dans la tolérance", async () => {
    const o = await order({ items: [{ productId: nut, qty: 10, unitPrice: 10 }] }); const r = await receive(o, 10);
    expect(await buy.matchInvoice(clerk, r.invoiceId, buy.matchSchema.parse({ supplierRef: "F-2", invoicedTotal: 101 }))).toMatchObject({ status: "matched" });
    expect(Number((await invoice(r.invoiceId)).total)).toBe(101);
  });
  it("un retour fournisseur sort le lot et diminue la dette", async () => {
    const o = await order({ items: [{ productId: nut, qty: 20, unitPrice: 2 }] }); const r = await receive(o, 20);
    const d = (await buy.getOrder(t.ctx, o.id)) as R; const line = d.receiptItems[0]; const before = (await level(nut)).totalQty; const debt = await balanceOf("401"); const stockValue = await balanceOf("321");
    const ret = (await buy.returnToSupplier(t.ctx, r.receiptId, buy.supplierReturnSchema.parse({ reason: "Grains moisis", items: [{ receiptItemId: line.id, qty: 5 }] }))) as R;
    expect(ret).toMatchObject({ total: 10 }); expect(ret.number).toMatch(/^RF/);
    expect((await level(nut)).totalQty).toBe(before - 5); expect(Number((await invoice(r.invoiceId)).total)).toBe(30);
    expect(Math.abs((await balanceOf("401")) - debt)).toBeCloseTo(10, 2); expect((await balanceOf("321")) - stockValue).toBeCloseTo(-10, 2);
    await expect(buy.returnToSupplier(t.ctx, r.receiptId, buy.supplierReturnSchema.parse({ reason: "Grains moisis", items: [{ receiptItemId: line.id, qty: 16 }] }))).rejects.toThrow(/15/);
  });
  it("une facture déjà payée demande où recevoir le remboursement", async () => {
    const o = await order({ items: [{ productId: nut, qty: 10, unitPrice: 2 }] }); const r = await receive(o, 10, { paidNow: { accountId: cash, amount: 20 } });
    const line = ((await buy.getOrder(t.ctx, o.id)) as R).receiptItems[0]; const body = { reason: "Non conforme", items: [{ receiptItemId: line.id, qty: 4 }] };
    await expect(buy.returnToSupplier(t.ctx, r.receiptId, buy.supplierReturnSchema.parse(body))).rejects.toThrow(/remboursement/);
    const cashBefore = Number(((await fin.listAccounts(t.ctx)) as R[]).find((a) => a.id === cash)!.balance);
    await buy.returnToSupplier(t.ctx, r.receiptId, buy.supplierReturnSchema.parse({ ...body, refundAccountId: cash }));
    expect(Number(((await fin.listAccounts(t.ctx)) as R[]).find((a) => a.id === cash)!.balance) - cashBefore).toBe(8);
    expect(await invoice(r.invoiceId)).toMatchObject({ status: "paid", total: "12.00", paid: "12.00" });
  });
});

describe("Étapes de production", () => {
  it("brouillon, planifiée, terminée, en contrôle, validée", async () => {
    const p = await plan(10, { draft: true }); expect(p.status).toBe("draft");
    await expect(prod.startProduction(t.ctx, p.id, { params: {} })).rejects.toThrow(/brouillon/i);
    await prod.updateProduction(t.ctx, p.id, prod.productionPatchSchema.parse({ plannedQty: 20 }));
    await prod.moveProduction(t.ctx, p.id, "plan"); await prod.startProduction(t.ctx, p.id, { params: {} });
    await expect(prod.updateProduction(t.ctx, p.id, prod.productionPatchSchema.parse({ plannedQty: 30 }))).rejects.toThrow();
    await prod.completeProduction(t.ctx, p.id, prod.completeSchema.parse({ obtainedQty: 19, sellableQty: 18, consumptions: [{ productId: nut, qty: 13 }, { productId: jar, qty: 18 }] }));
    await prod.moveProduction(t.ctx, p.id, "control"); expect(await status(p.id)).toBe("quality_control");
    await prod.controlProduction(t.ctx, p.id, prod.controlSchema.parse({ decision: "approve", checks: [{ parameter: "Goût", passed: true }] })); expect(await status(p.id)).toBe("controlled");
    const v = ((await prod.getProduction(t.ctx, p.id)) as R).variance as R[]; const line = v.find((x) => x.productId === nut)!;
    expect(line).toMatchObject({ expected: 12, actual: 13, diff: 1 }); expect(line.diffValue).toBeGreaterThan(0);
  });
  it("met en attente quand il manque des matières, et crée la demande d'achat une seule fois", async () => {
    const p = await plan(100000); const d = (await req.requestFromNeeds(t.ctx, p.id)) as R;
    expect(await status(p.id)).toBe("waiting_materials"); expect(d.items.map((i: R) => i.productId).sort()).toEqual([nut, jar].sort());
    await expect(req.requestFromNeeds(t.ctx, p.id)).rejects.toThrow(/déjà/);
    await expect(prod.startProduction(t.ctx, p.id, { params: {} })).rejects.toThrow(/insuffisant/);
    await prod.cancelProduction(t.ctx, p.id, "Commande annulée"); expect(await status(p.id)).toBe("cancelled");
    const q = await plan(1); await expect(req.requestFromNeeds(t.ctx, q.id)).rejects.toThrow(/manque/);
  });
  it("consomme et produit dans l'entrepôt choisi", async () => {
    const w = (await stock.createWarehouse(t.ctx, { name: "Atelier" })) as R; const p = await plan(10, { locationId: w.id });
    await expect(prod.startProduction(t.ctx, p.id, { params: {} })).rejects.toThrow(/insuffisant/);
    for (const [productId, qty] of [[nut, 6], [jar, 10]] as const) await stock.transferStock(t.ctx, stock.transferSchema.parse({ idempotencyKey: crypto.randomUUID(), productId, qty, fromLocationId: ((await stock.listLocations(t.ctx)) as R[]).find((l) => l.type === "warehouse" && l.name !== "Atelier")!.id, toLocationId: w.id }));
    await prod.startProduction(t.ctx, p.id, { params: {} });
    await prod.completeProduction(t.ctx, p.id, prod.completeSchema.parse({ obtainedQty: 10, sellableQty: 10 }));
    expect(((await stock.movementsList(t.ctx, { productId: paste, type: "production_in" })) as R[])[0]).toMatchObject({ location_name: "Atelier" });
  });
});

describe("Équipements", () => {
  it("une machine en panne ou non nettoyée empêche de démarrer", async () => {
    const m = (await equip.createEquipment(t.ctx, equip.equipmentSchema.parse({ name: "Moulin", cleaningRequired: true, maintenanceEveryDays: 30 }))) as R;
    const make = async () => { const p = await plan(1, { equipmentIds: [m.id] }); await prod.startProduction(t.ctx, p.id, { params: {} }); await prod.completeProduction(t.ctx, p.id, prod.completeSchema.parse({ obtainedQty: 1, sellableQty: 1 })); return p; };
    await make(); await expect(make()).rejects.toThrow(/nettoy/i);
    const log = (type: string, x: R = {}) => equip.logEquipment(t.ctx, m.id, equip.logSchema.parse({ type, ...x }));
    await log("cleaning"); await make(); await log("cleaning");
    await log("breakdown", { description: "Courroie cassée" }); await expect(make()).rejects.toThrow(/Moulin/);
    await log("maintenance", { description: "Courroie remplacée" }); await make();
    const e = ((await equip.listEquipment(t.ctx)) as R[])[0]; expect(e).toMatchObject({ status: "available" });
    const due = new Date(today()); due.setDate(due.getDate() + 30); expect(String(e.next_maintenance)).toBe(due.toISOString().slice(0, 10));
    expect(((await equip.equipmentLogs(t.ctx, m.id)) as R[]).length).toBe(4);
  });
  it("signale un entretien en retard", async () => {
    const y = new Date(today()); y.setDate(y.getDate() - 40); const m = (await equip.createEquipment(t.ctx, equip.equipmentSchema.parse({ name: "Pasteurisateur", maintenanceEveryDays: 30 }))) as R;
    await equip.logEquipment(t.ctx, m.id, equip.logSchema.parse({ type: "maintenance", date: y.toISOString().slice(0, 10), description: "Révision" }));
    expect((await listNotifications(t.ctx)).items.some((n) => n.title.includes("Pasteurisateur"))).toBe(true);
  });
});
