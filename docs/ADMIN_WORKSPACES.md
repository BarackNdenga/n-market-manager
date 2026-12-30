# Espaces administrateur et migration de l’historique

Chaque compte `company_admin` possède son propre espace dans son entreprise. Les coadministrateurs ont un espace indépendant, un tableau de bord distinct et leurs propres membres. Les transactions établies dans cet espace héritent de son `workspace_id`; PostgreSQL applique cette séparation avec RLS.

## Invitations et postes

Depuis **Administration → Utilisateurs**, l’administrateur choisit un poste, saisit le nom et l’adresse e-mail, puis crée un lien à transmettre au destinataire. Le lien est stocké sous forme de hash, expire après sept jours et ne peut être accepté qu’une fois. Le serveur applique le rôle enregistré dans l’invitation.

Un coadministrateur reçoit un nouvel espace. Les autres postes rejoignent l’espace de l’administrateur qui a créé l’invitation. Le rôle `marketer` dispose par défaut de `marketing.view`, `marketing.manage`, `products.view`, `sales.view` et `sales.create`; il ne voit que ses propres ventes et les clients de ces ventes, et n’a pas accès aux finances. La liste des produits masque également les coûts et quantités de stock à ce rôle.

Un compte historique dont l’espace est inconnu ne peut pas se connecter avant attribution. Un administrateur peut lui envoyer une invitation à son adresse existante. Après acceptation, le compte rejoint cet espace avec le rôle choisi. Cette action ne rattache pas rétroactivement les anciennes opérations de l’utilisateur.

## Règles de migration des données

La migration `0004_admin_workspaces.sql` est additive. Elle ne supprime aucune ligne métier. Les colonnes `workspace_id` restent `NULL` quand l’appartenance ne peut pas être prouvée; les politiques RLS rendent ces lignes invisibles aux opérations normales.

Les administrateurs existants reçoivent un espace individuel. Dans une entreprise qui n’avait qu’un seul espace administrateur, les comptes non-admin et les lignes de données tenant-scoped peuvent être rattachés à cet espace. Dans une entreprise qui en avait plusieurs, la migration rattache les lignes créées par un administrateur identifié et les lignes enfants dont le parent a une attribution vérifiée. Toute référence étrangère vers un parent non attribué ou vers un autre espace met la ligne dépendante en quarantaine.

Les permissions personnalisées sont copiées dans chaque espace existant. Les définitions d’un tenant sans espace administrateur restent dans `role_permissions_quarantine`. Les anciennes clés d’idempotence gardent un workspace nul; les nouvelles clés sont limitées à l’espace. Les séquences de numérotation restent limitées au tenant pour préserver l’unicité des numéros historiques.

Les lignes en quarantaine sont conservées dans la base. Leur réattribution doit s’appuyer sur une preuve vérifiable et être réalisée par une procédure contrôlée. Ne renseignez pas un `workspace_id` au hasard pour rendre une ligne visible. Un compte collaborateur historique sans espace peut rejoindre explicitement un espace en acceptant une invitation, mais cette acceptation ne déplace pas ses anciennes opérations.

## Validation avant production

1. Effectuez une sauvegarde PostgreSQL et vérifiez qu’elle peut être restaurée.
2. Appliquez les migrations sur une copie de la base de production ou un staging isolé.
3. Contrôlez les volumes affectés par la quarantaine et les clés d’unicité avant d’ouvrir l’application.
4. Exécutez `npm run typecheck -- --pretty false`, `npm run lint` et `npx vitest run` avec une `DATABASE_URL` dédiée aux tests.
5. Testez deux administrateurs du même tenant : listes, accès par ID, tableau de bord, exports, invitations, collaborateurs, notifications et clés d’idempotence.
6. Vérifiez que le marketeur ne peut accéder ni aux finances, ni aux ventes et clients des autres vendeurs, même en appelant directement l’API.

Les tests automatisés ne doivent jamais pointer vers la base du VPS de production. Ne lancez pas de commandes de purge Vitest sur une base qui contient des données réelles.

## Mise à jour du VPS

Un push sur `main` déclenche la construction de l’image GHCR; il ne met pas le VPS à jour. Une fois l’image publiée, sauvegardez la base sur le VPS, puis suivez les étapes de mise à jour de [`DEPLOY.md`](DEPLOY.md). Contrôlez les journaux et l’endpoint `/api/health` après redémarrage. Gardez une sauvegarde vérifiée et un plan de restauration avant l’application d’une migration de production.
