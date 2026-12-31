/** Administration : entreprises (plateforme), utilisateurs, rôles configurables, paramètres, audit, initialisation. */
import { z } from "zod";
import { createHash, randomBytes } from "crypto";
import { and, asc, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { accounts, adminInvitations, adminWorkspaces, auditLogs, exchangeRates, glAccounts, journals, locations, rolePermissions, taxProfiles, tenants, users } from "@/db/schema";
import { ensureHardening, withTenant, type Tx } from "@/server/db/tx";
import { hashPassword } from "@/server/auth/auth";
import { AppError, audit, badRequest, conflict, notFound, num, today, type Ctx } from "@/server/lib/core";
import { ALL_PERMISSIONS, DEFAULT_ROLE_PERMISSIONS } from "@/lib/permissions";
import { settingsSchema } from "@/lib/settings-schema";
import { DEFAULT_GL, DEFAULT_JOURNALS } from "./accounting";

export const passwordSchema = z.string().min(10, "Mot de passe : 10 caractères minimum").regex(/[A-Za-z]/, "Au moins une lettre").regex(/\d/, "Au moins un chiffre");
const TENANT_ROLE_ENUM = z.enum(["company_admin", "direction", "production_manager", "sales", "cashier", "accountant", "trainer", "marketer", "stock_manager"]);

export async function seedTenantDefaults(tx: Tx, tenantId: string) {
  await tx.insert(locations).values({ tenantId, name: "Entrepôt principal", type: "warehouse", isMain: true });
  await tx.insert(accounts).values([
    { tenantId, name: "Caisse principale USD", type: "cash", currency: "USD" },
    { tenantId, name: "Caisse principale CDF", type: "cash", currency: "CDF" },
  ]);
  await tx.insert(glAccounts).values(DEFAULT_GL.map(([code, label, accountClass, type]) => ({ tenantId, code, label, accountClass, type })));
  await tx.insert(journals).values(DEFAULT_JOURNALS.map(([code, label]) => ({ tenantId, code, label })));
}

const slugify = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "entreprise";

export const tenantCreateSchema = z.object({
  name: z.string().min(2), country: z.string().default("CD"), fxRate: z.number().positive().default(2800),
  adminName: z.string().min(2), adminEmail: z.string().email(), adminPassword: passwordSchema,
});
async function createTenantInTransaction(tx: Tx, i: z.infer<typeof tenantCreateSchema>, passwordHash: string) {
  const email = i.adminEmail.trim().toLowerCase();
  if ((await tx.select({ id: users.id }).from(users).where(eq(users.email, email))).length) throw conflict("Cette adresse e-mail est déjà utilisée.");
  let slug = slugify(i.name);
  if ((await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.slug, slug))).length) slug = `${slug}-${Math.random().toString(36).slice(2, 6)}`;
  const [t] = await tx.insert(tenants).values({ name: i.name, slug, country: i.country, fxRate: String(i.fxRate) }).returning();
  const [u] = await tx.insert(users).values({ tenantId: t.id, email, name: i.adminName, passwordHash, role: "company_admin" }).returning();
  const [workspace] = await tx.insert(adminWorkspaces).values({ tenantId: t.id, ownerAdminId: u.id }).returning({ id: adminWorkspaces.id });
  await tx.update(users).set({ workspaceId: workspace.id }).where(eq(users.id, u.id));
  await tx.execute(sql`select set_config('app.tenant_id', ${t.id}, true)`);
  await tx.execute(sql`select set_config('app.workspace_id', ${workspace.id}, true)`);
  await seedTenantDefaults(tx, t.id);
  await tx.insert(taxProfiles).values({
    tenantId: t.id, legalName: i.name, legalForm: "SARLU", regimeStatus: "pending_verification",
    accountingCurrency: "CDF", commercialCurrencies: ["USD", "CDF"],
    activities: ["Production agroalimentaire", "Transformation", "Commercialisation", "Formation", "Accompagnement"],
    nifStatus: "in_progress", vatStatus: "pending_verification", primaryAdminId: u.id,
  });
  await tx.insert(auditLogs).values({ tenantId: t.id, workspaceId: workspace.id, userId: u.id, userName: i.adminName, action: "create", entity: "tenant", entityId: t.id });
  return { tenant: t, admin: { id: u.id, email: u.email }, workspaceId: workspace.id };
}
export async function createTenant(i: z.infer<typeof tenantCreateSchema>) {
  const passwordHash = await hashPassword(i.adminPassword);
  return db.transaction((tx) => createTenantInTransaction(tx, i, passwordHash));
}

