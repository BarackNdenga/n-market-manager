/**
 * N-MARKET MANAGER — schéma relationnel PostgreSQL (Drizzle).
 * Règles :
 *  - toute table métier porte un tenant_id (isolation multi-entreprises + RLS)
 *  - les mouvements de stock, transactions financières, écritures comptables et
 *    journaux d'audit sont immuables (triggers, voir src/db/hardening.ts)
 *  - quantités : numeric(18,3) ; montants : numeric(18,2) ; coûts unitaires : numeric(18,4)
 *  - les valeurs de stock et coûts sont exprimés en devise de base (USD)
 */
import type { TaxLine } from "@/lib/taxes";
import { sql } from "drizzle-orm";
import {
  pgTable, uuid, text, boolean, integer, numeric, timestamp, date, jsonb,
  uniqueIndex, index, primaryKey,
} from "drizzle-orm/pg-core";

const pk = () => uuid("id").primaryKey().defaultRandom();
const created = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const money = (n: string) => numeric(n, { precision: 18, scale: 2 }).notNull().default("0");
const cost4 = (n: string) => numeric(n, { precision: 18, scale: 4 }).notNull().default("0");
const qty = (n: string) => numeric(n, { precision: 18, scale: 3 }).notNull().default("0");
/** Prix ramené à l'unité de base : la précision évite de déformer le montant d'une ligne saisie en sacs ou en cartons. */
const price8 = (n: string) => numeric(n, { precision: 20, scale: 8 }).notNull().default("0");
const fx = () => numeric("fx_rate", { precision: 18, scale: 4 }).notNull().default("1");

// ───────────────────────── Plateforme ─────────────────────────
type ForecastScenario = { salesPct: number; costsPct: number; collectionPct: number };
export const tenants = pgTable("tenants", {
  id: pk(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  legalName: text("legal_name"),
  country: text("country").notNull().default("CD"),
  address: text("address"),
  phone: text("phone"),
  email: text("email"),
  taxInfo: jsonb("tax_info").$type<{ rccm?: string; idnat?: string; nif?: string }>().notNull().default({}),
  baseCurrency: text("base_currency").notNull().default("USD"),
  fxRate: numeric("fx_rate", { precision: 18, scale: 4 }).notNull().default("2800"),
  profitTarget: money("profit_target"),
  expiryAlertDays: integer("expiry_alert_days").notNull().default(30),
  operationalConfig: jsonb("operational_config").$type<{
    costMethod: "lot_actual" | "weighted_average";
    approvalThresholds: { purchase: number; adjustment: number; loss: number };
    threeWayMatchTolerancePct: number;
    marketer: { stockLimit: number; commissionType: "percentage" | "fixed_unit" | "base_price_gap"; commissionValue: number };
    units: Array<{ name: string; symbol: string; baseUnit: string; factor: number }>;
    purchaseCategories: string[];
    paymentAccountTypes: Array<"cash" | "bank" | "mobile_money">;
    initialLocations: { warehouses: number; pointsOfSale: number };
    taxes: Array<{ code: string; label: string; ratePct: number; includedInPrice: boolean }>;
    priceRounding: "none" | "usd_1" | "cdf_500";
    indirectCostAllocation: "per_unit" | "per_hour" | "cost_pct";
    expenseApprovalThreshold: number;
    expenseReceiptThreshold: number;
    marginBasis: "on_cost" | "on_price";
    monthlyBudgetsEnabled: boolean;
    saleDiscountMaxPct?: number;
    /** `taxes` ne s'applique aux ventes que si `enabled` est vrai (Fiscalité). */
    invoiceTaxes?: { enabled: boolean; validatedBy?: string; reference?: string };
    /** Hypothèses de trésorerie prévisionnelle (Finances → Prévisions). */
    forecast?: { prudent: ForecastScenario; ambitious: ForecastScenario; minCash: number; cashSharePct: number | null; delayMonths: number };
    /** Écriture manuelle : comptabilisée tout de suite, ou après validation par une autre personne. */
    entryApproval?: "none" | "required";
    /** Jours avant l'alerte « facture impayée » (30 par défaut, 0 = jamais). */ receivableAlertDays?: number;
    documents?: { logo?: string; footer?: string; terms?: string; prefixes?: Record<string, string> };
  }>().notNull().default({
    costMethod: "lot_actual",
    approvalThresholds: { purchase: 0, adjustment: 0, loss: 0 },
    threeWayMatchTolerancePct: 2,
    marketer: { stockLimit: 0, commissionType: "percentage", commissionValue: 0 },
    units: [],
    purchaseCategories: [],
    paymentAccountTypes: ["cash", "bank", "mobile_money"],
    initialLocations: { warehouses: 1, pointsOfSale: 0 },
    taxes: [],
    priceRounding: "none",
    indirectCostAllocation: "per_unit",
    expenseApprovalThreshold: 0,
    expenseReceiptThreshold: 0,
    marginBasis: "on_cost",
    monthlyBudgetsEnabled: false,
  }),
  plan: text("plan").notNull().default("standard"),
  active: boolean("active").notNull().default(true),
  createdAt: created(),
});

const tid = () => uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" });

export const users = pgTable("users", {
  id: pk(),
  tenantId: uuid("tenant_id").references(() => tenants.id, { onDelete: "cascade" }),
  workspaceId: uuid("workspace_id"),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  passwordHash: text("password_hash").notNull(),
  role: text("role").notNull(),
  active: boolean("active").notNull().default(true),
  failedAttempts: integer("failed_attempts").notNull().default(0),
  lockedUntil: timestamp("locked_until", { withTimezone: true }),
  lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
  createdAt: created(),
});

export const adminWorkspaces = pgTable("admin_workspaces", {
  id: pk(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  ownerAdminId: uuid("owner_admin_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  createdAt: created(),
}, (t) => [uniqueIndex("admin_workspace_owner_unique").on(t.ownerAdminId)]);

export const sessions = pgTable("sessions", {
  id: text("id").primaryKey(), // sha256 du jeton
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  tenantId: uuid("tenant_id"),
  workspaceId: uuid("workspace_id"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  ip: text("ip"),
  userAgent: text("user_agent"),
  createdAt: created(),
});

export const adminInvitations = pgTable("admin_invitations", {
  id: pk(),
  tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  email: text("email").notNull(),
  name: text("name").notNull(),
  invitedRole: text("invited_role").notNull().default("company_admin"),
  tokenHash: text("token_hash").notNull().unique(),
  invitedBy: uuid("invited_by").notNull().references(() => users.id),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  acceptedAt: timestamp("accepted_at", { withTimezone: true }),
  createdAt: created(),
}, (t) => [index("admin_invitation_tenant_email_idx").on(t.tenantId, t.email)]);

export const rolePermissions = pgTable("role_permissions", {
  tenantId: tid(),
  workspaceId: uuid("workspace_id").notNull(),
  role: text("role").notNull(),
  permissions: jsonb("permissions").$type<string[]>().notNull(),
}, (t) => [primaryKey({ columns: [t.tenantId, t.workspaceId, t.role] })]);

export const auditLogs = pgTable("audit_logs", {
  id: pk(),
  tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  userId: uuid("user_id"),
  userName: text("user_name"),
  action: text("action").notNull(),
  entity: text("entity").notNull(),
  entityId: text("entity_id"),
  details: jsonb("details"),
  createdAt: created(),
}, (t) => [index("audit_tenant_idx").on(t.tenantId, t.createdAt)]);

export const sequences = pgTable("sequences", {
  tenantId: tid(),
  key: text("key").notNull(),
  year: integer("year").notNull(),
  value: integer("value").notNull().default(0),
}, (t) => [primaryKey({ columns: [t.tenantId, t.key, t.year] })]);

export const idempotencyKeys = pgTable("idempotency_keys", {
  tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  scope: text("scope").notNull(),
  key: text("key").notNull(),
  resultId: text("result_id"),
  createdAt: created(),
}, (t) => [uniqueIndex("idem_workspace_uniq").on(t.tenantId, t.workspaceId, t.scope, t.key)]);

export const notifications = pgTable("notifications", {
  id: pk(),
  tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  dedupeKey: text("dedupe_key").notNull(),
  type: text("type").notNull(),
  severity: text("severity").notNull().default("info"),
  title: text("title").notNull(),
  body: text("body"),
  link: text("link"),
  read: boolean("read").notNull().default(false),
  createdAt: created(),
}, (t) => [uniqueIndex("notif_dedupe").on(t.tenantId, t.workspaceId, t.dedupeKey)]);

// ───────────────────────── Référentiels ─────────────────────────
export const pointsOfSale = pgTable("points_of_sale", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  name: text("name").notNull(),
  address: text("address"),
  managerName: text("manager_name"),
  phone: text("phone"),
  restockFrequencyDays: integer("restock_frequency_days"),
  active: boolean("active").notNull().default(true),
  createdAt: created(),
});

export const locations = pgTable("locations", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  name: text("name").notNull(),
  type: text("type").notNull(), // warehouse | pos
  isMain: boolean("is_main").notNull().default(false),
  posId: uuid("pos_id").references(() => pointsOfSale.id),
  marketerId: uuid("marketer_id"),
  active: boolean("active").notNull().default(true),
});

export const marketers = pgTable("marketers", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  userId: uuid("user_id").notNull().references(() => users.id),
  name: text("name").notNull(),
  commissionType: text("commission_type").notNull().default("percentage"), // percentage | fixed_unit | base_price_gap
  commissionValue: numeric("commission_value", { precision: 18, scale: 4 }).notNull().default("0"),
  basePrice: numeric("base_price", { precision: 18, scale: 4 }).notNull().default("0"),
  stockLimit: money("stock_limit"),
  monthlyTarget: money("monthly_target"),
  active: boolean("active").notNull().default(true),
  createdAt: created(),
}, (t) => [uniqueIndex("marketers_user").on(t.tenantId, t.workspaceId, t.userId)]);

export const marketerDeliveries = pgTable("marketer_deliveries", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  number: text("number").notNull(),
  marketerId: uuid("marketer_id").notNull().references(() => marketers.id),
  deliveryDate: date("delivery_date", { mode: "string" }).notNull(),
  notes: text("notes"),
  createdBy: uuid("created_by"),
  createdAt: created(),
}, (t) => [uniqueIndex("marketer_delivery_number").on(t.tenantId, t.workspaceId, t.number)]);

