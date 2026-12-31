/** Liste unique des rapports : groupe, droits (l'un suffit) et filtres réellement appliqués par chacun. */
export type ReportFilter = "product" | "pos" | "activity" | "currency";
export type ReportDef = { key: string; group: string; label: string; perms: string[]; filters: ReportFilter[]; /** Situation à la date du jour : la période ne s'applique pas. */ now?: boolean };
const SALES: ReportFilter[] = ["product", "pos", "activity", "currency"];
const r = (group: string, key: string, label: string, perms: string[], filters: ReportFilter[] = [], now = false): ReportDef => ({ group, key, label, perms, filters, now });

export const REPORTS: ReportDef[] = [
  r("Direction", "summary", "Synthèse de la période", ["reports.view"]),
  r("Commercial", "sales", "Liste des ventes", ["sales.view"], ["pos", "currency"]),
  r("Commercial", "sales_day", "Ventes par jour", ["sales.view"], SALES),
  r("Commercial", "sales_month", "Ventes par mois", ["sales.view"], SALES),
  r("Commercial", "sales_year", "Ventes par année", ["sales.view"], SALES),
  r("Commercial", "sales_product", "Ventes et rentabilité par produit", ["sales.view"], SALES),
  r("Commercial", "sales_customer", "Ventes par client", ["sales.view"], SALES),
  r("Commercial", "sales_seller", "Ventes par commercial", ["sales.view"], SALES),
  r("Commercial", "sales_pos", "Ventes par point de vente", ["sales.view"], SALES),
  r("Commercial", "pos", "Rotation des points de vente", ["pos.view", "accounting.view"]),
  r("Commercial", "customers", "Clients", ["customers.view"]),
  r("Production", "production", "Productions, rendements et coûts", ["production.view", "costing.view"], ["product"]),
  r("Production", "consumption", "Consommations de production", ["production.view", "costing.view"], ["product"]),
  r("Production", "activity", "Rentabilité par activité", ["dashboard.view", "costing.view"], ["currency"]),
  r("Production", "traceability", "Traçabilité des lots", ["traceability.view"], ["product"]),
  r("Stocks", "stock", "État et valeur du stock", ["stock.view", "accounting.view"], [], true),
  r("Stocks", "movements", "Mouvements de stock", ["stock.view", "accounting.view"], ["product", "pos"]),
  r("Stocks", "inventories", "Inventaires et écarts", ["stock.view", "accounting.view"], ["product", "pos"]),
  r("Stocks", "shortage", "Ruptures et stocks bas", ["stock.view"], [], true),
  r("Stocks", "expired", "Lots périmés ou à écouler", ["stock.view"], ["product"], true),
  r("Stocks", "losses", "Pertes et écarts négatifs", ["stock.view", "accounting.view"], ["product"]),
  r("Achats", "purchases", "Achats reçus", ["purchases.view"], ["product", "currency"]),
  r("Achats", "suppliers", "Fournisseurs", ["suppliers.view"]),
  r("Finances", "finance", "Journal de caisse et de banque", ["finance.view"], ["currency"]),
  r("Finances", "treasury", "Trésorerie par compte", ["finance.view"], ["currency"]),
  r("Finances", "receipts", "Encaissements", ["finance.view"], ["currency"]),
  r("Finances", "disbursements", "Décaissements", ["finance.view"], ["currency"]),
  r("Finances", "receivables", "Créances clients", ["sales.view", "finance.view"], ["currency"], true),
  r("Finances", "debts", "Dettes fournisseurs", ["purchases.view", "finance.view"], ["currency"], true),
  r("Finances", "forecast", "Prévision de trésorerie sur 12 mois", ["finance.view"], [], true),
  r("Formations", "training", "Participants", ["training.view", "accounting.view"]),
  r("Formations", "training_programs", "Programmes", ["training.view", "accounting.view"]),
  r("Formations", "training_payments", "Paiements des formations", ["training.view", "accounting.view"], ["currency"]),
  r("Formations", "attendance", "Présences", ["training.view"]),
  r("Formations", "performance", "Performances des participants", ["training.view"]),
];
export const allowedReports = (permissions: string[]) => REPORTS.filter((d) => d.perms.some((p) => permissions.includes(p)));
export const ACTIVITIES: Record<string, string> = { production: "Produits fabriqués", resale: "Achat et revente" };
