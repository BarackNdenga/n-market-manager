/**
 * Comptabilité (architecture compatible SYSCOHADA — états PROVISOIRES à valider par un professionnel comptable).
 * Montants en devise de base (USD). Toute écriture doit respecter : total débit = total crédit
 * (contrôle applicatif + contrainte PostgreSQL différée).
 */
import { z } from "zod";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { Tx } from "@/server/db/tx";
import { withTenant } from "@/server/db/tx";
import { glAccounts, journalEntries, journalLines, journals, accountingAttestations } from "@/db/schema";
import { AppError, audit, badRequest, nextNumber, num, round2, today, type Ctx } from "@/server/lib/core";
import { isBalanced } from "@/lib/cost-engine";

export const DEFAULT_GL: [string, string, number, string][] = [
  ["101", "Capital social", 1, "equity"], ["110", "Report à nouveau", 1, "equity"],
  ["244", "Matériel et mobilier", 2, "asset"],
  ["321", "Matières premières", 3, "asset"], ["338", "Emballages", 3, "asset"],
  ["361", "Produits finis", 3, "asset"], ["371", "Produits intermédiaires (semi-finis)", 3, "asset"],
  ["401", "Fournisseurs", 4, "liability"], ["411", "Clients", 4, "asset"], ["421", "Personnel, rémunérations dues", 4, "liability"],
  ["471", "Débiteurs et créditeurs divers", 4, "asset"],
  ["521", "Banques", 5, "asset"], ["541", "Instruments de monnaie électronique (Mobile Money)", 5, "asset"], ["571", "Caisse", 5, "asset"],
  ["602", "Achats de matières premières", 6, "expense"], ["603", "Variations des stocks de biens achetés", 6, "expense"], ["647", "Rémunérations et commissions des intermédiaires", 6, "expense"],
  ["605", "Autres achats", 6, "expense"], ["6051", "Électricité", 6, "expense"], ["6052", "Eau", 6, "expense"],
  ["608", "Achats d'emballages", 6, "expense"], ["612", "Transports", 6, "expense"], ["622", "Locations et charges locatives", 6, "expense"],
  ["624", "Entretien, réparations et maintenance", 6, "expense"], ["628", "Télécommunications", 6, "expense"],
  ["638", "Autres charges externes (administration)", 6, "expense"], ["658", "Charges diverses", 6, "expense"],
  ["661", "Rémunérations du personnel", 6, "expense"], ["659", "Pertes et ajustements de stock", 6, "expense"],
  ["702", "Ventes de produits finis", 7, "income"], ["706", "Services vendus (formations, accompagnements)", 7, "income"],
  ["736", "Variations de stocks de produits finis", 7, "income"], ["758", "Produits divers", 7, "income"],
];
export const DEFAULT_JOURNALS: [string, string][] = [
  ["VT", "Journal des ventes"], ["AC", "Journal des achats"], ["TR", "Journal de trésorerie"], ["OD", "Opérations diverses"],
];

export const stockAccount = (kind: string) =>
  ({ raw_material: "321", packaging: "338", semi_finished: "371", finished: "361" } as Record<string, string>)[kind] ?? "321";
export const treasuryAccount = (type: string) => ({ cash: "571", bank: "521", mobile_money: "541" } as Record<string, string>)[type] ?? "571";
export const expenseAccount = (cat: string) => ({
  raw_materials: "602", packaging: "608", transport: "612", salaries: "661", electricity: "6051", water: "6052",
  rent: "622", maintenance: "624", communication: "628", administration: "638", other: "658",
} as Record<string, string>)[cat] ?? "658";
export const stockVariationAccount = (kind: string) => (kind === "finished" || kind === "semi_finished" ? "736" : "603");

export type Line = { account: string; debit?: number; credit?: number; label?: string };

