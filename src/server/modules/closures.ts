/** Clôtures comptables mensuelles : une période clôturée n'accepte plus aucune écriture (contrôle dans `postEntry`). */
import { z } from "zod";
import { and, asc, desc, eq, gte, isNull, sql } from "drizzle-orm";
import { withTenant, type Tx } from "@/server/db/tx";
import { accountingClosures, fiscalYears, journalEntries, journalLines } from "@/db/schema";
import { AppError, audit, badRequest, conflict, notFound, num, round2, today, type Ctx } from "@/server/lib/core";
import { accountsWithoutOpening, balances, lockClosures, lockedUntil, postEntry, reverseSourceEntries } from "./accounting";
import { lastDay, pendingDepreciation } from "./assets";

const period = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Mois au format AAAA-MM");
export const closePeriodSchema = z.object({ period, notes: z.string().optional() });

async function checks(tx: Tx, ctx: Ctx, p: string) {
  const end = lastDay(p); const out: { key: string; title: string; fix: string }[] = [];
  const dep = await pendingDepreciation(tx, ctx.tenantId, p);
  if (dep.length) out.push({ key: "depreciation", title: `${dep.length} bien(s) à amortir jusqu'à ce mois`, fix: "Comptabilité → Immobilisations → Enregistrer les amortissements." });
  if ((await accountsWithoutOpening(tx, ctx.tenantId)).length) out.push({ key: "openings", title: "Des soldes d'ouverture n'ont pas d'écriture", fix: "Comptabilité → Règles d'imputation → Reprendre les soldes d'ouverture." });
  const cash = (await tx.execute(sql`
    select a.name from accounts a where a.tenant_id = ${ctx.tenantId} and a.type = 'cash' and a.active
      and exists (select 1 from fin_transactions t where t.account_id = a.id and t.tx_date <= ${end}::date)
      and not exists (select 1 from cash_closures c where c.account_id = a.id and c.closure_date >= ${end}::date)`)).rows as { name: string }[];
  if (cash.length) out.push({ key: "cash", title: `Caisse(s) non comptée(s) à la fin du mois : ${cash.map((c) => c.name).join(", ")}`, fix: "Finances → Clôture, à la date du dernier jour du mois." });
  return out;
}
export async function closingChecks(ctx: Ctx, p: string) {
  return withTenant(ctx.tenantId, ctx.workspaceId, (tx) => checks(tx, ctx, period.parse(p)));
}

export async function closePeriod(ctx: Ctx, i: z.infer<typeof closePeriodSchema>) {
  const end = lastDay(i.period);
  if (end >= today()) throw badRequest("Ce mois n'est pas terminé : il ne peut pas encore être clôturé.");
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    await lockClosures(tx, ctx, true); // attend la fin des écritures en cours
    const until = await lockedUntil(tx, ctx.tenantId);
    if (until && until >= end) throw conflict("Ce mois est déjà clôturé (ou un mois plus récent l'est).");
    const pending = await checks(tx, ctx, i.period);
    const [c] = await tx.insert(accountingClosures).values({ tenantId: ctx.tenantId, workspaceId: ctx.workspaceId, periodEnd: end, notes: i.notes ?? null, closedByName: ctx.userName, closedBy: ctx.userId }).returning();
    await audit(tx, ctx, "close", "accounting_period", c.id, { period: i.period, pending: pending.map((x) => x.title) });
    return c;
  });
}

export async function listPeriodClosures(ctx: Ctx) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const rows = await tx.select().from(accountingClosures).where(eq(accountingClosures.tenantId, ctx.tenantId)).orderBy(desc(accountingClosures.periodEnd), desc(accountingClosures.createdAt));
    return { lockedUntil: await lockedUntil(tx, ctx.tenantId), closures: rows.map((r) => ({ ...r, active: !r.reopenedAt })) };
  });
}

