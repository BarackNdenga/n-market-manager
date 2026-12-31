import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newTenant, purgeTenant } from "../helpers";
import * as acc from "@/server/modules/accounting";
import * as assets from "@/server/modules/assets";
import * as closures from "@/server/modules/closures";
import * as drafts from "@/server/modules/entry-drafts";
import * as fin from "@/server/modules/finance";
import * as statements from "@/server/modules/statements";
import * as admin from "@/server/modules/admin";
import { today, type Ctx } from "@/server/lib/core";

const lastYear = Number(today().slice(0, 4)) - 1;
let t: Awaited<ReturnType<typeof newTenant>>; let cash: string;
beforeAll(async () => { t = await newTenant("ComptaAv"); cash = (await fin.createAccount(t.ctx, fin.accountSchema.parse({ name: "Caisse", type: "cash", currency: "USD", openingBalance: 5000 }))).id; });
afterAll(async () => { await purgeTenant(t.tenantId); });
const gl = async (code: string, ctx = t.ctx) => (await acc.trialBalance(ctx, null, null)).rows.find((r) => r.code === code)?.balance ?? 0;
const balanced = async (ctx = t.ctx) => { expect(await acc.balanceSheet(ctx, null)).toMatchObject({ balanced: true }); expect((await acc.trialBalance(ctx, null, null)).balanced).toBe(true); };

describe("Immobilisations : tableau et sortie", () => {
  const create = (extra = {}) => assets.createAsset(t.ctx, assets.assetSchema.parse({ name: "Presse", acquisitionDate: `${lastYear}-01-01`, cost: 1200, months: 24, accountId: cash, category: "machine", ...extra }));
  it("présente un tableau d'amortissement dont la somme est exacte", () => {
    const s = assets.schedule({ costUsd: 1000, residualUsd: 0, months: 36, serviceDate: "2025-07-15" });
    expect(s.map((r) => r.year)).toEqual([2025, 2026, 2027, 2028]);
    expect(s.reduce((a, r) => a + r.amount, 0)).toBeCloseTo(1000, 2); expect(s.at(-1)).toMatchObject({ cumulative: 1000, net: 0 });
  });
  it("vend un bien : complète l'amortissement, sort le bien, constate le prix et la valeur nette", async () => {
    const a = await create(); const before = await gl("571");
    await assets.disposeAsset(t.ctx, a.id, assets.disposalSchema.parse({ date: `${lastYear}-12-30`, kind: "sale", price: 700, accountId: cash, reason: "Remplacement" }));
    expect(await gl("81")).toBe(600); expect(await gl("82")).toBe(-700); expect(await gl("244")).toBe(0); expect(await gl("2844")).toBe(0); expect(await gl("571") - before).toBe(700);
    expect((await acc.incomeStatement(t.ctx, `${lastYear}-01-01`, `${lastYear}-12-31`))).toMatchObject({ totalCharges: 1200, totalProduits: 700, result: -500 });
    await balanced();
    await expect(assets.disposeAsset(t.ctx, a.id, assets.disposalSchema.parse({ date: today(), kind: "scrap", reason: "Encore" }))).rejects.toThrow(/déjà sorti/i);
  });
  it("annule une sortie saisie par erreur", async () => {
    const [a] = await assets.listAssets(t.ctx);
    await assets.cancelDisposal(t.ctx, a.id, "Mauvais bien");
    expect(await gl("81")).toBe(0); expect(await gl("82")).toBe(0); expect(await gl("244")).toBe(1200); expect((await assets.listAssets(t.ctx))[0]).toMatchObject({ status: "active", netValue: 600 });
    await balanced();
  });
  it("met au rebut sans prix, et refuse une date antérieure aux amortissements déjà passés", async () => {
    const [a] = await assets.listAssets(t.ctx);
    await expect(assets.disposeAsset(t.ctx, a.id, assets.disposalSchema.parse({ date: `${lastYear}-06-30`, kind: "scrap", reason: "Cassée" }))).rejects.toThrow(/amortissement/i);
    await assets.disposeAsset(t.ctx, a.id, assets.disposalSchema.parse({ date: `${lastYear}-12-31`, kind: "scrap", reason: "Cassée" }));
    expect(await gl("81")).toBe(600); expect(await gl("82")).toBe(0); await balanced();
  });
});

describe("Flux de trésorerie", () => {
  it("classe chaque mouvement et retombe sur la variation réelle des caisses", async () => {
    await fin.createExpense(t.ctx, fin.expenseSchema.parse({ accountId: cash, category: "transport", description: "Livraison", amount: 40, date: `${lastYear}-05-10` }));
    const f = await statements.cashFlow(t.ctx, `${lastYear}-01-01`, today());
    expect(f.sections.find((s) => s.key === "investing")!.total).toBe(-1200); expect(f.sections.find((s) => s.key === "operating")!.total).toBe(-40);
    expect(f.sections.find((s) => s.key === "opening")!.total).toBe(5000);
    expect(f.change).toBe(3760); expect(f.closing).toBe(await gl("571")); expect(f.balanced).toBe(true);
  });
});

