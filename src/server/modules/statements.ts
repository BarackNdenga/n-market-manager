/** États comptables prêts à exporter, et tableau des flux de trésorerie. Tout vient des écritures : rien n'est ressaisi. */
import { sql } from "drizzle-orm";
import { withTenant } from "@/server/db/tx";
import { num, round2, type Ctx } from "@/server/lib/core";
import { balances, balanceSheet, DISCLAIMER, incomeStatement, listEntries, treasuryTable, trialBalance } from "./accounting";
import type { ReportData } from "./reports";
import { reportPdf, reportXlsx } from "./exports";

const SECTIONS = [["operating", "Activité courante"], ["investing", "Immobilisations (achats et ventes)"], ["financing", "Capital, emprunts et associés"], ["opening", "Soldes repris à l'ouverture"]] as const;
/** Chaque écriture de trésorerie est classée par sa contrepartie : 2 et 82 = immobilisations, 1 = financement, le reste = activité. */
export async function cashFlow(ctx: Ctx, from: string, to: string) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const lines = (await tx.execute(sql`
      select case when e.source_type = 'opening' then 'opening' when l.account_code like '2%' or l.account_code like '8%' then 'investing' when l.account_code like '1%' then 'financing' else 'operating' end as section,
        l.account_code as code, max(a.label) as label, sum(l.credit - l.debit) as amount
      from journal_entries e join journal_lines l on l.entry_id = e.id left join gl_accounts a on a.tenant_id = l.tenant_id and a.code = l.account_code
      where e.tenant_id = ${ctx.tenantId} and e.entry_date between ${from}::date and ${to}::date and l.account_code not like '5%'
        and exists (select 1 from journal_lines c where c.entry_id = e.id and c.account_code like '5%')
      group by 1, 2 having sum(l.credit - l.debit) <> 0 order by 1, 2`)).rows as { section: string; code: string; label: string | null; amount: string }[];
    const cash = async (until: string) => round2((await balances(tx, ctx.tenantId, null, until)).filter((r) => r.code.startsWith("5")).reduce((s, r) => s + r.balance, 0));
    const opening = await cash(new Date(Date.parse(from) - 86400000).toISOString().slice(0, 10)), closing = await cash(to);
    const sections = SECTIONS.map(([key, label]) => { const rows = lines.filter((l) => l.section === key).map((l) => ({ code: l.code, label: l.label ?? l.code, amount: num(l.amount) })); return { key, label, rows, total: round2(rows.reduce((s, r) => s + r.amount, 0)) }; });
    const change = round2(sections.reduce((s, x) => s + x.total, 0));
    return { sections, opening, change, closing, balanced: round2(opening + change) === closing, disclaimer: DISCLAIMER };
  });
}

export const STATEMENTS = ["journal", "ledger", "balance", "result", "bilan", "treasury", "cashflow"] as const;
export type Statement = (typeof STATEMENTS)[number];
const TITLES: Record<Statement, string> = { journal: "Journal comptable", ledger: "Grand livre", balance: "Balance générale", result: "Compte de résultat", bilan: "Bilan", treasury: "Tableau de trésorerie", cashflow: "Flux de trésorerie" };
const text = (key: string, label: string) => ({ key, label, type: "text" as const }), money = (key: string, label: string) => ({ key, label, type: "money" as const }), day = { key: "date", label: "Date", type: "date" as const };
const FR = (d: string) => d.split("-").reverse().join("/");

