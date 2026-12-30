/** Formations et accompagnements : bénéficiaires, programmes, séances, présences, paiements, recommandations. */
import { z } from "zod";
import { and, eq, sql } from "drizzle-orm";
import { withTenant } from "@/server/db/tx";
import { attendances, beneficiaries, beneficiaryNotes, programs, trainingSessions } from "@/db/schema";
import { audit, badRequest, claimIdempotency, nextNumber, notFound, num, round2, setIdempotencyResult, type Ctx } from "@/server/lib/core";
import { getAccount, recordPayment } from "./finance";

const optStr = z.string().trim().nullish().transform((v) => (v ? v : null));
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const programSchema = z.object({ name: z.string().trim().min(2), domain: optStr, description: optStr, durationHours: z.number().int().min(0).default(0), price: z.number().min(0).default(0) });
export const programPatchSchema = programSchema.partial().extend({ active: z.boolean().optional() });
export async function listPrograms(ctx: Ctx) {
  return withTenant(ctx.tenantId, ctx.workspaceId, (tx) => tx.select().from(programs).where(eq(programs.tenantId, ctx.tenantId)).orderBy(programs.name));
}
export async function createProgram(ctx: Ctx, i: z.infer<typeof programSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [p] = await tx.insert(programs).values({ tenantId: ctx.tenantId, ...i, price: String(i.price) }).returning();
    await audit(tx, ctx, "create", "program", p.id);
    return p;
  });
}
export async function updateProgram(ctx: Ctx, id: string, i: z.infer<typeof programPatchSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const { price, ...rest } = i;
    const [p] = await tx.update(programs).set({ ...rest, ...(price !== undefined ? { price: String(price) } : {}) }).where(and(eq(programs.id, id), eq(programs.tenantId, ctx.tenantId))).returning();
    if (!p) throw notFound("Programme introuvable");
    await audit(tx, ctx, "update", "program", id);
    return p;
  });
}