export const marketerDeliveryItems = pgTable("marketer_delivery_items", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  deliveryId: uuid("delivery_id").notNull().references(() => marketerDeliveries.id),
  productId: uuid("product_id").notNull().references(() => products.id),
  lotId: uuid("lot_id").notNull().references(() => lots.id),
  qty: qty("qty"),
  unitCost: cost4("unit_cost"),
});

export const marketerSettlements = pgTable("marketer_settlements", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  marketerId: uuid("marketer_id").notNull().references(() => marketers.id),
  accountId: uuid("account_id").notNull().references(() => accounts.id),
  amount: money("amount"),
  settlementDate: date("settlement_date", { mode: "string" }).notNull(),
  notes: text("notes"),
  createdBy: uuid("created_by"),
  createdAt: created(),
});

export const products = pgTable("products", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  name: text("name").notNull(),
  sku: text("sku").notNull(),
  category: text("category"),
  returnableSince: date("returnable_since", { mode: "string" }), // emballage consigné, suivi à partir de cette date
  kind: text("kind").notNull().default("finished"), // raw_material | packaging | semi_finished | finished
  photoUrl: text("photo_url"),
  description: text("description"),
  unit: text("unit").notNull().default("unité"),
  packaging: text("packaging"),
  purchasePrice: cost4("purchase_price"),
  costPrice: cost4("cost_price"),
  salePrice: cost4("sale_price"),
  minStock: qty("min_stock"),
  maxStock: qty("max_stock"), // 0 = pas de maximum
  taxExempt: boolean("tax_exempt").notNull().default(false),
  depositAmount: money("deposit_amount"), // consigne par emballage, USD
  storageConditions: text("storage_conditions"),
  shelfLifeDays: integer("shelf_life_days"), // uniquement si validée par un responsable qualité
  shelfLifeValidatedBy: text("shelf_life_validated_by"),
  shelfLifeValidatedAt: date("shelf_life_validated_at", { mode: "string" }),
  rotation: text("rotation").notNull().default("FEFO"),
  targetMarginPct: numeric("target_margin_pct", { precision: 6, scale: 2 }),
  active: boolean("active").notNull().default(true),
  createdAt: created(),
}, (t) => [uniqueIndex("products_sku").on(t.tenantId, t.workspaceId, t.sku)]);

export const customers = pgTable("customers", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  code: text("code").notNull(),
  name: text("name").notNull(),
  type: text("type").notNull().default("individual"), // individual | company | partner | reseller | other
  typeLabel: text("type_label"), // libellé libre quand type = other
  whatsapp: text("whatsapp"),
  createdBy: uuid("created_by"),
  phone: text("phone"), email: text("email"), address: text("address"),
  creditLimit: money("credit_limit"),
  notes: text("notes"),
  active: boolean("active").notNull().default(true),
  createdAt: created(),
}, (t) => [uniqueIndex("customers_code").on(t.tenantId, t.workspaceId, t.code)]);

export const suppliers = pgTable("suppliers", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  code: text("code").notNull(),
  name: text("name").notNull(),
  contact: text("contact"), phone: text("phone"), email: text("email"), address: text("address"),
  paymentTermsDays: integer("payment_terms_days").notNull().default(0),
  notes: text("notes"),
  active: boolean("active").notNull().default(true),
  createdAt: created(),
}, (t) => [uniqueIndex("suppliers_code").on(t.tenantId, t.workspaceId, t.code)]);

