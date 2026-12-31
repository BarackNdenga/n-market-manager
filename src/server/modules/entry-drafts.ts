/** Écritures manuelles en deux étapes (réglage « Validation des écritures ») : une personne saisit, une autre comptabilise. */
import { z } from "zod";
import { and, desc, eq } from "drizzle-orm";
import { withTenant } from "@/server/db/tx";
import { entryDrafts, glAccounts } from "@/db/schema";
import { isBalanced } from "@/lib/cost-engine";
import { audit, badRequest, conflict, forbidden, notFound, type Ctx } from "@/server/lib/core";
import { manualEntrySchema, postManual } from "./accounting";
import { getConfig } from "./config";

export async function submitEntry(ctx: Ctx, i: z.infer<typeof manualEntrySchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    if ((await getConfig(tx, ctx.tenantId)).entryApproval !== "required") return postManual(tx, ctx, i);
    if (i.lines.some((l) => l.debit > 0 && l.credit > 0)) throw badRequest("Une ligne ne peut pas être à la fois au débit et au crédit.");
    if (!isBalanced(i.lines) || !i.lines.some((l) => l.debit > 0)) throw badRequest("Écriture comptable déséquilibrée : total débit ≠ total crédit.");
    const codes = new Set((await tx.select({ code: glAccounts.code }).from(glAccounts).where(eq(glAccounts.tenantId, ctx.tenantId))).map((a) => a.code)), missing = i.lines.filter((l) => !codes.has(l.account));
    if (missing.length) throw badRequest(`Compte(s) comptable(s) inexistant(s) : ${missing.map((l) => l.account).join(", ")}`);
    const [d] = await tx.insert(entryDrafts).values({ tenantId: ctx.tenantId, workspaceId: ctx.workspaceId, journalCode: i.journal, entryDate: i.date, label: i.label, receiptRef: i.receiptRef ?? null, lines: i.lines, createdBy: ctx.userId, createdByName: ctx.userName }).returning();
    await audit(tx, ctx, "create", "entry_draft", d.id, { label: i.label });
    return { pending: true, id: d.id };
  });
}
export const listDrafts = (ctx: Ctx) => withTenant(ctx.tenantId, ctx.workspaceId, (tx) => tx.select().from(entryDrafts).where(eq(entryDrafts.tenantId, ctx.tenantId)).orderBy(desc(entryDrafts.createdAt)).limit(200));

export const decideSchema = z.object({ approve: z.boolean(), reason: z.string().trim().min(3).optional() }).refine((v) => v.approve || v.reason, { path: ["reason"], message: "Indiquez le motif du refus." });
export async function decideDraft(ctx: Ctx, id: string, i: z.infer<typeof decideSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [d] = await tx.select().from(entryDrafts).where(and(eq(entryDrafts.id, id), eq(entryDrafts.tenantId, ctx.tenantId))).for("update");
    if (!d) throw notFound("Écriture introuvable"); if (d.status !== "pending") throw conflict("Cette écriture est déjà traitée.");
    if (i.approve && d.createdBy === ctx.userId) throw forbidden("Une écriture doit être validée par une autre personne que celle qui l'a saisie.");
    const entry = i.approve ? await postManual(tx, ctx, manualEntrySchema.parse({ journal: d.journalCode, date: d.entryDate, label: d.label, receiptRef: d.receiptRef ?? undefined, lines: d.lines })) : null;
    await tx.update(entryDrafts).set({ status: i.approve ? "validated" : "rejected", decidedByName: ctx.userName, decidedAt: new Date(), decisionReason: i.reason ?? null, entryId: entry?.id ?? null }).where(eq(entryDrafts.id, id));
    await audit(tx, ctx, i.approve ? "validate" : "reject", "entry_draft", id, { reason: i.reason });
    return { ok: true, number: entry?.number };
  });
}