export async function listTenants() {
  const r = await db.execute(sql`
    select t.id, t.name, t.slug, t.country, t.active, t.created_at,
      (select count(*)::int from users u where u.tenant_id = t.id) as users
    from tenants t order by t.created_at desc`);
  return r.rows;
}
export async function setTenantActive(id: string, active: boolean) {
  const [t] = await db.update(tenants).set({ active }).where(eq(tenants.id, id)).returning();
  if (!t) throw notFound();
  return t;
}

export async function needsSetup() {
  const r = await db.execute(sql`select count(*)::int as n from users`);
  return Number((r.rows[0] as { n: number }).n) === 0;
}
export const setupSchema = z.object({
  ownerName: z.string().min(2), ownerEmail: z.string().email(), ownerPassword: passwordSchema,
  companyName: z.string().min(2), fxRate: z.number().positive().default(2800),
  adminName: z.string().min(2), adminEmail: z.string().email(), adminPassword: passwordSchema,
});
export async function runSetup(i: z.infer<typeof setupSchema>) {
  const ownerEmail = i.ownerEmail.trim().toLowerCase();
  const adminEmail = i.adminEmail.trim().toLowerCase();
  if (ownerEmail === adminEmail) throw badRequest("Les adresses e-mail du propriétaire de la plateforme et de l'administrateur doivent être différentes.");
  const [ownerHash, adminHash] = await Promise.all([hashPassword(i.ownerPassword), hashPassword(i.adminPassword)]);
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(780042684)`);
    const result = await tx.execute(sql`select count(*)::int as n from users`);
    if (Number((result.rows[0] as { n: number }).n) !== 0) throw new AppError("L'initialisation a déjà été effectuée.", 409, "CONFLICT");
    await tx.insert(users).values({ email: ownerEmail, name: i.ownerName, passwordHash: ownerHash, role: "super_admin" });
    return createTenantInTransaction(tx, { name: i.companyName, country: "CD", fxRate: i.fxRate, adminName: i.adminName, adminEmail, adminPassword: i.adminPassword }, adminHash);
  });
}

// ───────────── Utilisateurs de l'entreprise ─────────────
const publicUser = { id: users.id, name: users.name, email: users.email, role: users.role, active: users.active, lastLoginAt: users.lastLoginAt, createdAt: users.createdAt };
export async function listUsers(ctx: Ctx) {
  return db.select(publicUser).from(users).where(and(eq(users.tenantId, ctx.tenantId), eq(users.workspaceId, ctx.workspaceId))).orderBy(asc(users.name));
}
export const userCreateSchema = z.object({ name: z.string().min(2), email: z.string().email(), role: TENANT_ROLE_ENUM, password: passwordSchema });
export async function createUser(ctx: Ctx, i: z.infer<typeof userCreateSchema>) {
  if (ctx.role !== "company_admin") throw new AppError("Seul l'administrateur de l'entreprise peut créer un compte.", 403, "FORBIDDEN");
  if (i.role === "company_admin") throw badRequest("Pour ajouter un coadministrateur, utilisez le bouton « Inviter un administrateur ».");
  const email = i.email.trim().toLowerCase();
  const passwordHash = await hashPassword(i.password);
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    if ((await tx.select({ id: users.id }).from(users).where(eq(users.email, email))).length) throw conflict("Cette adresse e-mail est déjà utilisée.");
    const [u] = await tx.insert(users).values({ tenantId: ctx.tenantId, workspaceId: ctx.workspaceId, email, name: i.name, passwordHash, role: i.role }).returning(publicUser);
    await audit(tx, ctx, "create", "user", u.id, { email, role: i.role });
    return u;
  });
}

const invitationTokenHash = (token: string) => createHash("sha256").update(token).digest("hex");
async function readInvitationByToken(tokenHash: string) {
  if (!(await ensureHardening())) throw new AppError("Sécurité de la base indisponible.", 503, "SECURITY_UNAVAILABLE");
  return db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL ROLE nmarket_app`);
    await tx.execute(sql`select set_config('app.invitation_token_hash', ${tokenHash}, true)`);
    const [invitation] = await tx.select({ id: adminInvitations.id, email: adminInvitations.email, name: adminInvitations.name,
      tenantId: adminInvitations.tenantId, workspaceId: adminInvitations.workspaceId, role: adminInvitations.invitedRole,
      company: tenants.name, expiresAt: adminInvitations.expiresAt, acceptedAt: adminInvitations.acceptedAt })
      .from(adminInvitations).innerJoin(tenants, eq(tenants.id, adminInvitations.tenantId))
      .where(eq(adminInvitations.tokenHash, tokenHash));
    return invitation;
  });
}
export const adminInvitationSchema = z.object({ name: z.string().trim().min(2), email: z.string().trim().email(), role: TENANT_ROLE_ENUM });
async function requirePrimaryAdmin(tx: Tx, ctx: Ctx) {
  const [profile] = await tx.select({ primaryAdminId: taxProfiles.primaryAdminId }).from(taxProfiles).where(eq(taxProfiles.tenantId, ctx.tenantId));
  if (ctx.role !== "company_admin" || profile?.primaryAdminId !== ctx.userId) {
    throw new AppError("Seul l'administrateur principal peut inviter un coadministrateur.", 403, "FORBIDDEN");
  }
}
export async function createAdminInvitation(ctx: Ctx, input: z.infer<typeof adminInvitationSchema>) {
  const email = input.email.trim().toLowerCase();
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    if (ctx.role !== "company_admin") throw new AppError("Seul un administrateur peut inviter des membres.", 403, "FORBIDDEN");
    if (input.role === "company_admin") await requirePrimaryAdmin(tx, ctx);
    const [existing] = await tx.select({ id: users.id, tenantId: users.tenantId }).from(users).where(eq(users.email, email));
    if (existing && existing.tenantId !== ctx.tenantId) throw conflict("Cette adresse e-mail est déjà rattachée à une autre entreprise.");
    const [pending] = await tx.select({ id: adminInvitations.id }).from(adminInvitations)
      .where(and(eq(adminInvitations.tenantId, ctx.tenantId), eq(adminInvitations.workspaceId, ctx.workspaceId), eq(adminInvitations.email, email), isNull(adminInvitations.acceptedAt), gt(adminInvitations.expiresAt, new Date())));
    if (pending) throw conflict("Une invitation encore valide existe déjà pour cette adresse e-mail.");
    await tx.insert(adminInvitations).values({ tenantId: ctx.tenantId, workspaceId: ctx.workspaceId, email, name: input.name.trim(), invitedRole: input.role, tokenHash: invitationTokenHash(token), invitedBy: ctx.userId, expiresAt });
    await audit(tx, ctx, "invite", "admin_invitation", email, { email, role: input.role, expiresAt: expiresAt.toISOString() });
    return { token, email, role: input.role, expiresAt };
  });
}
export async function getAdminInvitation(token: string) {
  const invitation = await readInvitationByToken(invitationTokenHash(token));
  if (!invitation || invitation.acceptedAt || invitation.expiresAt <= new Date()) throw notFound("Ce lien d'invitation est invalide, expiré ou déjà utilisé.");
  return { email: invitation.email, name: invitation.name, role: invitation.role, company: invitation.company, expiresAt: invitation.expiresAt };
}
export const acceptAdminInvitationSchema = z.object({ token: z.string().min(32).max(128), password: passwordSchema });
export async function acceptAdminInvitation(input: z.infer<typeof acceptAdminInvitationSchema>) {
  const tokenHash = invitationTokenHash(input.token);
  const passwordHash = await hashPassword(input.password);
  const candidate = await readInvitationByToken(tokenHash);
  if (!candidate) throw notFound("Ce lien d'invitation est invalide, expiré ou déjà utilisé.");
  if (!candidate.workspaceId) throw notFound("L’espace associé à cette invitation n’est plus disponible.");
  return withTenant(candidate.tenantId, candidate.workspaceId, async (tx) => {
    const [invitation] = await tx.update(adminInvitations).set({ acceptedAt: new Date() })
      .where(and(eq(adminInvitations.tokenHash, tokenHash), isNull(adminInvitations.acceptedAt), gt(adminInvitations.expiresAt, new Date())))
      .returning({ id: adminInvitations.id, tenantId: adminInvitations.tenantId, workspaceId: adminInvitations.workspaceId, email: adminInvitations.email, name: adminInvitations.name, role: adminInvitations.invitedRole });
    if (!invitation) throw notFound("Ce lien d'invitation est invalide, expiré ou déjà utilisé.");
    if (!invitation.workspaceId) throw notFound("L’espace associé à cette invitation n’est plus disponible.");
    const inviterWorkspaceId = invitation.workspaceId;
    const [existing] = await tx.select().from(users).where(eq(users.email, invitation.email));
    let userId: string;
    let memberWorkspaceId: string;
    if (existing) {
      if (existing.tenantId !== invitation.tenantId) throw conflict("Cette adresse e-mail est déjà rattachée à une autre entreprise.");
      if ((existing.workspaceId && existing.workspaceId !== inviterWorkspaceId) || invitation.role === "company_admin") throw conflict("Cette adresse est déjà rattachée à un autre profil. Utilisez une nouvelle adresse pour ce poste.");
      userId = existing.id;
      memberWorkspaceId = inviterWorkspaceId;
      await tx.update(users).set({ workspaceId: inviterWorkspaceId, name: invitation.name, passwordHash, role: invitation.role, active: true, failedAttempts: 0, lockedUntil: null })
        .where(eq(users.id, userId));
    } else {
      const [createdUser] = await tx.insert(users).values({ tenantId: invitation.tenantId, workspaceId: inviterWorkspaceId, email: invitation.email, name: invitation.name, passwordHash, role: invitation.role }).returning({ id: users.id });
      userId = createdUser.id;
      memberWorkspaceId = invitation.workspaceId;
      if (invitation.role === "company_admin") {
        const [workspace] = await tx.insert(adminWorkspaces).values({ tenantId: invitation.tenantId, ownerAdminId: userId }).returning({ id: adminWorkspaces.id });
        memberWorkspaceId = workspace.id;
        await tx.update(users).set({ workspaceId: workspace.id }).where(eq(users.id, userId));
      }
    }
    const actor: Ctx = { tenantId: invitation.tenantId, workspaceId: memberWorkspaceId, userId, userName: invitation.name, role: invitation.role, permissions: invitation.role === "company_admin" ? ALL_PERMISSIONS : (DEFAULT_ROLE_PERMISSIONS[invitation.role as keyof typeof DEFAULT_ROLE_PERMISSIONS] ?? []) };
    await tx.execute(sql`select set_config('app.workspace_id', ${memberWorkspaceId}, true)`);
    await audit(tx, actor, "accept_invitation", "admin_invitation", invitation.id, { email: invitation.email, role: invitation.role });
    return { ok: true, email: invitation.email, company: (await tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, invitation.tenantId)))[0]?.name };
  });
}
export const userUpdateSchema = z.object({
  name: z.string().min(2).optional(), role: TENANT_ROLE_ENUM.optional(), active: z.boolean().optional(), password: passwordSchema.optional(),
});
export async function updateUser(ctx: Ctx, id: string, i: z.infer<typeof userUpdateSchema>) {
  const passwordHash = i.password ? await hashPassword(i.password) : undefined;
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [target] = await tx.select().from(users).where(and(eq(users.id, id), eq(users.tenantId, ctx.tenantId), eq(users.workspaceId, ctx.workspaceId)));
    if (!target) throw notFound("Utilisateur introuvable");
    if (target.role === "company_admin" && i.role && i.role !== "company_admin") throw badRequest("Le poste d’administrateur est lié à son espace. Désactivez ce compte et invitez un nouveau membre au poste souhaité.");
    if (i.role === "company_admin" && target.role !== "company_admin") throw badRequest("Pour créer un espace administrateur séparé, envoyez une invitation au poste coadministrateur.");
    if (i.role === "company_admin" && target.role !== "company_admin") await requirePrimaryAdmin(tx, ctx);
    if ((target.role === "company_admin" || i.role === "company_admin") && ctx.role !== "company_admin") throw new AppError("Seul un administrateur peut modifier un administrateur.", 403, "FORBIDDEN");
    if (id === ctx.userId && (i.active === false || (i.role && i.role !== target.role))) throw badRequest("Vous ne pouvez pas désactiver ou rétrograder votre propre compte.");
    const patch: Partial<typeof users.$inferInsert> = {};
    if (i.name) patch.name = i.name;
    if (i.role) patch.role = i.role;
    if (i.active !== undefined) patch.active = i.active;
    if (passwordHash) { patch.passwordHash = passwordHash; patch.failedAttempts = 0; patch.lockedUntil = null; }
    if (!Object.keys(patch).length) throw badRequest("Aucune modification.");
    const [u] = await tx.update(users).set(patch).where(eq(users.id, id)).returning(publicUser);
    const admins = await tx.select({ id: users.id }).from(users).where(and(eq(users.tenantId, ctx.tenantId), eq(users.workspaceId, ctx.workspaceId), eq(users.role, "company_admin"), eq(users.active, true)));
    if (!admins.length) throw badRequest("L'entreprise doit conserver au moins un administrateur actif.");
    await audit(tx, ctx, "update", "user", id, { ...i, password: i.password ? "***" : undefined });
    return u;
  });
}

