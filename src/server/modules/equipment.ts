/** Équipements de production : état, entretien, nettoyage et pannes. Une machine indisponible ou non nettoyée bloque le démarrage. */
import { z } from "zod";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { withTenant, type Tx } from "@/server/db/tx";
import { equipment, equipmentLogs } from "@/db/schema";
import { audit, badRequest, notFound, today, patchOf, type Ctx } from "@/server/lib/core";

const optStr = z.string().trim().nullish().transform((v) => v || null);
export const equipmentSchema = z.object({
  name: z.string().trim().min(2, "Nom requis"), code: optStr, notes: optStr, cleaningRequired: z.boolean().default(false), maintenanceEveryDays: z.number().int().min(1).max(3650).nullish(),
});
export const equipmentPatchSchema = patchOf(equipmentSchema).extend({ active: z.boolean().optional() });
export const logSchema = z.object({
  type: z.enum(["maintenance", "cleaning", "breakdown"]), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), description: optStr, performedBy: optStr,
}).refine((v) => v.type === "cleaning" || v.description, "Décrivez la panne ou l'entretien réalisé.");

const addDays = (d: string, n: number) => { const x = new Date(d); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

export async function listEquipment(ctx: Ctx) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => (await tx.execute(sql`
    select e.id, e.name, e.code, e.notes, e.status, e.cleaning_required, e.needs_cleaning, e.maintenance_every_days, e.next_maintenance::text as next_maintenance, e.active,
      (e.next_maintenance is not null and e.next_maintenance <= ${today()}::date) as maintenance_due
    from equipment e where e.tenant_id = ${ctx.tenantId} order by e.active desc, e.name`)).rows);
}
export async function createEquipment(ctx: Ctx, i: z.infer<typeof equipmentSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [e] = await tx.insert(equipment).values({ tenantId: ctx.tenantId, ...i, nextMaintenance: i.maintenanceEveryDays ? addDays(today(), i.maintenanceEveryDays) : null }).returning();
    await audit(tx, ctx, "create", "equipment", e.id, { name: e.name });
    return e;
  });
}
async function lastMaintenance(tx: Tx, id: string) {
  const [l] = await tx.select({ d: equipmentLogs.logDate }).from(equipmentLogs).where(and(eq(equipmentLogs.equipmentId, id), eq(equipmentLogs.type, "maintenance"))).orderBy(desc(equipmentLogs.logDate)).limit(1);
  return l?.d ?? today();
}
export async function updateEquipment(ctx: Ctx, id: string, i: z.infer<typeof equipmentPatchSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const patch: Partial<typeof equipment.$inferInsert> = { ...i };
    if (i.maintenanceEveryDays !== undefined) patch.nextMaintenance = i.maintenanceEveryDays ? addDays(await lastMaintenance(tx, id), i.maintenanceEveryDays) : null;
    if (i.cleaningRequired === false) patch.needsCleaning = false;
    if (!Object.keys(patch).length) throw badRequest("Aucune modification.");
    const [e] = await tx.update(equipment).set(patch).where(and(eq(equipment.id, id), eq(equipment.tenantId, ctx.tenantId))).returning();
    if (!e) throw notFound("Équipement introuvable");
    await audit(tx, ctx, "update", "equipment", id, i);
    return e;
  });
}
export async function logEquipment(ctx: Ctx, id: string, i: z.infer<typeof logSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [e] = await tx.select().from(equipment).where(and(eq(equipment.id, id), eq(equipment.tenantId, ctx.tenantId))).for("update");
    if (!e) throw notFound("Équipement introuvable");
    const date = i.date ?? today();
    if (date > today()) throw badRequest("La date ne peut pas être dans le futur.");
    const [l] = await tx.insert(equipmentLogs).values({ tenantId: ctx.tenantId, equipmentId: id, type: i.type, logDate: date, description: i.description, performedBy: i.performedBy ?? ctx.userName }).returning();
    if (i.type === "cleaning") await tx.update(equipment).set({ needsCleaning: false }).where(eq(equipment.id, id));
    if (i.type === "breakdown") await tx.update(equipment).set({ status: "out_of_service" }).where(eq(equipment.id, id));
    if (i.type === "maintenance") await tx.update(equipment).set({ status: "available", nextMaintenance: e.maintenanceEveryDays ? addDays(await lastMaintenance(tx, id), e.maintenanceEveryDays) : null }).where(eq(equipment.id, id));
    await audit(tx, ctx, i.type, "equipment", id, { date, description: i.description });
    return l;
  });
}
const logsOf = async (ctx: Ctx, id: string) => withTenant(ctx.tenantId, ctx.workspaceId, (tx) =>
  tx.select().from(equipmentLogs).where(and(eq(equipmentLogs.equipmentId, id), eq(equipmentLogs.tenantId, ctx.tenantId))).orderBy(desc(equipmentLogs.logDate), desc(equipmentLogs.createdAt)).limit(200));
export { logsOf as equipmentLogs };

/** Équipements d'un ordre, verrouillés dans un ordre stable. */
export async function lockEquipment(tx: Tx, tenantId: string, ids: string[]) {
  if (!ids.length) return [];
  const rows = await tx.select().from(equipment).where(and(eq(equipment.tenantId, tenantId), sql`${equipment.id} in ${ids}`)).orderBy(asc(equipment.id)).for("update");
  if (rows.length !== new Set(ids).size) throw notFound("Équipement introuvable");
  return rows;
}
export async function requireReady(tx: Tx, tenantId: string, ids: string[]) {
  for (const e of await lockEquipment(tx, tenantId, ids)) {
    if (e.status !== "available" || !e.active) throw badRequest(`« ${e.name} » est hors service : enregistrez l'entretien effectué avant de démarrer.`);
    if (e.needsCleaning) throw badRequest(`« ${e.name} » doit être nettoyé avant de démarrer : enregistrez le nettoyage dans Production, onglet Équipements.`);
  }
}
