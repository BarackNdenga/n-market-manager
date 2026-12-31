/** Registre des routes REST de N-MARKET MANAGER (une route = permission + validation + service métier). */
import { z } from "zod";
import { route, addPublic, qs, openApiDocument } from "./router";
import { SESSION_COOKIE, login, logout, readCookie, rateLimit } from "@/server/auth/auth";
import { withTenant } from "@/server/db/tx";
import { audit, forbidden, notFound, today, AppError } from "@/server/lib/core";
import { requiredPrice, requiredPriceForProfit } from "@/lib/cost-engine";
import * as admin from "@/server/modules/admin";
import { configurationDiagnostic } from "@/server/modules/diagnostic";
import * as acc from "@/server/modules/accounting";
import * as drafts from "@/server/modules/entry-drafts";
import * as statements from "@/server/modules/statements";
import * as closures from "@/server/modules/closures";
import * as deposits from "@/server/modules/deposits";
import * as packaging from "@/server/modules/packaging";
import * as assets from "@/server/modules/assets";
import * as stock from "@/server/modules/stock";
import * as fin from "@/server/modules/finance";
import * as master from "@/server/modules/master";
import * as purchasing from "@/server/modules/purchasing";
import * as prod from "@/server/modules/production";
import * as preq from "@/server/modules/purchase-requests";
import * as equip from "@/server/modules/equipment";
import * as sales from "@/server/modules/sales";
import * as pos from "@/server/modules/pos";
import * as trace from "@/server/modules/traceability";
import * as training from "@/server/modules/training";
import * as notif from "@/server/modules/notifications";
import * as assistant from "@/server/modules/assistant";
import { analysis } from "@/server/modules/analysis";
import * as reports from "@/server/modules/reports";
import * as budget from "@/server/modules/budget";
import * as invoiceTaxes from "@/server/modules/invoice-taxes";
import * as tax from "@/server/modules/tax";
import * as marketers from "@/server/modules/marketers";
import * as exp from "@/server/modules/exports";
import { db } from "@/db";
import { users } from "@/db/schema";
import { eq, and, asc } from "drizzle-orm";
import { ALL_PERMISSIONS, PERMISSIONS, ROLES } from "@/lib/permissions";

const addDays = (d: string, n: number) => { const x = new Date(d + "T00:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const file = (buf: Buffer, type: string, name: string) =>
  new Response(new Uint8Array(buf), { headers: { "content-type": type, "content-disposition": `inline; filename="${name}"`, "cache-control": "no-store" } });
const PDF = "application/pdf";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const lim = (q: URLSearchParams) => ({ from: qs(q, "from"), to: qs(q, "to") });
/** Période demandée ; par défaut, du 1er janvier à aujourd'hui. Une date mal écrite est refusée. */
const periodOf = (q: URLSearchParams) => {
  const to = qs(q, "to") ?? today(), from = qs(q, "from") ?? `${to.slice(0, 4)}-01-01`;
  if (![from, to].every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d))) || from > to) throw new AppError("Période invalide : vérifiez les deux dates.", 400, "BAD_REQUEST");
  return { from, to };
};

// ───────────── Authentification ─────────────
const loginSchema = z.object({ email: z.string().email("E-mail invalide"), password: z.string().min(1) });
addPublic("POST", "/auth/login", { summary: "Connexion", tag: "Authentification", schema: loginSchema }, async ({ body, req, ip, origin }) => {
  const { token, maxAge } = await login(body.email, body.password, ip, req.headers.get("user-agent") ?? "");
  const secure = origin.startsWith("https") ? "; Secure" : "";
  const { authFromToken } = await import("@/server/auth/auth");
  const a = await authFromToken(token);
  if (a?.ctx) await withTenant(a.ctx.tenantId, a.ctx.workspaceId, (tx) => audit(tx, a.ctx!, "login", "session", null, { ip }));
  return new Response(JSON.stringify({ user: a?.user }), {
    headers: { "content-type": "application/json", "cache-control": "no-store", "set-cookie": `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}` },
  });
});
addPublic("POST", "/auth/logout", { summary: "Déconnexion", tag: "Authentification" }, async ({ req }) => {
  const t = readCookie(req.headers.get("cookie"), SESSION_COOKIE);
  if (t) await logout(t);
  return new Response(JSON.stringify({ ok: true }), { headers: { "content-type": "application/json", "set-cookie": `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0` } });
});
addPublic("GET", "/auth/admin-invitations/:token", { summary: "Vérifier une invitation administrateur", tag: "Authentification" }, async ({ params, ip }) => {
  rateLimit(`admin-invitation:${ip}`, 30, 60 * 60_000);
  return admin.getAdminInvitation(params.token);
});
addPublic("POST", "/auth/admin-invitations/accept", { summary: "Accepter une invitation administrateur", tag: "Authentification", schema: admin.acceptAdminInvitationSchema }, async ({ body, ip }) => {
  rateLimit(`admin-invitation-accept:${ip}`, 10, 60 * 60_000);
  return admin.acceptAdminInvitation(body);
});
route.get("/auth/me", { summary: "Utilisateur courant", tag: "Authentification", auth: "user" }, async ({ auth }) => ({ user: auth.user }));
route.get("/openapi.json", { summary: "Documentation OpenAPI", tag: "Système", auth: "tenant" }, async ({ origin }) => openApiDocument(origin));

// ───────────── Plateforme (super administrateur) ─────────────
route.get("/platform/tenants", { summary: "Liste des entreprises", tag: "Plateforme", auth: "platform" }, async () => admin.listTenants());
route.post("/platform/tenants", { summary: "Créer une entreprise et son administrateur", tag: "Plateforme", auth: "platform", schema: admin.tenantCreateSchema }, async ({ body }) => admin.createTenant(body));
route.patch("/platform/tenants/:id", { summary: "Suspendre / réactiver une entreprise", tag: "Plateforme", auth: "platform", schema: z.object({ active: z.boolean() }) }, async ({ params, body }) => admin.setTenantActive(params.id, body.active));