// ───────────────────────── Stocks ─────────────────────────
export const lots = pgTable("lots", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  lotNumber: text("lot_number").notNull(),
  productId: uuid("product_id").notNull().references(() => products.id),
  kind: text("kind").notNull(), // supplier | production | adjustment
  supplierId: uuid("supplier_id").references(() => suppliers.id),
  supplierLotRef: text("supplier_lot_ref"),
  receiptId: uuid("receipt_id"),
  productionId: uuid("production_id"),
  receivedAt: date("received_at", { mode: "string" }).notNull(),
  expiryDate: date("expiry_date", { mode: "string" }),
  qualityStatus: text("quality_status").notNull().default("approved"), // approved | pending | rejected | quarantine
  initialQty: qty("initial_qty"),
  unitCost: cost4("unit_cost"),
  notes: text("notes"),
  createdAt: created(),
}, (t) => [uniqueIndex("lots_number").on(t.tenantId, t.workspaceId, t.lotNumber), index("lots_product").on(t.tenantId, t.productId)]);

export const stockMovements = pgTable("stock_movements", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  reference: text("reference").notNull(),
  productId: uuid("product_id").notNull().references(() => products.id),
  lotId: uuid("lot_id").notNull().references(() => lots.id),
  locationId: uuid("location_id").notNull().references(() => locations.id),
  type: text("type").notNull(),
  qty: numeric("qty", { precision: 18, scale: 3 }).notNull(), // signé : + entrée, − sortie
  unitCost: cost4("unit_cost"),
  sourceType: text("source_type"),
  sourceId: text("source_id"),
  groupId: uuid("group_id"),
  reason: text("reason"),
  movementDate: date("movement_date", { mode: "string" }).notNull(),
  createdBy: uuid("created_by"),
  createdAt: created(),
}, (t) => [
  index("mov_prod_loc").on(t.tenantId, t.productId, t.locationId),
  index("mov_lot").on(t.tenantId, t.lotId),
  index("mov_source").on(t.tenantId, t.sourceType, t.sourceId),
]);

export const inventories = pgTable("inventories", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  number: text("number").notNull(),
  locationId: uuid("location_id").notNull().references(() => locations.id),
  inventoryDate: date("inventory_date", { mode: "string" }).notNull(),
  notes: text("notes"),
  createdBy: uuid("created_by"),
  createdAt: created(),
});
export const inventoryItems = pgTable("inventory_items", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  inventoryId: uuid("inventory_id").notNull().references(() => inventories.id),
  productId: uuid("product_id").notNull().references(() => products.id),
  lotId: uuid("lot_id").notNull().references(() => lots.id),
  systemQty: qty("system_qty"), countedQty: qty("counted_qty"), diff: qty("diff"),
});

// ───────────────────────── Achats ─────────────────────────
export const purchaseOrders = pgTable("purchase_orders", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  number: text("number").notNull(),
  supplierId: uuid("supplier_id").notNull().references(() => suppliers.id),
  orderDate: date("order_date", { mode: "string" }).notNull(),
  expectedDate: date("expected_date", { mode: "string" }),
  currency: text("currency").notNull().default("USD"),
  fxRate: fx(),
  status: text("status").notNull().default("ordered"), // ordered | partially_received | received | cancelled
  total: money("total"),
  ancillaryCosts: money("ancillary_costs"),
  notes: text("notes"),
  createdBy: uuid("created_by"),
  createdAt: created(),
}, (t) => [uniqueIndex("po_number").on(t.tenantId, t.workspaceId, t.number)]);
export const purchaseOrderItems = pgTable("purchase_order_items", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  orderId: uuid("order_id").notNull().references(() => purchaseOrders.id),
  productId: uuid("product_id").notNull().references(() => products.id),
  qty: qty("qty"),
  unitPrice: price8("unit_price"),
  enteredUnit: text("entered_unit"),
  enteredQty: numeric("entered_qty", { precision: 18, scale: 3 }),
  receivedQty: qty("received_qty"),
  ancillaryCostAllocated: money("ancillary_cost_allocated"),
});
export const purchaseReceipts = pgTable("purchase_receipts", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  number: text("number").notNull(),
  orderId: uuid("order_id").notNull().references(() => purchaseOrders.id),
  supplierId: uuid("supplier_id").notNull().references(() => suppliers.id),
  receiptDate: date("receipt_date", { mode: "string" }).notNull(),
  locationId: uuid("location_id").notNull().references(() => locations.id),
  deliveryRef: text("delivery_ref"),
  ancillaryCosts: money("ancillary_costs"),
  notes: text("notes"),
  createdBy: uuid("created_by"),
  createdAt: created(),
}, (t) => [uniqueIndex("pr_number").on(t.tenantId, t.workspaceId, t.number)]);
export const purchaseReceiptItems = pgTable("purchase_receipt_items", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  receiptId: uuid("receipt_id").notNull().references(() => purchaseReceipts.id),
  orderItemId: uuid("order_item_id").notNull().references(() => purchaseOrderItems.id),
  productId: uuid("product_id").notNull().references(() => products.id),
  lotId: uuid("lot_id").notNull().references(() => lots.id),
  qty: qty("qty"),
  returnedQty: qty("returned_qty"),
  unitPrice: price8("unit_price"),
  ancillaryCost: money("ancillary_cost"),
});
export const supplierInvoices = pgTable("supplier_invoices", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  number: text("number").notNull(),
  supplierId: uuid("supplier_id").notNull().references(() => suppliers.id),
  orderId: uuid("order_id").references(() => purchaseOrders.id),
  receiptId: uuid("receipt_id").references(() => purchaseReceipts.id),
  supplierRef: text("supplier_ref"),
  invoiceDate: date("invoice_date", { mode: "string" }).notNull(),
  dueDate: date("due_date", { mode: "string" }),
  currency: text("currency").notNull().default("USD"),
  fxRate: fx(),
  total: money("total"),
  paid: money("paid"),
  status: text("status").notNull().default("unpaid"), // unpaid | partial | paid
  matchStatus: text("match_status"), // null (non rapprochée) | matched | disputed
  invoicedTotal: numeric("invoiced_total", { precision: 18, scale: 2 }),
  matchNote: text("match_note"),
  createdAt: created(),
}, (t) => [uniqueIndex("si_number").on(t.tenantId, t.workspaceId, t.number)]);
export const supplierPriceHistory = pgTable("supplier_price_history", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  supplierId: uuid("supplier_id").notNull().references(() => suppliers.id),
  productId: uuid("product_id").notNull().references(() => products.id),
  price: cost4("price"),
  currency: text("currency").notNull().default("USD"),
  fxRate: fx(),
  priceDate: date("price_date", { mode: "string" }).notNull(),
  receiptId: uuid("receipt_id"),
});

