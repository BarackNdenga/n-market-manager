/** Prévision de trésorerie : calcul pur, partagé par l'API et ses tests. Montants en USD. */
export const BUDGET_LINES = {
  sales: { label: "Ventes", sign: 1 }, training: { label: "Formations et accompagnements", sign: 1 }, other_income: { label: "Autres recettes", sign: 1 },
  purchases: { label: "Achats fournisseurs", sign: -1 }, salaries: { label: "Salaires", sign: -1 }, production: { label: "Charges de production", sign: -1 },
  expenses: { label: "Autres charges", sign: -1 }, taxes: { label: "Impôts et taxes", sign: -1 }, investments: { label: "Investissements", sign: -1 },
} as const;
export type BudgetLine = keyof typeof BUDGET_LINES;
export const LINE_KEYS = Object.keys(BUDGET_LINES) as BudgetLine[];
export const HORIZONS = [3, 6, 9, 12];
export type Scenario = { salesPct: number; costsPct: number; collectionPct: number };
export type Amounts = Partial<Record<BudgetLine, number>>;
export type ByMonth = Record<string, number>;

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
export function addMonths(month: string, n: number) {
  const d = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}

export type CashInput = {
  opening: number; minCash: number; /** Part des ventes payée tout de suite. */ cashSharePct: number; /** Délai de paiement du reste. */ delayMonths: number;
  /** Factures déjà émises ou reçues, au mois où elles doivent être payées. */ receivables: ByMonth; payables: ByMonth; taxes: ByMonth;
  months: { month: string; plan: Amounts }[];
};
export type CashRow = { month: string; opening: number; inflow: number; outflow: number; closing: number; lines: Amounts & { receivables?: number; payables?: number } };

export function projectCash(i: CashInput, s: Scenario): { rows: CashRow[]; tension: string[]; lowest: number } {
  const collection = s.collectionPct / 100, share = i.cashSharePct / 100;
  const late: ByMonth = {}; let balance = i.opening;
  const rows = i.months.map(({ month, plan }) => {
    const lines: CashRow["lines"] = {}; let inflow = 0, outflow = 0;
    const add = (key: keyof CashRow["lines"], v: number, sign: number) => { const x = r2(v); if (!x) return; lines[key] = r2((lines[key] ?? 0) + x); if (sign > 0) inflow = r2(inflow + x); else outflow = r2(outflow + x); };
    for (const key of LINE_KEYS) {
      const planned = plan[key] ?? 0, sign = BUDGET_LINES[key].sign;
      if (key === "sales") {
        const sold = planned * (1 + s.salesPct / 100); const credit = sold * (1 - share); const due = addMonths(month, i.delayMonths);
        add("sales", sold * share, 1);
        if (i.delayMonths === 0) add("sales", credit * collection, 1); else late[due] = (late[due] ?? 0) + credit * collection;
      } else add(key, planned * (sign < 0 ? 1 + s.costsPct / 100 : 1), sign);
    }
    add("sales", late[month] ?? 0, 1);
    add("receivables", (i.receivables[month] ?? 0) * collection, 1);
    add("payables", i.payables[month] ?? 0, -1); add("taxes", i.taxes[month] ?? 0, -1);
    const opening = balance; balance = r2(balance + inflow - outflow);
    return { month, opening, inflow, outflow, closing: balance, lines };
  });
  return { rows, tension: rows.filter((r) => r.closing < i.minCash).map((r) => r.month), lowest: Math.min(i.opening, ...rows.map((r) => r.closing)) };
}