// ───────────── Administration de l'entreprise ─────────────
route.get("/admin/users", { summary: "Utilisateurs", tag: "Administration", perm: "users.manage" }, async ({ ctx }) => admin.listUsers(ctx));
route.post("/admin/users", { summary: "Créer un utilisateur", tag: "Administration", perm: "users.manage", schema: admin.userCreateSchema }, async ({ ctx, body }) => admin.createUser(ctx, body));
route.post("/admin/admin-invitations", { summary: "Inviter un coadministrateur", tag: "Administration", perm: "users.manage", schema: admin.adminInvitationSchema }, async ({ ctx, body }) => admin.createAdminInvitation(ctx, body));
route.patch("/admin/users/:id", { summary: "Modifier un utilisateur", tag: "Administration", perm: "users.manage", schema: admin.userUpdateSchema }, async ({ ctx, params, body }) => admin.updateUser(ctx, params.id, body));
route.get("/admin/roles", { summary: "Permissions par rôle", tag: "Administration", perm: "roles.manage" }, async ({ ctx }) => ({ roles: await admin.getRoles(ctx), labels: ROLES, permissions: PERMISSIONS, all: ALL_PERMISSIONS }));
route.put("/admin/roles/:role", { summary: "Configurer les permissions d'un rôle", tag: "Administration", perm: "roles.manage", schema: admin.rolePermSchema }, async ({ ctx, params, body }) => admin.setRolePermissions(ctx, params.role, body.permissions));
route.get("/admin/settings", { summary: "Paramètres de l'entreprise", tag: "Administration", auth: "tenant" }, async ({ ctx }) => admin.getSettings(ctx));
route.get("/admin/diagnostic", { summary: "Diagnostic de configuration", tag: "Administration", perm: "settings.manage" }, async ({ ctx }) => configurationDiagnostic(ctx));
route.get("/admin/exchange-rates", { summary: "Historique des taux de change", tag: "Administration", perm: "settings.manage" }, async ({ ctx }) => admin.listExchangeRates(ctx));
route.patch("/admin/settings", { summary: "Modifier les paramètres", tag: "Administration", perm: "settings.manage", schema: admin.settingsSchema }, async ({ ctx, body }) => admin.updateSettings(ctx, body));
route.get("/admin/audit", { summary: "Journal d'audit", tag: "Administration", perm: "audit.view" }, async ({ ctx }) => admin.listAudit(ctx));
route.get("/team", { summary: "Membres de l'équipe (sélection de responsables)", tag: "Administration", auth: "tenant" }, async ({ ctx }) =>
  db.select({ id: users.id, name: users.name, role: users.role }).from(users).where(and(eq(users.tenantId, ctx.tenantId), eq(users.workspaceId, ctx.workspaceId), eq(users.active, true))).orderBy(asc(users.name)));

// ───────────── Tableau de bord, recherche, notifications ─────────────
route.get("/dashboard", { summary: "Indicateurs et graphiques", tag: "Tableau de bord", perm: "dashboard.view" }, async ({ ctx, query }) => {
  const to = qs(query, "to") ?? today();
  return reports.dashboard(ctx, qs(query, "from") ?? addDays(to, -29), to);
});
route.get("/assistant", { summary: "Questions que cette personne peut poser", tag: "Assistant", auth: "tenant" }, async ({ ctx }) => assistant.suggestions(ctx));
route.post("/assistant", { summary: "Interroger les données de l'entreprise (lecture seule)", tag: "Assistant", auth: "tenant", schema: assistant.askSchema }, async ({ ctx, body }) => { rateLimit(`assistant:${ctx.userId}`, 60, 60_000); return assistant.ask(ctx, body.question); });
route.get("/search", { summary: "Recherche globale", tag: "Tableau de bord", auth: "tenant" }, async ({ ctx, query }) => {
  const q = (qs(query, "q") ?? "").trim();
  return q.length < 2 ? [] : reports.globalSearch(ctx, q);
});
route.get("/admin/notification-rules", { summary: "Types d'alertes et destinataires", tag: "Administration", perm: "settings.manage" }, async ({ ctx }) => notif.listNotificationRules(ctx));
route.put("/admin/notification-rules", { summary: "Choisir les alertes et leurs destinataires", tag: "Administration", perm: "settings.manage", schema: notif.notificationRulesSchema }, async ({ ctx, body }) => notif.saveNotificationRules(ctx, body));
route.get("/notifications", { summary: "Notifications", tag: "Tableau de bord", auth: "tenant" }, async ({ ctx }) => notif.listNotifications(ctx));
route.post("/notifications/read", { summary: "Marquer comme lues", tag: "Tableau de bord", auth: "tenant", schema: z.object({ id: z.string().uuid().optional() }) }, async ({ ctx, body }) => notif.markNotificationsRead(ctx, body.id));

// ───────────── Produits, clients, fournisseurs ─────────────
route.get("/products", { summary: "Catalogue produits", tag: "Produits", perm: ["products.view", "stock.view", "production.view"] }, async ({ ctx, query }) => master.listProducts(ctx, { kind: qs(query, "kind"), search: qs(query, "search"), all: query.get("all") === "1" }));
route.post("/products", { summary: "Créer un produit", tag: "Produits", perm: "products.manage", schema: master.productSchema }, async ({ ctx, body }) => master.createProduct(ctx, body));
route.patch("/products/:id", { summary: "Modifier / désactiver un produit", tag: "Produits", perm: "products.manage", schema: master.productPatchSchema }, async ({ ctx, params, body }) => master.updateProduct(ctx, params.id, body));
route.put("/products/:id/units", { summary: "Définir les unités de conversion d'un produit", tag: "Produits", perm: "products.manage", schema: master.productUnitsSchema }, async ({ ctx, params, body }) => master.setProductUnits(ctx, params.id, body));

route.get("/customers", { summary: "Clients", tag: "Clients", perm: ["customers.view", "sales.create"] }, async ({ ctx, query }) => master.listCustomers(ctx, { search: qs(query, "search"), all: query.get("all") === "1" }));
route.post("/customers", { summary: "Créer un client", tag: "Clients", perm: ["customers.manage", "sales.create"], schema: master.customerSchema }, async ({ ctx, body }) => master.createCustomer(ctx, body));
route.get("/customers/:id", { summary: "Fiche client (historiques)", tag: "Clients", perm: "customers.view" }, async ({ ctx, params }) => master.customerDetail(ctx, params.id));
route.patch("/customers/:id", { summary: "Modifier un client", tag: "Clients", perm: "customers.manage", schema: master.customerPatchSchema }, async ({ ctx, params, body }) => master.updateCustomer(ctx, params.id, body));
route.post("/customers/:id/payments", { summary: "Règlement client (imputé aux plus anciennes factures)", tag: "Clients", perm: "sales.create", schema: sales.payCustomerSchema }, async ({ ctx, params, body }) => sales.payCustomer(ctx, params.id, body));

route.get("/suppliers", { summary: "Fournisseurs", tag: "Fournisseurs", perm: "suppliers.view" }, async ({ ctx, query }) => master.listSuppliers(ctx, { search: qs(query, "search"), all: query.get("all") === "1" }));
route.post("/suppliers", { summary: "Créer un fournisseur", tag: "Fournisseurs", perm: "suppliers.manage", schema: master.supplierSchema }, async ({ ctx, body }) => master.createSupplier(ctx, body));
route.get("/suppliers/:id", { summary: "Fiche fournisseur (historique des prix)", tag: "Fournisseurs", perm: "suppliers.view" }, async ({ ctx, params }) => master.supplierDetail(ctx, params.id));
route.patch("/suppliers/:id", { summary: "Modifier un fournisseur", tag: "Fournisseurs", perm: "suppliers.manage", schema: master.supplierPatchSchema }, async ({ ctx, params, body }) => master.updateSupplier(ctx, params.id, body));