export const beneficiarySchema = z.object({
  fullName: z.string().trim().min(2), phone: optStr, email: optStr, address: optStr, companyName: optStr, projectName: optStr, domain: optStr,
  programId: z.string().uuid().nullish(), objectives: optStr, startDate: dateStr.nullish(), agreedFee: z.number().min(0).default(0), currency: z.enum(["USD", "CDF"]).default("USD"),
});
export const beneficiaryPatchSchema = beneficiarySchema.partial().extend({ status: z.enum(["active", "completed", "suspended"]).optional(), recommendations: optStr });
export async function listBeneficiaries(ctx: Ctx, q: { status?: string; search?: string }) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const r = await tx.execute(sql`
      select b.*, p.name as program_name,
        coalesce((select sum(pay.amount) from payments pay where pay.beneficiary_id = b.id and pay.status = 'validated'), 0) as paid,
        (select count(*)::int from attendances a where a.beneficiary_id = b.id and a.present) as attended
      from beneficiaries b left join programs p on p.id = b.program_id
      where b.tenant_id = ${ctx.tenantId} and (${q.status ?? null}::text is null or b.status = ${q.status ?? null})
        and (${q.search ?? null}::text is null or b.full_name ilike ${"%" + (q.search ?? "") + "%"} or b.company_name ilike ${"%" + (q.search ?? "") + "%"} or b.code ilike ${"%" + (q.search ?? "") + "%"})
      order by b.created_at desc`);
    return (r.rows as Record<string, unknown>[]).map((x) => ({
      id: x.id, code: x.code, fullName: x.full_name, phone: x.phone, email: x.email, companyName: x.company_name, projectName: x.project_name, domain: x.domain,
      programId: x.program_id, programName: x.program_name, status: x.status, startDate: x.start_date, agreedFee: num(x.agreed_fee as string), currency: x.currency,
      paid: num(x.paid as string), balance: round2(num(x.agreed_fee as string) - num(x.paid as string)), attended: Number(x.attended), objectives: x.objectives, address: x.address,
    }));
  });
}
export async function createBeneficiary(ctx: Ctx, i: z.infer<typeof beneficiarySchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const code = await nextNumber(tx, ctx.tenantId, "beneficiary", "BEN");
    const [b] = await tx.insert(beneficiaries).values({ tenantId: ctx.tenantId, ...i, code, programId: i.programId ?? null, startDate: i.startDate ?? null, agreedFee: String(i.agreedFee) }).returning();
    await audit(tx, ctx, "create", "beneficiary", b.id, { code });
    return b;
  });
}
export async function updateBeneficiary(ctx: Ctx, id: string, i: z.infer<typeof beneficiaryPatchSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const { agreedFee, programId, startDate, ...rest } = i;
    const patch = { ...rest, ...(agreedFee !== undefined ? { agreedFee: String(agreedFee) } : {}), ...(programId !== undefined ? { programId } : {}), ...(startDate !== undefined ? { startDate } : {}) };
    const [b] = await tx.update(beneficiaries).set(patch).where(and(eq(beneficiaries.id, id), eq(beneficiaries.tenantId, ctx.tenantId))).returning();
    if (!b) throw notFound("Bénéficiaire introuvable");
    await audit(tx, ctx, "update", "beneficiary", id);
    return b;
  });
}
export async function beneficiaryDetail(ctx: Ctx, id: string) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [b] = await tx.select().from(beneficiaries).where(and(eq(beneficiaries.id, id), eq(beneficiaries.tenantId, ctx.tenantId)));
    if (!b) throw notFound("Bénéficiaire introuvable");
    const [prog] = b.programId ? await tx.select().from(programs).where(eq(programs.id, b.programId)) : [null];
    const pays = await tx.execute(sql`select p.reference, p.payment_date, p.amount, p.currency, p.method, a.name as account_name from payments p join accounts a on a.id = p.account_id where p.beneficiary_id = ${id} and p.status = 'validated' order by p.created_at desc`);
    const sess = await tx.execute(sql`select s.title, s.session_date, s.status, a.present, a.score, a.comment from attendances a join training_sessions s on s.id = a.session_id where a.beneficiary_id = ${id} order by s.session_date desc`);
    const notes = await tx.select().from(beneficiaryNotes).where(eq(beneficiaryNotes.beneficiaryId, id)).orderBy(sql`created_at desc`);
    const paid = (pays.rows as { amount: string }[]).reduce((s, x) => s + num(x.amount), 0);
    return { beneficiary: b, program: prog, payments: pays.rows, sessions: sess.rows, notes, paid: round2(paid), balance: round2(num(b.agreedFee) - paid) };
  });
}
export const noteSchema = z.object({ type: z.enum(["result", "recommendation", "note"]), content: z.string().trim().min(3) });
export async function addNote(ctx: Ctx, id: string, i: z.infer<typeof noteSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [b] = await tx.select({ id: beneficiaries.id }).from(beneficiaries).where(and(eq(beneficiaries.id, id), eq(beneficiaries.tenantId, ctx.tenantId)));
    if (!b) throw notFound("Bénéficiaire introuvable");
    const [n] = await tx.insert(beneficiaryNotes).values({ tenantId: ctx.tenantId, beneficiaryId: id, type: i.type, content: i.content, authorName: ctx.userName }).returning();
    await audit(tx, ctx, "create", "beneficiary_note", n.id);
    return n;
  });
}
export const benefPaySchema = z.object({ accountId: z.string().uuid(), amount: z.number().positive(), method: z.string().optional(), date: dateStr.optional(), idempotencyKey: z.string().optional() });
export async function payBeneficiary(ctx: Ctx, id: string, i: z.infer<typeof benefPaySchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const idem = await claimIdempotency(tx, ctx.tenantId, ctx.workspaceId, "beneficiary.pay", i.idempotencyKey);
    if (idem.replay) return { replay: true, id: idem.resultId };
    const [b] = await tx.select().from(beneficiaries).where(and(eq(beneficiaries.id, id), eq(beneficiaries.tenantId, ctx.tenantId))).for("update");
    if (!b) throw notFound("Bénéficiaire introuvable");
    const acc = await getAccount(tx, ctx.tenantId, i.accountId);
    if (acc.currency !== b.currency) throw badRequest(`Le dossier est en ${b.currency} : choisissez un compte en ${b.currency}.`);
    const paidR = await tx.execute(sql`select coalesce(sum(amount),0) as s from payments where beneficiary_id = ${id} and status = 'validated'`);
    const remaining = round2(num(b.agreedFee) - num((paidR.rows[0] as { s: string }).s));
    if (num(b.agreedFee) > 0 && i.amount > remaining + 0.005) throw badRequest(`Le paiement dépasse le solde dû (${remaining} ${b.currency}).`);
    const p = await recordPayment(tx, ctx, { direction: "in", partyType: "beneficiary", beneficiaryId: id, accountId: acc.id, amount: i.amount, method: i.method, date: i.date, label: `Frais d'accompagnement — ${b.fullName}` });
    await audit(tx, ctx, "pay", "beneficiary", id, { amount: i.amount });
    await setIdempotencyResult(tx, ctx.tenantId, ctx.workspaceId, "beneficiary.pay", i.idempotencyKey, p.payment.id);
    return p.payment;
  });
}

