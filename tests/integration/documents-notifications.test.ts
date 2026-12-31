import { inflateSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { newTenant, purgeTenant, uid, PASSWORD } from "../helpers";
import { withTenant } from "@/server/db/tx";
import * as admin from "@/server/modules/admin";
import * as fin from "@/server/modules/finance";
import * as master from "@/server/modules/master";
import * as notif from "@/server/modules/notifications";
import * as sales from "@/server/modules/sales";
import * as drafts from "@/server/modules/entry-drafts";
import * as acc from "@/server/modules/accounting";
import { adjustSchema, adjustStock } from "@/server/modules/stock";
import { invoicePdf } from "@/server/modules/exports";
import { settingsSchema } from "@/lib/settings-schema";
import { NOTIFICATION_TYPES } from "@/lib/notification-types";
import { DEFAULT_ROLE_PERMISSIONS } from "@/lib/permissions";
import { today, type Ctx } from "@/server/lib/core";

/** Texte affiché par un PDF de PDFKit (chaînes hexadécimales des flux compressés). */
const pdfText = (pdf: Buffer) => {
  let out = "", i = 0;
  while ((i = pdf.indexOf("stream\n", i)) >= 0) {
    if (pdf.subarray(i - 3, i).toString() === "end") { i += 7; continue; }
    const end = pdf.indexOf("endstream", i);
    try { out += [...inflateSync(pdf.subarray(i + 7, end)).toString("latin1").matchAll(/<([0-9a-f]+)>/g)].map((m) => Buffer.from(m[1], "hex").toString("latin1")).join(""); } catch { /* image */ }
    i = end + 9;
  }
  return out;
};
const PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

let t: Awaited<ReturnType<typeof newTenant>>; let cash: string, product: string;
const set = (operationalConfig: object) => admin.updateSettings(t.ctx, settingsSchema.parse({ operationalConfig }));
const sell = (extra = {}) => sales.createSale(t.ctx, sales.saleSchema.parse({ items: [{ productId: product, qty: 1, unitPrice: 10 }], payment: { accountId: cash, amount: 10 }, ...extra }));
beforeAll(async () => {
  t = await newTenant("Docs"); cash = (await fin.createAccount(t.ctx, fin.accountSchema.parse({ name: "Caisse", type: "cash", currency: "USD", openingBalance: 1000 }))).id;
  product = (await master.createProduct(t.ctx, master.productSchema.parse({ sku: "D1", name: "Jus", unit: "L", salePrice: 10 }))).id;
  await adjustStock(t.ctx, adjustSchema.parse({ type: "opening", productId: product, qty: 100, unitCost: 1, reason: "Stock initial", expiryDate: "2099-01-01" }));
});
afterAll(async () => { await purgeTenant(t.tenantId); });

describe("Modèles de documents", () => {
  it("change le préfixe des nouveaux numéros sans casser la suite", async () => {
    const a = await sales.getSale(t.ctx, (await sell()).id!); await set({ documents: { prefixes: { invoice: "NM" } } }); const b = await sales.getSale(t.ctx, (await sell()).id!);
    const seq = (x: string | null) => Number(x!.split("-").at(-1));
    expect(a.sale.invoiceNumber).toMatch(/^FAC-/); expect(b.sale.invoiceNumber).toMatch(/^NM-/); expect(seq(b.sale.invoiceNumber)).toBe(seq(a.sale.invoiceNumber) + 1);
  });
  it("imprime le logo, les conditions et le pied de page choisis", async () => {
    const id = (await sell()).id!; const before = await invoicePdf(t.ctx, id);
    await set({ documents: { logo: PIXEL, terms: "Paiement sous huit jours", footer: "Merci de votre visite" } });
    const pdf = await invoicePdf(t.ctx, id); expect(pdf.includes("/Subtype /Image")).toBe(true); expect(before.includes("/Subtype /Image")).toBe(false);
    expect(pdfText(pdf)).toContain("Paiement"); expect(pdfText(pdf)).toContain("Merci");
  });
  it("refuse un logo qui n'est pas une image, trop lourd, ou un préfixe invalide", () => {
    for (const documents of [{ logo: "data:text/html;base64,AAAA" }, { logo: `data:image/png;base64,${"A".repeat(300_000)}` }, { prefixes: { invoice: "fa c!" } }]) expect(settingsSchema.safeParse({ operationalConfig: { documents } }).success).toBe(false);
  });
});

describe("Centre de notifications", () => {
  const types = async (ctx: Ctx = t.ctx) => (await notif.listNotifications(ctx)).items.map((n) => n.type);
  let seller: Ctx;
  beforeAll(async () => {
    const u = await admin.createUser(t.ctx, admin.userCreateSchema.parse({ name: "Compta", email: `c-${uid()}@test.local`, role: "accountant", password: PASSWORD }));
    seller = { ...t.ctx, userId: u.id, userName: "Compta", role: "accountant", permissions: DEFAULT_ROLE_PERMISSIONS.accountant };
  });
  it("signale une facture impayée après le délai choisi", async () => {
    const customer = (await master.createCustomer(t.ctx, master.customerSchema.parse({ name: "Débiteur" }))).id;
    const s = await sell({ customerId: customer, payment: undefined });
    expect(await types()).not.toContain("invoice");
    await withTenant(t.tenantId, t.workspaceId, (tx) => tx.execute(sql`update sales set sale_date = ${today()}::date - 40 where id = ${s.id}`));
    await set({ receivableAlertDays: 0 }); expect(await types()).not.toContain("invoice");
    await set({ receivableAlertDays: 30 }); expect(await types()).toContain("invoice");
  });
  it("signale les validations en attente seulement à qui peut valider", async () => {
    await set({ entryApproval: "required" });
    await drafts.submitEntry(t.ctx, acc.manualEntrySchema.parse({ date: today(), label: "Régul", lines: [{ account: "605", debit: 1 }, { account: "571", credit: 1 }] }));
    expect(await types(seller)).toContain("approval"); expect(await types({ ...seller, permissions: ["sales.view"] })).not.toContain("approval");
  });
  it("chacun a ses propres lectures", async () => {
    await notif.markNotificationsRead(t.ctx);
    expect((await notif.listNotifications(t.ctx)).unread).toBe(0); expect((await notif.listNotifications(seller)).unread).toBeGreaterThan(0);
  });
  it("désactive un type, ou le réserve à certaines personnes", async () => {
    await notif.saveNotificationRules(t.ctx, { rules: [{ type: "invoice", enabled: false, userIds: [] }, { type: "approval", enabled: true, userIds: [t.ctx.userId] }] });
    expect(await types()).not.toContain("invoice"); expect(await types()).toContain("approval"); expect(await types(seller)).not.toContain("approval");
    const rules = await notif.listNotificationRules(t.ctx); expect(rules).toHaveLength(NOTIFICATION_TYPES.length); expect(rules.find((r) => r.type === "invoice")!.enabled).toBe(false);
    await expect(notif.saveNotificationRules(t.ctx, { rules: [{ type: "approval", enabled: true, userIds: [crypto.randomUUID()] }] })).rejects.toThrow(/personne/i);
  });
});
