/** Formats d'affichage (fr-FR, Africa/Kinshasa, JJ/MM/AAAA). */
export const TZ = "Africa/Kinshasa";

export function fmtDate(v: string | Date | null | undefined): string {
  if (!v) return "—";
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v)) {
    const [y, m, d] = v.split("-");
    return `${d}/${m}/${y}`;
  }
  const d = typeof v === "string" ? new Date(v) : v;
  if (Number.isNaN(d.getTime())) return "—";
  return new Intl.DateTimeFormat("fr-FR", { timeZone: TZ, day: "2-digit", month: "2-digit", year: "numeric" }).format(d);
}

export function fmtDateTime(v: string | Date | null | undefined): string {
  if (!v) return "—";
  const d = typeof v === "string" ? new Date(v) : v;
  if (Number.isNaN(d.getTime())) return "—";
  return new Intl.DateTimeFormat("fr-FR", {
    timeZone: TZ, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit",
  }).format(d);
}

export function fmtMoney(v: number | string | null | undefined, currency = "USD"): string {
  const n = Number(v ?? 0);
  const digits = currency === "CDF" ? 0 : 2;
  return `${new Intl.NumberFormat("fr-FR", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n)} ${currency === "USD" ? "$" : currency}`;
}

export function fmtNum(v: number | string | null | undefined, max = 3): string {
  return new Intl.NumberFormat("fr-FR", { maximumFractionDigits: max }).format(Number(v ?? 0));
}

export function todayKinshasa(at: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(at);
}

export function shiftIsoDate(value: string, days: number): string {
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export const STATUS_LABELS: Record<string, string> = {
  quote: "Devis", order: "Commande en attente", validated: "Validée", cancelled: "Annulée",
  draft: "Brouillon", waiting_materials: "En attente de matières", quality_control: "En contrôle qualité", to_approve: "À valider", disputed: "Écart à valider", matched: "Conforme",
  planned: "Planifiée", in_progress: "En cours", completed: "Terminée", controlled: "Validée", rejected: "Rejetée",
  ordered: "Commandé", partially_received: "Partiellement reçu", received: "Reçu",
  unpaid: "Impayée", partial: "Partielle", paid: "Payée",
  approved: "Approuvé", pending: "En attente de contrôle", quarantine: "Quarantaine",
  active: "Actif", completed_b: "Terminé", suspended: "Suspendu", done: "Réalisée",
};
/** Nature des mouvements de trésorerie. */
export const FIN_KIND_LABELS: Record<string, string> = { customer_payment: "Paiement client", supplier_payment: "Paiement fournisseur", expense: "Dépense", income: "Recette", asset_purchase: "Achat d'immobilisation", asset_sale: "Vente d'immobilisation", deposit_in: "Consigne reçue", deposit_out: "Consigne remboursée", transfer_in: "Transfert (entrée)", transfer_out: "Transfert (sortie)", refund: "Remboursement", training_payment: "Paiement accompagnement", reversal: "Annulation", marketer_commission: "Commission marketeur", tax_payment: "Paiement d'impôt" };
export const KIND_LABELS: Record<string, string> = {
  raw_material: "Matière première", packaging: "Emballage", semi_finished: "Produit semi-fini", finished: "Produit fini",
};
export const CUSTOMER_TYPE_LABELS: Record<string, string> = { individual: "Particulier", company: "Entreprise", partner: "Partenaire", reseller: "Revendeur", other: "Autre" };
export const MOVEMENT_LABELS: Record<string, string> = {
  receipt: "Réception", supplier_return: "Retour au fournisseur", production_in: "Entrée production", production_out: "Consommation production",
  sale: "Vente", sale_cancel: "Annulation vente", sale_return: "Retour client", transfer_in: "Transfert (entrée)",
  transfer_out: "Transfert (sortie)", adjustment: "Ajustement", opening: "Stock initial", loss: "Perte", inventory: "Inventaire", packaging_return: "Retour d'emballages",
  delivery_in: "Livraison PDV (entrée)", delivery_out: "Livraison PDV (sortie)",
};
export const EXPENSE_CATEGORIES: Record<string, string> = {
  raw_materials: "Matières premières", packaging: "Emballages", transport: "Transport", salaries: "Salaires",
  electricity: "Électricité", water: "Eau", rent: "Location", maintenance: "Maintenance",
  communication: "Communication", administration: "Administration", other: "Autres",
};
export const PAYMENT_METHODS: Record<string, string> = {
  cash: "Espèces", bank: "Virement bancaire", mobile_money: "Mobile Money", cheque: "Chèque", credit: "Crédit",
};
export const ACCOUNT_TYPES: Record<string, string> = { cash: "Caisse", bank: "Compte bancaire", mobile_money: "Mobile Money" };