// ───────────────────────── Finances ─────────────────────────
export const accounts = pgTable("accounts", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  name: text("name").notNull(),
  type: text("type").notNull(), // cash | bank | mobile_money
  currency: text("currency").notNull().default("USD"),
  openingBalance: money("opening_balance"),
  active: boolean("active").notNull().default(true),
  createdAt: created(),
});
/** Historique des taux CDF pour 1 USD : une opération utilise le taux en vigueur à sa date. */
export const exchangeRates = pgTable("exchange_rates", {
  id: pk(), tenantId: tid(),
  rateDate: date("rate_date", { mode: "string" }).notNull(),
  rate: numeric("rate", { precision: 18, scale: 4 }).notNull(),
  note: text("note"),
  createdBy: uuid("created_by"),
  createdAt: created(),
}, (t) => [uniqueIndex("exchange_rates_day").on(t.tenantId, t.rateDate)]);
/** Clôture comptable : aucune écriture datée jusqu'à `periodEnd` tant qu'elle n'est pas rouverte. */
export const accountingClosures = pgTable("accounting_closures", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  periodEnd: date("period_end", { mode: "string" }).notNull(),
  notes: text("notes"),
  closedBy: uuid("closed_by"),
  closedByName: text("closed_by_name"),
  createdAt: created(),
  reopenedAt: timestamp("reopened_at", { withTimezone: true }),
  reopenedByName: text("reopened_by_name"),
  reopenReason: text("reopen_reason"),
}, (t) => [uniqueIndex("accounting_closures_active").on(t.tenantId, t.workspaceId, t.periodEnd).where(sql`reopened_at is null`)]);
/** Emballages consignés : retours, casse et bouteilles déjà chez les clients au démarrage (les livraisons viennent des ventes). */
export const packagingMovements = pgTable("packaging_movements", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  reference: text("reference").notNull(),
  productId: uuid("product_id").notNull().references(() => products.id),
  customerId: uuid("customer_id").references(() => customers.id),
  type: text("type").notNull(), // opening | returned | broken
  qty: qty("qty"),
  movementDate: date("movement_date", { mode: "string" }).notNull(),
  notes: text("notes"),
  lotId: uuid("lot_id").references(() => lots.id),
  reversesId: uuid("reverses_id"),
  createdBy: uuid("created_by"),
  createdAt: created(),
}, (t) => [index("packaging_movements_product").on(t.tenantId, t.workspaceId, t.productId)]);
/** Immobilisations : biens durables. Montants en USD au taux du jour d'acquisition ; l'amortissement est linéaire. */
export const fixedAssets = pgTable("fixed_assets", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  reference: text("reference").notNull(),
  name: text("name").notNull(),
  acquisitionDate: date("acquisition_date", { mode: "string" }).notNull(),
  serviceDate: date("service_date", { mode: "string" }).notNull(),
  costUsd: numeric("cost_usd", { precision: 18, scale: 2 }).notNull(),
  residualUsd: numeric("residual_usd", { precision: 18, scale: 2 }).notNull().default("0"),
  priorUsd: numeric("prior_usd", { precision: 18, scale: 2 }).notNull().default("0"), // amortissements antérieurs d'un bien repris
  months: integer("months").notNull(),
  accountId: uuid("account_id").references(() => accounts.id), // vide = bien déjà possédé
  receiptRef: text("receipt_ref"),
  status: text("status").notNull().default("active"), // active | cancelled | disposed
  disposedOn: date("disposed_on", { mode: "string" }), disposalKind: text("disposal_kind"), disposalUsd: numeric("disposal_usd", { precision: 18, scale: 2 }), disposalReason: text("disposal_reason"),
  category: text("category"), supplierId: uuid("supplier_id").references(() => suppliers.id),
  cancelReason: text("cancel_reason"),
  createdBy: uuid("created_by"),
  createdAt: created(),
}, (t) => [index("fixed_assets_tenant").on(t.tenantId, t.workspaceId)]);
export const assetDepreciations = pgTable("asset_depreciations", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  assetId: uuid("asset_id").notNull().references(() => fixedAssets.id),
  period: text("period").notNull(), // AAAA-MM
  amountUsd: numeric("amount_usd", { precision: 18, scale: 2 }).notNull(),
  createdBy: uuid("created_by"),
  createdAt: created(),
}, (t) => [uniqueIndex("asset_depreciations_period").on(t.assetId, t.period)]);
export const finTransactions = pgTable("fin_transactions", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  reference: text("reference").notNull(),
  accountId: uuid("account_id").notNull().references(() => accounts.id),
  txDate: date("tx_date", { mode: "string" }).notNull(),
  kind: text("kind").notNull(), // customer_payment | supplier_payment | expense | income | transfer_in | transfer_out | refund | training_payment | reversal
  amount: numeric("amount", { precision: 18, scale: 2 }).notNull(), // signé, devise du compte
  currency: text("currency").notNull(),
  fxRate: fx(),
  category: text("category"),
  description: text("description"),
  sourceType: text("source_type"),
  sourceId: text("source_id"),
  groupId: uuid("group_id"),
  reversesId: uuid("reverses_id"),
  createdBy: uuid("created_by"),
  createdAt: created(),
}, (t) => [uniqueIndex("fintx_ref").on(t.tenantId, t.workspaceId, t.reference), index("fintx_acc").on(t.tenantId, t.accountId, t.txDate)]);
export const cashClosures = pgTable("cash_closures", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  accountId: uuid("account_id").notNull().references(() => accounts.id),
  closureDate: date("closure_date", { mode: "string" }).notNull(),
  expectedBalance: money("expected_balance"),
  countedBalance: money("counted_balance"),
  difference: money("difference"),
  notes: text("notes"),
  closedBy: uuid("closed_by"),
  createdAt: created(),
}, (t) => [uniqueIndex("closure_unique").on(t.accountId, t.closureDate)]);
export const expenses = pgTable("expenses", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  reference: text("reference").notNull(),
  expenseDate: date("expense_date", { mode: "string" }).notNull(),
  category: text("category").notNull(),
  description: text("description"),
  amount: money("amount"),
  currency: text("currency").notNull().default("USD"),
  fxRate: fx(),
  accountId: uuid("account_id").notNull().references(() => accounts.id),
  supplierId: uuid("supplier_id").references(() => suppliers.id),
  productionId: uuid("production_id"),
  productionRelated: boolean("production_related").notNull().default(false),
  status: text("status").notNull().default("validated"), // validated | cancelled
  cancelReason: text("cancel_reason"),
  receiptRef: text("receipt_ref"),
  createdBy: uuid("created_by"),
  createdAt: created(),
}, (t) => [uniqueIndex("exp_ref").on(t.tenantId, t.workspaceId, t.reference)]);

export const payments = pgTable("payments", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  reference: text("reference").notNull(),
  direction: text("direction").notNull(), // in | out
  partyType: text("party_type").notNull(), // customer | supplier | beneficiary
  customerId: uuid("customer_id").references(() => customers.id),
  supplierId: uuid("supplier_id").references(() => suppliers.id),
  beneficiaryId: uuid("beneficiary_id"),
  saleId: uuid("sale_id"),
  supplierInvoiceId: uuid("supplier_invoice_id"),
  accountId: uuid("account_id").notNull().references(() => accounts.id),
  amount: money("amount"),
  currency: text("currency").notNull(),
  fxRate: fx(),
  method: text("method").notNull().default("cash"),
  paymentDate: date("payment_date", { mode: "string" }).notNull(),
  status: text("status").notNull().default("validated"),
  notes: text("notes"),
  createdBy: uuid("created_by"),
  createdAt: created(),
}, (t) => [uniqueIndex("pay_ref").on(t.tenantId, t.workspaceId, t.reference)]);