// ───────────── Ventes ─────────────
route.get("/sales", { summary: "Ventes", tag: "Ventes", perm: "sales.view" }, async ({ ctx, query }) => sales.listSales(ctx, { ...lim(query), status: qs(query, "status"), customerId: qs(query, "customerId"), posId: qs(query, "posId"), search: qs(query, "search") }));
route.post("/sales", { summary: "Créer une vente (ou une commande)", tag: "Ventes", perm: "sales.create", schema: sales.saleSchema }, async ({ ctx, body }) => sales.createSale(ctx, body));
route.get("/sales/:id", { summary: "Détail d'une vente", tag: "Ventes", perm: "sales.view" }, async ({ ctx, params }) => sales.getSale(ctx, params.id));
route.post("/sales/:id/validate", { summary: "Valider une commande en attente", tag: "Ventes", perm: "sales.create", schema: sales.validateOrderSchema }, async ({ ctx, params, body }) => sales.validateOrder(ctx, params.id, body));
route.post("/sales/:id/payments", { summary: "Encaisser un paiement", tag: "Ventes", perm: "sales.create", schema: sales.paySaleSchema }, async ({ ctx, params, body }) => sales.paySale(ctx, params.id, body));
route.post("/sales/:id/cancel", { summary: "Annuler une vente (motif obligatoire)", tag: "Ventes", perm: "sales.cancel", schema: sales.cancelSaleSchema }, async ({ ctx, params, body }) => sales.cancelSale(ctx, params.id, body.reason));
route.post("/sales/:id/returns", { summary: "Retour client / remboursement", tag: "Ventes", perm: "sales.cancel", schema: sales.returnSchema }, async ({ ctx, params, body }) => sales.createReturn(ctx, params.id, body));
route.post("/sales/:id/accept", { summary: "Accepter un devis (il devient une commande)", tag: "Ventes", perm: "sales.create" }, async ({ ctx, params }) => sales.acceptQuote(ctx, params.id));
route.get("/sales/:id/delivery-note.pdf", { summary: "Bon de livraison PDF", tag: "Ventes", perm: "sales.view" }, async ({ ctx, params }) => file(await exp.deliveryNotePdf(ctx, params.id), PDF, "bon-de-livraison.pdf"));
route.get("/sale-returns/:id/credit-note.pdf", { summary: "Avoir PDF", tag: "Ventes", perm: "sales.view" }, async ({ ctx, params }) => file(await exp.creditNotePdf(ctx, params.id), PDF, "avoir.pdf"));
route.get("/sales/:id/invoice.pdf", { summary: "Facture PDF", tag: "Ventes", perm: "sales.view" }, async ({ ctx, params }) => file(await exp.invoicePdf(ctx, params.id), PDF, "facture.pdf"));
route.get("/payments/:id/receipt.pdf", { summary: "Reçu PDF", tag: "Ventes", perm: "sales.view" }, async ({ ctx, params }) => file(await exp.receiptPdf(ctx, params.id), PDF, "recu.pdf"));

// ───────────── Achats ─────────────
route.get("/purchase-requests", { summary: "Demandes d'achat", tag: "Achats", perm: ["purchases.view", "production.view"] }, async ({ ctx, query }) => preq.listRequests(ctx, { status: qs(query, "status") }));
route.post("/purchase-requests", { summary: "Créer une demande d'achat", tag: "Achats", perm: ["purchases.manage", "production.manage", "stock.manage"], schema: preq.requestSchema }, async ({ ctx, body }) => preq.createRequest(ctx, body));
route.post("/purchase-requests/:id/decide", { summary: "Valider ou refuser une demande d'achat", tag: "Achats", perm: "approvals.manage", schema: preq.decisionSchema }, async ({ ctx, params, body }) => preq.decideRequest(ctx, params.id, body));
route.post("/purchase-requests/:id/cancel", { summary: "Annuler une demande d'achat", tag: "Achats", perm: "purchases.manage", schema: fin.cancelSchema }, async ({ ctx, params, body }) => preq.decideRequest(ctx, params.id, { decision: "cancel", reason: body.reason }));
route.post("/purchase-requests/:id/order", { summary: "Transformer une demande validée en bon de commande", tag: "Achats", perm: "purchases.manage", schema: preq.orderRequestSchema }, async ({ ctx, params, body }) => preq.orderRequest(ctx, params.id, body));
route.post("/productions/:id/purchase-request", { summary: "Demander l'achat des matières manquantes", tag: "Production", perm: "production.manage" }, async ({ ctx, params }) => preq.requestFromNeeds(ctx, params.id));
route.post("/purchase-receipts/:id/return", { summary: "Retourner des articles au fournisseur", tag: "Achats", perm: "purchases.manage", schema: purchasing.supplierReturnSchema }, async ({ ctx, params, body }) => purchasing.returnToSupplier(ctx, params.id, body));
route.post("/supplier-invoices/:id/match", { summary: "Rapprocher la facture reçue de la réception", tag: "Achats", perm: ["purchases.manage", "finance.manage"], schema: purchasing.matchSchema }, async ({ ctx, params, body }) => purchasing.matchInvoice(ctx, params.id, body));
route.get("/purchase-orders", { summary: "Bons de commande", tag: "Achats", perm: "purchases.view" }, async ({ ctx, query }) => purchasing.listOrders(ctx, { status: qs(query, "status") }));
route.post("/purchase-orders", { summary: "Créer un bon de commande", tag: "Achats", perm: "purchases.manage", schema: purchasing.orderSchema }, async ({ ctx, body }) => purchasing.createOrder(ctx, body));
route.get("/purchase-orders/:id", { summary: "Détail d'un bon de commande", tag: "Achats", perm: "purchases.view" }, async ({ ctx, params }) => purchasing.getOrder(ctx, params.id));
route.post("/purchase-orders/:id/receive", { summary: "Réceptionner (stock + dette fournisseur)", tag: "Achats", perm: "purchases.manage", schema: purchasing.receiveSchema }, async ({ ctx, params, body }) => purchasing.receiveOrder(ctx, params.id, body));
route.post("/purchase-orders/:id/cancel", { summary: "Annuler un bon de commande", tag: "Achats", perm: "purchases.cancel", schema: fin.cancelSchema }, async ({ ctx, params, body }) => purchasing.cancelOrder(ctx, params.id, body.reason));
route.get("/supplier-invoices", { summary: "Factures fournisseurs", tag: "Achats", perm: "purchases.view" }, async ({ ctx, query }) => purchasing.listSupplierInvoices(ctx, { status: qs(query, "status"), supplierId: qs(query, "supplierId") }));
route.post("/supplier-invoices/:id/payments", { summary: "Payer une facture fournisseur", tag: "Achats", perm: ["purchases.manage", "finance.manage"], schema: purchasing.payInvoiceSchema }, async ({ ctx, params, body }) => purchasing.paySupplierInvoice(ctx, params.id, body));

