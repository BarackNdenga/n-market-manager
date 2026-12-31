/** Taxes d'une facture : calcul partagé par l'écran de vente et le serveur. Les taux viennent toujours de l'entreprise. */
export type TaxRate = { code: string; label: string; ratePct: number; includedInPrice: boolean };
export type TaxLine = { code: string; label: string; ratePct: number; base: number; amount: number };
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** `amount` = montant de la ligne après sa propre remise ; `discount` = remise globale, répartie au prorata. */
export function computeTaxes(items: { amount: number; exempt?: boolean }[], discount: number, taxes: TaxRate[]) {
  const subtotal = r2(items.reduce((s, x) => s + x.amount, 0)), net = r2(subtotal - discount), keep = subtotal > 0 ? net / subtotal : 1;
  const weights = items.map((x) => (x.exempt || !taxes.length ? 0 : x.amount * keep)), taxable = r2(weights.reduce((s, w) => s + w, 0));
  const included = taxes.filter((t) => t.includedInPrice).reduce((s, t) => s + t.ratePct, 0);
  const inside = (t: TaxRate) => r2((taxable * t.ratePct) / (100 + included));
  const taxedBase = r2(taxable - taxes.filter((t) => t.includedInPrice).reduce((s, t) => s + inside(t), 0));
  const lines: TaxLine[] = taxable > 0 ? taxes.map((t) => ({ code: t.code, label: t.label, ratePct: t.ratePct, base: taxedBase, amount: t.includedInPrice ? inside(t) : r2((taxedBase * t.ratePct) / 100) })) : [];
  const taxTotal = r2(lines.reduce((s, l) => s + l.amount, 0)), added = r2(lines.reduce((s, l, i) => s + (taxes[i].includedInPrice ? 0 : l.amount), 0));
  // Répartition par ligne (utile aux retours) : la dernière ligne taxée absorbe l'arrondi.
  const last = weights.reduce((k, w, i) => (w > 0 ? i : k), -1); let restTax = taxTotal, restAdded = added;
  const perLine = weights.map((w, i) => {
    if (w <= 0) return { tax: 0, added: 0 };
    const share = i === last ? { tax: restTax, added: restAdded } : { tax: r2((taxTotal * w) / taxable), added: r2((added * w) / taxable) };
    restTax = r2(restTax - share.tax); restAdded = r2(restAdded - share.added); return share;
  });
  return { subtotal, base: r2(net + added - taxTotal), lines, taxTotal, added, total: r2(net + added), perLine };
}