/** Réouverture : seulement la dernière clôture, par une personne autorisée à valider, avec un motif conservé. */
export async function reopenPeriod(ctx: Ctx, id: string, reason: string) {
  if (!ctx.permissions.includes("approvals.manage")) throw new AppError("Réouverture d'une période clôturée : validation requise par un responsable autorisé.", 403, "APPROVAL_REQUIRED");
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    await lockClosures(tx, ctx, true);
    const [c] = await tx.select().from(accountingClosures).where(and(eq(accountingClosures.id, id), eq(accountingClosures.tenantId, ctx.tenantId)));
    if (!c) throw notFound("Clôture introuvable");
    if (c.reopenedAt) throw conflict("Cette période est déjà rouverte.");
    if (c.periodEnd !== (await lockedUntil(tx, ctx.tenantId))) throw conflict("Rouvrez d'abord la clôture la plus récente.");
    if ((await tx.select({ id: fiscalYears.id }).from(fiscalYears).where(and(eq(fiscalYears.tenantId, ctx.tenantId), isNull(fiscalYears.reopenedAt), gte(fiscalYears.year, Number(c.periodEnd.slice(0, 4))))).limit(1)).length && c.periodEnd.endsWith("12-31"))
      throw conflict("L'exercice est clôturé : rouvrez d'abord l'exercice.");
    await tx.update(accountingClosures).set({ reopenedAt: new Date(), reopenedByName: ctx.userName, reopenReason: reason }).where(eq(accountingClosures.id, id));
    await audit(tx, ctx, "reopen", "accounting_period", id, { periodEnd: c.periodEnd, reason });
    return { ok: true };
  });
}

// ───────────── Exercices ─────────────
export const fiscalYearSchema = z.object({ year: z.number().int().min(2000).max(2100) });
/** Solde les charges et produits de l'année vers le résultat (131 bénéfice, 139 perte). Décembre doit déjà être clôturé. */
export async function closeFiscalYear(ctx: Ctx, { year }: z.infer<typeof fiscalYearSchema>) {
  const end = `${year}-12-31`; if (end >= today()) throw badRequest(`L'année ${year} n'est pas terminée.`);
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    await lockClosures(tx, ctx, true);
    if ((await tx.select({ id: fiscalYears.id }).from(fiscalYears).where(and(eq(fiscalYears.tenantId, ctx.tenantId), eq(fiscalYears.year, year), isNull(fiscalYears.reopenedAt)))).length) throw conflict(`L'exercice ${year} est déjà clôturé.`);
    const until = await lockedUntil(tx, ctx.tenantId); if (!until || until < end) throw badRequest(`Clôturez d'abord le mois de décembre ${year}.`);
    const isResult = (r: { code: string; balance: number }) => /^[678]/.test(r.code) && r.balance !== 0;
    if ((await balances(tx, ctx.tenantId, null, `${year - 1}-12-31`)).some(isResult)) throw badRequest(`Clôturez d'abord l'exercice ${year - 1}.`);
    const rows = (await balances(tx, ctx.tenantId, `${year}-01-01`, end)).filter(isResult), result = round2(rows.reduce((s, r) => s - r.balance, 0));
    const [closure] = await tx.select().from(accountingClosures).where(and(eq(accountingClosures.tenantId, ctx.tenantId), eq(accountingClosures.periodEnd, until), isNull(accountingClosures.reopenedAt)));
    const [f] = await tx.insert(fiscalYears).values({ tenantId: ctx.tenantId, workspaceId: ctx.workspaceId, year, resultUsd: String(result), closureId: closure?.id ?? null, closedByName: ctx.userName }).returning();
    if (rows.length) await postEntry(tx, ctx, {
      closing: true, journal: "OD", date: end, label: `Clôture de l'exercice ${year}`, sourceType: "fiscal_year", sourceId: f.id,
      lines: [...rows.map((r) => ({ account: r.code, debit: Math.max(0, -r.balance), credit: Math.max(0, r.balance) })), { account: result >= 0 ? "131" : "139", credit: Math.max(0, result), debit: Math.max(0, -result) }],
    });
    await audit(tx, ctx, "close", "fiscal_year", f.id, { year, result });
    return f;
  });
}
export const listFiscalYears = (ctx: Ctx) => withTenant(ctx.tenantId, ctx.workspaceId, (tx) => tx.select().from(fiscalYears).where(eq(fiscalYears.tenantId, ctx.tenantId)).orderBy(desc(fiscalYears.year), desc(fiscalYears.createdAt)));

