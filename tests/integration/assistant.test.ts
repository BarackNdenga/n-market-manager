import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newTenant, purgeTenant } from "../helpers";
import * as fin from "@/server/modules/finance";
import * as master from "@/server/modules/master";
import * as sales from "@/server/modules/sales";
import { ask, suggestions } from "@/server/modules/assistant";
import { globalSearch } from "@/server/modules/reports";
import { adjustSchema, adjustStock } from "@/server/modules/stock";
import { DEFAULT_ROLE_PERMISSIONS } from "@/lib/permissions";

let t: Awaited<ReturnType<typeof newTenant>>;
beforeAll(async () => {
  t = await newTenant("Assistant"); const cash = (await fin.createAccount(t.ctx, fin.accountSchema.parse({ name: "Caisse", type: "cash", currency: "USD", openingBalance: 100 }))).id;
  const p = async (sku: string, cost: number, qty: number, min: number) => { const id = (await master.createProduct(t.ctx, master.productSchema.parse({ sku, name: sku, unit: "L", salePrice: 10, minStock: min }))).id; await adjustStock(t.ctx, adjustSchema.parse({ type: "opening", productId: id, qty, unitCost: cost, reason: "Stock initial", expiryDate: "2099-01-01" })); return id; };
  const good = await p("Yaourt", 2, 50, 5), bad = await p("Fromage", 8, 10, 9);
  await sales.createSale(t.ctx, sales.saleSchema.parse({ items: [{ productId: good, qty: 5, unitPrice: 10 }, { productId: bad, qty: 2, unitPrice: 6 }], payment: { accountId: cash, amount: 62 } }));
});
afterAll(async () => { await purgeTenant(t.tenantId); });
const facts = (a: { facts: { label: string; value: string }[] }) => a.facts.map((f) => `${f.label} ${f.value}`).join(" | ").replace(/[\u202f\u00a0]/g, " ");

describe("Assistant de gestion", () => {
  it("résume les ventes avec les vrais chiffres", async () => { const a = await ask(t.ctx, "Comment vont mes ventes ?"); expect(a.key).toBe("sales"); expect(facts(a)).toMatch(/62,00/); });
  it("trouve les produits rentables et signale la vente à perte", async () => { const a = await ask(t.ctx, "Quels produits sont les plus rentables ?"); expect(a.key).toBe("profit"); expect(a.rows![0][0]).toBe("Yaourt"); expect((await ask(t.ctx, "Y a-t-il des anomalies ?")).rows!.flat().join(" ")).toContain("Fromage"); });
  it("signale les risques de rupture", async () => { const a = await ask(t.ctx, "Quels produits risquent la rupture ?"); expect(a.rows!.map((r) => r[0])).toEqual(["Fromage"]); });
  it("résume la trésorerie", async () => { expect(facts(await ask(t.ctx, "Résume ma trésorerie"))).toMatch(/162,00/); });
  it("explique un indicateur et guide un réglage", async () => {
    expect((await ask(t.ctx, "Que veut dire marge brute ?")).key).toBe("glossary"); const h = await ask(t.ctx, "Comment modifier le taux de change ?"); expect(h.links!.length).toBeGreaterThan(0);
  });
  it("respecte les droits et n'invente rien", async () => {
    const seller = { ...t.ctx, permissions: DEFAULT_ROLE_PERMISSIONS.sales }; expect(suggestions(seller).map((s) => s.key)).not.toContain("cash");
    const denied = await ask(seller, "Résume ma trésorerie"); expect(denied.key).toBe("denied"); expect(denied.facts).toHaveLength(0);
    const unknown = await ask(t.ctx, "Quelle est la capitale du Japon ?"); expect(unknown.key).toBe("unknown"); expect(unknown.facts).toHaveLength(0);
  });
  it("un marketeur ou un caissier n'obtient pas les chiffres de toute l'entreprise", async () => {
    const marketer = { ...t.ctx, role: "marketer" as const, userId: crypto.randomUUID(), permissions: [...DEFAULT_ROLE_PERMISSIONS.marketer, "customers.view", "reports.view"] };
    const cashier = { ...t.ctx, role: "cashier" as const, permissions: DEFAULT_ROLE_PERMISSIONS.cashier };
    for (const who of [marketer, cashier]) for (const q of ["Comment vont mes ventes ?", "Quels produits sont les plus rentables ?"]) expect((await ask(who, q)).key).toBe("denied");
    expect((await ask(marketer, "Quels clients me doivent de l'argent ?")).key).toBe("denied");
    expect(JSON.stringify(await ask(marketer, "Y a-t-il des anomalies ?"))).not.toContain("Fromage"); expect(JSON.stringify(await ask(cashier, "Y a-t-il des anomalies ?"))).not.toContain("Fromage");
  });
  it("la recherche ne montre à un marketeur que ses clients et ses ventes", async () => {
    await master.createCustomer(t.ctx, master.customerSchema.parse({ name: "Client Réservé" })); const [s] = await sales.listSales(t.ctx, {});
    const marketer = { ...t.ctx, role: "marketer" as const, userId: crypto.randomUUID(), permissions: [...DEFAULT_ROLE_PERMISSIONS.marketer, "customers.view"] };
    expect(await globalSearch(t.ctx, "Réservé")).toHaveLength(1); expect(await globalSearch(t.ctx, String(s.number))).toHaveLength(1);
    expect(await globalSearch(marketer, "Réservé")).toHaveLength(0); expect(await globalSearch(marketer, String(s.number))).toHaveLength(0);
  });
  it("retrouve une fiche par son nom", async () => { const a = await ask(t.ctx, "Yaourt"); expect(a.links!.some((l) => l.label.includes("Yaourt"))).toBe(true); });
});
