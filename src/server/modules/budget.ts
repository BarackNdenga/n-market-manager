/**
 * Budget mensuel, écarts et trésorerie prévisionnelle. Une prévision vient d'abord du budget saisi, sinon de la moyenne
 * réelle des trois derniers mois complets ; sans l'un ni l'autre elle vaut zéro et l'écran le dit. Rien n'est enregistré
 * dans la comptabilité ni dans la trésorerie.
 */
import { z } from "zod";
import { and, eq, sql } from "drizzle-orm";
import { withTenant, type Tx } from "@/server/db/tx";
import { budgetLines, tenants } from "@/db/schema";
import { audit, badRequest, num, round2, today, type Ctx } from "@/server/lib/core";
import { addMonths, BUDGET_LINES, HORIZONS, LINE_KEYS, projectCash, type Amounts, type BudgetLine, type ByMonth } from "@/lib/forecast";
import { EXPENSE_CATEGORIES } from "@/lib/format";
import { getConfig } from "./config";

const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Mois au format AAAA-MM");
export const budgetSchema = z.object({ lines: z.array(z.object({ month, line: z.enum(LINE_KEYS as [BudgetLine, ...BudgetLine[]]), amount: z.number().min(0).nullable(), note: z.string().trim().max(500).nullish() })).min(1).max(200) });
const scenario = z.object({ salesPct: z.number().min(-100).max(500), costsPct: z.number().min(-100).max(500), collectionPct: z.number().min(0).max(100) });
export const assumptionsSchema = z.object({ prudent: scenario, ambitious: scenario, minCash: z.number().min(0), cashSharePct: z.number().min(0).max(100).nullable(), delayMonths: z.number().int().min(0).max(12) });
export type Assumptions = z.infer<typeof assumptionsSchema>;
/** Point de départ affiché comme une proposition à ajuster ; le scénario normal reprend toujours le budget tel quel. */
export const DEFAULT_ASSUMPTIONS: Assumptions = { prudent: { salesPct: -20, costsPct: 10, collectionPct: 80 }, ambitious: { salesPct: 20, costsPct: 0, collectionPct: 100 }, minCash: 0, cashSharePct: null, delayMonths: 1 };

export async function saveBudget(ctx: Ctx, lines: z.infer<typeof budgetSchema>["lines"]) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    for (const l of lines) {
      if (l.amount === null) { await tx.delete(budgetLines).where(and(eq(budgetLines.tenantId, ctx.tenantId), eq(budgetLines.month, l.month), eq(budgetLines.line, l.line))); continue; }
      const set = { amountUsd: String(round2(l.amount)), ...(l.note !== undefined ? { note: l.note || null } : {}), updatedBy: ctx.userId, updatedAt: new Date() };
      await tx.insert(budgetLines).values({ tenantId: ctx.tenantId, workspaceId: ctx.workspaceId, month: l.month, line: l.line, ...set })
        .onConflictDoUpdate({ target: [budgetLines.tenantId, budgetLines.workspaceId, budgetLines.month, budgetLines.line], set });
    }
    await audit(tx, ctx, "update", "budget", null, { lines });
    return { count: lines.length };
  });
}

