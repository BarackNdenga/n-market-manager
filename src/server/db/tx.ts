/** Accès transactionnel isolé par entreprise et espace administrateur (RLS PostgreSQL). */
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

/** Exécute `fn` dans un tenant et un espace admin (rôle non-superuser + RLS obligatoire). */
export async function withTenant<T>(tenantId: string, workspaceId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const rls = await ensureHardening();
  if (!rls) throw new Error("Sécurité base de données indisponible : opération refusée (RLS non activé).");
  return db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL ROLE nmarket_app`);
    await tx.execute(sql`select set_config('app.tenant_id', ${tenantId}, true)`);
    await tx.execute(sql`select set_config('app.workspace_id', ${workspaceId}, true)`);
    return fn(tx);
  });
}

/** Transaction plateforme (tables users/tenants/sessions, hors RLS métier). */
export async function withPlatform<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(fn);
}
