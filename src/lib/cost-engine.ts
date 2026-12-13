/**
 * Moteur de calcul du coût de revient (fonctions pures, testées unitairement).
 *
 * Coût total  = matières premières + emballages + main-d'œuvre + charges directes + charges indirectes imputées
 *   avec charges directes = électricité + eau + transport + maintenance + autres dépenses imputables
 * Coût unitaire = coût total / quantité commercialisable
 * Marge unitaire = prix de vente − coût unitaire
 * Coût variable = matières + emballages + main-d'œuvre directe + électricité + eau + transport
 * Coût fixe imputé = maintenance + charges indirectes + autres
 */
export type CostInputs = {
  materials: number; packaging: number; labor: number; electricity: number; water: number;
  transport: number; maintenance: number; indirect: number; other: number;
};

export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
export const round3 = (n: number) => Math.round((n + Number.EPSILON) * 1000) / 1000;
export const round4 = (n: number) => Math.round((n + Number.EPSILON) * 10000) / 10000;

export function computeProductionCost(i: CostInputs, sellableQty: number) {
  const directCharges = i.electricity + i.water + i.transport + i.maintenance + i.other;
  const total = i.materials + i.packaging + i.labor + directCharges + i.indirect;
  const variableCost = i.materials + i.packaging + i.labor + i.electricity + i.water + i.transport;
  return {
    directCharges: round4(directCharges),
    total: round4(total),
    variableCost: round4(variableCost),
    fixedCost: round4(total - variableCost),
    unitCost: sellableQty > 0 ? round4(total / sellableQty) : 0,
  };
}

export const unitMargin = (salePrice: number, unitCost: number) => round4(salePrice - unitCost);
/** Taux de marge sur prix de vente (%). */
export const marginRatePct = (salePrice: number, unitCost: number) =>
  salePrice > 0 ? round2(((salePrice - unitCost) / salePrice) * 100) : 0;

/** Prix de vente nécessaire pour atteindre un taux de marge (sur prix de vente) donné. */
export function requiredPrice(unitCost: number, targetMarginPct: number) {
  if (targetMarginPct < 0 || targetMarginPct >= 100) throw new Error("Le taux de marge cible doit être compris entre 0 et 100 (exclu).");
  return round4(unitCost / (1 - targetMarginPct / 100));
}

/** Prix de vente nécessaire pour réaliser un bénéfice cible sur une quantité vendue. */
export function requiredPriceForProfit(totalCost: number, targetProfit: number, qty: number) {
  if (qty <= 0) throw new Error("Quantité invalide.");
  return round4((totalCost + targetProfit) / qty);
}

/** Distinction marge brute / marge sur coût variable / résultat net. */
export function marginBreakdown(p: { revenue: number; cogs: number; variableCosts: number; operatingExpenses: number }) {
  const grossMargin = round2(p.revenue - p.cogs);
  const contributionMargin = round2(p.revenue - p.variableCosts);
  const netResult = round2(grossMargin - p.operatingExpenses);
  return {
    grossMargin, contributionMargin, netResult,
    grossMarginPct: p.revenue > 0 ? round2((grossMargin / p.revenue) * 100) : 0,
    contributionMarginPct: p.revenue > 0 ? round2((contributionMargin / p.revenue) * 100) : 0,
    netResultPct: p.revenue > 0 ? round2((netResult / p.revenue) * 100) : 0,
  };
}

/** Rendement (%) = quantité obtenue / quantité théorique prévue. */
export const yieldPct = (obtained: number, planned: number) => (planned > 0 ? round2((obtained / planned) * 100) : 0);

/** Une écriture est valide si total débit = total crédit (calcul en centimes pour éviter les erreurs flottantes). */
export function isBalanced(lines: { debit: number; credit: number }[]) {
  const d = lines.reduce((s, l) => s + Math.round(l.debit * 100), 0);
  const c = lines.reduce((s, l) => s + Math.round(l.credit * 100), 0);
  return d === c && d > 0;
}