export async function postEntry(tx: Tx, ctx: Ctx, p: {
  journal: string; date: string; label: string; sourceType?: string; sourceId?: string; lines: Line[]; reversesId?: string;
}) {
  const lines = p.lines
    .map((l) => ({ account: l.account, debit: round2(l.debit ?? 0), credit: round2(l.credit ?? 0), label: l.label }))
    .filter((l) => l.debit > 0 || l.credit > 0);
  if (lines.length < 2) return null;
  if (!isBalanced(lines)) throw badRequest("Écriture comptable déséquilibrée : total débit ≠ total crédit.");
  const codes = [...new Set(lines.map((l) => l.account))];
  const found = await tx.select({ code: glAccounts.code }).from(glAccounts)
    .where(and(eq(glAccounts.tenantId, ctx.tenantId), sql`${glAccounts.code} in ${codes}`));
  const missing = codes.filter((c) => !found.some((f) => f.code === c));
  if (missing.length) throw badRequest(`Compte(s) comptable(s) inexistant(s) : ${missing.join(", ")}`);
  const number = await nextNumber(tx, ctx.tenantId, "journal", "ECR");
  const [e] = await tx.insert(journalEntries).values({
    tenantId: ctx.tenantId, number, journalCode: p.journal, entryDate: p.date, label: p.label,
    sourceType: p.sourceType ?? null, sourceId: p.sourceId ?? null, reversesId: p.reversesId ?? null, createdBy: ctx.userId,
  }).returning();
  await tx.insert(journalLines).values(lines.map((l) => ({
    tenantId: ctx.tenantId, entryId: e.id, accountCode: l.account, debit: String(l.debit), credit: String(l.credit), label: l.label ?? null,
  })));
  return e;
}

/** Contre-passation traçable de toutes les écritures non encore corrigées d'une source. */
export async function reverseSourceEntries(tx: Tx, ctx: Ctx, sourceType: string, sourceId: string, label: string) {
  const entries = await tx.execute(sql`
    select e.* from journal_entries e
    where e.tenant_id = ${ctx.tenantId} and e.source_type = ${sourceType} and e.source_id = ${sourceId} and e.reverses_id is null
      and not exists (select 1 from journal_entries r where r.reverses_id = e.id)`);
  for (const e of entries.rows as { id: string; journal_code: string; label: string }[]) {
    const ls = await tx.select().from(journalLines).where(eq(journalLines.entryId, e.id));
    await postEntry(tx, ctx, {
      journal: e.journal_code, date: today(), label: `${label} — contre-passation de ${e.label}`,
      sourceType, sourceId, reversesId: e.id,
      lines: ls.map((l) => ({ account: l.accountCode, debit: num(l.credit), credit: num(l.debit), label: l.label ?? undefined })),
    });
  }
}

// ───────────── Consultation ─────────────
const manualSchema = z.object({
  journal: z.enum(["VT", "AC", "TR", "OD"]).default("OD"),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  label: z.string().min(3),
  lines: z.array(z.object({ account: z.string().min(1), debit: z.number().min(0).default(0), credit: z.number().min(0).default(0), label: z.string().optional() })).min(2),
});
export const manualEntrySchema = manualSchema;

export async function createManualEntry(ctx: Ctx, input: z.infer<typeof manualSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    for (const l of input.lines) if (l.debit > 0 && l.credit > 0) throw badRequest("Une ligne ne peut pas être à la fois au débit et au crédit.");
    const e = await postEntry(tx, ctx, { journal: input.journal, date: input.date, label: input.label, sourceType: "manual", lines: input.lines });
    if (!e) throw badRequest("Écriture vide.");
    await audit(tx, ctx, "create", "journal_entry", e.id, { number: e.number });
    return e;
  });
}