// ───────────── Rôles configurables ─────────────
export async function getRoles(ctx: Ctx) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const rows = await tx.select().from(rolePermissions).where(and(eq(rolePermissions.tenantId, ctx.tenantId), eq(rolePermissions.workspaceId, ctx.workspaceId)));
    const out: Record<string, string[]> = {};
    for (const [role, perms] of Object.entries(DEFAULT_ROLE_PERMISSIONS)) out[role] = rows.find((r) => r.role === role)?.permissions ?? perms;
    out.company_admin = ALL_PERMISSIONS;
    return out;
  });
}
export const rolePermSchema = z.object({ permissions: z.array(z.string()) });
export async function setRolePermissions(ctx: Ctx, role: string, perms: string[]) {
  if (role === "company_admin") throw badRequest("Les permissions de l'administrateur ne sont pas modifiables.");
  if (!(role in DEFAULT_ROLE_PERMISSIONS)) throw notFound("Rôle inconnu");
  const bad = perms.filter((p) => !ALL_PERMISSIONS.includes(p));
  if (bad.length) throw badRequest(`Permissions inconnues : ${bad.join(", ")}`);
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    await tx.insert(rolePermissions).values({ tenantId: ctx.tenantId, workspaceId: ctx.workspaceId, role, permissions: perms })
      .onConflictDoUpdate({ target: [rolePermissions.tenantId, rolePermissions.workspaceId, rolePermissions.role], set: { permissions: perms } });
    await audit(tx, ctx, "update", "role_permissions", role, { count: perms.length });
    return { role, permissions: perms };
  });
}

