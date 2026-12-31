/** Parcours API : demande d'achat → commande → réception → rapprochement → retour, avec les droits de chacun. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newTenant, purgeTenant, uid } from "../helpers";
import { client, type Client } from "./client";

let t: Awaited<ReturnType<typeof newTenant>>, admin: Client, stock: Client, cashier: Client;
beforeAll(async () => { t = await newTenant("E2E-Achats"); admin = await client(t.email); stock = await client(t, "stock_manager"); cashier = await client(t, "cashier"); });
afterAll(async () => { await purgeTenant(t.tenantId); });

describe("Achats et équipements par l'API", () => {
  let product: string, supplier: string, request: string, order: string;
  it("achète dans une unité et stocke dans une autre", async () => {
    product = (await stock.ok("POST", "/products", { name: "Arachides", sku: uid(), kind: "raw_material", unit: "kg", maxStock: 100 })).id;
    await stock.ok("PUT", `/products/${product}/units`, { units: [{ unit: "sac", factor: 50 }] });
    expect((await cashier.call("PUT", `/products/${product}/units`, { units: [] })).status).toBe(403);
    supplier = (await admin.ok("POST", "/suppliers", { name: "Coopérative" })).id;
    request = (await stock.ok("POST", "/purchase-requests", { reason: "Stock bas", items: [{ productId: product, qty: 2, unit: "sac" }] })).id;
  });
  it("la personne qui demande ne peut pas valider sans en avoir le droit", async () => {
    expect((await stock.call("POST", `/purchase-requests/${request}/decide`, { decision: "approve" })).status).toBe(403);
    expect((await stock.call("POST", `/purchase-requests/${request}/order`, { supplierId: supplier, items: [{ productId: product, qty: 2, unit: "sac", unitPrice: 40 }] })).status).toBe(409);
    await admin.ok("POST", `/purchase-requests/${request}/decide`, { decision: "approve" });
    order = (await stock.ok("POST", `/purchase-requests/${request}/order`, { supplierId: supplier, items: [{ productId: product, qty: 2, unit: "sac", unitPrice: 40 }] })).id;
  });
  it("réceptionne, rapproche la facture et renvoie une partie", async () => {
    const d = await stock.ok("GET", `/purchase-orders/${order}`);
    await stock.ok("POST", `/purchase-orders/${order}/receive`, { items: [{ orderItemId: d.items[0].id, qty: 100 }], idempotencyKey: uid() });
    const [level] = await stock.ok("GET", "/stock/levels"); expect(level.totalQty).toBe(100);
    const [invoice] = await stock.ok("GET", "/supplier-invoices"); expect(Number(invoice.total)).toBe(80);
    expect((await stock.ok("POST", `/supplier-invoices/${invoice.id}/match`, { supplierRef: "F-1", invoicedTotal: 90 })).status).toBe("disputed");
    expect((await stock.call("POST", `/supplier-invoices/${invoice.id}/match`, { supplierRef: "F-1", invoicedTotal: 90, accept: true, reason: "Transport ajouté" })).status).toBe(403);
    await admin.ok("PATCH", "/admin/settings", { operationalConfig: { threeWayMatchTolerancePct: 15 } });
    expect((await stock.ok("POST", `/supplier-invoices/${invoice.id}/match`, { supplierRef: "F-1", invoicedTotal: 90 })).status).toBe("matched");
    const [item] = (await stock.ok("GET", `/purchase-orders/${order}`)).receiptItems;
    await stock.ok("POST", `/purchase-receipts/${item.receipt_id}/return`, { reason: "Sac humide", items: [{ receiptItemId: item.id, qty: 50 }], idempotencyKey: uid() });
    expect((await stock.ok("GET", "/stock/levels"))[0].totalQty).toBe(50);
  });
  it("les équipements sont réservés à la production", async () => {
    const e = await admin.ok("POST", "/equipment", { name: "Moulin" });
    await admin.ok("POST", `/equipment/${e.id}/logs`, { type: "breakdown", description: "Courroie cassée" });
    expect((await admin.ok("GET", "/equipment"))[0].status).not.toBe("available");
    expect((await cashier.call("GET", "/equipment")).status).toBe(403);
  });
});
