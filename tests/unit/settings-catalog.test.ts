import { describe, expect, it } from "vitest";
import { GUIDES, SETTINGS, searchHelp } from "@/lib/settings-catalog";
import { settingsSchema } from "@/lib/settings-schema";

const base = { name: "N", legalName: null, address: null, phone: null, email: null, taxInfo: { rccm: "R1", idnat: "I1" }, fxRate: "2800", profitTarget: "0", expiryAlertDays: 30, operationalConfig: {} };
const sample = (s: (typeof SETTINGS)[number]) => s.sample ?? (s.type === "number" ? Math.max(s.min ?? 0, 12) : s.type === "select" ? s.options![0].value : s.type === "multi" ? [s.options![0].value] : "Valeur");

describe("Catalogue des paramètres guidés", () => {
  it("présente les dix étapes pour chaque paramètre", () => {
    for (const s of SETTINGS) {
      for (const k of ["purpose", "how", "values", "needs", "impact", "checks"] as const) expect(s[k].length, `${s.key}.${k}`).toBeGreaterThan(10);
      expect(s.modules.length, s.key).toBeGreaterThan(0);
    }
    expect(new Set(SETTINGS.map((s) => s.key)).size).toBe(SETTINGS.length);
  });
  it("chaque modification proposée est acceptée par le serveur, sans champ ignoré, et se relit à l'identique", () => {
    for (const s of SETTINGS) {
      const patch = s.toPatch(sample(s), base);
      expect(settingsSchema.parse(patch), s.key).toEqual(patch);
      expect(s.read({ ...base, ...patch }), s.key).toEqual(sample(s));
      expect(s.preview(sample(s), base).length, s.key).toBeGreaterThan(10);
    }
  });
  it("modifier le NIF conserve les autres identifiants", () => {
    const nif = SETTINGS.find((s) => s.key === "nif")!;
    expect(nif.toPatch("A123", base)).toEqual({ taxInfo: { rccm: "R1", idnat: "I1", nif: "A123" } });
  });
  it("ne propose aucun paramètre sans effet", () => {
    const keys = SETTINGS.map((s) => s.key).join(" ");
    for (const dead of ["costMethod", "priceRounding", "taxes", "units", "purchaseCategories", "initialLocations", "indirectCost", "marginBasis", "monthlyBudgets"]) expect(keys).not.toContain(dead);
  });
});

describe("Recherche contextuelle", () => {
  it.each([
    ["Comment créer un compte comptable ?", "create-gl-account"],
    ["Comment modifier le taux de change ?", "fxRate"],
    ["Comment configurer une recette ?", "recipe"],
    ["Comment ajouter un entrepôt ?", "warehouse"],
    ["Comment modifier les commissions ?", "marketer.commission"],
    ["Comment personnaliser une facture ?", "invoice"],
  ])("%s", (q, key) => { expect(searchHelp(q)[0]?.key).toContain(key); });
  it("ne renvoie rien pour une question étrangère à l'application", () => { expect(searchHelp("météo demain")).toEqual([]); });
  it("chaque guide donne des étapes et une page", () => { for (const g of GUIDES) { expect(g.steps.length).toBeGreaterThan(1); expect(g.href).toMatch(/^\//); } });
  it("affiche la règle réellement appliquée quand la validation des écritures n'a jamais été réglée", () => {
    expect(SETTINGS.find((s) => s.key === "accounting.entryApproval")!.read({})).toBe("none");
  });
});
