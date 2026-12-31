/** E2E HTTP : taxes, budget, certificats, consignes, commissions, comptabilité avancée, notifications, rapports et assistant. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { client, type Client } from "./client";
import { newTenant, purgeTenant } from "../helpers";
import { today } from "@/server/lib/core";

let A: Awaited<ReturnType<typeof newTenant>>; let admin: Client, compta: Client, vendeur: Client;
let product: string, customer: string, cash: string;
const year = today().slice(0, 4);
const expectStatus = async (r: Response, status: number, what: string) => { const j = await r.json(); expect(r.status, `${what} : ${JSON.stringify(j).slice(0, 300)}`).toBe(status); return j as any; };
const post = async (path: string, body: unknown, who = admin, status = 200) => expectStatus(await who.call("POST", path, body), status, path);
const get = async (path: string, who = admin, status = 200) => expectStatus(await who.call("GET", path), status, path);
beforeAll(async () => {
  A = await newTenant("E2E-Gestion"); 
  admin = await client(A.email); compta = await client(A, "accountant"); vendeur = await client(A, "sales");
  cash = (await post("/finance/accounts", { name: "Caisse", type: "cash", currency: "USD", openingBalance: 5000 })).id;
  product = (await post("/products", { sku: "BTL", name: "Jus", unit: "bouteille", salePrice: 10 })).id; customer = (await post("/customers", { name: "Mama" })).id;
  await post("/stock/adjust", { type: "opening", productId: product, qty: 100, unitCost: 2, reason: "Stock initial", expiryDate: "2099-01-01" });
});
afterAll(async () => { await purgeTenant(A.tenantId); });

describe("Taxes et budget", () => {
  it("seul un gestionnaire fiscal règle les taxes des factures", async () => {
    expect((await vendeur.call("PUT", "/tax/invoice-taxes", { enabled: false, taxes: [] })).status).toBe(403);
    expect((await admin.call("PUT", "/tax/invoice-taxes", { enabled: false, taxes: [] })).status).toBe(200);
  });
  it("le budget et les prévisions sont fermés au vendeur", async () => { await get("/forecast?horizon=3"); await get("/forecast?horizon=3", vendeur, 403); });
});

describe("Comptabilité avancée", () => {
  const entry = { date: today(), label: "Régularisation", lines: [{ account: "605", debit: 10 }, { account: "571", credit: 10 }] };
  it("une écriture attend la validation d'une autre personne", async () => {
    expect((await admin.call("PATCH", "/admin/settings", { operationalConfig: { entryApproval: "required" } })).status).toBe(200);
    expect((await post("/accounting/entries", entry, compta)).pending).toBe(true); const [d] = (await get("/accounting/drafts")) as unknown as { id: string }[];
    await post(`/accounting/drafts/${d.id}/decision`, { approve: true }, compta, 403); await post(`/accounting/drafts/${d.id}/decision`, { approve: true });
  });
  it("un bien se vend, puis la sortie s'annule", async () => {
    const a = await post("/assets", { name: "Mixeur", category: "machine", acquisitionDate: today(), cost: 600, months: 24, accountId: cash }); await post(`/assets/${a.id}/disposal`, { kind: "sale", date: today(), price: 500, accountId: cash, reason: "Remplacé" });
    const of = async () => ((await get("/assets")) as unknown as { id: string; status: string }[]).find((x) => x.id === a.id)!; expect((await of()).status).toBe("disposed");
    await post(`/assets/${a.id}/disposal/cancel`, { reason: "Vente annulée" }); expect((await of()).status).toBe("active");
  });
  it("exporte chaque état, refuse un état inconnu et une période inversée", async () => {
    for (const k of ["journal", "ledger", "balance", "result", "bilan", "treasury", "cashflow"]) for (const f of ["pdf", "xlsx"]) { const r = await compta.call("GET", `/accounting/export/${k}?format=${f}`); expect(r.status, `${k} ${f}`).toBe(200); expect(Buffer.from(await r.arrayBuffer()).subarray(0, 2).toString()).toBe(f === "pdf" ? "%P" : "PK"); }
    await get("/accounting/export/inconnu", compta, 404); await get("/accounting/cash-flow?from=2026-12-31&to=2026-01-01", compta, 400); await get("/accounting/cash-flow", vendeur, 403);
  });
  it("un exercice ne se clôture pas avant décembre", async () => { await get("/accounting/fiscal-years"); await post("/accounting/fiscal-years", { year: Number(year) }, vendeur, 403); expect((await admin.call("POST", "/accounting/fiscal-years", { year: Number(year) })).status).toBeGreaterThanOrEqual(400); });
});

describe("Consignes, commissions et certificats", () => {
  it("encaisse puis annule une consigne", async () => { const bottle = (await post("/products", { sku: "VIDE", name: "Bouteille", kind: "packaging", unit: "pièce", returnableSince: today(), depositAmount: 1 })).id; const d = await post("/packaging/deposits", { customerId: customer, productId: bottle, direction: "received", qty: 3, accountId: cash, idempotencyKey: crypto.randomUUID() }); await post(`/packaging/deposits/${d.id}/cancel`, { reason: "Erreur de saisie" }); });
  it("délivre un certificat en PDF puis le retire", async () => {
    const b = await post("/beneficiaries", { fullName: "Participante Test" }), s = await post("/training-sessions", { title: "Séance 1", sessionDate: today(), beneficiaryIds: [b.id] });
    expect((await admin.call("PUT", `/training-sessions/${s.id}/attendance`, { rows: [{ beneficiaryId: b.id, present: true }] })).status).toBe(200); expect((await admin.call("PATCH", `/training-sessions/${s.id}`, { status: "done" })).status).toBe(200);
    const c = await post(`/beneficiaries/${b.id}/certificates`, { signedBy: "Direction", title: "Transformation du lait" });
    const pdf = await admin.call("GET", `/certificates/${c.id}/certificate.pdf`); expect(pdf.headers.get("content-type")).toBe("application/pdf"); await post(`/certificates/${c.id}/revoke`, { reason: "Erreur de nom" });
  });
});

describe("Notifications, rapports et assistant", () => {
  it("les réglages d'alertes sont réservés à l'administration", async () => { const rules = (await get("/admin/notification-rules")) as unknown as { type: string }[]; expect(rules.length).toBeGreaterThan(10); await get("/admin/notification-rules", vendeur, 403); expect((await get("/notifications")).items).toBeInstanceOf(Array); });
  it("un rapport applique ses filtres et vérifie les droits", async () => { await get(`/reports/sales_product?productId=${product}&currency=USD`); await get("/reports/sales_day?currency=EUR", admin, 400); await get("/reports/treasury", vendeur, 403); await get("/dashboard/analysis?activity=resale"); });
  it("l'assistant répond selon les droits", async () => { expect((await post("/assistant", { question: "Résume ma trésorerie" })).key).toBe("cash"); expect((await post("/assistant", { question: "Résume ma trésorerie" }, vendeur)).key).toBe("denied");  });
});