// ───────────── Stocks ─────────────
route.get("/packaging", { summary: "Suivi des emballages et bouteilles consignées", tag: "Stocks", perm: "stock.view" }, async ({ ctx }) => packaging.packagingOverview(ctx));
route.post("/packaging/movements", { summary: "Retour, casse ou reprise d'emballages chez un client", tag: "Stocks", perm: "stock.manage", schema: packaging.packagingSchema }, async ({ ctx, body }) => packaging.recordPackaging(ctx, body));
route.get("/packaging/deposits", { summary: "Consignes d'emballages : soldes par client et opérations", tag: "Stocks", perm: "stock.view" }, async ({ ctx }) => deposits.listDeposits(ctx));
route.post("/packaging/deposits", { summary: "Encaisser ou rembourser une consigne", tag: "Stocks", perm: "finance.manage", schema: deposits.depositSchema }, async ({ ctx, body }) => deposits.recordDeposit(ctx, body));
route.post("/packaging/deposits/:id/cancel", { summary: "Annuler une consigne (contre-passation)", tag: "Stocks", perm: "finance.cancel", schema: fin.cancelSchema }, async ({ ctx, params, body }) => deposits.cancelDeposit(ctx, params.id, body.reason));
route.post("/packaging/movements/:id/cancel", { summary: "Annuler un mouvement d'emballages", tag: "Stocks", perm: "stock.manage", schema: fin.cancelSchema }, async ({ ctx, params, body }) => packaging.cancelPackaging(ctx, params.id, body.reason));
route.get("/stock/levels", { summary: "Niveaux de stock", tag: "Stocks", perm: ["stock.view", "production.view", "sales.create"] }, async ({ ctx, query }) => stock.stockLevels(ctx, { kind: qs(query, "kind"), search: qs(query, "search") }));
route.get("/stock/lots", { summary: "Lots", tag: "Stocks", perm: ["stock.view", "traceability.view", "production.view"] }, async ({ ctx, query }) => stock.lotsList(ctx, { productId: qs(query, "productId"), status: qs(query, "status"), search: qs(query, "search"), withStockOnly: query.get("inStock") === "1" }));
route.get("/stock/movements", { summary: "Historique des mouvements (immuable)", tag: "Stocks", perm: "stock.view" }, async ({ ctx, query }) => stock.movementsList(ctx, { productId: qs(query, "productId"), lotId: qs(query, "lotId"), type: qs(query, "type") }));
route.get("/stock/expiring", { summary: "Lots proches de la péremption", tag: "Stocks", perm: "stock.view" }, async ({ ctx, query }) => stock.expiringLots(ctx, Number(qs(query, "days") ?? 30)));
route.get("/stock/locations", { summary: "Emplacements de stock", tag: "Stocks", perm: ["stock.view", "pos.view"] }, async ({ ctx }) => stock.listLocations(ctx));
route.post("/stock/locations", { summary: "Ajouter un entrepôt", tag: "Stocks", perm: "stock.manage", schema: stock.warehouseSchema }, async ({ ctx, body }) => stock.createWarehouse(ctx, body));
route.post("/stock/adjust", { summary: "Ajustement ou perte de stock", tag: "Stocks", perm: "stock.manage", schema: stock.adjustSchema }, async ({ ctx, body }) => stock.adjustStock(ctx, body));
route.post("/stock/transfer", { summary: "Transfert entre emplacements", tag: "Stocks", perm: "stock.manage", schema: stock.transferSchema }, async ({ ctx, body }) => stock.transferStock(ctx, body));
route.post("/stock/inventory", { summary: "Inventaire", tag: "Stocks", perm: "stock.manage", schema: stock.inventorySchema }, async ({ ctx, body }) => stock.recordInventory(ctx, body));
route.post("/stock/lots/:id/quality", { summary: "Changer le statut qualité d'un lot", tag: "Stocks", perm: "quality.control", schema: stock.lotQualitySchema }, async ({ ctx, params, body }) => stock.setLotQuality(ctx, params.id, body));

// ───────────── Production ─────────────
route.get("/equipment", { summary: "Équipements de production", tag: "Production", perm: "production.view" }, async ({ ctx }) => equip.listEquipment(ctx));
route.post("/equipment", { summary: "Ajouter un équipement", tag: "Production", perm: "production.manage", schema: equip.equipmentSchema }, async ({ ctx, body }) => equip.createEquipment(ctx, body));
route.patch("/equipment/:id", { summary: "Modifier un équipement", tag: "Production", perm: "production.manage", schema: equip.equipmentPatchSchema }, async ({ ctx, params, body }) => equip.updateEquipment(ctx, params.id, body));
route.get("/equipment/:id/logs", { summary: "Entretiens, nettoyages et pannes", tag: "Production", perm: "production.view" }, async ({ ctx, params }) => equip.equipmentLogs(ctx, params.id));
route.post("/equipment/:id/logs", { summary: "Enregistrer un entretien, un nettoyage ou une panne", tag: "Production", perm: "production.manage", schema: equip.logSchema }, async ({ ctx, params, body }) => equip.logEquipment(ctx, params.id, body));
route.patch("/productions/:id", { summary: "Modifier une production non démarrée", tag: "Production", perm: "production.manage", schema: prod.productionPatchSchema }, async ({ ctx, params, body }) => prod.updateProduction(ctx, params.id, body));
route.post("/productions/:id/plan", { summary: "Planifier un brouillon", tag: "Production", perm: "production.manage" }, async ({ ctx, params }) => prod.moveProduction(ctx, params.id, "plan"));
route.post("/productions/:id/send-to-control", { summary: "Passer en contrôle qualité", tag: "Production", perm: ["production.manage", "quality.control"] }, async ({ ctx, params }) => prod.moveProduction(ctx, params.id, "control"));
route.get("/recipes", { summary: "Recettes", tag: "Production", perm: "production.view" }, async ({ ctx, query }) => prod.listRecipes(ctx, query.get("all") === "1"));
route.post("/recipes", { summary: "Créer une recette", tag: "Production", perm: "production.manage", schema: prod.recipeSchema }, async ({ ctx, body }) => prod.createRecipe(ctx, body));
route.patch("/recipes/:id", { summary: "Modifier une recette", tag: "Production", perm: "production.manage", schema: prod.recipePatchSchema }, async ({ ctx, params, body }) => prod.updateRecipe(ctx, params.id, body));
route.get("/productions", { summary: "Productions", tag: "Production", perm: "production.view" }, async ({ ctx, query }) => prod.listProductions(ctx, { status: qs(query, "status") }));
route.post("/productions", { summary: "Planifier une production", tag: "Production", perm: "production.manage", schema: prod.productionSchema }, async ({ ctx, body }) => prod.createProduction(ctx, body));
route.get("/productions/:id", { summary: "Détail d'une production", tag: "Production", perm: "production.view" }, async ({ ctx, params }) => prod.getProduction(ctx, params.id));
route.post("/productions/:id/start", { summary: "Démarrer une production", tag: "Production", perm: "production.manage", schema: prod.startSchema }, async ({ ctx, params, body }) => prod.startProduction(ctx, params.id, body));
route.post("/productions/:id/complete", { summary: "Valider une production (consommation, coût, lot, stock)", tag: "Production", perm: "production.manage", schema: prod.completeSchema }, async ({ ctx, params, body }) => prod.completeProduction(ctx, params.id, body));
route.post("/productions/:id/control", { summary: "Contrôle qualité (approuver / rejeter)", tag: "Production", perm: "quality.control", schema: prod.controlSchema }, async ({ ctx, params, body }) => prod.controlProduction(ctx, params.id, body));
route.get("/recipes/:id/versions", { summary: "Versions d'une recette", tag: "Production", perm: "production.view" }, async ({ ctx, params }) => prod.recipeVersionsList(ctx, params.id));
route.get("/productions/:id/needs", { summary: "Besoins en matières et manques", tag: "Production", perm: "production.view" }, async ({ ctx, params }) => prod.productionNeeds(ctx, params.id));
route.post("/productions/:id/cancel", { summary: "Annuler une production non terminée", tag: "Production", perm: "production.cancel", schema: prod.cancelProductionSchema }, async ({ ctx, params, body }) => prod.cancelProduction(ctx, params.id, body.reason));
route.get("/quality-specs", { summary: "Limites qualité validées", tag: "Production", perm: ["production.view", "quality.specs"] }, async ({ ctx }) => prod.listSpecs(ctx));
route.post("/quality-specs", { summary: "Définir une limite qualité", tag: "Production", perm: "quality.specs", schema: prod.specSchema }, async ({ ctx, body }) => prod.createSpec(ctx, body));
route.post("/quality-specs/:id/deactivate", { summary: "Désactiver une limite qualité", tag: "Production", perm: "quality.specs" }, async ({ ctx, params }) => prod.deactivateSpec(ctx, params.id));
route.get("/costing", { summary: "Coûts de revient et rentabilité par produit", tag: "Rentabilité", perm: "costing.view" }, async ({ ctx }) => prod.costingOverview(ctx));
route.post("/costing/price", { summary: "Prix de vente nécessaire (marge cible ou bénéfice cible)", tag: "Rentabilité", perm: "costing.view",
  schema: z.object({ unitCost: z.number().min(0).optional(), targetMarginPct: z.number().min(0).lt(100).optional(), totalCost: z.number().min(0).optional(), targetProfit: z.number().min(0).optional(), qty: z.number().positive().optional() }) },
  async ({ body }) => {
    if (body.unitCost != null && body.targetMarginPct != null) return { price: requiredPrice(body.unitCost, body.targetMarginPct) };
    if (body.totalCost != null && body.targetProfit != null && body.qty) return { price: requiredPriceForProfit(body.totalCost, body.targetProfit, body.qty) };
    throw new AppError("Fournissez (coût unitaire + marge cible %) ou (coût total + bénéfice cible + quantité).");
  });
