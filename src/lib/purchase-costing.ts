const cents = (amount: number) => Math.round((amount + Number.EPSILON) * 100);
const fromCents = (amount: number) => amount / 100;

/** Répartit un montant en cents selon les poids, en conservant exactement le total. */
export function allocateMoneyByWeights(total: number, weights: number[]): number[] {
  if (!Number.isFinite(total) || total < 0) throw new RangeError("Le montant à répartir doit être positif ou nul.");
  if (weights.some((weight) => !Number.isFinite(weight) || weight < 0)) throw new RangeError("Les poids doivent être positifs ou nuls.");
  if (weights.length === 0) return [];
  const totalCents = cents(total);
  const sum = weights.reduce((acc, weight) => acc + weight, 0);
  const effectiveWeights = sum > 0 ? weights : weights.map(() => 1);
  const denominator = effectiveWeights.reduce((acc, weight) => acc + weight, 0);
  const raw = effectiveWeights.map((weight) => totalCents * weight / denominator);
  const shares = raw.map(Math.floor);
  let remainder = totalCents - shares.reduce((acc, share) => acc + share, 0);
  const byRemainder = raw.map((share, index) => ({ index, fraction: share - Math.floor(share) }))
    .sort((a, b) => b.fraction - a.fraction || a.index - b.index);
  for (let i = 0; i < remainder; i += 1) shares[byRemainder[i % byRemainder.length].index] += 1;
  return shares.map(fromCents);
}

/** Part d'un frais déjà attribué à une ligne, avec régularisation du reliquat à la réception finale. */
export function allocateReceiptShare(input: {
  lineTotalCost: number;
  alreadyAllocated: number;
  orderedQty: number;
  receivedBefore: number;
  receivingQty: number;
}): number {
  const { lineTotalCost, alreadyAllocated, orderedQty, receivedBefore, receivingQty } = input;
  if (![lineTotalCost, alreadyAllocated, orderedQty, receivedBefore, receivingQty].every(Number.isFinite)
    || lineTotalCost < 0 || alreadyAllocated < 0 || orderedQty <= 0 || receivedBefore < 0 || receivingQty < 0
    || receivedBefore + receivingQty > orderedQty + 0.0005) {
    throw new RangeError("Quantités ou frais d'allocation invalides.");
  }
  if (receivingQty === 0) return 0;
  const remainingCost = Math.max(0, cents(lineTotalCost) - cents(alreadyAllocated));
  const finalReceipt = receivedBefore + receivingQty >= orderedQty - 0.0005;
  const share = finalReceipt ? remainingCost : cents(lineTotalCost * receivingQty / orderedQty);
  return fromCents(Math.min(remainingCost, share));
}