export async function statement(ctx: Ctx, kind: Statement, q: { from: string; to: string; journal?: string; code?: string }): Promise<ReportData> {
  const base = { type: kind, title: TITLES[kind], subtitle: `${kind === "bilan" ? `Au ${FR(q.to)}` : `Du ${FR(q.from)} au ${FR(q.to)}`} — en USD. ${DISCLAIMER}` };
  const account = [text("code", "Compte"), text("label", "Intitulé")];
  if (kind === "journal") {
    const entries = (await listEntries(ctx, { ...q, limit: 100000 })).reverse() as { entry_date: string; number: string; journal_code: string; label: string; lines: { account: string; debit: string; credit: string }[] }[];
    const rows = entries.flatMap((e) => e.lines.map((l) => ({ date: e.entry_date, number: e.number, journal: e.journal_code, label: e.label, code: l.account, debit: num(l.debit), credit: num(l.credit) }))), sum = (k: "debit" | "credit") => round2(rows.reduce((s, r) => s + r[k], 0));
    return { ...base, columns: [day, text("number", "Pièce"), text("journal", "Journal"), text("label", "Libellé"), text("code", "Compte"), money("debit", "Débit"), money("credit", "Crédit")], rows, totals: { label: "Total", debit: sum("debit"), credit: sum("credit") } };
  }
  if (kind === "ledger") return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const run = new Map((await balances(tx, ctx.tenantId, null, new Date(Date.parse(q.from) - 86400000).toISOString().slice(0, 10))).map((b) => [b.code, b]));
    const lines = (await tx.execute(sql`select l.account_code as code, a.label as account, e.entry_date as date, e.number, e.label, l.debit, l.credit from journal_lines l join journal_entries e on e.id = l.entry_id left join gl_accounts a on a.tenant_id = l.tenant_id and a.code = l.account_code
      where e.tenant_id = ${ctx.tenantId} and e.entry_date between ${q.from}::date and ${q.to}::date and (${q.code ?? null}::text is null or l.account_code = ${q.code ?? null}) order by l.account_code, e.entry_date, e.created_at`)).rows as Record<string, string>[];
    let code = "", balance = 0; const rows: Record<string, unknown>[] = [];
    for (const l of lines) {
      if (l.code !== code) { code = l.code; balance = run.get(code)?.balance ?? 0; rows.push({ code, label: `${l.account ?? ""} — solde au départ`, balance }); }
      balance = round2(balance + num(l.debit) - num(l.credit)); rows.push({ code, date: l.date, number: l.number, label: l.label, debit: num(l.debit), credit: num(l.credit), balance });
    }
    return { ...base, columns: [text("code", "Compte"), day, text("number", "Pièce"), text("label", "Libellé"), money("debit", "Débit"), money("credit", "Crédit"), money("balance", "Solde")], rows };
  });
  if (kind === "balance") { const b = await trialBalance(ctx, q.from, q.to); return { ...base, columns: [...account, money("debit", "Débit"), money("credit", "Crédit"), money("balance", "Solde")], rows: b.rows, totals: { label: "Total", debit: b.totalDebit, credit: b.totalCredit } }; }
  if (kind === "result") {
    const s = await incomeStatement(ctx, q.from, q.to), part = (nature: string, rows: { code: string; label: string | null; amount: number }[], total: number) => [...rows.map((r) => ({ nature, ...r })), { nature: "", label: `Total ${nature.toLowerCase()}`, amount: total }];
    return { ...base, columns: [text("nature", "Nature"), ...account, money("amount", "Montant")], rows: [...part("Produits", s.produits, s.totalProduits), ...part("Charges", s.charges, s.totalCharges)], totals: { label: s.result >= 0 ? "Bénéfice de la période" : "Perte de la période", amount: s.result } };
  }
  if (kind === "bilan") {
    const s = await balanceSheet(ctx, q.to), side = (nature: string, rows: { code: string; label: string | null; amount: number }[], total: number) => [...rows.map((r) => ({ nature, ...r })), { nature: "", label: `Total ${nature.toLowerCase()}`, amount: total }];
    return { ...base, columns: [text("nature", "Partie"), ...account, money("amount", "Montant")], rows: [...side("Actif", s.assets, s.totalAssets), ...side("Passif", [...s.liabilities, ...(s.result ? [{ code: "13", label: "Résultat non encore clôturé", amount: s.result }] : [])], s.totalLiabilities)] };
  }
  if (kind === "treasury") { const s = await treasuryTable(ctx, q.from, q.to); return { ...base, columns: [...account, money("opening", "Ouverture"), money("inflows", "Entrées"), money("outflows", "Sorties"), money("closing", "Clôture")], rows: s.rows }; }
  const f = await cashFlow(ctx, q.from, q.to);
  return { ...base, columns: [text("nature", "Partie"), ...account, money("amount", "Montant")], rows: [{ nature: "Trésorerie au départ", amount: f.opening }, ...f.sections.flatMap((s) => s.rows.length ? [...s.rows.map((r) => ({ nature: s.label, ...r })), { nature: "", label: `Total : ${s.label}`, amount: s.total }] : [])], totals: { nature: "Trésorerie à la fin", amount: f.closing } };
}
export async function exportStatement(ctx: Ctx, kind: Statement, format: "pdf" | "xlsx", q: Parameters<typeof statement>[2]) {
  const data = await statement(ctx, kind, q); return format === "pdf" ? reportPdf(ctx, data) : reportXlsx(ctx, data);
}