export async function listEntries(ctx: Ctx, q: { from?: string; to?: string; journal?: string }) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const r = await tx.execute(sql`
      select e.id, e.number, e.journal_code, e.entry_date, e.label, e.source_type, e.reverses_id,
        coalesce(json_agg(json_build_object('account', l.account_code, 'debit', l.debit, 'credit', l.credit) order by l.debit desc), '[]') as lines,
        sum(l.debit) as total
      from journal_entries e join journal_lines l on l.entry_id = e.id
      where e.tenant_id = ${ctx.tenantId}
        and (${q.from ?? null}::date is null or e.entry_date >= ${q.from ?? null}::date)
        and (${q.to ?? null}::date is null or e.entry_date <= ${q.to ?? null}::date)
        and (${q.journal ?? null}::text is null or e.journal_code = ${q.journal ?? null})
      group by e.id order by e.entry_date desc, e.number desc limit 300`);
    return r.rows;
  });
}

export async function chart(ctx: Ctx) {
  return withTenant(ctx.tenantId, ctx.workspaceId, (tx) => tx.select().from(glAccounts).where(eq(glAccounts.tenantId, ctx.tenantId)).orderBy(asc(glAccounts.code)));
}
export const glAccountSchema = z.object({
  code: z.string().regex(/^[1-9]\d{1,7}$/, "Code numérique (2 à 8 chiffres)"), label: z.string().min(2),
});
export async function addGlAccount(ctx: Ctx, i: z.infer<typeof glAccountSchema>) {
  const cls = Number(i.code[0]);
  const type = cls === 6 ? "expense" : cls === 7 ? "income" : cls === 1 ? "equity" : "asset";
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const ex = await tx.select().from(glAccounts).where(and(eq(glAccounts.tenantId, ctx.tenantId), eq(glAccounts.code, i.code)));
    if (ex.length) throw new AppError("Ce compte existe déjà.", 409, "CONFLICT");
    const [a] = await tx.insert(glAccounts).values({ tenantId: ctx.tenantId, code: i.code, label: i.label, accountClass: cls, type }).returning();
    await audit(tx, ctx, "create", "gl_account", a.id);
    return a;
  });
}

type BalRow = { code: string; label: string | null; debit: number; credit: number; balance: number };
async function balances(tx: Tx, tenantId: string, from: string | null, to: string | null): Promise<BalRow[]> {
  const r = await tx.execute(sql`
    select l.account_code as code, max(a.label) as label, sum(l.debit) as debit, sum(l.credit) as credit
    from journal_lines l join journal_entries e on e.id = l.entry_id
    left join gl_accounts a on a.tenant_id = l.tenant_id and a.code = l.account_code
    where e.tenant_id = ${tenantId}
      and (${from}::date is null or e.entry_date >= ${from}::date) and (${to}::date is null or e.entry_date <= ${to}::date)
    group by l.account_code order by l.account_code`);
  return (r.rows as { code: string; label: string | null; debit: string; credit: string }[]).map((x) => ({
    code: x.code, label: x.label, debit: num(x.debit), credit: num(x.credit), balance: round2(num(x.debit) - num(x.credit)),
  }));
}

export const DISCLAIMER = "Document provisoire généré par N-MARKET MANAGER. Non officiellement conforme au SYSCOHADA tant qu'il n'a pas été validé par un professionnel comptable agréé.";

export async function trialBalance(ctx: Ctx, from: string | null, to: string | null) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const rows = await balances(tx, ctx.tenantId, from, to);
    const totalDebit = round2(rows.reduce((s, r) => s + r.debit, 0));
    const totalCredit = round2(rows.reduce((s, r) => s + r.credit, 0));
    return { rows, totalDebit, totalCredit, balanced: totalDebit === totalCredit, disclaimer: DISCLAIMER };
  });
}

export async function ledger(ctx: Ctx, code: string, from: string | null, to: string | null) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const opening = from ? (await balances(tx, ctx.tenantId, null, new Date(new Date(from).getTime() - 86400000).toISOString().slice(0, 10)))
      .find((b) => b.code === code)?.balance ?? 0 : 0;
    const r = await tx.execute(sql`
      select e.entry_date, e.number, e.label, l.debit, l.credit from journal_lines l join journal_entries e on e.id = l.entry_id
      where e.tenant_id = ${ctx.tenantId} and l.account_code = ${code}
        and (${from}::date is null or e.entry_date >= ${from}::date) and (${to}::date is null or e.entry_date <= ${to}::date)
      order by e.entry_date, e.created_at`);
    let run = opening;
    const rows = (r.rows as { entry_date: string; number: string; label: string; debit: string; credit: string }[]).map((x) => {
      run = round2(run + num(x.debit) - num(x.credit));
      return { date: x.entry_date, number: x.number, label: x.label, debit: num(x.debit), credit: num(x.credit), balance: run };
    });
    return { code, opening, rows, closing: run, disclaimer: DISCLAIMER };
  });
}

