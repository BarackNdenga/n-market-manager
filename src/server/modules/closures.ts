/** Clôtures comptables mensuelles : une période clôturée n'accepte plus aucune écriture (contrôle dans `postEntry`). */
import { z } from "zod";
import { and, desc, eq, sql } from "drizzle-orm";
import { withTenant, type Tx } from "@/server/db/tx";
import { accountingClosures } from "@/db/schema";
import { AppError, audit, badRequest, conflict, notFound, today, type Ctx } from "@/server/lib/core";
import { accountsWithoutOpening, lockClosures, lockedUntil } from "./accounting";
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
    await tx.update(accountingClosures).set({ reopenedAt: new Date(), reopenedByName: ctx.userName, reopenReason: reason }).where(eq(accountingClosures.id, id));
    await audit(tx, ctx, "reopen", "accounting_period", id, { periodEnd: c.periodEnd, reason });
    return { ok: true };
  });
}
