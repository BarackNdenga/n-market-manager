/** Authentification : Argon2id, sessions serveur (jeton haché SHA-256), verrouillage anti brute-force. */
import { hash, verify } from "@node-rs/argon2";
import { createHash, randomBytes } from "crypto";
import { and, eq, gt, sql } from "drizzle-orm";
import { db } from "@/db";
import { rolePermissions, sessions, tenants, users } from "@/db/schema";
import { withTenant } from "@/server/db/tx";
import { AppError, type Ctx } from "@/server/lib/core";
import { ALL_PERMISSIONS, DEFAULT_ROLE_PERMISSIONS, type Role, type SessionUser } from "@/lib/permissions";

export const SESSION_COOKIE = "nm_session";
const SESSION_HOURS = 12;
const MAX_ATTEMPTS = 5;
const LOCK_MINUTES = 15;

export const hashPassword = (pw: string) => hash(pw, { memoryCost: 19456, timeCost: 2, parallelism: 1 }); // Argon2id (défaut)
export const verifyPassword = (h: string, pw: string) => verify(h, pw).catch(() => false);
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

// Hash factice pour égaliser les temps de réponse quand l'utilisateur n'existe pas
let dummyHash: Promise<string> | null = null;

// Limitation de débit en mémoire par IP (complète le verrouillage par compte)
const hits = new Map<string, { n: number; reset: number }>();
export function rateLimit(key: string, max: number, windowMs: number) {
  const now = Date.now();
  const h = hits.get(key);
  if (!h || h.reset < now) { hits.set(key, { n: 1, reset: now + windowMs }); return; }
  h.n += 1;
  if (h.n > max) throw new AppError("Trop de tentatives. Réessayez plus tard.", 429, "RATE_LIMITED");
}

export async function loadPermissions(tenantId: string | null, workspaceId: string | null, role: string): Promise<string[]> {
  if (role === "super_admin") return ["platform.manage"];
  if (role === "company_admin" || !tenantId) return ALL_PERMISSIONS;
  if (!workspaceId) return [];
  const rows = await withTenant(tenantId, workspaceId, (tx) =>
    tx.select().from(rolePermissions).where(and(eq(rolePermissions.tenantId, tenantId), eq(rolePermissions.workspaceId, workspaceId), eq(rolePermissions.role, role))));
  const custom = rows[0]?.permissions;
  return custom ?? DEFAULT_ROLE_PERMISSIONS[role as Exclude<Role, "super_admin">] ?? [];
}

export async function login(email: string, password: string, ip: string, ua: string) {
  rateLimit(`login:${ip}`, 30, 15 * 60_000);
  const [u] = await db.select().from(users).where(eq(users.email, email.trim().toLowerCase())).limit(1);
  if (!u) {
    dummyHash ??= hashPassword("dummy-password-1");
    await verifyPassword(await dummyHash, password);
    throw new AppError("Identifiants invalides.", 401, "UNAUTHORIZED");
  }
  if (u.lockedUntil && u.lockedUntil > new Date()) throw new AppError("Compte temporairement verrouillé. Réessayez dans quelques minutes.", 423, "LOCKED");
  const ok = await verifyPassword(u.passwordHash, password);
  if (!ok) {
    const attempts = u.failedAttempts + 1;
    await db.update(users).set({
      failedAttempts: attempts >= MAX_ATTEMPTS ? 0 : attempts,
      lockedUntil: attempts >= MAX_ATTEMPTS ? new Date(Date.now() + LOCK_MINUTES * 60_000) : null,
    }).where(eq(users.id, u.id));
    throw new AppError("Identifiants invalides.", 401, "UNAUTHORIZED");
  }
  if (!u.active) throw new AppError("Compte désactivé. Contactez votre administrateur.", 403, "DISABLED");
  if (u.tenantId && !u.workspaceId) throw new AppError("Compte en quarantaine : aucun espace administrateur n’a pu être attribué de manière certaine. Contactez le support.", 403, "WORKSPACE_UNASSIGNED");
  if (u.tenantId) {
    const [t] = await db.select({ active: tenants.active }).from(tenants).where(eq(tenants.id, u.tenantId));
    if (!t?.active) throw new AppError("Entreprise suspendue. Contactez le support.", 403, "TENANT_DISABLED");
  }
  await db.update(users).set({ failedAttempts: 0, lockedUntil: null, lastLoginAt: new Date() }).where(eq(users.id, u.id));
  const token = randomBytes(32).toString("base64url");
  await db.insert(sessions).values({
    id: sha256(token), userId: u.id, tenantId: u.tenantId, workspaceId: u.workspaceId, ip, userAgent: ua.slice(0, 250),
    expiresAt: new Date(Date.now() + SESSION_HOURS * 3600_000),
  });
  return { token, maxAge: SESSION_HOURS * 3600 };
}

export async function logout(token: string) {
  await db.delete(sessions).where(eq(sessions.id, sha256(token)));
}

export type Auth = { user: SessionUser; ctx: Ctx | null };

export async function authFromToken(token: string | undefined | null): Promise<Auth | null> {
  if (!token) return null;
  const rows = await db
    .select({ u: users, tName: tenants.name, tActive: tenants.active, workspaceId: sessions.workspaceId })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .leftJoin(tenants, eq(tenants.id, users.tenantId))
    .where(and(eq(sessions.id, sha256(token)), gt(sessions.expiresAt, new Date())))
    .limit(1);
  const r = rows[0];
  if (!r || !r.u.active || (r.u.tenantId && !r.tActive)) return null;
  if (r.u.tenantId && (!r.u.workspaceId || !r.workspaceId || r.u.workspaceId !== r.workspaceId)) return null;
  const permissions = await loadPermissions(r.u.tenantId, r.u.workspaceId, r.u.role);
  const user: SessionUser = {
    id: r.u.id, name: r.u.name, email: r.u.email, role: r.u.role as Role,
    tenantId: r.u.tenantId, tenantName: r.tName ?? null, workspaceId: r.u.workspaceId, permissions,
  };
  const ctx: Ctx | null = r.u.tenantId
    ? { tenantId: r.u.tenantId, workspaceId: r.u.workspaceId!, userId: r.u.id, userName: r.u.name, role: r.u.role, permissions }
    : null;
  return { user, ctx };
}

export function readCookie(header: string | null, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return undefined;
}

export async function purgeExpiredSessions() {
  await db.delete(sessions).where(sql`${sessions.expiresAt} < now()`);
}