export async function incomeStatement(ctx: Ctx, from: string | null, to: string | null) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const rows = await balances(tx, ctx.tenantId, from, to);
    const charges = rows.filter((r) => r.code.startsWith("6")).map((r) => ({ ...r, amount: r.balance }));
    const produits = rows.filter((r) => r.code.startsWith("7")).map((r) => ({ ...r, amount: round2(-r.balance) }));
    const totalCharges = round2(charges.reduce((s, r) => s + r.amount, 0));
    const totalProduits = round2(produits.reduce((s, r) => s + r.amount, 0));
    return { charges, produits, totalCharges, totalProduits, result: round2(totalProduits - totalCharges), disclaimer: DISCLAIMER };
  });
}

export async function balanceSheet(ctx: Ctx, to: string | null) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const rows = await balances(tx, ctx.tenantId, null, to);
    const bs = rows.filter((r) => /^[1-5]/.test(r.code));
    const assets = bs.filter((r) => r.balance > 0).map((r) => ({ code: r.code, label: r.label, amount: r.balance }));
    const liabilities = bs.filter((r) => r.balance < 0).map((r) => ({ code: r.code, label: r.label, amount: round2(-r.balance) }));
    const result = round2(rows.filter((r) => /^[67]/.test(r.code)).reduce((s, r) => s - r.balance, 0));
    const totalAssets = round2(assets.reduce((s, r) => s + r.amount, 0));
    const totalLiabilities = round2(liabilities.reduce((s, r) => s + r.amount, 0) + result);
    return { assets, liabilities, result, totalAssets, totalLiabilities, balanced: totalAssets === totalLiabilities, disclaimer: DISCLAIMER };
  });
}

export async function treasuryTable(ctx: Ctx, from: string, to: string) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const before = await balances(tx, ctx.tenantId, null, new Date(new Date(from).getTime() - 86400000).toISOString().slice(0, 10));
    const during = await balances(tx, ctx.tenantId, from, to);
    const codes = [...new Set([...before, ...during].map((r) => r.code).filter((c) => c.startsWith("5")))].sort();
    const rows = codes.map((code) => {
      const o = before.find((b) => b.code === code)?.balance ?? 0;
      const d = during.find((b) => b.code === code);
      return { code, label: d?.label ?? before.find((b) => b.code === code)?.label ?? code, opening: o, inflows: d?.debit ?? 0, outflows: d?.credit ?? 0, closing: round2(o + (d?.debit ?? 0) - (d?.credit ?? 0)) };
    });
    return { rows, disclaimer: DISCLAIMER };
  });
}

export const attestationSchema = z.object({
  periodFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), periodTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  accountantName: z.string().min(3), licenseNumber: z.string().optional(), notes: z.string().optional(),
});
export async function addAttestation(ctx: Ctx, i: z.infer<typeof attestationSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [a] = await tx.insert(accountingAttestations).values({ tenantId: ctx.tenantId, ...i, licenseNumber: i.licenseNumber ?? null, notes: i.notes ?? null }).returning();
    await audit(tx, ctx, "create", "accounting_attestation", a.id, i);
    return a;
  });
}
export async function listAttestations(ctx: Ctx) {
  return withTenant(ctx.tenantId, ctx.workspaceId, (tx) => tx.select().from(accountingAttestations).where(eq(accountingAttestations.tenantId, ctx.tenantId)).orderBy(desc(accountingAttestations.createdAt)));
}
export { journals };