route.get("/margins", { summary: "Marge brute, marge sur coût variable, résultat net", tag: "Rentabilité", perm: "costing.view" }, async ({ ctx, query }) => {
  const to = qs(query, "to") ?? today();
  const from = qs(query, "from") ?? addDays(to, -29);
  return withTenant(ctx.tenantId, ctx.workspaceId, (tx) => reports.periodResult(tx, ctx.tenantId, from, to));
});

// ───────────── Traçabilité ─────────────
route.get("/traceability/lots", { summary: "Recherche de lots", tag: "Traçabilité", perm: "traceability.view" }, async ({ ctx, query }) => stock.lotsList(ctx, { search: qs(query, "search"), productId: qs(query, "productId"), status: qs(query, "status") }));
route.get("/traceability/lots/:id", { summary: "Fiche de traçabilité d'un lot (amont et aval)", tag: "Traçabilité", perm: "traceability.view" }, async ({ ctx, params }) => trace.lotTrace(ctx, params.id));
route.get("/traceability/lots/:id/recall", { summary: "Rappel de lot : clients et points de vente destinataires", tag: "Traçabilité", perm: "traceability.view" }, async ({ ctx, params }) => trace.lotRecall(ctx, params.id));
route.get("/traceability/lots/:id/sheet.pdf", { summary: "Fiche de traçabilité PDF (QR code)", tag: "Traçabilité", perm: "traceability.view" }, async ({ ctx, params, origin }) => file(await exp.lotSheetPdf(ctx, params.id, origin), PDF, "tracabilite-lot.pdf"));
route.get("/traceability/lots/:id/qr.png", { summary: "QR code du lot", tag: "Traçabilité", perm: "traceability.view" }, async ({ params, origin }) => file(await exp.lotQrPng(origin, params.id), "image/png", "qr-lot.png"));

// ───────────── Points de vente ─────────────
route.get("/pos", { summary: "Points de vente (performances et classement)", tag: "Points de vente", perm: ["pos.view", "sales.create"] }, async ({ ctx, query }) => pos.posPerformance(ctx, lim(query)));
route.post("/pos", { summary: "Créer un point de vente", tag: "Points de vente", perm: "pos.manage", schema: master.posSchema }, async ({ ctx, body }) => master.createPos(ctx, body));
route.get("/pos/:id", { summary: "Détail d'un point de vente", tag: "Points de vente", perm: "pos.view" }, async ({ ctx, params }) => pos.posDetail(ctx, params.id));
route.patch("/pos/:id", { summary: "Modifier un point de vente", tag: "Points de vente", perm: "pos.manage", schema: master.posPatchSchema }, async ({ ctx, params, body }) => master.updatePos(ctx, params.id, body));
route.get("/deliveries", { summary: "Livraisons aux points de vente", tag: "Points de vente", perm: "pos.view" }, async ({ ctx, query }) => pos.listDeliveries(ctx, { posId: qs(query, "posId") }));
route.post("/deliveries", { summary: "Enregistrer une livraison (ou un retour) PDV", tag: "Points de vente", perm: "pos.manage", schema: pos.deliverySchema }, async ({ ctx, body }) => pos.createDelivery(ctx, body));

// ───────────── Marketeurs ─────────────
route.get("/marketers", { summary: "Stocks et performances des marketeurs", tag: "Marketeurs", perm: ["marketers.view", "marketing.view"] }, async ({ ctx }) => marketers.listMarketers(ctx));
route.post("/marketers", { summary: "Configurer un marketeur", tag: "Marketeurs", perm: "marketers.manage", schema: marketers.marketerSchema }, async ({ ctx, body }) => marketers.createMarketer(ctx, body));
route.post("/marketers/deliveries", { summary: "Remettre du stock à un marketeur", tag: "Marketeurs", perm: "marketers.manage", schema: marketers.deliverySchema }, async ({ ctx, body }) => marketers.deliver(ctx, body));
route.post("/marketers/settlements", { summary: "Payer une commission marketeur", tag: "Marketeurs", perm: "marketers.manage", schema: marketers.settlementSchema }, async ({ ctx, body }) => marketers.settle(ctx, body));

route.get("/marketers/:id/statement", { summary: "Relevé du stock confié, ventes et règles par produit", tag: "Marketeurs", perm: ["marketers.view", "marketing.view"] }, async ({ ctx, params }) => marketers.statement(ctx, params.id));
route.put("/marketers/:id/product-rates", { summary: "Commissions propres à certains produits (ventes à venir)", tag: "Marketeurs", perm: "marketers.manage", schema: marketers.productRatesSchema }, async ({ ctx, params, body }) => marketers.setProductRates(ctx, params.id, body));
route.patch("/marketers/:id", { summary: "Modifier la règle de commission ou le plafond (ventes à venir)", tag: "Marketeurs", perm: "marketers.manage", schema: marketers.marketerPatchSchema }, async ({ ctx, params, body }) => marketers.updateMarketer(ctx, params.id, body));
route.get("/marketers/settlements", { summary: "Versements de commissions", tag: "Marketeurs", perm: ["marketers.view", "marketing.view"] }, async ({ ctx }) => marketers.listSettlements(ctx));
route.post("/marketers/settlements/:id/cancel", { summary: "Annuler un versement (contre-passation)", tag: "Marketeurs", perm: "marketers.manage", schema: fin.cancelSchema }, async ({ ctx, params, body }) => marketers.cancelSettlement(ctx, params.id, body.reason));