// ───────────────────────── Ventes ─────────────────────────
export const sales = pgTable("sales", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  number: text("number").notNull(),
  invoiceNumber: text("invoice_number"),
  status: text("status").notNull().default("validated"), // quote | order | validated | cancelled
  quoteNumber: text("quote_number"),
  validUntil: date("valid_until", { mode: "string" }),
  customerId: uuid("customer_id").references(() => customers.id),
  posId: uuid("pos_id").references(() => pointsOfSale.id),
  sellerId: uuid("seller_id"),
  sellerName: text("seller_name"),
  // Règle de commission figée à la date de la vente (un changement de taux ne modifie pas le passé)
  commissionType: text("commission_type"),
  commissionValue: numeric("commission_value", { precision: 18, scale: 4 }),
  commissionBasePrice: numeric("commission_base_price", { precision: 18, scale: 4 }),
  locationId: uuid("location_id").notNull().references(() => locations.id),
  saleDate: date("sale_date", { mode: "string" }).notNull(),
  currency: text("currency").notNull().default("USD"),
  fxRate: fx(),
  subtotal: money("subtotal"),
  discountTotal: money("discount_total"),
  total: money("total"),
  paid: money("paid"),
  returnedTotal: money("returned_total"),
  taxTotal: money("tax_total"), returnedTax: money("returned_tax"),
  taxLines: jsonb("tax_lines").$type<TaxLine[]>().notNull().default([]),
  netRevenue: numeric("net_revenue", { precision: 18, scale: 2 }).generatedAlwaysAs(sql`total - returned_total - tax_total + returned_tax`), // chiffre d'affaires hors taxes
  balance: money("balance"),
  costTotal: money("cost_total"), // USD
  paymentMethod: text("payment_method"),
  notes: text("notes"),
  cancelReason: text("cancel_reason"),
  cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  createdBy: uuid("created_by"),
  createdAt: created(),
}, (t) => [
  uniqueIndex("sales_number").on(t.tenantId, t.workspaceId, t.number),
  uniqueIndex("sales_invoice").on(t.tenantId, t.workspaceId, t.invoiceNumber),
  index("sales_date").on(t.tenantId, t.saleDate),
]);
export const saleItems = pgTable("sale_items", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  saleId: uuid("sale_id").notNull().references(() => sales.id),
  productId: uuid("product_id").notNull().references(() => products.id),
  qty: qty("qty"),
  unitPrice: cost4("unit_price"),
  enteredUnit: text("entered_unit"),
  enteredQty: numeric("entered_qty", { precision: 18, scale: 3 }),
  discount: money("discount"),
  lineTotal: money("line_total"),
  taxAmount: money("tax_amount"), taxAdded: money("tax_added"), // taxe de la ligne ; part ajoutée au prix
  commissionType: text("commission_type"), commissionValue: numeric("commission_value", { precision: 18, scale: 4 }), // règle propre au produit, figée
  unitCost: cost4("unit_cost"), // USD, coût moyen des lots alloués
  returnedQty: qty("returned_qty"),
});
export const saleItemLots = pgTable("sale_item_lots", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  saleItemId: uuid("sale_item_id").notNull().references(() => saleItems.id),
  saleId: uuid("sale_id").notNull().references(() => sales.id),
  productId: uuid("product_id").notNull().references(() => products.id),
  lotId: uuid("lot_id").notNull().references(() => lots.id),
  qty: qty("qty"),
  returnedQty: qty("returned_qty"),
  unitCost: cost4("unit_cost"),
}, (t) => [index("sil_lot").on(t.tenantId, t.lotId)]);
export const saleReturns = pgTable("sale_returns", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  number: text("number").notNull(),
  saleId: uuid("sale_id").notNull().references(() => sales.id),
  reason: text("reason").notNull(),
  returnValue: money("return_value"),
  appliedToBalance: money("applied_to_balance"),
  refundAmount: money("refund_amount"),
  accountId: uuid("account_id").references(() => accounts.id),
  returnDate: date("return_date", { mode: "string" }).notNull(),
  createdBy: uuid("created_by"),
  createdAt: created(),
});
export const saleReturnItems = pgTable("sale_return_items", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  returnId: uuid("return_id").notNull().references(() => saleReturns.id),
  saleItemId: uuid("sale_item_id").notNull().references(() => saleItems.id),
  productId: uuid("product_id").notNull().references(() => products.id),
  qty: qty("qty"),
  restocked: boolean("restocked").notNull().default(true),
  value: money("value"),
});

export const deliveries = pgTable("deliveries", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  number: text("number").notNull(),
  posId: uuid("pos_id").notNull().references(() => pointsOfSale.id),
  direction: text("direction").notNull().default("out"), // out : entrepôt → PDV ; return : PDV → entrepôt
  deliveryDate: date("delivery_date", { mode: "string" }).notNull(),
  notes: text("notes"),
  createdBy: uuid("created_by"),
  createdAt: created(),
});
export const deliveryItems = pgTable("delivery_items", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  deliveryId: uuid("delivery_id").notNull().references(() => deliveries.id),
  productId: uuid("product_id").notNull().references(() => products.id),
  lotId: uuid("lot_id").notNull().references(() => lots.id),
  qty: qty("qty"),
  unitCost: cost4("unit_cost"),
});