async function openYear(tx: Tx, ctx: Ctx, id: string) {
  const [f] = await tx.select().from(fiscalYears).where(and(eq(fiscalYears.id, id), eq(fiscalYears.tenantId, ctx.tenantId))).for("update");
  if (!f) throw notFound("Exercice introuvable"); if (f.reopenedAt) throw conflict("Cet exercice est déjà rouvert.");
  return f;
}
export const carrySchema = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) });
/** Report à nouveau : après la décision des associés, le résultat quitte 131/139 pour 110. */
export async function carryForward(ctx: Ctx, id: string, { date }: z.infer<typeof carrySchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const f = await openYear(tx, ctx, id), result = num(f.resultUsd); if (f.carriedAt) throw conflict("Ce résultat est déjà reporté.");
    if (date <= `${f.year}-12-31`) throw badRequest("Le report se fait après la fin de l'exercice.");
    const amount = Math.abs(result), profit = result >= 0;
    if (amount) await postEntry(tx, ctx, { journal: "OD", date, label: `Report à nouveau du résultat ${f.year}`, sourceType: "fiscal_carry", sourceId: f.id, lines: [{ account: profit ? "131" : "110", debit: amount }, { account: profit ? "110" : "139", credit: amount }] });
    await tx.update(fiscalYears).set({ carriedAt: date, carriedByName: ctx.userName }).where(eq(fiscalYears.id, id));
    await audit(tx, ctx, "carry", "fiscal_year", id, { year: f.year, result });
    return { ok: true };
  });
}
/** Réouverture : seulement le dernier exercice. L'écriture de clôture est contre-passée à sa propre date. */
export async function reopenFiscalYear(ctx: Ctx, id: string, reason: string) {
  if (!ctx.permissions.includes("approvals.manage")) throw new AppError("Réouverture d'un exercice : validation requise par un responsable autorisé.", 403, "APPROVAL_REQUIRED");
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    await lockClosures(tx, ctx, true); const f = await openYear(tx, ctx, id);
    if ((await tx.select({ id: fiscalYears.id }).from(fiscalYears).where(and(eq(fiscalYears.tenantId, ctx.tenantId), isNull(fiscalYears.reopenedAt), gte(fiscalYears.year, f.year + 1)))).length) throw conflict("Rouvrez d'abord l'exercice le plus récent.");
    if (f.carriedAt) await reverseSourceEntries(tx, ctx, "fiscal_carry", id, `Réouverture de l'exercice ${f.year}`);
    for (const e of await tx.select().from(journalEntries).where(and(eq(journalEntries.tenantId, ctx.tenantId), eq(journalEntries.sourceType, "fiscal_year"), eq(journalEntries.sourceId, id))).orderBy(asc(journalEntries.createdAt))) {
      const lines = await tx.select().from(journalLines).where(eq(journalLines.entryId, e.id));
      await postEntry(tx, ctx, { closing: true, journal: "OD", date: e.entryDate, label: `Réouverture de l'exercice ${f.year}`, sourceType: "fiscal_year", sourceId: id, reversesId: e.id, lines: lines.map((l) => ({ account: l.accountCode, debit: num(l.credit), credit: num(l.debit) })) });
    }
    await tx.update(fiscalYears).set({ reopenedAt: new Date() }).where(eq(fiscalYears.id, id));
    await audit(tx, ctx, "reopen", "fiscal_year", id, { year: f.year, reason });
    return { ok: true };
  });
}
