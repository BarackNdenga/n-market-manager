/** Noyau serveur : erreurs, contexte, numérotation, idempotence, audit. */
import { z } from "zod";
import { sql } from "drizzle-orm";
import type { Tx } from "@/server/db/tx";
import { auditLogs } from "@/db/schema";
import { todayKinshasa } from "@/lib/format";
export { round2, round3, round4 } from "@/lib/cost-engine";

export class AppError extends Error {
  constructor(message: string, public status = 400, public code = "BAD_REQUEST") {
    super(message);
  }
}
export const badRequest = (m: string) => new AppError(m, 400, "BAD_REQUEST");
export const notFound = (m = "Ressource introuvable") => new AppError(m, 404, "NOT_FOUND");
export const forbidden = (m = "Accès refusé : permission insuffisante") => new AppError(m, 403, "FORBIDDEN");
export const conflict = (m: string) => new AppError(m, 409, "CONFLICT");

export type Ctx = {
  tenantId: string;
  workspaceId: string;
  userId: string;
  userName: string;
  role: string;
  permissions: string[];
};

export const num = (v: string | number | null | undefined) => (v == null ? 0 : Number(v));
export const today = () => todayKinshasa();

export function requirePerm(ctx: Ctx, perm: string) {
  if (!ctx.permissions.includes(perm)) throw forbidden();
}

/** Numéro séquentiel unique par tenant, clé et année (ex. FAC-2026-000001). Atomique. */
export async function nextNumber(tx: Tx, tenantId: string, key: string, prefix: string): Promise<string> {
  const year = Number(today().slice(0, 4));
  const r = await tx.execute(sql`
    insert into sequences (tenant_id, key, year, value) values (${tenantId}, ${key}, ${year}, 1)
    on conflict (tenant_id, key, year) do update set value = sequences.value + 1
    returning value, (select operational_config->'documents'->'prefixes'->>${key} from tenants where id = ${tenantId}) as prefix`);
  const row = r.rows[0] as { value: number; prefix: string | null }, v = Number(row.value);
  return `${row.prefix || prefix}-${year}-${String(v).padStart(6, "0")}`;
}

/** Idempotence : une même clé ne peut produire qu'une seule opération. */
export async function claimIdempotency(tx: Tx, tenantId: string, workspaceId: string, scope: string, key?: string | null) {
  if (!key) return { replay: false as const };
  const r = await tx.execute(sql`
    insert into idempotency_keys (tenant_id, workspace_id, scope, key) values (${tenantId}, ${workspaceId}, ${scope}, ${key})
    on conflict do nothing returning key`);
  if (r.rows.length) return { replay: false as const };
  const e = await tx.execute(sql`select result_id from idempotency_keys where tenant_id = ${tenantId} and workspace_id = ${workspaceId} and scope = ${scope} and key = ${key}`);
  return { replay: true as const, resultId: ((e.rows[0] as { result_id: string | null } | undefined)?.result_id) ?? null };
}
export async function setIdempotencyResult(tx: Tx, tenantId: string, workspaceId: string, scope: string, key: string | null | undefined, resultId: string) {
  if (!key) return;
  await tx.execute(sql`update idempotency_keys set result_id = ${resultId} where tenant_id = ${tenantId} and workspace_id = ${workspaceId} and scope = ${scope} and key = ${key}`);
}

export async function audit(tx: Tx, ctx: Ctx, action: string, entity: string, entityId?: string | null, details?: unknown) {
  await tx.insert(auditLogs).values({
    tenantId: ctx.tenantId, userId: ctx.userId, userName: ctx.userName, action, entity,
    entityId: entityId ?? null, details: (details ?? null) as never,
  });
}

/** Conversion en devise de base (USD) : taux = unités de la devise par 1 USD (1 pour USD). */
export const toUsd = (amount: number, fxRate: number) => Math.round(((amount / (fxRate || 1)) + Number.EPSILON) * 100) / 100;

/** Verrouille les produits (ordre déterministe) pour sérialiser les mouvements de stock concurrents. */
export async function lockProducts(tx: Tx, tenantId: string, ids: string[]) {
  const uniq = [...new Set(ids)].sort();
  for (const id of uniq) {
    await tx.execute(sql`select id from products where id = ${id} and tenant_id = ${tenantId} for update`);
  }
}

/**
 * Schéma de modification partielle : un champ absent reste absent. `.partial()` seul appliquerait les valeurs par
 * défaut de la création et effacerait, par exemple, les prix d'un produit que l'on désactive.
 * `null` vide le champ : retour à la valeur par défaut s'il en a une, sinon effacement s'il est facultatif.
 */
type NoDefault<T> = T extends z.ZodDefault<infer I> ? I : T;
type PatchShape<S extends z.ZodRawShape> = { [K in keyof S]: z.ZodOptional<NoDefault<S[K]> extends z.ZodType ? NoDefault<S[K]> : never> };
const patchField = (f: z.ZodType): z.ZodType => {
  if (f instanceof z.ZodDefault) { const start = f.parse(undefined); return z.preprocess((v) => (v === null ? start : v), f.unwrap() as z.ZodType); }
  return f instanceof z.ZodOptional && !f.safeParse(null).success ? z.nullable(f.unwrap() as z.ZodType) : f;
};
export function patchOf<S extends z.ZodRawShape>(schema: z.ZodObject<S>): z.ZodObject<PatchShape<S>> {
  return z.object(Object.fromEntries(Object.entries(schema.shape).map(([k, f]) => [k, z.optional(patchField(f as z.ZodType))]))) as unknown as z.ZodObject<PatchShape<S>>;
}