type Detail = { month: string; line: BudgetLine; label: string; amount: number };
/** Réalisé par mois et par ligne de budget, avec le détail qui explique les écarts. */
async function actuals(tx: Tx, tenantId: string, fromMonth: string, toMonth: string): Promise<Detail[]> {
  const from = `${fromMonth}-01`, to = `${addMonths(toMonth, 1)}-01`;
  const m = (col: string) => sql.raw(`to_char(${col}, 'YYYY-MM')`), between = (col: string) => sql`${sql.raw(col)} >= ${from}::date and ${sql.raw(col)} < ${to}::date`;
  const r = await tx.execute(sql`
    select ${m("s.sale_date")} as month, 'sales' as line, coalesce(c.name, 'Clients comptoir') as label, sum(s.net_revenue / s.fx_rate) as amount from sales s left join customers c on c.id = s.customer_id
      where s.tenant_id = ${tenantId} and s.status = 'validated' and ${between("s.sale_date")} group by 1, 3
    union all select ${m("p.payment_date")}, 'training', coalesce(b.full_name, 'Bénéficiaires'), sum(p.amount / p.fx_rate) from payments p left join beneficiaries b on b.id = p.beneficiary_id
      where p.tenant_id = ${tenantId} and p.party_type = 'beneficiary' and p.status = 'validated' and ${between("p.payment_date")} group by 1, 3
    union all select ${m("f.tx_date")}, 'other_income', coalesce(f.description, 'Autres recettes'), sum(f.amount / f.fx_rate) from fin_transactions f
      where f.tenant_id = ${tenantId} and f.kind = 'income' and ${between("f.tx_date")} group by 1, 3
    union all select ${m("i.invoice_date")}, 'purchases', s.name, sum(i.total / i.fx_rate) from supplier_invoices i join suppliers s on s.id = i.supplier_id
      where i.tenant_id = ${tenantId} and ${between("i.invoice_date")} group by 1, 3
    union all select ${m("e.expense_date")}, case when e.production_related then 'production' when e.category = 'salaries' then 'salaries' else 'expenses' end, e.category, sum(e.amount / e.fx_rate) from expenses e
      where e.tenant_id = ${tenantId} and e.status = 'validated' and ${between("e.expense_date")} group by 1, 2, 3
    union all select ${m("f.tx_date")}, case f.source_type when 'tax_payment' then 'taxes' else 'expenses' end, case f.source_type when 'tax_payment' then 'Paiements d''impôts' else 'Commissions des marketeurs' end, sum(-f.amount / f.fx_rate) from fin_transactions f
      where f.tenant_id = ${tenantId} and f.source_type in ('tax_payment', 'marketer_settlement') and ${between("f.tx_date")} group by 1, 2, 3
    union all select ${m("a.acquisition_date")}, 'investments', a.name, sum(a.cost_usd) from fixed_assets a
      where a.tenant_id = ${tenantId} and a.status <> 'cancelled' and a.account_id is not null and ${between("a.acquisition_date")} group by 1, 3`);
  return (r.rows as { month: string; line: BudgetLine; label: string; amount: string }[]).map((x) => ({ month: x.month, line: x.line, label: EXPENSE_CATEGORIES[x.label] ?? x.label, amount: round2(num(x.amount)) })).filter((x) => x.amount);
}
const planned = async (tx: Tx, tenantId: string, from: string, to: string) => tx.select().from(budgetLines).where(and(eq(budgetLines.tenantId, tenantId), sql`${budgetLines.month} between ${from} and ${to}`));
const total = (rows: Detail[]) => round2(rows.reduce((s, x) => s + x.amount, 0));

export async function comparison(ctx: Ctx, from: string, to: string) {
  if (!month.safeParse(from).success || !month.safeParse(to).success || from > to) throw badRequest("Choisissez une période valable (AAAA-MM).");
  const months: string[] = []; for (let m = from; m <= to; m = addMonths(m, 1)) { if (months.length >= 36) throw badRequest("La comparaison porte sur 36 mois au plus."); months.push(m); }
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const plan = await planned(tx, ctx.tenantId, from, to), done = await actuals(tx, ctx.tenantId, from, to);
    const rows = months.flatMap((m) => LINE_KEYS.map((line) => {
      const b = plan.find((x) => x.month === m && x.line === line), detail = done.filter((x) => x.month === m && x.line === line).sort((a, z) => Math.abs(z.amount) - Math.abs(a.amount));
      const actual = total(detail), p = b ? num(b.amountUsd) : null, diff = p === null ? null : round2(actual - p);
      return { month: m, line, label: BUDGET_LINES[line].label, sign: BUDGET_LINES[line].sign, planned: p, actual, diff, pct: p ? round2((actual / p) * 100) : null, favorable: diff === null || diff === 0 ? null : diff * BUDGET_LINES[line].sign > 0, note: b?.note ?? null,
        causes: detail.slice(0, 3).map((d) => ({ label: d.label, amount: d.amount })) };
    }));
    const net = (k: "planned" | "actual") => round2(rows.reduce((s, r) => s + (r[k] ?? 0) * r.sign, 0));
    return { rows, totals: { planned: net("planned"), actual: net("actual") } };
  });
}

const sumByMonth = (rows: Record<string, unknown>[]): ByMonth => Object.fromEntries(rows.map((x) => [String(x.month), round2(num(x.v as string))]));
async function assumptions(tx: Tx, tenantId: string): Promise<Assumptions> {
  return { ...DEFAULT_ASSUMPTIONS, ...((await getConfig(tx, tenantId)).forecast ?? {}) };
}

