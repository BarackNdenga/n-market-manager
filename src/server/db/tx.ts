/** Accès transactionnel isolé par entreprise (RLS PostgreSQL + tenant_id applicatif). */
import { sql } from "drizzle-orm";
import { db, pool } from "@/db";
import { applyHardening } from "@/db/hardening";

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const g = globalThis as typeof globalThis & { __nmHardening?: Promise<boolean> };

export function ensureHardening(): Promise<boolean> {
  if (!g.__nmHardening) {
    g.__nmHardening = applyHardening(pool)
      .then(() => true)
      .catch((e) => {
        console.error("[N-MARKET] Durcissement PostgreSQL impossible (RLS désactivé) :", e instanceof Error ? e.message : e);
        g.__nmHardening = undefined;
        return false;
      });
  }
  return g.__nmHardening;
}

/** Exécute `fn` dans une transaction PostgreSQL liée à un tenant (rôle non-superuser + RLS). */
export async function withTenant<T>(tenantId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const rls = await ensureHardening();
  return db.transaction(async (tx) => {
    if (rls) await tx.execute(sql`SET LOCAL ROLE nmarket_app`);
    await tx.execute(sql`select set_config('app.tenant_id', ${tenantId}, true)`);
    return fn(tx);
  });
}

/** Transaction plateforme (tables users/tenants/sessions, hors RLS métier). */
export async function withPlatform<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(fn);
}
