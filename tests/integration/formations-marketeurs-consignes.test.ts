import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newTenant, purgeTenant, uid, PASSWORD } from "../helpers";
import * as acc from "@/server/modules/accounting";
import * as admin from "@/server/modules/admin";
import * as deposits from "@/server/modules/deposits";
import * as fin from "@/server/modules/finance";
import * as marketers from "@/server/modules/marketers";
import * as master from "@/server/modules/master";
import * as sales from "@/server/modules/sales";
import * as training from "@/server/modules/training";
import { certificatePdf } from "@/server/modules/exports";
import { adjustStock, adjustSchema } from "@/server/modules/stock";
import { today } from "@/server/lib/core";

let t: Awaited<ReturnType<typeof newTenant>>; let cash: string;
beforeAll(async () => { t = await newTenant("Divers"); cash = (await fin.createAccount(t.ctx, fin.accountSchema.parse({ name: "Caisse", type: "cash", currency: "USD", openingBalance: 1000 }))).id; });
afterAll(async () => { await purgeTenant(t.tenantId); });
const gl = async (code: string) => (await acc.trialBalance(t.ctx, null, null)).rows.find((r) => r.code === code)?.balance ?? 0;

describe("Certificats et accompagnement", () => {
  let program: string, person: string; const sessions: string[] = [];
  beforeAll(async () => {
    program = (await training.createProgram(t.ctx, training.programSchema.parse({ name: "Transformation du manioc", durationHours: 12 }))).id;
    person = (await training.createBeneficiary(t.ctx, training.beneficiarySchema.parse({ fullName: "Grâce Test", programId: program, diagnostic: "Pas de comptabilité tenue" }))).id;
    for (const title of ["Séance 1", "Séance 2"]) sessions.push((await training.createSession(t.ctx, training.sessionSchema.parse({ title, programId: program, sessionDate: today(), beneficiaryIds: [person] }))).id);
  });
  const issue = (extra = {}) => training.issueCertificate(t.ctx, person, training.certificateSchema.parse({ signedBy: "Direction", ...extra }));
  it("refuse un certificat sans présence réelle à une séance terminée", async () => { await expect(issue()).rejects.toThrow(/aucune séance/i); });
  it("reprend les présences et notes réelles, avec un numéro unique et un PDF", async () => {
    await training.setAttendance(t.ctx, sessions[0], [{ beneficiaryId: person, present: true, score: 80 }]); await training.setAttendance(t.ctx, sessions[1], [{ beneficiaryId: person, present: false }]);
    for (const s of sessions) await training.setSessionStatus(t.ctx, s, "done");
    const c = await issue({ mention: "Assiduité" });
    expect(c).toMatchObject({ holderName: "Grâce Test", title: "Transformation du manioc", sessionsAttended: 1, sessionsTotal: 2, averageScore: "80.00", durationHours: 12 });
    expect(c.number).toMatch(/^CERT-/);
    expect((await certificatePdf(t.ctx, c.id, "https://exemple.test")).subarray(0, 4).toString()).toBe("%PDF");
    await expect(issue()).rejects.toThrow(/déjà un certificat/i);
  });
  it("annule un certificat avec motif, sans l'effacer, puis permet d'en refaire un", async () => {
    const [c] = (await training.beneficiaryDetail(t.ctx, person)).certificates;
    await training.revokeCertificate(t.ctx, c.id, "Nom mal écrit");
    expect((await training.beneficiaryDetail(t.ctx, person)).certificates[0]).toMatchObject({ number: c.number, revokeReason: "Nom mal écrit" });
    await expect(training.revokeCertificate(t.ctx, c.id, "Encore une fois")).rejects.toThrow(/déjà annulé/i);
    expect((await issue()).number).not.toBe(c.number);
  });
  it("suit les actions à réaliser et la progression", async () => {
    const a = await training.addNote(t.ctx, person, training.noteSchema.parse({ type: "action", content: "Ouvrir un cahier de caisse", dueDate: today() }));
    await training.addNote(t.ctx, person, training.noteSchema.parse({ type: "action", content: "Fixer le prix de vente" }));
    await training.setActionDone(t.ctx, person, a.id, true);
    const d = await training.beneficiaryDetail(t.ctx, person);
    expect(d.progress).toEqual({ done: 1, total: 2, pct: 50 }); expect(d.beneficiary.diagnostic).toBe("Pas de comptabilité tenue");
  });
});