// ───────────────────────── Production ─────────────────────────
export const recipes = pgTable("recipes", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  name: text("name").notNull(),
  productId: uuid("product_id").notNull().references(() => products.id),
  outputQty: qty("output_qty"),
  instructions: text("instructions"),
  version: integer("version").notNull().default(1),
  active: boolean("active").notNull().default(true),
  createdAt: created(),
});
export const recipeItems = pgTable("recipe_items", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  recipeId: uuid("recipe_id").notNull().references(() => recipes.id),
  productId: uuid("product_id").notNull().references(() => products.id),
  qty: qty("qty"),
});
/** Composition figée d'une recette à une version donnée. */
export type RecipeSnapshot = { name: string; outputQty: string | number; instructions: string | null; items: { productId: string; name: string; unit: string; kind: string; qty: string | number }[] };
export const recipeVersions = pgTable("recipe_versions", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  recipeId: uuid("recipe_id").notNull().references(() => recipes.id),
  version: integer("version").notNull(),
  snapshot: jsonb("snapshot").$type<RecipeSnapshot>().notNull(),
  createdByName: text("created_by_name"),
  createdAt: created(),
}, (t) => [uniqueIndex("recipe_versions_unique").on(t.recipeId, t.version)]);
export const productions = pgTable("productions", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  number: text("number").notNull(),
  recipeId: uuid("recipe_id").notNull().references(() => recipes.id),
  recipeVersion: integer("recipe_version"),
  recipeSnapshot: jsonb("recipe_snapshot").$type<RecipeSnapshot>(),
  productId: uuid("product_id").notNull().references(() => products.id),
  lotId: uuid("lot_id"),
  lotNumber: text("lot_number"),
  plannedDate: date("planned_date", { mode: "string" }).notNull(),
  completedAt: date("completed_at", { mode: "string" }),
  responsibleId: uuid("responsible_id"),
  responsibleName: text("responsible_name"),
  plannedQty: qty("planned_qty"),
  obtainedQty: qty("obtained_qty"),
  sellableQty: qty("sellable_qty"),
  lossQty: qty("loss_qty"),
  yieldPct: numeric("yield_pct", { precision: 8, scale: 2 }).notNull().default("0"),
  status: text("status").notNull().default("planned"), // draft | planned | waiting_materials | in_progress | completed | quality_control | controlled | rejected | cancelled
  locationId: uuid("location_id").references(() => locations.id), // null = entrepôt principal
  equipmentIds: jsonb("equipment_ids").$type<string[]>().notNull().default([]),
  params: jsonb("params").$type<Record<string, string | number>>().notNull().default({}),
  materialCost: cost4("material_cost"), packagingCost: cost4("packaging_cost"), laborCost: cost4("labor_cost"),
  electricityCost: cost4("electricity_cost"), waterCost: cost4("water_cost"), transportCost: cost4("transport_cost"),
  maintenanceCost: cost4("maintenance_cost"), indirectCost: cost4("indirect_cost"), otherCost: cost4("other_cost"),
  totalCost: cost4("total_cost"), unitCost: cost4("unit_cost"),
  notes: text("notes"),
  rejectionReason: text("rejection_reason"),
  createdBy: uuid("created_by"),
  createdAt: created(),
}, (t) => [uniqueIndex("prod_number").on(t.tenantId, t.workspaceId, t.number)]);
export const productionConsumptions = pgTable("production_consumptions", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  productionId: uuid("production_id").notNull().references(() => productions.id),
  productId: uuid("product_id").notNull().references(() => products.id),
  lotId: uuid("lot_id").notNull().references(() => lots.id),
  qty: qty("qty"),
  unitCost: cost4("unit_cost"),
});
export const qualitySpecs = pgTable("quality_specs", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  productId: uuid("product_id").references(() => products.id),
  parameter: text("parameter").notNull(),
  unit: text("unit"),
  minValue: numeric("min_value", { precision: 18, scale: 3 }),
  maxValue: numeric("max_value", { precision: 18, scale: 3 }),
  validatedBy: text("validated_by").notNull(),
  validatedAt: date("validated_at", { mode: "string" }).notNull(),
  active: boolean("active").notNull().default(true),
});
export const qualityChecks = pgTable("quality_checks", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  productionId: uuid("production_id").notNull().references(() => productions.id),
  lotId: uuid("lot_id"),
  parameter: text("parameter").notNull(),
  unit: text("unit"),
  valueNum: numeric("value_num", { precision: 18, scale: 3 }),
  valueText: text("value_text"),
  minValue: numeric("min_value", { precision: 18, scale: 3 }),
  maxValue: numeric("max_value", { precision: 18, scale: 3 }),
  result: text("result").notNull(), // pass | fail
  notes: text("notes"),
  checkedBy: text("checked_by"),
  checkedAt: timestamp("checked_at", { withTimezone: true }).notNull().defaultNow(),
});

// ───────────────────────── Comptabilité ─────────────────────────
export const glAccounts = pgTable("gl_accounts", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  code: text("code").notNull(),
  label: text("label").notNull(),
  accountClass: integer("account_class").notNull(),
  type: text("type").notNull(), // asset | liability | equity | expense | income
  active: boolean("active").notNull().default(true),
}, (t) => [uniqueIndex("gl_code").on(t.tenantId, t.workspaceId, t.code)]);
/** Règles d'imputation configurables : opération → compte (défauts dans accounting.ts). */
export const postingRules = pgTable("posting_rules", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  ruleKey: text("rule_key").notNull(),
  accountCode: text("account_code").notNull(),
  updatedBy: uuid("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex("posting_rules_key").on(t.tenantId, t.workspaceId, t.ruleKey)]);
export const journals = pgTable("journals", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  code: text("code").notNull(),
  label: text("label").notNull(),
}, (t) => [uniqueIndex("journal_code").on(t.tenantId, t.workspaceId, t.code)]);
export const journalEntries = pgTable("journal_entries", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  number: text("number").notNull(),
  journalCode: text("journal_code").notNull(),
  entryDate: date("entry_date", { mode: "string" }).notNull(),
  label: text("label").notNull(),
  sourceType: text("source_type"),
  sourceId: text("source_id"),
  reversesId: uuid("reverses_id"),
  createdBy: uuid("created_by"),
  createdAt: created(),
}, (t) => [uniqueIndex("je_number").on(t.tenantId, t.workspaceId, t.number), index("je_source").on(t.tenantId, t.sourceType, t.sourceId)]);
export const journalLines = pgTable("journal_lines", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  entryId: uuid("entry_id").notNull().references(() => journalEntries.id),
  accountCode: text("account_code").notNull(),
  debit: numeric("debit", { precision: 18, scale: 2 }).notNull().default("0"),
  credit: numeric("credit", { precision: 18, scale: 2 }).notNull().default("0"),
  label: text("label"),
}, (t) => [index("jl_acc").on(t.tenantId, t.accountCode), index("jl_entry").on(t.entryId)]);
export const accountingAttestations = pgTable("accounting_attestations", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  periodFrom: date("period_from", { mode: "string" }).notNull(),
  periodTo: date("period_to", { mode: "string" }).notNull(),
  accountantName: text("accountant_name").notNull(),
  licenseNumber: text("license_number"),
  notes: text("notes"),
  createdAt: created(),
});

