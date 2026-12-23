import { describe, expect, it } from "vitest";
import { approvalForThreshold, calculateLotPnl, convertQuantity, threeWayMatch } from "@/lib/section16";

describe("Section 16 — règles métier déterministes", () => {
  it("convertit une unité d'achat en unité de stock par chaîne de facteurs", () => {
    expect(convertQuantity(10, "sac", "kopo", [
      { from: "sac", to: "kg", factor: 25 },
      { from: "kg", to: "kopo", factor: 2 },
    ])).toBe(500);
  });

  it("refuse une conversion sans chemin connu", () => {
    expect(() => convertQuantity(1, "carton", "litre", [])).toThrow(/impossible/i);
  });

  it("applique strictement le seuil d'approbation", () => {
    expect(approvalForThreshold(500, 500).requiresApproval).toBe(false);
    expect(approvalForThreshold(500.01, 500).requiresApproval).toBe(true);
  });

  it("bloque le rapprochement au-delà de la tolérance", () => {
    const result = threeWayMatch({ orderedQty: 10, receivedQty: 10, invoicedQty: 10, orderedTotal: 520, receivedTotal: 520, invoicedTotal: 530.5, tolerancePct: 2 });
    expect(result.matched).toBe(false);
    expect(result.reasons).toContain("Écart de montant supérieur à la tolérance.");
  });

  it("accepte une facture dans la tolérance et refuse une réception supérieure à la commande", () => {
    expect(threeWayMatch({ orderedQty: 10, receivedQty: 10, invoicedQty: 10, orderedTotal: 520, receivedTotal: 520, invoicedTotal: 529, tolerancePct: 2 }).matched).toBe(true);
    expect(threeWayMatch({ orderedQty: 10, receivedQty: 11, invoicedQty: 11, orderedTotal: 520, receivedTotal: 572, invoicedTotal: 572, tolerancePct: 2 }).reasons).toContain("Réception supérieure à la commande.");
  });

  it("calcule le P&L du lot après pertes et commission", () => {
    expect(calculateLotPnl({ soldQty: 20, unitSalePrice: 3, revenue: 60, unitCost: 2, lossesQty: 2, commission: 3, operatingExpenses: 1 })).toEqual({
      revenue: 60, cogs: 40, lossValue: 4, commission: 3, operatingExpenses: 1, grossProfit: 16, netProfit: 12, marginPct: 20,
    });
  });
});