describe("Clôture d'un exercice", () => {
  it("exige décembre clôturé, puis porte le résultat au bilan sans vider le compte de résultat", async () => {
    await expect(closures.closeFiscalYear(t.ctx, { year: lastYear })).rejects.toThrow(/décembre/i);
    await closures.closePeriod(t.ctx, { period: `${lastYear}-12` });
    const before = await acc.incomeStatement(t.ctx, `${lastYear}-01-01`, `${lastYear}-12-31`); expect(before.result).toBe(-1140);
    expect(await closures.closeFiscalYear(t.ctx, { year: lastYear })).toMatchObject({ year: lastYear, resultUsd: "-1140.00" });
    expect(await gl("139")).toBe(1140);
    expect((await acc.incomeStatement(t.ctx, `${lastYear}-01-01`, `${lastYear}-12-31`)).result).toBe(-1140);
    expect(await acc.balanceSheet(t.ctx, `${lastYear}-12-31`)).toMatchObject({ result: 0, balanced: true });
    await expect(closures.closeFiscalYear(t.ctx, { year: lastYear })).rejects.toThrow(/déjà clôturé/i);
    await expect(closures.closeFiscalYear(t.ctx, { year: lastYear + 1 })).rejects.toThrow(/terminé|décembre/i);
  });
  it("interdit de rouvrir décembre tant que l'exercice est clôturé", async () => {
    const { closures: list } = await closures.listPeriodClosures(t.ctx);
    await expect(closures.reopenPeriod(t.ctx, list[0].id, "Oubli")).rejects.toThrow(/exercice/i);
  });
  it("reporte le résultat à nouveau, puis rouvre l'exercice proprement", async () => {
    const [y] = await closures.listFiscalYears(t.ctx); const opening = await gl("110");
    await closures.carryForward(t.ctx, y.id, { date: today() });
    expect(await gl("139")).toBe(0); expect(await gl("110") - opening).toBe(1140);
    await expect(closures.carryForward(t.ctx, y.id, { date: today() })).rejects.toThrow(/déjà/i);
    await closures.reopenFiscalYear(t.ctx, y.id, "Facture oubliée");
    expect(await gl("139")).toBe(0); expect(await gl("110")).toBe(opening); await balanced();
    expect(await closures.closeFiscalYear(t.ctx, { year: lastYear })).toMatchObject({ resultUsd: "-1140.00" });
  });
});

describe("Validation des écritures manuelles", () => {
  const entry = () => acc.manualEntrySchema.parse({ date: today(), label: "Régularisation", receiptRef: "P-12", lines: [{ account: "605", debit: 10 }, { account: "571", credit: 10 }] });
  const other = (): Ctx => ({ ...t.ctx, userId: t.ctx.userId.replace(/.$/, (c) => (c === "0" ? "1" : "0")), userName: "Autre personne" });
  it("enregistre directement quand la validation n'est pas demandée", async () => { expect(await drafts.submitEntry(t.ctx, entry())).toMatchObject({ number: expect.stringMatching(/^ECR/) }); });
  it("met en attente, refuse l'auto-validation, puis comptabilise une seule fois", async () => {
    await admin.updateSettings(t.ctx, admin.settingsSchema.parse({ operationalConfig: { entryApproval: "required" } }));
    const before = await gl("605"); const d = await drafts.submitEntry(t.ctx, entry()); expect(d).toMatchObject({ pending: true }); expect(await gl("605")).toBe(before);
    const [row] = await drafts.listDrafts(t.ctx);
    await expect(drafts.decideDraft(t.ctx, row.id, { approve: true })).rejects.toThrow(/autre personne/i);
    await drafts.decideDraft(other(), row.id, { approve: true }); expect(await gl("605")).toBe(before + 10);
    await expect(drafts.decideDraft(other(), row.id, { approve: true })).rejects.toThrow(/déjà/i);
  });
  it("refuse tout de suite une écriture déséquilibrée, et garde le motif d'un rejet", async () => {
    await expect(drafts.submitEntry(t.ctx, { ...entry(), lines: [{ account: "605", debit: 10, credit: 0 }, { account: "571", debit: 0, credit: 9 }] })).rejects.toThrow(/déséquilibrée/i);
    await drafts.submitEntry(t.ctx, entry()); const row = (await drafts.listDrafts(t.ctx)).find((d) => d.status === "pending")!;
    await drafts.decideDraft(other(), row.id, { approve: false, reason: "Pièce manquante" });
    expect((await drafts.listDrafts(t.ctx)).find((d) => d.id === row.id)).toMatchObject({ status: "rejected", decisionReason: "Pièce manquante" });
  });
});

describe("Exports comptables", () => {
  it("produit les sept états en PDF et en Excel", async () => {
    for (const kind of statements.STATEMENTS) {
      const pdf = await statements.exportStatement(t.ctx, kind, "pdf", { from: `${lastYear}-01-01`, to: today() }), xlsx = await statements.exportStatement(t.ctx, kind, "xlsx", { from: `${lastYear}-01-01`, to: today() });
      expect(pdf.subarray(0, 4).toString(), kind).toBe("%PDF"); expect(xlsx.subarray(0, 2).toString(), kind).toBe("PK");
    }
    const j = await statements.statement(t.ctx, "ledger", { from: `${lastYear}-01-01`, to: today() });
    expect(new Set(j.rows.map((r) => r.code)).has("571")).toBe(true);
  });
});
