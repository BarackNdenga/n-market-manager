/** Catalogue des rôles et permissions (partagé client/serveur — la vérification réelle reste côté serveur). */

export const ROLES = {
  super_admin: "Super administrateur de la plateforme",
  company_admin: "Administrateur de l'entreprise",
  direction: "Direction",
  production_manager: "Responsable de production",
  sales: "Commercial",
  cashier: "Caissier",
  accountant: "Comptable",
  trainer: "Formateur",
  marketer: "Marketeur",
  stock_manager: "Gestionnaire de stock",
} as const;
export type Role = keyof typeof ROLES;
export const TENANT_ROLES = (Object.keys(ROLES) as Role[]).filter((r) => r !== "super_admin");

export const PERMISSIONS: Record<string, string> = {
  "dashboard.view": "Voir le tableau de bord",
  "products.view": "Voir les produits",
  "products.manage": "Gérer les produits",
  "customers.view": "Voir les clients",
  "customers.manage": "Gérer les clients",
  "suppliers.view": "Voir les fournisseurs",
  "suppliers.manage": "Gérer les fournisseurs",
  "sales.view": "Voir les ventes",
  "sales.create": "Créer des ventes et encaisser",
  "sales.cancel": "Annuler / retourner des ventes",
  "sales.discount": "Accorder une remise au-dessus du maximum autorisé",
  "approvals.manage": "Valider les opérations au-dessus des seuils",
  "purchases.view": "Voir les achats",
  "purchases.manage": "Gérer les achats et réceptions",
  "purchases.cancel": "Annuler un bon de commande ou retourner une réception",
  "stock.view": "Voir les stocks",
  "stock.manage": "Gérer les stocks (ajustements, pertes, transferts)",
  "production.view": "Voir la production",
  "production.manage": "Gérer la production et les recettes",
  "production.cancel": "Annuler une production",
  "quality.control": "Valider les contrôles qualité",
  "quality.specs": "Définir les limites qualité",
  "costing.view": "Voir coûts de revient et rentabilité",
  "traceability.view": "Consulter la traçabilité",
  "pos.view": "Voir les points de vente",
  "pos.manage": "Gérer les points de vente et livraisons",
  "finance.view": "Voir les finances",
  "finance.manage": "Enregistrer recettes, dépenses, transferts",
  "finance.cancel": "Annuler une dépense ou un encaissement",
  "finance.close": "Clôturer les caisses",
  "accounting.view": "Voir la comptabilité",
  "accounting.manage": "Saisir des écritures et gérer les immobilisations",
  "accounting.validate": "Valider les écritures et clôturer les périodes",
  "tax.view": "Consulter le tableau fiscal et les obligations",
  "tax.manage": "Gérer les paramètres et obligations fiscaux (administrateur principal uniquement)",
  "training.view": "Voir formations et accompagnements",
  "training.manage": "Gérer formations et accompagnements",
  "training.certify": "Délivrer et annuler les certificats",
  "reports.view": "Consulter les rapports",
  "reports.export": "Exporter PDF / Excel",
  "marketing.view": "Consulter les espaces marketing",
  "marketing.manage": "Gérer les contenus et campagnes marketing",
  "marketers.view": "Consulter les stocks et performances des marketeurs",
  "marketers.manage": "Gérer les remises et commissions des marketeurs",
  "users.manage": "Gérer les utilisateurs",
  "roles.manage": "Configurer les permissions",
  "settings.manage": "Modifier les paramètres de l'entreprise",
  "audit.view": "Consulter le journal d'audit",
};
export const ALL_PERMISSIONS = Object.keys(PERMISSIONS);

const views = ALL_PERMISSIONS.filter((p) => p.endsWith(".view"));

export const DEFAULT_ROLE_PERMISSIONS: Record<Exclude<Role, "super_admin">, string[]> = {
  company_admin: ALL_PERMISSIONS,
  direction: [...views, "reports.export", "quality.control", "finance.close", "tax.view", "sales.discount", "approvals.manage"],
  production_manager: [
    "dashboard.view", "products.view", "stock.view", "stock.manage", "production.view", "production.manage",
    "quality.control", "quality.specs", "costing.view", "traceability.view", "suppliers.view", "purchases.view",
    "purchases.manage", "purchases.cancel", "production.cancel", "reports.view",
  ],
  sales: [
    "dashboard.view", "products.view", "customers.view", "customers.manage", "sales.view", "sales.create",
    "stock.view", "pos.view", "traceability.view", "reports.view",
  ],
  cashier: ["products.view", "customers.view", "sales.view", "sales.create", "finance.view", "finance.close"],
  accountant: [
    "dashboard.view", "customers.view", "suppliers.view", "sales.view", "purchases.view", "finance.view",
    "finance.manage", "finance.cancel", "finance.close", "accounting.view", "accounting.manage", "accounting.validate", "costing.view", "reports.view",
    "reports.export", "tax.view",
  ],
  trainer: ["training.view", "training.manage", "training.certify"],
  marketer: ["marketing.view", "marketing.manage", "products.view", "sales.create", "sales.view"],
  stock_manager: [
    "dashboard.view", "products.view", "products.manage", "suppliers.view", "purchases.view", "purchases.manage", "purchases.cancel",
    "stock.view", "stock.manage", "pos.view", "pos.manage", "traceability.view", "reports.view",
  ],
};

export type SessionUser = {
  id: string; name: string; email: string; role: Role; tenantId: string | null; tenantName: string | null;
  workspaceId: string | null; permissions: string[];
};

export const can = (perms: string[] | undefined, p: string) => !!perms?.includes(p);