// ───────────── Finances ─────────────
route.get("/finance/accounts", { summary: "Comptes de trésorerie et soldes", tag: "Finances", perm: ["finance.view", "sales.create", "purchases.manage", "training.manage"] }, async ({ ctx }) => ctx.role === "marketer" ? marketers.listPaymentAccounts(ctx) : fin.listAccounts(ctx));
route.post("/finance/accounts", { summary: "Créer un compte (caisse, banque, Mobile Money)", tag: "Finances", perm: "finance.manage", schema: fin.accountSchema }, async ({ ctx, body }) => fin.createAccount(ctx, body));
route.patch("/finance/accounts/:id", { summary: "Modifier un compte", tag: "Finances", perm: "finance.manage", schema: fin.accountUpdateSchema }, async ({ ctx, params, body }) => fin.updateAccount(ctx, params.id, body));
route.get("/finance/transactions", { summary: "Transactions de trésorerie", tag: "Finances", perm: "finance.view" }, async ({ ctx, query }) => fin.listTransactions(ctx, { ...lim(query), accountId: qs(query, "accountId"), kind: qs(query, "kind") }));
route.get("/finance/expenses", { summary: "Dépenses", tag: "Finances", perm: "finance.view" }, async ({ ctx, query }) => fin.listExpenses(ctx, {
  ...lim(query), category: qs(query, "category"), accountId: qs(query, "accountId"), status: qs(query, "status"), createdBy: qs(query, "createdBy"),
}));
route.post("/finance/expenses", { summary: "Enregistrer une dépense", tag: "Finances", perm: "finance.manage", schema: fin.expenseSchema }, async ({ ctx, body }) => fin.createExpense(ctx, body));
route.post("/finance/expenses/:id/cancel", { summary: "Annuler une dépense (contre-passation)", tag: "Finances", perm: "finance.cancel", schema: fin.cancelSchema }, async ({ ctx, params, body }) => fin.cancelExpense(ctx, params.id, body.reason));
route.post("/finance/income", { summary: "Enregistrer une recette", tag: "Finances", perm: "finance.manage", schema: fin.incomeSchema }, async ({ ctx, body }) => fin.createIncome(ctx, body));
route.post("/finance/transfers", { summary: "Transfert interne (ni recette ni dépense)", tag: "Finances", perm: "finance.manage", schema: fin.transferSchema }, async ({ ctx, body }) => fin.createTransfer(ctx, body));
route.get("/finance/closures/preview", { summary: "Solde théorique et mouvements avant clôture", tag: "Finances", perm: "finance.close" }, async ({ ctx, query }) => fin.closurePreview(ctx, qs(query, "accountId") ?? "", qs(query, "date") ?? today()));
route.get("/finance/closures", { summary: "Clôtures journalières", tag: "Finances", perm: "finance.view" }, async ({ ctx }) => fin.listClosures(ctx));
route.post("/finance/closures", { summary: "Clôturer une caisse", tag: "Finances", perm: "finance.close", schema: fin.closureSchema }, async ({ ctx, body }) => fin.closeDay(ctx, body));
route.get("/finance/receivables", { summary: "Créances clients", tag: "Finances", perm: ["finance.view", "customers.view"] }, async ({ ctx }) => fin.receivables(ctx));
route.get("/finance/payables", { summary: "Dettes fournisseurs", tag: "Finances", perm: ["finance.view", "purchases.view"] }, async ({ ctx }) => fin.payables(ctx));
route.get("/finance/payments", { summary: "Paiements", tag: "Finances", perm: ["finance.view", "sales.view"] }, async ({ ctx, query }) => fin.listPayments(ctx, { customerId: qs(query, "customerId"), supplierId: qs(query, "supplierId") }));

route.get("/budget", { summary: "Budget et réalisé par mois", tag: "Finances", perm: "finance.view" }, async ({ ctx, query }) => budget.comparison(ctx, qs(query, "from") ?? today().slice(0, 7), qs(query, "to") ?? today().slice(0, 7)));
route.put("/budget", { summary: "Enregistrer des lignes de budget", tag: "Finances", perm: "finance.manage", schema: budget.budgetSchema }, async ({ ctx, body }) => budget.saveBudget(ctx, body.lines));
route.get("/forecast", { summary: "Trésorerie prévisionnelle (3, 6, 9 ou 12 mois)", tag: "Finances", perm: "finance.view" }, async ({ ctx, query }) => budget.forecast(ctx, Number(query.get("months") ?? 3)));
route.put("/forecast/assumptions", { summary: "Hypothèses des scénarios", tag: "Finances", perm: "finance.manage", schema: budget.assumptionsSchema }, async ({ ctx, body }) => budget.saveAssumptions(ctx, body));