// ───────────────────────── Formations & accompagnements ─────────────────────────
export const programs = pgTable("programs", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  name: text("name").notNull(),
  domain: text("domain"),
  description: text("description"),
  durationHours: integer("duration_hours").notNull().default(0),
  price: money("price"),
  active: boolean("active").notNull().default(true),
});
export const beneficiaries = pgTable("beneficiaries", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  code: text("code").notNull(),
  fullName: text("full_name").notNull(),
  phone: text("phone"), email: text("email"), address: text("address"),
  companyName: text("company_name"),
  projectName: text("project_name"),
  domain: text("domain"),
  programId: uuid("program_id").references(() => programs.id),
  objectives: text("objectives"),
  recommendations: text("recommendations"),
  diagnostic: text("diagnostic"),
  status: text("status").notNull().default("active"), // active | completed | suspended
  startDate: date("start_date", { mode: "string" }),
  agreedFee: money("agreed_fee"),
  currency: text("currency").notNull().default("USD"),
  createdAt: created(),
}, (t) => [uniqueIndex("benef_code").on(t.tenantId, t.workspaceId, t.code)]);
export const trainingSessions = pgTable("training_sessions", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  programId: uuid("program_id").references(() => programs.id),
  title: text("title").notNull(),
  sessionDate: date("session_date", { mode: "string" }).notNull(),
  startTime: text("start_time"), endTime: text("end_time"),
  location: text("location"),
  trainerId: uuid("trainer_id"),
  trainerName: text("trainer_name"),
  notes: text("notes"),
  status: text("status").notNull().default("planned"), // planned | done | cancelled
});
export const attendances = pgTable("attendances", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  sessionId: uuid("session_id").notNull().references(() => trainingSessions.id),
  beneficiaryId: uuid("beneficiary_id").notNull().references(() => beneficiaries.id),
  present: boolean("present").notNull().default(false),
  score: numeric("score", { precision: 6, scale: 2 }),
  comment: text("comment"),
}, (t) => [uniqueIndex("att_unique").on(t.sessionId, t.beneficiaryId)]);
export const beneficiaryNotes = pgTable("beneficiary_notes", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  beneficiaryId: uuid("beneficiary_id").notNull().references(() => beneficiaries.id),
  type: text("type").notNull(), // result | recommendation | note | action
  content: text("content").notNull(),
  dueDate: date("due_date", { mode: "string" }), doneAt: timestamp("done_at", { withTimezone: true }), // actions à réaliser
  authorName: text("author_name"),
  createdAt: created(),
});

// ───────────────────────── Fiscalité (règles configurables, jamais auto-appliquées) ─────────────────────────
export const taxProfiles = pgTable("tax_profiles", {
  id: pk(), tenantId: tid().unique(),
  workspaceId: uuid("workspace_id"),
  legalName: text("legal_name").notNull(),
  legalForm: text("legal_form").notNull().default("SARLU"),
  regimeStatus: text("regime_status").notNull().default("pending_verification"),
  regimeName: text("regime_name"),
  accountingCurrency: text("accounting_currency").notNull().default("CDF"),
  commercialCurrencies: jsonb("commercial_currencies").$type<string[]>().notNull().default(["USD", "CDF"]),
  activities: jsonb("activities").$type<string[]>().notNull().default([]),
  nifStatus: text("nif_status").notNull().default("in_progress"),
  nif: text("nif"), rccm: text("rccm"), idnat: text("idnat"),
  taxRegistrationDate: date("tax_registration_date", { mode: "string" }),
  taxCenter: text("tax_center"),
  vatStatus: text("vat_status").notNull().default("pending_verification"),
  vatThreshold: numeric("vat_threshold", { precision: 18, scale: 2 }),
  primaryAdminId: uuid("primary_admin_id").notNull().references(() => users.id),
  updatedBy: uuid("updated_by").references(() => users.id),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const taxRuleVersions = pgTable("tax_rule_versions", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  taxType: text("tax_type").notNull(),
  version: integer("version").notNull(),
  legalReference: text("legal_reference").notNull(),
  rate: numeric("rate", { precision: 9, scale: 4 }),
  threshold: numeric("threshold", { precision: 18, scale: 2 }),
  publicationDate: date("publication_date", { mode: "string" }),
  effectiveFrom: date("effective_from", { mode: "string" }).notNull(),
  effectiveTo: date("effective_to", { mode: "string" }),
  justification: text("justification").notNull(),
  evidenceReference: text("evidence_reference"),
  createdBy: uuid("created_by").notNull().references(() => users.id),
  createdAt: created(),
}, (t) => [uniqueIndex("tax_rule_version_unique").on(t.tenantId, t.taxType, t.version), index("tax_rule_effective_idx").on(t.tenantId, t.taxType, t.effectiveFrom)]);

export const taxObligations = pgTable("tax_obligations", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  taxType: text("tax_type").notNull(),
  periodFrom: date("period_from", { mode: "string" }).notNull(),
  periodTo: date("period_to", { mode: "string" }).notNull(),
  dueDate: date("due_date", { mode: "string" }),
  currency: text("currency").notNull().default("CDF"),
  indicativeAmount: money("indicative_amount"),
  declaredAmount: numeric("declared_amount", { precision: 18, scale: 2 }),
  declarationReference: text("declaration_reference"),
  status: text("status").notNull().default("draft"),
  ruleVersionId: uuid("rule_version_id").references(() => taxRuleVersions.id),
  notes: text("notes"),
  createdBy: uuid("created_by").notNull().references(() => users.id),
  declaredBy: uuid("declared_by").references(() => users.id),
  declaredAt: timestamp("declared_at", { withTimezone: true }),
  createdAt: created(),
}, (t) => [index("tax_obligation_period_idx").on(t.tenantId, t.periodFrom, t.periodTo), index("tax_obligation_due_idx").on(t.tenantId, t.dueDate)]);

export const taxPayments = pgTable("tax_payments", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  obligationId: uuid("obligation_id").notNull().references(() => taxObligations.id),
  amount: numeric("amount", { precision: 18, scale: 2 }).notNull(),
  currency: text("currency").notNull().default("CDF"),
  paymentDate: date("payment_date", { mode: "string" }).notNull(),
  reference: text("reference"),
  accountId: uuid("account_id").references(() => accounts.id),
  evidenceReference: text("evidence_reference"),
  createdBy: uuid("created_by").notNull().references(() => users.id),
  createdAt: created(),
}, (t) => [index("tax_payment_obligation_idx").on(t.tenantId, t.obligationId, t.paymentDate)]);

