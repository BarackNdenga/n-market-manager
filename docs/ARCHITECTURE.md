# Architecture de N-MARKET MANAGER

## 1. Couches
```
src/app/(app)/**         Présentation (pages React clientes, aucune règle métier)
src/components/**        Composants UI, coque applicative (sidebar, recherche, notifications)
src/app/api/[...path]    Point d'entrée HTTP unique → src/server/api/router.ts
src/server/api/          API : routage, session, RBAC, validation Zod, erreurs, CSRF, OpenAPI
src/server/modules/*.ts  Services métier (transactions, règles, calculs) — aucune dépendance UI
src/lib/                 Logique pure partagée (moteur de coût, permissions, formats) — testée unitairement
src/server/db/tx.ts      Transactions liées à un tenant et un espace admin (SET LOCAL ROLE + contexte RLS)
src/db/schema.ts         Schéma Drizzle (persistance) ; src/db/hardening.ts : RLS, triggers, contraintes
```

## 2. Multi-tenant et sécurité
- Chaque table métier porte `tenant_id`; les tables métier et leurs données ont aussi un `workspace_id`. Les requêtes passent par `withTenant(tenantId, workspaceId, ...)` sous le rôle PostgreSQL `nmarket_app`. La politique RLS contrôle les deux identifiants, y compris les rapports et requêtes SQL brutes.
- Tables hors RLS : `tenants`, `users`, `sessions` (authentification, filtrées par code). `admin_invitations` est isolée par tenant avec RLS ; son secret d'invitation est conservé uniquement sous forme de hash.
- Authentification : Argon2id, session serveur (cookie HttpOnly, SameSite=Lax, Secure derrière HTTPS), jeton aléatoire 256 bits stocké haché SHA-256, verrouillage 15 min après 5 échecs, limitation de débit par IP.
- RBAC : les permissions (`role_permissions`) sont propres à chaque espace. Le rôle `company_admin` a toutes les permissions dans son propre espace. Le rôle `marketer` ne voit que ses propres ventes et les clients de ces ventes ; il n'a accès ni aux finances, ni aux coûts, ni au stock détaillé. Le super administrateur n'a aucune permission métier.
- Protection CSRF (contrôle `Origin` / `Sec-Fetch-Site`), validation Zod de toutes les entrées, requêtes paramétrées (pas de SQL concaténé), en-têtes de sécurité (`next.config.ts`), journal d'audit immuable.
- Immuabilité imposée par triggers PostgreSQL : `stock_movements`, `fin_transactions`, `journal_entries`, `journal_lines`, `audit_logs`, `recipe_versions`, `asset_depreciations`, `packaging_movements` (UPDATE/DELETE interdits ; correction = contre-passation tracée). La purge n'est possible que via `app.allow_purge` (tests, suppression d'un tenant).
- Équilibre comptable : contrainte différée `nm_balance` (Σ débit = Σ crédit vérifié au COMMIT) en plus du contrôle applicatif.

## 3. Modèle de données (résumé)
| Domaine | Tables |
|---|---|
| Plateforme | `tenants`, `users`, `sessions`, `admin_invitations` (jetons hachés, usage unique, expiration), `role_permissions`, `audit_logs`, `sequences`, `idempotency_keys`, `notifications` |
| Référentiels | `products`, `customers`, `suppliers`, `points_of_sale`, `locations` (entrepôt, 1 par PDV) |
| Emballages consignés | `products.returnable_since`, `packaging_movements` (retour, casse, reprise) ; les livraisons se déduisent des ventes |
| Stocks | `lots`, `stock_movements` (signés, immuables), `inventories`, `inventory_items` |
| Achats | `purchase_orders(+items)`, `purchase_receipts(+items)`, `supplier_invoices`, `supplier_price_history` |
| Ventes | `sales`, `sale_items`, `sale_item_lots` (lots concernés), `sale_returns(+items)`, `deliveries(+items)`, `payments` |
| Production | `recipes(+items)`, `recipe_versions`, `productions`, `production_consumptions`, `quality_specs`, `quality_checks` |
| Finances | `accounts`, `fin_transactions`, `expenses`, `cash_closures` |
| Comptabilité | `gl_accounts` (plan SYSCOHADA), `journals`, `journal_entries`, `journal_lines`, `accounting_attestations`, `posting_rules`, `accounting_closures`, `fixed_assets`, `asset_depreciations` |
| Accompagnement | `programs`, `beneficiaries`, `training_sessions`, `attendances`, `beneficiary_notes` |