export async function forecast(ctx: Ctx, horizon: number) {
  return withTenant(ctx.tenantId, ctx.workspaceId, (tx) => buildForecast(tx, ctx, horizon));
}
export async function buildForecast(tx: Tx, ctx: Ctx, horizon: number) {
  if (!HORIZONS.includes(horizon)) throw badRequest("La prévision porte sur 3, 6, 9 ou 12 mois.");
  const id = ctx.tenantId, current = today().slice(0, 7), last = addMonths(current, horizon - 1), a = await assumptions(tx, id);
  const q = async (s: ReturnType<typeof sql>) => (await tx.execute(s)).rows as Record<string, unknown>[];
  const [cash] = await q(sql`select coalesce(sum(x.balance / case when x.currency = 'USD' then 1 else (select fx_rate from tenants where id = ${id}) end), 0) as v from (
    select a.currency, a.opening_balance + coalesce((select sum(f.amount) from fin_transactions f where f.account_id = a.id), 0) as balance from accounts a where a.tenant_id = ${id}) x`);
  const plan = await planned(tx, id, current, last), history = await actuals(tx, id, addMonths(current, -3), current);
  // Moyenne des mois complets depuis le premier mois d'activité : un mois avant le démarrage ne compte pas pour zéro.
  const past = [-3, -2, -1].map((n) => addMonths(current, n)); const first = past.findIndex((m) => history.some((h) => h.month === m)); const base = first < 0 ? [] : past.slice(first);
  const sources: Record<string, Record<string, "budget" | "trend" | "none">> = {};
  const obligations = sumByMonth(await q(sql`select greatest(to_char(o.due_date, 'YYYY-MM'), ${current}) as month, sum((o.declared_amount - coalesce((select sum(p.amount) from tax_payments p where p.obligation_id = o.id), 0)) / case when o.currency = 'USD' then 1 else (select fx_rate from tenants where id = ${id}) end) as v
    from tax_obligations o where o.tenant_id = ${id} and o.declared_amount is not null and o.status <> 'paid' and o.due_date is not null group by 1`));
  const months = Array.from({ length: horizon }, (_, n) => {
    const m = addMonths(current, n), amounts: Amounts = {}; sources[m] = {};
    for (const line of LINE_KEYS) {
      const b = plan.find((x) => x.month === m && x.line === line);
      const trend = base.length ? round2(total(history.filter((h) => h.line === line && base.includes(h.month))) / base.length) : 0;
      sources[m][line] = b ? "budget" : trend > 0 && line !== "investments" && line !== "taxes" ? "trend" : "none";
      const value = b ? num(b.amountUsd) : sources[m][line] === "trend" ? trend : 0;
      amounts[line] = n === 0 ? round2(Math.max(0, value - total(history.filter((h) => h.month === current && h.line === line)))) : value;
    }
    return { month: m, plan: amounts };
  });
  // Une obligation déclarée remplace le budget d'impôts du même mois : elle ne s'y ajoute pas.
  for (const m of months) if (obligations[m.month]) { m.plan.taxes = 0; sources[m.month].taxes = "budget"; }
  const [paidNow] = await q(sql`select sum(s.total) filter (where true) as sold, sum(least(s.total, coalesce((select sum(p.amount) from payments p where p.sale_id = s.id and p.status = 'validated' and p.direction = 'in' and p.payment_date = s.sale_date), 0))) as cash
    from (select s.id, s.total, s.sale_date from sales s where s.tenant_id = ${id} and s.status = 'validated' and s.currency = 'USD' and s.sale_date >= ${today()}::date - 90) s`);
  const observed = num(paidNow.sold as string) > 0 ? round2((num(paidNow.cash as string) / num(paidNow.sold as string)) * 100) : null;
  const input = {
    opening: round2(num(cash.v as string)), minCash: a.minCash, cashSharePct: a.cashSharePct ?? observed ?? 100, delayMonths: a.delayMonths, months, taxes: obligations,
    receivables: sumByMonth(await q(sql`select greatest(to_char(sale_date + make_interval(months => ${a.delayMonths}), 'YYYY-MM'), ${current}) as month, sum(balance / fx_rate) as v from sales where tenant_id = ${id} and status = 'validated' and balance > 0 group by 1`)),
    payables: sumByMonth(await q(sql`select greatest(to_char(coalesce(due_date, invoice_date), 'YYYY-MM'), ${current}) as month, sum((total - paid) / fx_rate) as v from supplier_invoices where tenant_id = ${id} and total > paid group by 1`)),
  };
  const normal = { salesPct: 0, costsPct: 0, collectionPct: 100 };
  return { opening: input.opening, assumptions: a, cashShare: { value: input.cashSharePct, source: a.cashSharePct !== null ? "setting" : observed !== null ? "observed" : "none" }, sources,
    scenarios: { prudent: projectCash(input, a.prudent), normal: projectCash(input, normal), ambitious: projectCash(input, a.ambitious) } };
}

export async function saveAssumptions(ctx: Ctx, i: Assumptions) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [t] = await tx.select({ c: tenants.operationalConfig }).from(tenants).where(eq(tenants.id, ctx.tenantId)).for("update");
    await tx.update(tenants).set({ operationalConfig: { ...t.c, forecast: i } }).where(eq(tenants.id, ctx.tenantId));
    await audit(tx, ctx, "update", "forecast_assumptions", null, { before: t.c?.forecast ?? null, after: i });
    return i;
  });
}