// ───────────── Comptabilité ─────────────
route.get("/accounting/chart", { summary: "Plan comptable", tag: "Comptabilité", perm: "accounting.view" }, async ({ ctx }) => acc.chart(ctx));
route.post("/accounting/chart", { summary: "Ajouter un compte au plan comptable", tag: "Comptabilité", perm: "accounting.manage", schema: acc.glAccountSchema }, async ({ ctx, body }) => acc.addGlAccount(ctx, body));
route.get("/accounting/entries", { summary: "Journal des écritures", tag: "Comptabilité", perm: "accounting.view" }, async ({ ctx, query }) => acc.listEntries(ctx, { ...lim(query), journal: qs(query, "journal") }));
route.post("/accounting/entries", { summary: "Saisir une écriture (débit = crédit)", tag: "Comptabilité", perm: "accounting.manage", schema: acc.manualEntrySchema }, async ({ ctx, body }) => drafts.submitEntry(ctx, body));
route.get("/accounting/drafts", { summary: "Écritures en attente de validation", tag: "Comptabilité", perm: "accounting.view" }, async ({ ctx }) => drafts.listDrafts(ctx));
route.post("/accounting/drafts/:id/decision", { summary: "Valider ou refuser une écriture", tag: "Comptabilité", perm: "accounting.validate", schema: drafts.decideSchema }, async ({ ctx, params, body }) => drafts.decideDraft(ctx, params.id, body));
route.get("/accounting/cash-flow", { summary: "Flux de trésorerie", tag: "Comptabilité", perm: "accounting.view" }, async ({ ctx, query }) => { const { from, to } = periodOf(query); return statements.cashFlow(ctx, from, to); });
route.get("/accounting/export/:kind", { summary: "Exporter un état comptable (PDF ou Excel)", tag: "Comptabilité", perm: "reports.export" }, async ({ ctx, params, query }) => {
  if (!ctx.permissions.includes("accounting.view")) throw forbidden();
  const kind = params.kind as statements.Statement; if (!statements.STATEMENTS.includes(kind)) throw notFound("État inconnu");
  const format = qs(query, "format") === "xlsx" ? "xlsx" as const : "pdf" as const, period = periodOf(query);
  return file(await statements.exportStatement(ctx, kind, format, { ...period, journal: qs(query, "journal"), code: qs(query, "code") }), format === "pdf" ? PDF : XLSX, `${kind}-${period.from}-${period.to}.${format}`);
});
route.get("/accounting/fiscal-years", { summary: "Exercices comptables", tag: "Comptabilité", perm: "accounting.view" }, async ({ ctx }) => closures.listFiscalYears(ctx));
route.post("/accounting/fiscal-years", { summary: "Clôturer un exercice", tag: "Comptabilité", perm: "accounting.validate", schema: closures.fiscalYearSchema }, async ({ ctx, body }) => closures.closeFiscalYear(ctx, body));
route.post("/accounting/fiscal-years/:id/carry", { summary: "Reporter le résultat à nouveau", tag: "Comptabilité", perm: "accounting.validate", schema: closures.carrySchema }, async ({ ctx, params, body }) => closures.carryForward(ctx, params.id, body));
route.post("/accounting/fiscal-years/:id/reopen", { summary: "Rouvrir le dernier exercice clôturé", tag: "Comptabilité", perm: "approvals.manage", schema: fin.cancelSchema }, async ({ ctx, params, body }) => closures.reopenFiscalYear(ctx, params.id, body.reason));
route.get("/accounting/trial-balance", { summary: "Balance générale", tag: "Comptabilité", perm: "accounting.view" }, async ({ ctx, query }) => acc.trialBalance(ctx, qs(query, "from") ?? null, qs(query, "to") ?? null));
route.get("/accounting/ledger", { summary: "Grand livre d'un compte", tag: "Comptabilité", perm: "accounting.view" }, async ({ ctx, query }) => acc.ledger(ctx, qs(query, "code") ?? "571", qs(query, "from") ?? null, qs(query, "to") ?? null));
route.get("/accounting/income-statement", { summary: "Compte de résultat (provisoire)", tag: "Comptabilité", perm: "accounting.view" }, async ({ ctx, query }) => acc.incomeStatement(ctx, qs(query, "from") ?? null, qs(query, "to") ?? null));
route.get("/accounting/balance-sheet", { summary: "Bilan (provisoire)", tag: "Comptabilité", perm: "accounting.view" }, async ({ ctx, query }) => acc.balanceSheet(ctx, qs(query, "to") ?? null));
route.get("/accounting/treasury", { summary: "Tableau de trésorerie", tag: "Comptabilité", perm: "accounting.view" }, async ({ ctx, query }) => { const to = qs(query, "to") ?? today(); return acc.treasuryTable(ctx, qs(query, "from") ?? `${to.slice(0, 4)}-01-01`, to); });
route.get("/accounting/attestations", { summary: "Validations par un professionnel comptable", tag: "Comptabilité", perm: "accounting.view" }, async ({ ctx }) => acc.listAttestations(ctx));
route.post("/accounting/attestations", { summary: "Enregistrer la validation d'une période par un professionnel comptable", tag: "Comptabilité", perm: "accounting.validate", schema: acc.attestationSchema }, async ({ ctx, body }) => acc.addAttestation(ctx, body));

route.get("/accounting/closures", { summary: "Clôtures comptables", tag: "Comptabilité", perm: "accounting.view" }, async ({ ctx }) => closures.listPeriodClosures(ctx));
route.get("/accounting/closures/checks", { summary: "Contrôles avant la clôture d'un mois", tag: "Comptabilité", perm: "accounting.view" }, async ({ ctx, query }) => closures.closingChecks(ctx, qs(query, "period") ?? ""));
route.post("/accounting/closures", { summary: "Clôturer un mois", tag: "Comptabilité", perm: "accounting.validate", schema: closures.closePeriodSchema }, async ({ ctx, body }) => closures.closePeriod(ctx, body));
route.post("/accounting/closures/:id/reopen", { summary: "Rouvrir la dernière période clôturée", tag: "Comptabilité", perm: "approvals.manage", schema: fin.cancelSchema }, async ({ ctx, params, body }) => closures.reopenPeriod(ctx, params.id, body.reason));
route.get("/assets", { summary: "Registre des immobilisations", tag: "Comptabilité", perm: "accounting.view" }, async ({ ctx }) => assets.listAssets(ctx));
route.post("/assets", { summary: "Enregistrer une immobilisation", tag: "Comptabilité", perm: "accounting.manage", schema: assets.assetSchema }, async ({ ctx, body }) => assets.createAsset(ctx, body));
route.post("/assets/depreciation", { summary: "Enregistrer les amortissements jusqu'à la fin d'un mois", tag: "Comptabilité", perm: "accounting.manage", schema: assets.depreciationSchema }, async ({ ctx, body }) => assets.postDepreciation(ctx, body.period));
route.post("/assets/:id/disposal", { summary: "Vendre un bien ou le mettre au rebut", tag: "Comptabilité", perm: "accounting.manage", schema: assets.disposalSchema }, async ({ ctx, params, body }) => assets.disposeAsset(ctx, params.id, body));
route.post("/assets/:id/disposal/cancel", { summary: "Annuler la sortie d'un bien", tag: "Comptabilité", perm: "accounting.validate", schema: fin.cancelSchema }, async ({ ctx, params, body }) => assets.cancelDisposal(ctx, params.id, body.reason));
route.post("/assets/:id/cancel", { summary: "Annuler une immobilisation saisie par erreur", tag: "Comptabilité", perm: "accounting.manage", schema: fin.cancelSchema }, async ({ ctx, params, body }) => assets.cancelAsset(ctx, params.id, body.reason));
route.get("/accounting/posting-rules", { summary: "Règles d'imputation", tag: "Comptabilité", perm: "accounting.view" }, async ({ ctx }) => acc.listPostingRules(ctx));
route.put("/accounting/posting-rules/:key", { summary: "Modifier une règle d'imputation (nouvelles écritures)", tag: "Comptabilité", perm: "accounting.manage", schema: acc.postingRuleSchema }, async ({ ctx, params, body }) => acc.setPostingRule(ctx, params.key, body.code));
route.post("/accounting/openings", { summary: "Reprendre en comptabilité les soldes d'ouverture sans écriture", tag: "Comptabilité", perm: "accounting.manage" }, async ({ ctx }) => acc.postMissingOpenings(ctx));

// ───────────── Fiscalité (aucun taux fourni par le logiciel) ─────────────
route.get("/tax/overview", { summary: "Tableau fiscal, profil, règles et obligations", tag: "Fiscalité", perm: "tax.view" }, async ({ ctx }) => tax.overview(ctx));
route.patch("/tax/profile", { summary: "Modifier le profil fiscal (administrateur principal)", tag: "Fiscalité", perm: "tax.manage", schema: tax.profileSchema }, async ({ ctx, body }) => tax.updateProfile(ctx, body));
route.put("/tax/invoice-taxes", { summary: "Taxes appliquées aux factures (administrateur principal)", tag: "Fiscalité", perm: "tax.manage", schema: invoiceTaxes.invoiceTaxesSchema }, async ({ ctx, body }) => invoiceTaxes.saveInvoiceTaxes(ctx, body));
route.post("/tax/rules", { summary: "Ajouter une version documentée de règle fiscale", tag: "Fiscalité", perm: "tax.manage", schema: tax.ruleSchema }, async ({ ctx, body }) => tax.addRuleVersion(ctx, body));
route.post("/tax/obligations", { summary: "Créer une obligation fiscale en brouillon", tag: "Fiscalité", perm: "tax.manage", schema: tax.obligationSchema }, async ({ ctx, body }) => tax.createObligation(ctx, body));
route.post("/tax/obligations/:id/declare", { summary: "Enregistrer manuellement une déclaration", tag: "Fiscalité", perm: "tax.manage", schema: tax.declareSchema }, async ({ ctx, params, body }) => tax.declareObligation(ctx, params.id, body));
route.get("/tax/obligations/:id/payments", { summary: "Historique des paiements d'une obligation", tag: "Fiscalité", perm: "tax.view" }, async ({ ctx, params }) => tax.obligationPayments(ctx, params.id));
route.post("/tax/obligations/:id/payments", { summary: "Enregistrer un paiement fiscal", tag: "Fiscalité", perm: "tax.manage", schema: tax.paymentSchema }, async ({ ctx, params, body }) => tax.recordTaxPayment(ctx, params.id, body));

