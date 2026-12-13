import { describe, expect, it } from "vitest";
import { computeProductionCost, isBalanced, marginBreakdown, marginRatePct, requiredPrice, requiredPriceForProfit, unitMargin, yieldPct } from "@/lib/cost-engine";
import { DEFAULT_ROLE_PERMISSIONS, ALL_PERMISSIONS } from "@/lib/permissions";
import { fmtDate, fmtMoney } from "@/lib/format";

describe("Moteur de coût de revient", () => {
  const inputs = { materials: 100, packaging: 20, labor: 30, electricity: 5, water: 3, transport: 7, maintenance: 4, indirect: 11, other: 0 };
  it("calcule coût total = matières + emballages + MO + charges directes + indirectes", () => {
    const c = computeProductionCost(inputs, 100);
    expect(c.total).toBe(180); // 100+20+30 + (5+3+7+4+0) + 11
    expect(c.directCharges).toBe(19);
    expect(c.unitCost).toBe(1.8);
    expect(c.variableCost).toBe(165);
    expect(c.fixedCost).toBe(15);
  });
  it("coût unitaire nul si aucune quantité commercialisable", () => expect(computeProductionCost(inputs, 0).unitCost).toBe(0));
  it("marge unitaire et taux de marge", () => {
    expect(unitMargin(3, 1.8)).toBe(1.2);
    expect(marginRatePct(3, 1.8)).toBe(40);
  });
  it("prix nécessaire pour une marge cible", () => {
    expect(requiredPrice(60, 40)).toBe(100);
    expect(() => requiredPrice(10, 100)).toThrow();
  });
  it("prix nécessaire pour un bénéfice cible", () => expect(requiredPriceForProfit(800, 200, 100)).toBe(10));
  it("distingue marge brute, marge sur coût variable et résultat net", () => {
    const m = marginBreakdown({ revenue: 1000, cogs: 600, variableCosts: 500, operatingExpenses: 150 });
    expect(m.grossMargin).toBe(400); expect(m.contributionMargin).toBe(500); expect(m.netResult).toBe(250);
  });
  it("rendement", () => expect(yieldPct(95, 100)).toBe(95));
});

describe("Équilibre des écritures", () => {
  it("accepte débit = crédit", () => expect(isBalanced([{ debit: 10.1, credit: 0 }, { debit: 0, credit: 10.1 }])).toBe(true));
  it("refuse débit ≠ crédit", () => expect(isBalanced([{ debit: 10, credit: 0 }, { debit: 0, credit: 9.99 }])).toBe(false));
  it("évite les erreurs flottantes (0.1+0.2)", () => expect(isBalanced([{ debit: 0.1, credit: 0 }, { debit: 0.2, credit: 0 }, { debit: 0, credit: 0.3 }])).toBe(true));
});

describe("Permissions et formats", () => {
  it("le caissier ne peut pas gérer les utilisateurs ni la production", () => {
    expect(DEFAULT_ROLE_PERMISSIONS.cashier).not.toContain("users.manage");
    expect(DEFAULT_ROLE_PERMISSIONS.cashier).not.toContain("production.manage");
  });
  it("l'administrateur dispose de toutes les permissions", () => expect(DEFAULT_ROLE_PERMISSIONS.company_admin).toEqual(ALL_PERMISSIONS));
  it("format de date JJ/MM/AAAA", () => expect(fmtDate("2026-03-07")).toBe("07/03/2026"));
  it("format monétaire USD / CDF", () => {
    expect(fmtMoney(1234.5, "USD").replace(/\s/g, " ")).toContain("$");
    expect(fmtMoney(5000, "CDF")).toContain("CDF");
  });
});
