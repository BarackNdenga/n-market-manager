/** Diagnostic de configuration (§43) : signale ce qui manque réellement, explique et indique la correction. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newTenant, purgeTenant, uid } from "../helpers";
import { db } from "@/db";
import { accounts, tenants, users } from "@/db/schema";
import { eq } from "drizzle-orm";
import * as admin from "@/server/modules/admin";
import * as acc from "@/server/modules/accounting";
import * as master from "@/server/modules/master";
import * as fin from "@/server/modules/finance";
import { configurationDiagnostic } from "@/server/modules/diagnostic";

let t: Awaited<ReturnType<typeof newTenant>>;
const keys = async () => (await configurationDiagnostic(t.ctx)).issues.map((i) => i.key);
beforeAll(async () => { t = await newTenant("Diagnostic"); });
afterAll(async () => { await purgeTenant(t.tenantId); });

describe("Diagnostic de configuration", () => {
  it("chaque anomalie porte une explication, une correction et un lien", async () => {
    const d = await configurationDiagnostic(t.ctx);
    expect(d.issues.length).toBeGreaterThan(0);
    for (const i of d.issues) { expect(i.why.length).toBeGreaterThan(10); expect(i.fix.length).toBeGreaterThan(10); expect(i.href).toMatch(/^\//); }
    expect(d.counts.error + d.counts.warning + d.counts.info).toBe(d.issues.length);
  });
  it("l'identité légale manquante disparaît une fois renseignée", async () => {
    expect(await keys()).toContain("company.identity");
    await admin.updateSettings(t.ctx, admin.settingsSchema.parse({ legalName: "Société SARLU", address: "Kinshasa", phone: "0810000000", taxInfo: { rccm: "R", idnat: "I", nif: "N" } }));
    expect(await keys()).not.toContain("company.identity");
  });
  it("l'absence de compte de trésorerie actif disparaît à la création d'une caisse", async () => {
    await db.update(accounts).set({ active: false }).where(eq(accounts.tenantId, t.tenantId)); // l'entreprise naît avec deux caisses
    expect(await keys()).toContain("finance.accounts");
    await fin.createAccount(t.ctx, fin.accountSchema.parse({ name: "Caisse", type: "cash", currency: "USD", openingBalance: 10 }));
    expect(await keys()).not.toContain("finance.accounts");
  });
  it("signale un solde d'ouverture sans écriture, puis plus rien après la reprise", async () => {
    expect(await keys()).not.toContain("accounting.openings");
    await db.insert(accounts).values({ tenantId: t.tenantId, workspaceId: t.workspaceId, name: "Ancienne caisse", type: "cash", currency: "USD", openingBalance: "50" });
    expect(await keys()).toContain("accounting.openings");
    await acc.postMissingOpenings(t.ctx);
    expect(await keys()).not.toContain("accounting.openings");
  });
  it("signale un produit fini vendu sous son coût ou sans recette", async () => {
    const p = await master.createProduct(t.ctx, master.productSchema.parse({ name: `Jus ${uid()}`, sku: uid(), kind: "finished", salePrice: 2, costPrice: 5 }));
    const k = await keys();
    expect(k).toContain("products.below_cost"); expect(k).toContain("products.no_recipe");
    await master.updateProduct(t.ctx, p.id, master.productPatchSchema.parse({ salePrice: 9 }));
    expect(await keys()).not.toContain("products.below_cost");
  });
  it("signale un marketeur sans règle de commission", async () => {
    expect(await keys()).not.toContain("marketers.unconfigured");
    await db.insert(users).values({ tenantId: t.tenantId, workspaceId: t.workspaceId, email: `m-${uid()}@test.local`, name: "Agent", passwordHash: "x", role: "marketer" });
    expect(await keys()).toContain("marketers.unconfigured");
  });
  it("prévient qu'un paramètre enregistré autrefois n'a aucun effet", async () => {
    expect(await keys()).not.toContain("settings.inactive");
    const [row] = await db.select().from(tenants).where(eq(tenants.id, t.tenantId));
    await db.update(tenants).set({ operationalConfig: { ...row.operationalConfig, priceRounding: "cdf_500" } }).where(eq(tenants.id, t.tenantId));
    expect(await keys()).toContain("settings.inactive");
  });
});
