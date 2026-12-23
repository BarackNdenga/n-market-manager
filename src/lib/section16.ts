export type UnitConversion = {
  from: string;
  to: string;
  factor: number;
};

export type ThresholdRule = {
  amount: number;
  threshold: number;
  requiresApproval: boolean;
};

export type ThreeWayInput = {
  orderedQty: number;
  receivedQty: number;
  invoicedQty: number;
  orderedTotal: number;
  receivedTotal: number;
  invoicedTotal: number;
  tolerancePct: number;
};

export type ThreeWayResult = {
  matched: boolean;
  quantityVariance: number;
  amountVariance: number;
  quantityVariancePct: number;
  amountVariancePct: number;
  reasons: string[];
};

export type LotPnlInput = {
  soldQty: number;
  unitSalePrice: number;
  revenue: number;
  unitCost: number;
  lossesQty?: number;
  commission?: number;
  operatingExpenses?: number;
};

export type LotPnl = {
  revenue: number;
  cogs: number;
  lossValue: number;
  commission: number;
  operatingExpenses: number;
  grossProfit: number;
  netProfit: number;
  marginPct: number;
};

const round = (value: number, decimals = 6) => {
  const p = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * p) / p;
};

export function convertQuantity(quantity: number, from: string, to: string, conversions: UnitConversion[]): number {
  if (!Number.isFinite(quantity) || quantity < 0) throw new Error("La quantité doit être positive ou nulle.");
  if (from === to) return round(quantity, 3);
  const graph = new Map<string, Array<{ unit: string; factor: number }>>();
  for (const c of conversions) {
    if (!Number.isFinite(c.factor) || c.factor <= 0) throw new Error("Un facteur de conversion doit être strictement positif.");
    graph.set(c.from, [...(graph.get(c.from) ?? []), { unit: c.to, factor: c.factor }]);
    graph.set(c.to, [...(graph.get(c.to) ?? []), { unit: c.from, factor: 1 / c.factor }]);
  }
  const queue = [{ unit: from, factor: 1 }];
  const seen = new Set([from]);
  while (queue.length) {
    const current = queue.shift()!;
    if (current.unit === to) return round(quantity * current.factor, 3);
    for (const next of graph.get(current.unit) ?? []) {
      if (seen.has(next.unit)) continue;
      seen.add(next.unit);
      queue.push({ unit: next.unit, factor: current.factor * next.factor });
    }
  }
  throw new Error(`Conversion impossible : ${from} → ${to}.`);
}

export function approvalForThreshold(amount: number, threshold: number): ThresholdRule {
  if (!Number.isFinite(amount) || amount < 0 || !Number.isFinite(threshold) || threshold < 0) {
    throw new Error("Le montant et le seuil doivent être positifs ou nuls.");
  }
  return { amount: round(amount, 2), threshold: round(threshold, 2), requiresApproval: amount > threshold };
}

export function threeWayMatch(input: ThreeWayInput): ThreeWayResult {
  const values = Object.values(input);
  if (values.some((v) => !Number.isFinite(v)) || input.orderedQty < 0 || input.receivedQty < 0 || input.invoicedQty < 0 || input.tolerancePct < 0) {
    throw new Error("Données de rapprochement invalides.");
  }
  const quantityVariance = round(input.invoicedQty - input.receivedQty, 3);
  const amountVariance = round(input.invoicedTotal - input.receivedTotal, 2);
  const quantityVariancePct = input.receivedQty === 0 ? (input.invoicedQty === 0 ? 0 : 100) : Math.abs(quantityVariance) / input.receivedQty * 100;
  const amountVariancePct = input.receivedTotal === 0 ? (input.invoicedTotal === 0 ? 0 : 100) : Math.abs(amountVariance) / input.receivedTotal * 100;
  const reasons: string[] = [];
  if (input.receivedQty > input.orderedQty) reasons.push("Réception supérieure à la commande.");
  if (input.invoicedQty > input.orderedQty) reasons.push("Facture supérieure à la commande.");
  if (quantityVariancePct > input.tolerancePct) reasons.push("Écart de quantité supérieur à la tolérance.");
  if (amountVariancePct > input.tolerancePct) reasons.push("Écart de montant supérieur à la tolérance.");
  return { matched: reasons.length === 0, quantityVariance, amountVariance, quantityVariancePct: round(quantityVariancePct, 2), amountVariancePct: round(amountVariancePct, 2), reasons };
}

export function calculateLotPnl(input: LotPnlInput): LotPnl {
  if (input.soldQty < 0 || input.unitSalePrice < 0 || input.unitCost < 0 || (input.lossesQty ?? 0) < 0) throw new Error("Données P&L invalides.");
  const revenue = round(input.revenue || input.soldQty * input.unitSalePrice, 2);
  const cogs = round(input.soldQty * input.unitCost, 2);
  const lossValue = round((input.lossesQty ?? 0) * input.unitCost, 2);
  const commission = round(input.commission ?? 0, 2);
  const operatingExpenses = round(input.operatingExpenses ?? 0, 2);
  const grossProfit = round(revenue - cogs - lossValue, 2);
  const netProfit = round(grossProfit - commission - operatingExpenses, 2);
  return { revenue, cogs, lossValue, commission, operatingExpenses, grossProfit, netProfit, marginPct: revenue === 0 ? 0 : round(netProfit / revenue * 100, 2) };
}
