/** Budget, écarts et trésorerie prévisionnelle : les prévisions restent séparées des opérations réelles. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newTenant, purgeTenant } from "../helpers";
import { addMonths, projectCash } from "@/lib/forecast";
import * as budget from "@/server/modules/budget";
import * as fin from "@/server/modules/finance";
import * as notif from "@/server/modules/notifications";
import * as reports from "@/server/modules/reports";
import * as training from "@/server/modules/training";
import { today } from "@/server/lib/core";

const month = today().slice(0, 7);
describe("Projection de trésorerie (calcul)", () => {
  const base = { opening: 1000, minCash: 0, cashSharePct: 50, delayMonths: 1, receivables: { "2027-01": 200 }, payables: { "2027-02": 300 }, taxes: {}, months: ["2027-01", "2027-02", "2027-03"].map((m) => ({ month: m, plan: { sales: 400, purchases: 500 } })) };
  it("encaisse la part au comptant tout de suite et le reste après le délai", () => {
    const r = projectCash(base, { salesPct: 0, costsPct: 0, collectionPct: 100 });
    // janvier : 200 (comptant) + 200 (créances) − 500 ; février : 200 + 200 (janvier) − 500 − 300 (dette) ; mars : 200 + 200 − 500
    expect(r.rows.map((x) => [x.inflow, x.outflow, x.closing])).toEqual([[400, 500, 900], [400, 800, 500], [400, 500, 400]]);
    expect(r.tension).toEqual([]);
  });
  it("le scénario prudent réduit les ventes, augmente les charges et n'encaisse qu'une partie des créances", () => {
    const r = projectCash(base, { salesPct: -50, costsPct: 20, collectionPct: 50 });
    expect(r.rows[0]).toMatchObject({ inflow: 200, outflow: 600, closing: 600 }); // 100 + 100 − 600
    expect(r.rows[1].closing).toBe(-150); // 600 + (100 + 50) − 600 − 300
    expect(r.tension).toEqual(["2027-02", "2027-03"]);
  });
  it("compte les mois en passant l'année", () => { expect(addMonths("2026-11", 3)).toBe("2027-02"); expect(addMonths("2027-01", -1)).toBe("2026-12"); });
});

describe("Budget et prévisions de l'entreprise", () => {
  let t: Awaited<ReturnType<typeof newTenant>>; let cash: string;
  beforeAll(async () => {
    t = await newTenant("Budget");
    cash = (await fin.createAccount(t.ctx, fin.accountSchema.parse({ name: "Caisse", type: "cash", currency: "USD", openingBalance: 1000 }))).id;
    const spend = (category: string, amount: number, extra = {}) => fin.createExpense(t.ctx, fin.expenseSchema.parse({ accountId: cash, category, amount, description: `Dépense ${category}`, ...extra }));
    await spend("salaries", 100); await spend("rent", 60); await spend("transport", 15); await spend("electricity", 25, { productionRelated: true });
    const b = await training.createBeneficiary(t.ctx, training.beneficiarySchema.parse({ fullName: "Marie", agreedFee: 80 }));
    await training.payBeneficiary(t.ctx, b.id, { accountId: cash, amount: 80 });
  });
  afterAll(async () => { await purgeTenant(t.tenantId); });
  const line = async (key: string, m = month) => (await budget.comparison(t.ctx, m, m)).rows.find((r) => r.line === key)!;

  it("compare le budget aux montants réels, ligne par ligne", async () => {
    await budget.saveBudget(t.ctx, [{ month, line: "salaries", amount: 90 }, { month, line: "expenses", amount: 100, note: "Loyer négocié" }, { month, line: "training", amount: 50 }]);
    expect(await line("salaries")).toMatchObject({ planned: 90, actual: 100, diff: 10, favorable: false });
    expect(await line("expenses")).toMatchObject({ planned: 100, actual: 75, diff: -25, favorable: true, note: "Loyer négocié" });
    expect((await line("expenses")).causes[0]).toMatchObject({ label: "Location", amount: 60 });
    expect(await line("production")).toMatchObject({ planned: null, actual: 25 });
    expect(await line("training")).toMatchObject({ actual: 80, favorable: true });
  });
  it("modifie une ligne sans toucher aux autres et l'efface sur demande", async () => {
    await budget.saveBudget(t.ctx, [{ month, line: "salaries", amount: 120 }]);
    expect((await line("salaries")).planned).toBe(120); expect((await line("expenses")).planned).toBe(100);
    await budget.saveBudget(t.ctx, [{ month, line: "salaries", amount: null }]);
    expect((await line("salaries")).planned).toBeNull();
    expect(() => budget.budgetSchema.parse({ lines: [{ month, line: "inventé", amount: 1 }] })).toThrow();
  });
  it("prévoit la trésorerie sur 3, 6, 9 ou 12 mois à partir du solde réel", async () => {
    const next = addMonths(month, 1), after = addMonths(month, 2);
    await budget.saveBudget(t.ctx, [{ month: next, line: "investments", amount: 5000 }, { month: after, line: "other_income", amount: 700 }]);
    const f = await budget.forecast(t.ctx, 6);
    expect(f.opening).toBe(880); // 1000 − 200 + 80
    expect(f.scenarios.normal.rows).toHaveLength(6); expect(f.scenarios.normal.rows[0].month).toBe(month);
    expect(f.scenarios.normal.rows.find((r) => r.month === next)!.lines.investments).toBe(5000);
    expect(f.scenarios.normal.tension).toContain(next);
    expect(f.sources[next].investments).toBe("budget"); expect(f.sources[next].sales).toBe("none"); // rien d'inventé sans budget ni historique
    await expect(budget.forecast(t.ctx, 5)).rejects.toThrow(/3, 6, 9 ou 12/);
  });
  it("le mois en cours ne prévoit que ce qui reste à faire", async () => {
    const row = (await budget.forecast(t.ctx, 3)).scenarios.normal.rows[0];
    expect(row.lines.expenses).toBe(25); // budget 100 − 75 déjà payés
    expect(row.lines.training ?? 0).toBe(0); // objectif déjà dépassé
  });
  it("les hypothèses des scénarios sont réglables et tracées", async () => {
    await budget.saveAssumptions(t.ctx, budget.assumptionsSchema.parse({ prudent: { salesPct: -40, costsPct: 25, collectionPct: 60 }, ambitious: { salesPct: 30, costsPct: 0, collectionPct: 100 }, minCash: 300, cashSharePct: 70, delayMonths: 2 }));
    const f = await budget.forecast(t.ctx, 3);
    expect(f.assumptions).toMatchObject({ minCash: 300, cashSharePct: 70, delayMonths: 2, prudent: { salesPct: -40 } });
    expect(f.scenarios.prudent.rows[1].lines.investments).toBe(6250); // +25 %
  });
  it("signale le risque de trésorerie dans les alertes, une fois par jour", async () => {
    const alert = async () => (await notif.listNotifications(t.ctx)).items.filter((n) => n.type === "cash");
    expect(await alert()).toHaveLength(1); expect(await alert()).toHaveLength(1);
    expect((await alert())[0].title).toMatch(/trésorerie/i);
    const cashier = { ...t.ctx, userId: t.ctx.userId, role: "stock_manager", permissions: ["stock.view"] };
    expect((await notif.listNotifications(cashier)).items.filter((n) => n.type === "cash")).toHaveLength(0);
  });
});
