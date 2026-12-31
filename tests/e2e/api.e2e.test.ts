/** E2E : parcours complet via l'API REST (routage, session, RBAC, validation, exports, isolation, concurrence). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handleRequest } from "@/server/api/router";
import "@/server/api/routes";
import { newTenant, purgeTenant, PASSWORD, uid } from "../helpers";
import { createUser } from "@/server/modules/admin";

const BASE = "http://localhost:3000";
let A: Awaited<ReturnType<typeof newTenant>>, B: Awaited<ReturnType<typeof newTenant>>;
let adminCookie = "", cashierCookie = "", bCookie = "";

async function call(method: string, path: string, opts: { cookie?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  const req = new Request(`${BASE}/api${path}`, {
    method, headers: { "content-type": "application/json", host: "localhost:3000", ...(opts.cookie ? { cookie: opts.cookie } : {}), ...opts.headers },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const res = await handleRequest(req, path.split("?")[0].split("/").filter(Boolean));
  return res;
}
const json = async (r: Response) => (await r.json()) as Record<string, any>;  
async function login(email: string) {
  const r = await call("POST", "/auth/login", { body: { email, password: PASSWORD } });
  expect(r.status).toBe(200);
  return (r.headers.get("set-cookie") ?? "").split(";")[0];
}

beforeAll(async () => {
  A = await newTenant("E2E-A"); B = await newTenant("E2E-B");
  const email = `caisse-${uid()}@test.local`;
  await createUser(A.ctx, { name: "Caissier Test", email, role: "cashier", password: PASSWORD });
  adminCookie = await login(A.email); cashierCookie = await login(email); bCookie = await login(B.email);
});
afterAll(async () => { await purgeTenant(A.tenantId); await purgeTenant(B.tenantId); });

describe("Authentification", () => {
  it("ne propose aucune création de compte publique", async () => {
    expect((await call("POST", "/setup", { body: {} })).status).toBe(404);
  });
  it("refuse les identifiants invalides et l'absence de session", async () => {
    expect((await call("POST", "/auth/login", { body: { email: A.email, password: "mauvais-mot-de-passe" } })).status).toBe(401);
    expect((await call("GET", "/products")).status).toBe(401);
  });
  it("le cookie de session est HttpOnly et SameSite", async () => {
    const r = await call("POST", "/auth/login", { body: { email: A.email, password: PASSWORD } });
    const c = r.headers.get("set-cookie") ?? "";
    expect(c).toMatch(/HttpOnly/i); expect(c).toMatch(/SameSite=Lax/i);
  });
  it("les mots de passe sont hachés en Argon2id", async () => {
    const { db } = await import("@/db"); const { users } = await import("@/db/schema"); const { eq } = await import("drizzle-orm");
    const [u] = await db.select().from(users).where(eq(users.email, A.email));
    expect(u.passwordHash.startsWith("$argon2id$")).toBe(true);
  });
  it("/auth/me renvoie l'utilisateur et ses permissions", async () => {
    const me = await json(await call("GET", "/auth/me", { cookie: cashierCookie }));
    expect(me.user.role).toBe("cashier"); expect(me.user.permissions).toContain("sales.create");
  });
  it("rejette une requête modifiante inter-sites (CSRF)", async () => {
    const r = await call("POST", "/products", { cookie: adminCookie, body: { name: "X", sku: "CSRF" }, headers: { origin: "https://evil.example" } });
    expect(r.status).toBe(403);
  });
});

describe("Permissions (RBAC) — test 17", () => {
  it("le caissier ne peut ni créer de produit, ni gérer les utilisateurs, ni produire", async () => {
    expect((await call("POST", "/products", { cookie: cashierCookie, body: { name: "Interdit", sku: "NOPE" } })).status).toBe(403);
    expect((await call("GET", "/admin/users", { cookie: cashierCookie })).status).toBe(403);
    expect((await call("POST", "/productions", { cookie: cashierCookie, body: {} })).status).toBe(403);
    expect((await call("GET", "/accounting/chart", { cookie: cashierCookie })).status).toBe(403);
  });
  it("la configuration des permissions d'un rôle est effective immédiatement", async () => {
    expect((await call("GET", "/reports/summary", { cookie: cashierCookie })).status).toBe(403);
    const r = await call("PUT", "/admin/roles/cashier", { cookie: adminCookie, body: { permissions: ["reports.view", "sales.view", "sales.create", "products.view", "customers.view"] } });
    expect(r.status).toBe(200);
    expect((await call("GET", "/reports/summary", { cookie: cashierCookie })).status).toBe(200);
  });
  it("seul l'administrateur de l'entreprise peut créer un compte", async () => {
    expect((await call("PUT", "/admin/roles/cashier", { cookie: adminCookie, body: { permissions: ["users.manage"] } })).status).toBe(200);
    const denied = await call("POST", "/admin/users", { cookie: cashierCookie, body: { name: "Compte refusé", email: `refuse-${uid()}@test.local`, role: "sales", password: PASSWORD } });
    expect(denied.status).toBe(403);
    const allowed = await call("POST", "/admin/users", { cookie: adminCookie, body: { name: "Compte créé", email: `cree-${uid()}@test.local`, role: "sales", password: PASSWORD } });
    expect(allowed.status).toBe(200);
  });
  it("un super administrateur n'accède pas aux données métier d'une entreprise", async () => {
    const { db } = await import("@/db"); const { users } = await import("@/db/schema"); const { hashPassword } = await import("@/server/auth/auth");
    const email = `super-${uid()}@test.local`;
    await db.insert(users).values({ email, name: "Super", passwordHash: await hashPassword(PASSWORD), role: "super_admin" });
    const c = await login(email);
    expect((await call("GET", "/products", { cookie: c })).status).toBe(403);
    expect((await call("GET", "/platform/tenants", { cookie: c })).status).toBe(200);
    expect((await call("GET", "/platform/tenants", { cookie: adminCookie })).status).toBe(403);
    await db.delete(users).where((await import("drizzle-orm")).eq(users.email, email));
  });
});

describe("Invitations coadministrateur", () => {
  it("crée un lien à usage unique et permet au destinataire de choisir son mot de passe", async () => {
    const email = `coadmin-${uid()}@test.local`;
    const created = await call("POST", "/admin/admin-invitations", { cookie: adminCookie, body: { name: "Co-administratrice", email, role: "company_admin" } });
    expect(created.status).toBe(200);
    const invitation = await json(created);
    expect(invitation.token).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    const preview = await json(await call("GET", `/auth/admin-invitations/${invitation.token}`));
    expect(preview.email).toBe(email);
    expect(preview.company).toContain("E2E-A");
    const accepted = await call("POST", "/auth/admin-invitations/accept", { body: { token: invitation.token, password: PASSWORD } });
    expect(accepted.status).toBe(200);
    expect((await call("POST", "/auth/admin-invitations/accept", { body: { token: invitation.token, password: PASSWORD } })).status).toBe(404);
    const cookie = await login(email);
    const me = await json(await call("GET", "/auth/me", { cookie }));
    expect(me.user.role).toBe("company_admin");
    expect(me.user.permissions).toContain("users.manage");
    expect(me.user.workspaceId).not.toBe(A.workspaceId);
    const own = await json(await call("POST", "/products", { cookie, body: { name: "Produit Co-admin", sku: `CA-${uid()}` } }));
    expect(own.id).toBeTruthy();
    expect((await json(await call("GET", "/products", { cookie: adminCookie }))).some((p: { id: string }) => p.id === own.id)).toBe(false);
    expect((await call("PATCH", `/products/${own.id}`, { cookie: adminCookie, body: { name: "Modification inter-espace" } })).status).toBe(404);
  });
  it("limite le marketeur à ses propres ventes et clients, et lui refuse les finances", async () => {
    const email = `marketer-${uid()}@test.local`;
    const created = await call("POST", "/admin/admin-invitations", { cookie: adminCookie, body: { name: "Market", email, role: "marketer" } });
    expect(created.status).toBe(200);
    const invitation = await json(created);
    const preview = await json(await call("GET", `/auth/admin-invitations/${invitation.token}`));
    expect(preview.role).toBe("marketer");
    expect((await call("POST", "/auth/admin-invitations/accept", { body: { token: invitation.token, password: PASSWORD } })).status).toBe(200);
    const cookie = await login(email);
    expect((await call("GET", "/products", { cookie })).status).toBe(200);
    // L'entreprise a un client et une vente : le marketeur ne voit ni l'un ni l'autre.
    const other = await json(await call("POST", "/customers", { cookie: adminCookie, body: { name: `Client maison ${uid()}` } }));
    const mine = await json(await call("POST", "/customers", { cookie, body: { name: `Client du marketeur ${uid()}` } }));
    const visible = await call("GET", "/customers", { cookie });
    expect(visible.status).toBe(200);
    const ids = (await json(visible)).map((c: { id: string }) => c.id);
    expect(ids).toEqual([mine.id]); expect(ids).not.toContain(other.id);
    const sales = await call("GET", "/sales", { cookie });
    expect(sales.status).toBe(200); expect(await json(sales)).toEqual([]);
    // Pour encaisser il choisit un compte, mais ne voit aucun solde ni aucune opération.
    const accounts = await json(await call("GET", "/finance/accounts", { cookie }));
    expect(accounts.every((a: object) => !("balance" in a) && !("openingBalance" in a) && !("balanceUsd" in a))).toBe(true);
    for (const path of ["/finance/transactions", "/finance/expenses", "/accounting/chart", "/purchase-orders"]) expect((await call("GET", path, { cookie })).status, path).toBe(403);
  });
  it("rattache un compte historique en quarantaine seulement après acceptation d’une invitation", async () => {
    const { db } = await import("@/db");
    const { users } = await import("@/db/schema");
    const { hashPassword } = await import("@/server/auth/auth");
    const email = `legacy-${uid()}@test.local`;
    await db.insert(users).values({ tenantId: A.tenantId, workspaceId: null, email, name: "Compte historique", passwordHash: await hashPassword(PASSWORD), role: "sales" });
    const created = await call("POST", "/admin/admin-invitations", { cookie: adminCookie, body: { name: "Compte réaffecté", email, role: "marketer" } });
    expect(created.status).toBe(200);
    const invitation = await json(created);
    expect((await call("POST", "/auth/admin-invitations/accept", { body: { token: invitation.token, password: PASSWORD } })).status).toBe(200);
    const cookie = await login(email);
    const me = await json(await call("GET", "/auth/me", { cookie }));
    expect(me.user.role).toBe("marketer");
    expect(me.user.workspaceId).toBe(A.workspaceId);
    expect((await call("GET", "/finance/transactions", { cookie })).status).toBe(403); // les droits de l'ancien poste « ventes » sont perdus
  });
  it("refuse la création directe d'un compte administrateur par l'ancienne route", async () => {
    const r = await call("POST", "/admin/users", { cookie: adminCookie, body: { name: "À inviter", email: `direct-${uid()}@test.local`, role: "company_admin", password: PASSWORD } });
    expect(r.status).toBe(400);
  });
});

describe("Parcours API", () => {
  let jam = "", sugar = "", cash = "", customer = "", saleId = "";
  it("crée produits, compte et réceptionne un achat", async () => {
    sugar = (await json(await call("POST", "/products", { cookie: adminCookie, body: { name: "Sucre", sku: "S1", kind: "raw_material", unit: "kg" } }))).id;
    jam = (await json(await call("POST", "/products", { cookie: adminCookie, body: { name: "Jus", sku: "J1", kind: "finished", salePrice: 2 } }))).id;
    expect((await call("POST", "/products", { cookie: adminCookie, body: { name: "Jus 2", sku: "j1" } })).status).toBe(409);
    expect((await call("POST", "/products", { cookie: adminCookie, body: { name: "", sku: "" } })).status).toBe(400);
    cash = (await json(await call("POST", "/finance/accounts", { cookie: adminCookie, body: { name: "Caisse", type: "cash", currency: "USD", openingBalance: 100 } }))).id;
    const sup = (await json(await call("POST", "/suppliers", { cookie: adminCookie, body: { name: "Frs" } }))).id;
    const po = await json(await call("POST", "/purchase-orders", { cookie: adminCookie, body: { supplierId: sup, items: [{ productId: sugar, qty: 50, unitPrice: 1 }] } }));
    const detail = await json(await call("GET", `/purchase-orders/${po.id}`, { cookie: adminCookie }));
    const rcv = await call("POST", `/purchase-orders/${po.id}/receive`, { cookie: adminCookie, body: { items: [{ orderItemId: detail.items[0].id, qty: 50 }] } });
    expect(rcv.status).toBe(200);
    const lv = await json(await call("GET", "/stock/levels", { cookie: adminCookie })) as unknown as { name: string; totalQty: number }[];
    expect(lv.find((l) => l.name === "Sucre")!.totalQty).toBe(50);
  });
  it("produit un lot approuvé puis vend en concurrence : jamais de stock négatif — double validation", async () => {
    // stock fini via ajustement tracé (le circuit complet de production est couvert par le test d'intégration)
    const adj = await call("POST", "/stock/adjust", { cookie: adminCookie, body: { type: "adjustment", productId: jam, qty: 100, reason: "Stock initial de démarrage", unitCost: 1 } });
    expect(adj.status).toBe(200);
    customer = (await json(await call("POST", "/customers", { cookie: adminCookie, body: { name: "Client X" } }))).id;
    const mk = (key: string) => call("POST", "/sales", { cookie: adminCookie, body: { customerId: customer, idempotencyKey: key, items: [{ productId: jam, qty: 60, unitPrice: 2 }], payment: { accountId: cash, amount: 120 } } });
    const results = await Promise.all([mk("k1"), mk("k2")]);
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([200, 400]);
    const lv = await json(await call("GET", "/stock/levels", { cookie: adminCookie })) as unknown as { name: string; totalQty: number }[];
    expect(lv.find((l) => l.name === "Jus")!.totalQty).toBe(40);
    const ok = results.find((r) => r.status === 200)!;
    saleId = (await json(ok)).id;
  });
  it("la même clé d'idempotence ne produit qu'une vente (requêtes concurrentes)", async () => {
    const mk = () => call("POST", "/sales", { cookie: adminCookie, body: { customerId: customer, idempotencyKey: "same", items: [{ productId: jam, qty: 5, unitPrice: 2 }], payment: { accountId: cash, amount: 10 } } });
    const rs = await Promise.all([mk(), mk(), mk()]);
    const bodies = await Promise.all(rs.map(json));
    expect(new Set(bodies.map((b) => b.id)).size).toBe(1);
    const lv = await json(await call("GET", "/stock/levels", { cookie: adminCookie })) as unknown as { name: string; totalQty: number }[];
    expect(lv.find((l) => l.name === "Jus")!.totalQty).toBe(35);
  });
  it("exports PDF et Excel via l'API — tests 18 et 19", async () => {
    const inv = await call("GET", `/sales/${saleId}/invoice.pdf`, { cookie: adminCookie });
    expect(inv.headers.get("content-type")).toBe("application/pdf");
    expect(Buffer.from(await inv.arrayBuffer()).subarray(0, 4).toString()).toBe("%PDF");
    const x = await call("GET", "/reports/sales/export?format=xlsx", { cookie: adminCookie });
    expect(x.headers.get("content-type")).toContain("spreadsheetml");
    expect(Buffer.from(await x.arrayBuffer()).subarray(0, 2).toString()).toBe("PK");
    const p = await call("GET", "/reports/sales/export?format=pdf", { cookie: adminCookie });
    expect(Buffer.from(await p.arrayBuffer()).subarray(0, 4).toString()).toBe("%PDF");
    expect((await call("GET", "/reports/sales/export?format=pdf", { cookie: cashierCookie })).status).toBe(403);
  });
  it("l'API d'une autre entreprise ne donne accès à aucune donnée (404/vide)", async () => {
    expect((await call("GET", `/sales/${saleId}`, { cookie: bCookie })).status).toBe(404);
    expect((await call("GET", `/sales/${saleId}/invoice.pdf`, { cookie: bCookie })).status).toBe(404);
    expect((await json(await call("GET", "/products", { cookie: bCookie }))) as unknown as unknown[]).toHaveLength(0);
    expect((await call("POST", `/sales/${saleId}/cancel`, { cookie: bCookie, body: { reason: "Tentative interdite" } })).status).toBe(404);
  });
  it("documente l'API en OpenAPI", async () => {
    expect((await call("GET", "/openapi.json")).status).toBe(401);
    const doc = await json(await call("GET", "/openapi.json", { cookie: adminCookie }));
    expect(doc.openapi).toBe("3.0.3"); expect(Object.keys(doc.paths).length).toBeGreaterThan(80);
  });
  it("la déconnexion invalide la session", async () => {
    const c = await login(A.email);
    expect((await call("GET", "/auth/me", { cookie: c })).status).toBe(200);
    await call("POST", "/auth/logout", { cookie: c });
    expect((await call("GET", "/auth/me", { cookie: c })).status).toBe(401);
  });
});