// ───────────────────────── Unités, demandes d'achat, retours fournisseur, équipements ─────────────────────────
export const productUnits = pgTable("product_units", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  productId: uuid("product_id").notNull().references(() => products.id, { onDelete: "cascade" }),
  unit: text("unit").notNull(),
  factor: numeric("factor", { precision: 18, scale: 6 }).notNull(), // 1 unité = factor unités de base
}, (t) => [uniqueIndex("product_units_unique").on(t.productId, sql`lower(unit)`)]);
export const purchaseRequests = pgTable("purchase_requests", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  number: text("number").notNull(),
  status: text("status").notNull().default("pending"), // pending | approved | rejected | ordered | cancelled
  reason: text("reason").notNull(),
  neededDate: date("needed_date", { mode: "string" }),
  productionId: uuid("production_id").references(() => productions.id),
  orderId: uuid("order_id").references(() => purchaseOrders.id),
  requestedBy: uuid("requested_by"),
  requestedByName: text("requested_by_name"),
  decidedByName: text("decided_by_name"),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  decisionReason: text("decision_reason"),
  createdAt: created(),
}, (t) => [uniqueIndex("purchase_requests_number").on(t.tenantId, t.workspaceId, t.number)]);
export const purchaseRequestItems = pgTable("purchase_request_items", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  requestId: uuid("request_id").notNull().references(() => purchaseRequests.id, { onDelete: "cascade" }),
  productId: uuid("product_id").notNull().references(() => products.id),
  qty: numeric("qty", { precision: 18, scale: 3 }).notNull(),
});
export const supplierReturns = pgTable("supplier_returns", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  number: text("number").notNull(),
  receiptId: uuid("receipt_id").notNull().references(() => purchaseReceipts.id),
  invoiceId: uuid("invoice_id").references(() => supplierInvoices.id),
  supplierId: uuid("supplier_id").notNull().references(() => suppliers.id),
  returnDate: date("return_date", { mode: "string" }).notNull(),
  reason: text("reason").notNull(),
  currency: text("currency").notNull(),
  total: numeric("total", { precision: 18, scale: 2 }).notNull(),
  refundAmount: money("refund_amount"),
  createdBy: uuid("created_by"),
  createdAt: created(),
}, (t) => [uniqueIndex("supplier_returns_number").on(t.tenantId, t.workspaceId, t.number)]);
export const supplierReturnItems = pgTable("supplier_return_items", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  returnId: uuid("return_id").notNull().references(() => supplierReturns.id),
  receiptItemId: uuid("receipt_item_id").notNull().references(() => purchaseReceiptItems.id),
  productId: uuid("product_id").notNull().references(() => products.id),
  lotId: uuid("lot_id").notNull().references(() => lots.id),
  qty: numeric("qty", { precision: 18, scale: 3 }).notNull(),
  value: numeric("value", { precision: 18, scale: 2 }).notNull(),
});
export const equipment = pgTable("equipment", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  name: text("name").notNull(),
  code: text("code"),
  notes: text("notes"),
  status: text("status").notNull().default("available"), // available | out_of_service
  cleaningRequired: boolean("cleaning_required").notNull().default(false),
  needsCleaning: boolean("needs_cleaning").notNull().default(false),
  maintenanceEveryDays: integer("maintenance_every_days"),
  nextMaintenance: date("next_maintenance", { mode: "string" }),
  active: boolean("active").notNull().default(true),
  createdAt: created(),
});
export const equipmentLogs = pgTable("equipment_logs", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  equipmentId: uuid("equipment_id").notNull().references(() => equipment.id),
  type: text("type").notNull(), // maintenance | cleaning | breakdown
  logDate: date("log_date", { mode: "string" }).notNull(),
  description: text("description"),
  performedBy: text("performed_by"),
  createdAt: created(),
});

// ───────────────────────── Budget, certificats, exercices, brouillons, alertes, consignes ─────────────────────────
export const budgetLines = pgTable("budget_lines", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  month: text("month").notNull(), // AAAA-MM
  line: text("line").notNull(),
  amountUsd: numeric("amount_usd", { precision: 18, scale: 2 }).notNull(),
  note: text("note"),
  updatedBy: uuid("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex("budget_lines_unique").on(t.tenantId, t.workspaceId, t.month, t.line)]);
export const certificates = pgTable("certificates", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  number: text("number").notNull(),
  beneficiaryId: uuid("beneficiary_id").notNull().references(() => beneficiaries.id),
  programId: uuid("program_id").references(() => programs.id),
  holderName: text("holder_name").notNull(),
  title: text("title").notNull(),
  mention: text("mention"),
  sessionsAttended: integer("sessions_attended").notNull(),
  sessionsTotal: integer("sessions_total").notNull(),
  averageScore: numeric("average_score", { precision: 6, scale: 2 }),
  durationHours: integer("duration_hours").notNull().default(0),
  issuedAt: date("issued_at", { mode: "string" }).notNull(),
  signedBy: text("signed_by").notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  revokeReason: text("revoke_reason"),
  createdBy: uuid("created_by"),
  createdAt: created(),
}, (t) => [uniqueIndex("certificates_number").on(t.tenantId, t.workspaceId, t.number)]);
export const fiscalYears = pgTable("fiscal_years", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  year: integer("year").notNull(),
  resultUsd: numeric("result_usd", { precision: 18, scale: 2 }).notNull(),
  closureId: uuid("closure_id").references(() => accountingClosures.id),
  closedByName: text("closed_by_name"),
  carriedAt: date("carried_at", { mode: "string" }),
  carriedByName: text("carried_by_name"),
  reopenedAt: timestamp("reopened_at", { withTimezone: true }),
  createdAt: created(),
}, (t) => [uniqueIndex("fiscal_years_open").on(t.tenantId, t.workspaceId, t.year).where(sql`reopened_at is null`)]);
export const entryDrafts = pgTable("entry_drafts", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  journalCode: text("journal_code").notNull(),
  entryDate: date("entry_date", { mode: "string" }).notNull(),
  label: text("label").notNull(),
  receiptRef: text("receipt_ref"),
  lines: jsonb("lines").$type<{ account: string; debit: number; credit: number; label?: string }[]>().notNull(),
  status: text("status").notNull().default("pending"), // pending | validated | rejected
  createdBy: uuid("created_by"),
  createdByName: text("created_by_name"),
  decidedByName: text("decided_by_name"),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  decisionReason: text("decision_reason"),
  entryId: uuid("entry_id").references(() => journalEntries.id),
  createdAt: created(),
});
export const notificationRules = pgTable("notification_rules", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  type: text("type").notNull(),
  enabled: boolean("enabled").notNull().default(true),
  userIds: jsonb("user_ids").$type<string[]>().notNull().default([]), // vide = toutes les personnes ayant le droit
}, (t) => [uniqueIndex("notification_rules_type").on(t.tenantId, t.workspaceId, t.type)]);
export const notificationReads = pgTable("notification_reads", {
  tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  notificationId: uuid("notification_id").notNull().references(() => notifications.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  readAt: timestamp("read_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.notificationId, t.userId] })]);
export const packagingDeposits = pgTable("packaging_deposits", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  reference: text("reference").notNull(),
  customerId: uuid("customer_id").notNull().references(() => customers.id),
  productId: uuid("product_id").notNull().references(() => products.id),
  direction: text("direction").notNull(), // received | refunded
  qty: numeric("qty", { precision: 18, scale: 3 }).notNull(),
  amountUsd: numeric("amount_usd", { precision: 18, scale: 2 }).notNull(),
  accountId: uuid("account_id").notNull().references(() => accounts.id),
  depositDate: date("deposit_date", { mode: "string" }).notNull(),
  cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  cancelReason: text("cancel_reason"),
  createdBy: uuid("created_by"),
  createdAt: created(),
}, (t) => [uniqueIndex("packaging_deposits_reference").on(t.tenantId, t.workspaceId, t.reference)]);
export const marketerProductRates = pgTable("marketer_product_rates", {
  id: pk(), tenantId: tid(),
  workspaceId: uuid("workspace_id"),
  marketerId: uuid("marketer_id").notNull().references(() => marketers.id, { onDelete: "cascade" }),
  productId: uuid("product_id").notNull().references(() => products.id, { onDelete: "cascade" }),
  commissionType: text("commission_type").notNull(), // percentage | fixed_unit
  commissionValue: numeric("commission_value", { precision: 18, scale: 4 }).notNull(),
}, (t) => [uniqueIndex("marketer_product_rates_unique").on(t.marketerId, t.productId)]);