// ───────────── Paramètres ─────────────
export async function getSettings(ctx: Ctx) {
  const [t] = await db.select().from(tenants).where(eq(tenants.id, ctx.tenantId));
  if (!t) throw notFound();
  return t;
}
export { settingsSchema };
/** Historise un taux. Le premier enregistrement conserve aussi l'ancien taux pour les dates antérieures. */
async function recordRate(tx: Tx, ctx: Ctx, previousRate: number, date: string, rate: number, note?: string | null) {
  await tx.insert(exchangeRates).values({ tenantId: ctx.tenantId, rateDate: "1970-01-01", rate: String(previousRate), note: "Taux en vigueur avant l'historique", createdBy: ctx.userId }).onConflictDoNothing();
  await tx.insert(exchangeRates).values({ tenantId: ctx.tenantId, rateDate: date, rate: String(rate), note: note ?? null, createdBy: ctx.userId })
    .onConflictDoUpdate({ target: [exchangeRates.tenantId, exchangeRates.rateDate], set: { rate: String(rate), note: note ?? null, createdBy: ctx.userId } });
}
export async function listExchangeRates(ctx: Ctx) {
  return withTenant(ctx.tenantId, ctx.workspaceId, (tx) => tx.select().from(exchangeRates).where(eq(exchangeRates.tenantId, ctx.tenantId)).orderBy(desc(exchangeRates.rateDate)).limit(100));
}
export async function updateSettings(ctx: Ctx, i: z.infer<typeof settingsSchema>) {
  const patch: Partial<typeof tenants.$inferInsert> = {};
  if (i.name) patch.name = i.name;
  for (const k of ["legalName", "address", "phone", "email"] as const) if (i[k] !== undefined) patch[k] = i[k] ?? null;
  if (i.taxInfo) patch.taxInfo = i.taxInfo;
  if (i.fxRate !== undefined) patch.fxRate = String(i.fxRate);
  if (i.profitTarget !== undefined) patch.profitTarget = String(i.profitTarget);
  if (i.expiryAlertDays !== undefined) patch.expiryAlertDays = i.expiryAlertDays;
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [before] = await tx.select().from(tenants).where(eq(tenants.id, ctx.tenantId)).for("update");
    if (!before) throw notFound();
    // Fusion : modifier un paramètre ne touche jamais aux autres.
    if (i.operationalConfig) {
      const documents = i.operationalConfig.documents && { ...before.operationalConfig?.documents, ...i.operationalConfig.documents, prefixes: { ...before.operationalConfig?.documents?.prefixes, ...i.operationalConfig.documents.prefixes } };
      patch.operationalConfig = { ...before.operationalConfig, ...i.operationalConfig, ...(documents ? { documents } : {}) };
    }
    if (!Object.keys(patch).length) throw badRequest("Aucune modification.");
    if (i.fxRate !== undefined && i.fxRate !== num(before.fxRate)) await recordRate(tx, ctx, num(before.fxRate), today(), i.fxRate);
    const [t] = await tx.update(tenants).set(patch).where(eq(tenants.id, ctx.tenantId)).returning();
    const previous = Object.fromEntries(Object.keys(patch).map((k) => [k, before[k as keyof typeof before]]));
    await audit(tx, ctx, "update", "settings", ctx.tenantId, { before: previous, after: i });
    return t;
  });
}

export async function listAudit(ctx: Ctx, limit = 200) {
  return withTenant(ctx.tenantId, ctx.workspaceId, (tx) => tx.select().from(auditLogs).where(and(eq(auditLogs.tenantId, ctx.tenantId), eq(auditLogs.workspaceId, ctx.workspaceId))).orderBy(desc(auditLogs.createdAt)).limit(limit));
}