export const sessionSchema = z.object({
  title: z.string().trim().min(2), programId: z.string().uuid().nullish(), sessionDate: dateStr, startTime: optStr, endTime: optStr, location: optStr, trainerName: optStr, notes: optStr,
  beneficiaryIds: z.array(z.string().uuid()).default([]),
});
export async function createSession(ctx: Ctx, i: z.infer<typeof sessionSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const { beneficiaryIds, ...rest } = i;
    const [s] = await tx.insert(trainingSessions).values({ tenantId: ctx.tenantId, ...rest, programId: i.programId ?? null, trainerId: ctx.userId, trainerName: i.trainerName ?? ctx.userName }).returning();
    if (beneficiaryIds.length) await tx.insert(attendances).values(beneficiaryIds.map((b) => ({ tenantId: ctx.tenantId, sessionId: s.id, beneficiaryId: b })));
    await audit(tx, ctx, "create", "training_session", s.id);
    return s;
  });
}
export const sessionStatusSchema = z.object({ status: z.enum(["planned", "done", "cancelled"]) });
export async function setSessionStatus(ctx: Ctx, id: string, status: string) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [s] = await tx.update(trainingSessions).set({ status }).where(and(eq(trainingSessions.id, id), eq(trainingSessions.tenantId, ctx.tenantId))).returning();
    if (!s) throw notFound("Séance introuvable");
    await audit(tx, ctx, "status", "training_session", id, { status });
    return s;
  });
}
export async function listSessions(ctx: Ctx, q: { from?: string; to?: string }) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const r = await tx.execute(sql`
      select s.*, p.name as program_name,
        coalesce((select json_agg(json_build_object('beneficiaryId', a.beneficiary_id, 'name', b.full_name, 'present', a.present, 'score', a.score, 'comment', a.comment) order by b.full_name)
          from attendances a join beneficiaries b on b.id = a.beneficiary_id where a.session_id = s.id), '[]') as attendees
      from training_sessions s left join programs p on p.id = s.program_id
      where s.tenant_id = ${ctx.tenantId} and (${q.from ?? null}::date is null or s.session_date >= ${q.from ?? null}::date) and (${q.to ?? null}::date is null or s.session_date <= ${q.to ?? null}::date)
      order by s.session_date, s.start_time`);
    return r.rows;
  });
}
export const attendanceSchema = z.object({
  rows: z.array(z.object({ beneficiaryId: z.string().uuid(), present: z.boolean(), score: z.number().min(0).max(100).nullish(), comment: z.string().nullish() })).min(1),
});
export async function setAttendance(ctx: Ctx, sessionId: string, rows: z.infer<typeof attendanceSchema>["rows"]) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [s] = await tx.select().from(trainingSessions).where(and(eq(trainingSessions.id, sessionId), eq(trainingSessions.tenantId, ctx.tenantId)));
    if (!s) throw notFound("Séance introuvable");
    for (const r of rows) {
      await tx.insert(attendances).values({ tenantId: ctx.tenantId, sessionId, beneficiaryId: r.beneficiaryId, present: r.present, score: r.score != null ? String(r.score) : null, comment: r.comment ?? null })
        .onConflictDoUpdate({ target: [attendances.sessionId, attendances.beneficiaryId], set: { present: r.present, score: r.score != null ? String(r.score) : null, comment: r.comment ?? null } });
    }
    await audit(tx, ctx, "attendance", "training_session", sessionId, { count: rows.length });
    return { ok: true };
  });
}
