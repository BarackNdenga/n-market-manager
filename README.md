# N-MARKET MANAGER

ERP multi-entreprises de gestion commerciale, financière, industrielle et de traçabilité agroalimentaire.
Premier client : **NÉHÉMIE MARKET (N-MARKET)**, RDC — architecture SaaS prête pour d'autres entreprises africaines.
Langue : français · Devises : USD (base) et CDF · Fuseau : Africa/Kinshasa · Dates : JJ/MM/AAAA.

## Stack réellement utilisée
| Couche | Technologie | Remarque |
|---|---|---|
| Frontend | Next.js 16.5 (App Router), React 19, TypeScript, Tailwind CSS 4, Recharts, React Hook Form, Lucide | composants UI maison de style shadcn (`src/components/ui.tsx`) |
| API | API REST dans Next.js (routes catch-all `src/app/api/[...path]`), moteur de routage `src/server/api/router.ts`, validation Zod | **Écart assumé** : NestJS n'est pas utilisable dans ce workspace ; la séparation Présentation / API / Services / Persistance est conservée |
| ORM / BD | Drizzle ORM + PostgreSQL 16 | **Écart assumé** : Drizzle au lieu de Prisma (imposé par l'environnement) |
| Sécurité | Argon2id (`@node-rs/argon2`), sessions serveur à jeton haché SHA-256, RBAC, RLS PostgreSQL | |
| Documents | PDFKit, ExcelJS, qrcode | |
| Tests | Vitest (unitaires, intégration PostgreSQL réel, E2E API) | Vitest remplace Jest |
| Production | Docker Compose, PostgreSQL 16 et Caddy (VPS Hostinger) | Image Docker publiée dans GHCR après un push sur `main`, si les contrôles réussissent |

## Démarrage rapide (développement)
```bash
npm ci
npm run dev                     # http://localhost:3000
```
Pour le développement local, définissez dans un fichier `.env` une `DATABASE_URL` pointant vers une base de développement uniquement. Pour la production sur **Hostinger VPS**, suivez `docs/DEPLOY.md` : Docker Compose, PostgreSQL non exposé sur Internet, Caddy/HTTPS, bootstrap initial et sauvegardes. L’hébergement mutualisé standard n’est pas la cible de déploiement de cette application.

Aucun formulaire public ne permet de créer un compte. L'administrateur choisit un poste dans Administration → Utilisateurs, renseigne le nom et l'adresse e-mail, puis transmet le lien d'invitation à usage unique, valable 7 jours. Le destinataire choisit son mot de passe; le rôle choisi est appliqué côté serveur. Chaque administrateur, y compris un coadministrateur, dispose d'un espace et d'un tableau de bord distincts. Le rôle marketeur ne voit que ses propres ventes et clients, et n'accède pas aux finances. L'envoi est manuel (copie ou partage WhatsApp), aucun service e-mail n'est requis. Voir `docs/USER_GUIDE.md` et `docs/ADMIN_WORKSPACES.md`.

## Tests
```bash
npx vitest run                  # tout (unitaires + intégration + E2E) — nécessite PostgreSQL (DATABASE_URL)
npx vitest run tests/unit
npx vitest run tests/integration
npx vitest run tests/e2e
```
Les tests créent leurs propres entreprises jetables et les purgent ensuite. N'utilisez jamais la base de production. Couverture du premier cahier des charges (les 20 scénarios du prompt directeur sont dans `docs/AUDIT_TECHNIQUE_FONCTIONNEL.md`) :

| # | Scénario | Fichier |
|---|---|---|
| 1 | Création d'un produit | integration › 1. Produits |
| 2-3 | Réception d'achat, stock augmenté | integration › 2. Achats |
| 4-6 | Production, déduction des matières, entrée des produits finis | integration › 3. Production |
| 7-10 | Vente, sortie de stock, paiement partiel, solde client | integration › 4. Ventes |
| 11-12 | Dépense, trésorerie (transfert interne neutre) | integration › 5. Dépenses |
| 13-14 | Traçabilité d'un lot, clients destinataires (rappel) | integration › 6. Traçabilité |
| 15 | Points de vente | integration › 7. Points de vente |
| 16 | Isolation entre entreprises et entre espaces d'un même tenant | integration › 10 · e2e › coadministrateurs |
| 17 | Permissions | e2e › Permissions (RBAC) |
| — | Invitation coadministrateur, acceptation à usage unique et droits | e2e › Invitations coadministrateur |
| 18-19 | Export PDF / Excel | integration › 9 · e2e › exports |
| 20 | Cohérence des rapports (tableau de bord = rapport ventes = compte 702) | integration › 8 |

Autres garanties testées : idempotence (clés dupliquées, requêtes concurrentes), vente concurrente sans stock négatif, immuabilité des mouvements, équilibre débit/crédit (applicatif + contrainte PostgreSQL), CSRF, Argon2id, cookies HttpOnly.

## Documentation
- `docs/AUDIT_TECHNIQUE_FONCTIONNEL.md` — diagnostic, défauts corrigés, état des modules, contrôles exécutés, limites et décisions à prendre.
- `docs/CAHIER_DES_CHARGES.md` — copie du cahier des charges transmis, incluant les sections 18 à 20 complètes (Dépenses, rentabilité et test complémentaire).
- `docs/ROADMAP_CONFORMITE.md` — état de conformité, corrections intégrées, tests et écarts restant à couvrir avant livraison complète.
- `docs/ARCHITECTURE.md` — architecture, modèle de données, règles métier, phasage, risques.
- `docs/USER_GUIDE.md` — guide utilisateur.
- `docs/DEPLOY.md` — déploiement sur Hostinger VPS avec Docker Compose, PostgreSQL privé, Caddy/HTTPS, image GHCR, bootstrap initial et sauvegardes.
- `docs/ADMIN_WORKSPACES.md` — séparation par administrateur, règles d'attribution et quarantaine de l'historique.
- Image conteneur : `ghcr.io/barackndenga/n-market-manager:latest` (construite par `.github/workflows/publish.yml`).
- API : **`/api/openapi.json`** (OpenAPI 3, connexion requise, généré depuis le registre des routes, avec les permissions requises par route).

## Limites connues (honnêteté)
- États SYSCOHADA (bilan, compte de résultat, trésorerie) : **provisoires**, à faire valider par un professionnel comptable agréé ; l'application l'indique sur chaque état.
- Les limites qualité (pH, Brix…) et durées de conservation ne sont **jamais inventées** : elles doivent être saisies et validées par un responsable qualité.
- Comptabilité tenue en USD (devise de base) ; les opérations en CDF sont converties au taux enregistré sur le document. Un transfert entre deux devises exige le montant reçu ; le taux obtenu est conservé.
- Les prévisions dépendent des hypothèses saisies ; elles ne sont pas des opérations réelles.
- Aucun taux de taxe n'est fourni. La taxe payée aux fournisseurs n'est pas suivie séparément.
- Les notifications restent dans l'application. L'assistant répond à des questions types, sans modèle d'IA.
- Pas de module de paie ni de pièces jointes. Liste complète : `docs/AUDIT_TECHNIQUE_FONCTIONNEL.md`.

## Contributions
Les contributions sont les bienvenues : ouvrez d'abord une issue pour décrire le besoin ou le bug, puis proposez une pull request ciblée avec les tests correspondants. Ne publiez jamais de secrets, mots de passe, données d'entreprise ou sauvegardes dans une issue ou une pull request.

## Soutien
Pour signaler un problème ou demander de l'aide sur ce dépôt, utilisez les [issues GitHub de N-Market Manager](https://github.com/BarackNdenga/n-market-manager/issues). Pour les problèmes de sécurité, ne publiez pas de détails exploitables dans une issue publique ; contactez directement le mainteneur du dépôt.