Le schéma complet et commenté est dans `src/db/schema.ts` ; les migrations SQL sont dans `drizzle/`. La migration `0004_admin_workspaces.sql` ajoute les espaces sans effacer les historiques. Les données attribuables par un auteur ou une relation parent fiable sont rattachées. Une relation vers un parent non attribué ou un autre espace met la ligne dépendante en quarantaine (`workspace_id` reste `NULL`). Les permissions personnalisées impossibles à rattacher restent dans `role_permissions_quarantine`.

## 4. Règles métier clés
- **Stock disponible = Σ entrées − Σ sorties** (calcul sur les mouvements, jamais de compteur modifiable). Verrou `SELECT … FOR UPDATE` des produits pour sérialiser les opérations concurrentes ; stock négatif impossible.
- **FEFO/FIFO** par produit ; seuls les lots **approuvés et non périmés** sont vendables, livrables ou consommables. Un lot de production naît « en attente » ; un contrôle conforme l'approuve ; un rejet le rend définitivement non commercialisable.
- **Idempotence** : clé `idempotencyKey` (table `idempotency_keys`) sur ventes, réceptions, paiements, productions, livraisons, dépenses ; les statuts empêchent les doubles validations (testé en concurrence).
- **Coût de revient** (`src/lib/cost-engine.ts`) : coût total = matières + emballages + main-d'œuvre + charges directes (électricité, eau, transport, maintenance, autres) + charges indirectes imputées ; coût unitaire = coût total / quantité commercialisable ; prix requis = coût / (1 − marge cible) ou (coût + bénéfice cible) / quantité.
- **Marges** : marge brute = CA − coût des ventes ; marge sur coût variable = CA − (matières + emballages + MO + électricité + eau + transport) des lots vendus ; résultat net = marge brute − charges d'exploitation (hors charges imputées à la production) − pertes de stock.
- **Chiffre d'affaires** = ventes validées nettes des retours. Un transfert interne, y compris un change documenté entre USD et CDF, n'est jamais une recette ni une dépense.
- **Devis** (`sales.status = quote`) : aucun effet sur le stock ni la comptabilité. Accepté, il devient une commande ; la facture porte la date et le taux du jour de validation.
- **Règles d'imputation** : les modules écrivent avec une clé (`@sales`, `@customers`…), traduite en compte par `postEntry`. Changer une règle n'agit que sur les écritures suivantes.
- **Clôture comptable** : `postEntry` refuse toute écriture datée dans une période clôturée, quel que soit le module. La réouverture exige `approvals.manage` et un motif.
- **Taux de change** : chaque changement est daté ; une opération antidatée utilise le taux de sa date.
- **Migrations** : tout fichier de `drizzle/` doit figurer dans `drizzle/meta/_journal.json`, sinon il n'est jamais exécuté (contrôlé par un test).
- **Écritures automatiques** : réception (Dr stock / Cr 401), production (Dr 361 / Cr 321-338 / Cr 736), vente (Dr 411 / Cr 702 et Dr 736 / Cr 361), encaissement/paiement (journal TR), dépense, recette, transfert, pertes/inventaire (Dr 659), retours, annulations (contre-passations liées par `reverses_id`).

## 5. Phasage réalisé
1. Fondations : schéma, auth, tenants, rôles, coque applicative. 2. Commercial : produits, clients, fournisseurs, ventes, factures, achats. 3. Opérationnel : stocks, production, lots, traçabilité, points de vente. 4. Finances : caisse, dépenses, dettes, créances, comptabilité. 5. Accompagnements, calendrier, rapports. 6. Tests, exports, PWA, documentation, Docker.

## 6. Risques techniques identifiés
| Risque | Mesure |
|---|---|
| Fuite inter-entreprises | RLS + filtres applicatifs + tests d'isolation |
| Écarts entre modules (CA, trésorerie) | définitions uniques, test de cohérence tableau de bord / rapports / comptabilité |
| Concurrence (surventes) | verrous de ligne, idempotence, test de ventes concurrentes |
| Conformité SYSCOHADA | états marqués provisoires, attestations de validation par un professionnel |
| Taux de change | taux figé sur chaque document ; comptabilité en USD |
| Sérialisation des numéros | séquence atomique par tenant (verrou de ligne tenu jusqu'au COMMIT : débit adapté à une PME) |
| Dépendance à Drizzle/Next | logique métier isolée dans `src/server/modules` et `src/lib` |