describe("Marketeurs : objectifs, commissions par produit, relevé", () => {
  let m: string, juice: string, honey: string, customer: string;
  beforeAll(async () => {
    const user = await admin.createUser(t.ctx, admin.userCreateSchema.parse({ name: "Vendeur", email: `v-${uid()}@test.local`, role: "marketer", password: PASSWORD }));
    m = (await marketers.createMarketer(t.ctx, marketers.marketerSchema.parse({ userId: user.id, commissionType: "percentage", commissionValue: 10, monthlyTarget: 200 }))).id;
    customer = (await master.createCustomer(t.ctx, master.customerSchema.parse({ name: "Client M" }))).id;
    const product = async (name: string) => { const p = await master.createProduct(t.ctx, master.productSchema.parse({ sku: name, name, unit: "pot", salePrice: 10 })); await adjustStock(t.ctx, adjustSchema.parse({ type: "opening", productId: p.id, qty: 50, unitCost: 4, reason: "Stock initial", expiryDate: "2099-01-01" })); return p.id; };
    juice = await product("Jus M"); honey = await product("Miel M");
    await marketers.deliver(t.ctx, { marketerId: m, items: [{ productId: juice, qty: 20 }, { productId: honey, qty: 20 }] });
  });
  const row = async () => (await marketers.listMarketers(t.ctx)).find((x) => x.id === m) as Record<string, unknown>;
  it("applique le taux du produit, sinon celui du marketeur, et le fige sur la vente", async () => {
    await marketers.setProductRates(t.ctx, m, marketers.productRatesSchema.parse({ rates: [{ productId: honey, commissionType: "fixed_unit", commissionValue: 2 }] }));
    const s = await sales.createSale(t.ctx, sales.saleSchema.parse({ marketerId: m, customerId: customer, items: [{ productId: juice, qty: 5, unitPrice: 10 }, { productId: honey, qty: 3, unitPrice: 10 }], payment: { accountId: cash, amount: 80 } }));
    expect((await row()).commission_due).toBe(11); // 50 × 10 % + 3 × 2
    await marketers.setProductRates(t.ctx, m, { rates: [] }); expect((await row()).commission_due).toBe(11);
    await sales.createReturn(t.ctx, s.id!, sales.returnSchema.parse({ reason: "Pot abîmé", refundAccountId: cash, items: [{ saleItemId: ((await sales.getSale(t.ctx, s.id!)).items as { id: string; product_name: string }[]).find((x) => x.product_name === "Miel M")!.id, qty: 1 }] }));
    expect((await row()).commission_due).toBe(9);
  });
  it("mesure l'objectif du mois sur les ventes nettes", async () => { expect(await row()).toMatchObject({ monthly_target: 200, month_revenue: 70, target_pct: 35 }); });
  it("le relevé explique le stock confié, produit par produit", async () => {
    const st = await marketers.statement(t.ctx, m);
    expect(st.products.find((p) => p.productId === honey)).toMatchObject({ delivered: 20, sold: 3, returnedByCustomers: 1, other: 0, remaining: 18 });
    expect(st.products.find((p) => p.productId === juice)).toMatchObject({ delivered: 20, sold: 5, remaining: 15 });
  });
});

describe("Consignes d'emballages", () => {
  let bottle: string, customer: string;
  const op = (direction: "received" | "refunded", qty: number, extra = {}) => deposits.recordDeposit(t.ctx, deposits.depositSchema.parse({ customerId: customer, productId: bottle, direction, qty, accountId: cash, ...extra }));
  beforeAll(async () => {
    bottle = (await master.createProduct(t.ctx, master.productSchema.parse({ sku: "BOUT", name: "Bouteille", kind: "packaging", unit: "pièce", returnableSince: today() }))).id;
    customer = (await master.createCustomer(t.ctx, master.customerSchema.parse({ name: "Client C" }))).id;
  });
  it("reste inactif tant qu'aucun montant n'est fixé", async () => { await expect(op("received", 10)).rejects.toThrow(/aucune consigne/i); });
  it("encaisse une consigne comme une dette, jamais comme une vente", async () => {
    await master.updateProduct(t.ctx, bottle, { depositAmount: 0.5 });
    const sold = await gl("702"), before = await gl("571");
    expect(await op("received", 10)).toMatchObject({ amountUsd: "5.00" });
    expect(await gl("4194")).toBe(-5); expect(await gl("702")).toBe(sold); expect(await gl("571") - before).toBeCloseTo(5, 2);
  });
  it("rembourse au montant reçu, même si le tarif a changé, et pas plus que détenu", async () => {
    await master.updateProduct(t.ctx, bottle, { depositAmount: 2 });
    expect(await op("refunded", 4)).toMatchObject({ amountUsd: "2.00" });
    await expect(op("refunded", 7)).rejects.toThrow(/6/);
    expect((await deposits.listDeposits(t.ctx)).balances).toEqual([expect.objectContaining({ customerName: "Client C", qty: 6, amountUsd: 3 })]);
  });
  it("annule une consigne par contre-passation, sauf si elle a déjà été remboursée", async () => {
    const { operations } = await deposits.listDeposits(t.ctx); const received = operations.find((o) => o.direction === "received")!, refund = operations.find((o) => o.direction === "refunded")!;
    await expect(deposits.cancelDeposit(t.ctx, received.id, "Erreur de saisie")).rejects.toThrow(/remboursé/i);
    await deposits.cancelDeposit(t.ctx, refund.id, "Erreur de saisie"); await deposits.cancelDeposit(t.ctx, received.id, "Erreur de saisie");
    expect(await gl("4194")).toBe(0);
  });
});