// ───────────── Formations & accompagnements ─────────────
route.get("/programs", { summary: "Programmes", tag: "Accompagnements", perm: "training.view" }, async ({ ctx }) => training.listPrograms(ctx));
route.post("/programs", { summary: "Créer un programme", tag: "Accompagnements", perm: "training.manage", schema: training.programSchema }, async ({ ctx, body }) => training.createProgram(ctx, body));
route.patch("/programs/:id", { summary: "Modifier un programme", tag: "Accompagnements", perm: "training.manage", schema: training.programPatchSchema }, async ({ ctx, params, body }) => training.updateProgram(ctx, params.id, body));
route.get("/beneficiaries", { summary: "Bénéficiaires", tag: "Accompagnements", perm: "training.view" }, async ({ ctx, query }) => training.listBeneficiaries(ctx, { status: qs(query, "status"), search: qs(query, "search") }));
route.post("/beneficiaries", { summary: "Créer un dossier bénéficiaire", tag: "Accompagnements", perm: "training.manage", schema: training.beneficiarySchema }, async ({ ctx, body }) => training.createBeneficiary(ctx, body));
route.get("/beneficiaries/:id", { summary: "Dossier d'un bénéficiaire", tag: "Accompagnements", perm: "training.view" }, async ({ ctx, params }) => training.beneficiaryDetail(ctx, params.id));
route.patch("/beneficiaries/:id", { summary: "Modifier un dossier", tag: "Accompagnements", perm: "training.manage", schema: training.beneficiaryPatchSchema }, async ({ ctx, params, body }) => training.updateBeneficiary(ctx, params.id, body));
route.post("/beneficiaries/:id/notes", { summary: "Ajouter un résultat / une recommandation", tag: "Accompagnements", perm: "training.manage", schema: training.noteSchema }, async ({ ctx, params, body }) => training.addNote(ctx, params.id, body));
route.patch("/beneficiaries/:id/actions/:noteId", { summary: "Marquer une action comme réalisée ou à faire", tag: "Accompagnements", perm: "training.manage", schema: training.actionDoneSchema }, async ({ ctx, params, body }) => training.setActionDone(ctx, params.id, params.noteId, body.done));
route.post("/beneficiaries/:id/certificates", { summary: "Délivrer un certificat numéroté", tag: "Accompagnements", perm: "training.certify", schema: training.certificateSchema }, async ({ ctx, params, body }) => training.issueCertificate(ctx, params.id, body));
route.get("/certificates/:id/certificate.pdf", { summary: "Certificat PDF", tag: "Accompagnements", perm: "training.view" }, async ({ ctx, params, origin }) => file(await exp.certificatePdf(ctx, params.id, origin), PDF, "certificat.pdf"));
route.post("/certificates/:id/revoke", { summary: "Annuler un certificat (motif obligatoire)", tag: "Accompagnements", perm: "training.certify", schema: fin.cancelSchema }, async ({ ctx, params, body }) => training.revokeCertificate(ctx, params.id, body.reason));
route.post("/beneficiaries/:id/payments", { summary: "Enregistrer un paiement", tag: "Accompagnements", perm: "training.manage", schema: training.benefPaySchema }, async ({ ctx, params, body }) => training.payBeneficiary(ctx, params.id, body));
route.get("/beneficiaries/:id/report.pdf", { summary: "Rapport PDF du bénéficiaire", tag: "Accompagnements", perm: "training.view" }, async ({ ctx, params }) => file(await exp.beneficiaryPdf(ctx, params.id), PDF, "accompagnement.pdf"));
route.get("/training-sessions", { summary: "Séances (calendrier)", tag: "Accompagnements", perm: "training.view" }, async ({ ctx, query }) => training.listSessions(ctx, lim(query)));
route.post("/training-sessions", { summary: "Planifier une séance", tag: "Accompagnements", perm: "training.manage", schema: training.sessionSchema }, async ({ ctx, body }) => training.createSession(ctx, body));
route.patch("/training-sessions/:id", { summary: "Changer le statut d'une séance", tag: "Accompagnements", perm: "training.manage", schema: training.sessionStatusSchema }, async ({ ctx, params, body }) => training.setSessionStatus(ctx, params.id, body.status));
route.put("/training-sessions/:id/attendance", { summary: "Présences et résultats", tag: "Accompagnements", perm: "training.manage", schema: training.attendanceSchema }, async ({ ctx, params, body }) => training.setAttendance(ctx, params.id, body.rows));

// ───────────── Rapports ─────────────
const filtersOf = (q: URLSearchParams): reports.ReportFilters => {
  const r = z.object({ productId: z.string().uuid().optional(), posId: z.union([z.string().uuid(), z.literal("warehouse")]).optional(), activity: z.enum(["production", "resale"]).optional(), currency: z.enum(["USD", "CDF"]).optional() })
    .safeParse(Object.fromEntries(["productId", "posId", "activity", "currency"].map((k) => [k, qs(q, k)])));
  if (!r.success) throw new AppError("Filtre invalide.", 400, "BAD_REQUEST"); return r.data;
};
const lastDays = (q: URLSearchParams) => (qs(q, "from") ? periodOf(q) : { from: addDays(qs(q, "to") ?? today(), -29), to: qs(q, "to") ?? today() });
route.get("/dashboard/analysis", { summary: "Analyse des ventes filtrée", tag: "Tableau de bord", perm: "dashboard.view" }, async ({ ctx, query }) => { const { from, to } = lastDays(query); return analysis(ctx, from, to, filtersOf(query)); });
route.get("/reports/:type", { summary: "Rapport (aperçu JSON)", tag: "Rapports", perm: "reports.view" }, async ({ ctx, params, query }) => { const { from, to } = lastDays(query); return reports.buildReport(ctx, params.type, from, to, filtersOf(query)); });
route.get("/reports/:type/export", { summary: "Export PDF ou Excel d'un rapport", tag: "Rapports", perm: "reports.export" }, async ({ ctx, params, query }) => {
  const { from, to } = lastDays(query), data = await reports.buildReport(ctx, params.type, from, to, filtersOf(query)), xlsx = qs(query, "format") === "xlsx";
  return file(xlsx ? await exp.reportXlsx(ctx, data) : await exp.reportPdf(ctx, data), xlsx ? XLSX : PDF, `${params.type}.${xlsx ? "xlsx" : "pdf"}`);
});
