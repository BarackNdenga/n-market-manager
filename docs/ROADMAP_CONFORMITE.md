# Conformité au cahier des charges — Néhémie Market

> Revue historique du 23 décembre 2026. L'état à jour est dans [`AUDIT_TECHNIQUE_FONCTIONNEL.md`](./AUDIT_TECHNIQUE_FONCTIONNEL.md).

Dernière revue de cette page : 23 décembre 2026. Source de référence : [`CAHIER_DES_CHARGES.md`](./CAHIER_DES_CHARGES.md).

## Portée et réserve sur la source

Les sections 18 — module Dépenses — et 19–20 — rentabilité, test complémentaire et décisions associées — ont été complétées à partir des contenus transmis le 23 décembre 2026. La section 17 et les décisions supplémentaires de la section 20 laissent plusieurs paramètres métier à confirmer par l’administrateur (seuils d’approbation, tolérances, unités, comptes, lieux, taxes, répartition des charges, base de marge et règles d’arrondi). Les valeurs doivent être décidées et configurées avant une mise en production.

## Résumé exécutif

Le dépôt contient déjà les fondations d’un ERP transactionnel multi-entreprises : achats/réceptions, lots, mouvements de stock immuables, production et contrôle qualité, ventes à crédit, retours clients, marketeurs, dépenses, comptabilité, rapports, export PDF/Excel, permissions et tests PostgreSQL. Cette base n’équivaut cependant pas à la conformité complète au scénario de la section 16. Plusieurs capacités sont partielles ou absentes, notamment les conversions d’unités, les frais d’achat incorporés au coût réel des lots, les validations par seuil, le rapprochement réel des factures, le P&L produit/lot réalisé, la synchronisation hors ligne et les sauvegardes quotidiennes automatisées.

## Corrections incluses dans la présente mise à jour

| Domaine | Correction | Vérification prévue |
|---|---|---|
| Règles métier section 16 | Ajout de primitives déterministes pour conversions d'unités multi-étapes, approbation au-dessus d'un seuil, rapprochement commande-réception-facture avec tolérance et P&L par lot (coût, pertes, commissions, charges). | 6 tests unitaires ajoutés et passés. L'intégration PostgreSQL reste à exécuter avec `DATABASE_URL`. |
| Hors connexion | Les mutations existantes de `api()` sont mises en file dans IndexedDB en cas de coupure réseau, avec identifiant d'opération, clé d'idempotence conservée dans le corps, rejeu au retour du réseau et conservation des conflits. Le service worker tente également un Background Sync. | Typecheck et tests unitaires passés. Test appareil réel à faire : coupure pendant vente/réception, rejeu, conflit de stock et résolution opérateur. |
| Intégrité des stocks | Toute écriture vérifie maintenant que le lot existe dans l’entreprise, appartient au produit indiqué et que l’emplacement existe dans la même entreprise. Les chemins ajustement, transfert et inventaire ne peuvent plus inscrire un lot sous un autre produit. | Test d’intégration : perte avec le lot du produit fini mais l’identifiant de la matière première, refus attendu et transaction annulée. |
| Transferts | Clé UUID d’idempotence obligatoire, résultat de replay et conservation de la même clé côté formulaire jusqu’au succès. | Test d’intégration : retransmission d’un transfert avec la même clé, sans second mouvement. |
| Inventaires | Clé UUID d’idempotence obligatoire; vérification de la cohérence lot-produit et de l’existence de l’emplacement avant écriture. | Test d’intégration : rejeu d’un inventaire sans nouvel ajustement; incohérence lot-produit rejetée. |
| Qualité des lots | Un lot marqué `rejected` ne peut plus être repassé à `approved` par la route générique. | Test d’intégration : tentative de réactivation refusée. |
| Dépenses | Ajout des filtres période/catégorie/compte/statut/créateur via API et écran; onglet de consultation des catégories codées. | Test d’intégration sur compte/statut/créateur; le CRUD personnalisé des catégories n’est pas inclus. |
| Coût d’achat réel | Ajout des frais annexes non négatifs au bon, répartis au prorata de la valeur des lignes (au prorata des quantités si toutes les lignes sont à zéro), puis répartis sur les réceptions partielles au centime près. Les frais augmentent le coût des lots, le stock comptable, le total de facture fournisseur et la dette correspondante; ils sont distincts d’une charge payée à un tiers. | 4 tests unitaires de répartition réussis. Un test PostgreSQL « 10 sacs × 50 + 20 de frais » vérifie total 520, coût unitaire 52 et réception en 2 fois; non exécuté faute de `DATABASE_URL`. |
| Documentation | Copie du cahier transmis et ajout de cette matrice d’écarts pour empêcher de confondre les fonctionnalités existantes avec les critères encore non satisfaits. | Revue de diff et lien depuis le README à ajouter lors de l’intégration finale. |

Les tests PostgreSQL d’intégration sont ajoutés au dépôt, mais n’ont pas pu être exécutés dans cet environnement faute de `DATABASE_URL`. Le contrôle TypeScript a réussi après les changements. L’état du lint est indiqué dans le compte rendu de livraison. Le build Next.js compile les sources mais ne peut pas terminer la collecte des routes tant que `DATABASE_URL` n’est pas configurée.

## Matrice de conformité fonctionnelle

Légende : **Partiel** = mécanisme de base existant, exigences explicites encore manquantes; **Absent** = pas de parcours démontré dans le code audité; **À tester** = fonctionnalité décrite/présente mais acceptation section 16 non démontrée; **Corrigé ici** = changement effectué dans cette mise à jour.

| Domaine / exigences | État audité | Travail nécessaire pour satisfaire le cahier |
|---|---|---|
| Règles générales : stock négatif, calculs automatiques, FEFO, mouvements transactionnels, numérotation, audit, devise figée | Partiel / À tester | Compléter les traces d’audit par instantanés avant/après; exiger une clé stable pour chaque mutation rejouable, y compris après redémarrage; prouver la cohérence stock-ledger partout; compléter le blocage d’édition des documents validés et la correction par document inverse. |
| Rôles et séparation commande/réception/paiement | Partiel | Ajouter les contrôles d’approbation et de séparation des tâches configurables; tester les accès objet par objet et l’isolation des clients/stocks du marketeur. |
| Fournisseurs enrichis | Partiel | WhatsApp, RCCM/NIF, photo téléversée, catégorie/ville/devise/comptes habituels, plafond et historique complet au niveau UI; comparaison de prix et indicateurs de délai/qualité/écarts. Le fournisseur a déjà fiche, dettes, commandes/factures et historique de prix côté API. |
| Achats avancés | Partiel | **Frais annexes au prorata de la valeur et coût rendu des lots implémentés ici** (hors allocation au poids et hors paramétrage d’un autre mode); tests unitaires passés, test PostgreSQL ajouté mais non exécuté. Restent les unités d’achat/conversion figées, pièces jointes sécurisées, états brouillon/soumis/approuvé et seuils à configurer, PDF/partage, facture fournisseur détaillée par ligne, rapprochement avec tolérance, retours/avoirs fournisseur et achat rapide en un écran. |
| Produits | Partiel | Remplacer le champ URL photo par capture/téléversement mobile; unités et conversions; niveaux de prix détail/gros/marketeur avec résolution serveur; traçabilité prix; P&L réalisé par produit et par lot, pertes/commissions déduites. Le produit a déjà SKU, type, unité simple, prix unique et coûts de production. |
| Production | Partiel / À tester | Recettes, planification, intrants, lots et contrôle qualité existent. Compléter l’allocation des coûts indirects, étapes de pertes et dispositions des restes; prouver sur le scénario Jus Nguya avec matières, emballages, casse et lot net. |
| Stocks | Partiel; intégrité lot-produit **corrigée ici** | Ajouter statuts brouillon/envoyé/reçu et réception des transferts, approbation au-dessus de seuil pour pertes/inventaires/ajustements, comptage masquant réellement le théorique, retours marketeurs/clients vers stock/quarantaine/perte, quarantaine complète, étiquettes imprimables et scan. Tester l’inventaire approuvé et les états de transfert. |
| Ventes et facturation | Partiel | Devis, bons de commande et de livraison, facture/avoir PDF, paiement multi-étapes et partage WhatsApp/e-mail, tarifs selon canal, contrôles de remise et documents verrouillés; scénario intégral paiement partiel/crédit et commission calculée uniquement sur l’encaissement. |
| Marketeurs | Partiel | Remise multi-articles et plafond de valeur, inventaire/retours de stock, rapprochement « remis − vendu − retourné », historique des commissions et versements, calcul net après remises/retours, solde à verser et comparatifs temporels. Le dépôt dispose déjà d’un stock dédié, d’une remise et de trois règles de commission. |
| Clients | Partiel | Quartier, marketeur habituel et fiche consolidée; détection/alerte des doublons de téléphone; parcours de vente et de crédit avec historique et dernier achat. La fiche actuelle comporte coordonnées, type, limite de crédit, historique des ventes/paiements. |
| Alertes, tableau de bord, rapports | Partiel | Génération planifiée et notifications configurables; ajouter lots bloqués, écarts d’inventaire, pertes anormales, transferts en retard, créances client, plafond marketeur et baisse de marge; classement marketeurs, recommandations d’achat/production; rapports P&L par produit/lot, performance marketeur, étapes de perte, évolution prix et sélection USD/CDF. |
| Dépenses | Partiel; spécification désormais complète | Le module existe déjà (création, écritures, annulation par contre-passation, rapports); les filtres de la section complète sont disponibles. Restent à implémenter ou vérifier : catégories administrables, récurrentes, budgets, justificatifs obligatoires selon seuil, approbation, répartition des charges indirectes, lien main-d’œuvre/production et contrôles de doublon. |
| Coûts de revient et rentabilité | Partiel; spécification sections 19–20 ajoutée | L’écran et les calculateurs de base existent. Restent à compléter : charges directes/indirectes issues des dépenses, P&L réalisé par produit et par lot, seuil de rentabilité, périodes comparées, filtres produit/PDV/marketeur, graphiques, alertes et test complémentaire des dépenses sans double comptage. |
| Photos mobiles et pièces jointes | Absent | Choisir un stockage privé durable et ajouter capture caméra, upload autorisé, limites de type/taille, contrôle d’accès, liens aux produits/réceptions/pertes/justificatifs et stratégie de conservation. Les URL de photos existantes ne constituent pas un parcours de prise de photo. |
| QR/code-barres, étiquettes et impression | Partiel | L’API produit un QR et une fiche PDF pour un lot; ajouter scanner caméra, QR/code-barres produits, recherche/validation du scan et étiquettes imprimables, puis tester sur téléphone réel. |
| Hors connexion et conflits | Partiel; file et rejeu **corrigés ici** | La file persistante IndexedDB, le rejeu au retour du réseau et les états `pending`/`conflict` sont présents. Il reste à ajouter un écran opérateur de résolution, la revalidation métier spécifique des ventes/réceptions côté serveur et un test mobile réel. |
| Sauvegarde/restauration | Partiel et incohérent | Automatiser sauvegarde quotidienne chiffrée hors serveur, rétention, alerte d’échec et exercice de restauration. Harmoniser les formats : l’exemple de la documentation produit un SQL texte alors que `scripts/restore.sh` utilise `pg_restore` et exige un archive custom. |

## Conditions de réussite du scénario section 16

Avant de déclarer le projet conforme, exécuter un test bout en bout PostgreSQL (et un test mobile pour appareil photo/hors ligne) couvrant les étapes 134–146 : bon de 10 sacs avec 20 $ de frais affectés, réception avec péremption, acompte/dette correcte, planification et production avec coûts et perte, coût unitaire/lot net, prix et P&L, remise marketeur, vente mêlant payé/crédit, facture verrouillée et avoir, rejet d’une vente expirée/sans stock, taux de change historique et prix CDF figé. La tranche présente automatise uniquement l’allocation des frais et son coût de lot; elle ne valide pas ce scénario complet.

Chaque étape doit vérifier simultanément le document métier, le journal de mouvements, la valeur de stock, le solde fournisseur/client, la trésorerie et les écritures comptables. Les montants fournis dans le scénario ne suffisent pas à définir tous les arrondis; la section 17 doit être renseignée avant de figer les assertions.

## Décisions et dépendances bloquantes pour une mise en production

Le modèle de configuration et l’écran d’administration sont maintenant prêts pour saisir ces décisions ; voir [`CONFIGURATION_SECTION_17.md`](./CONFIGURATION_SECTION_17.md). La saisie des valeurs reste une validation de l’administrateur, pas une décision automatique du logiciel.

1. Valeurs des seuils d’approbation et autorité autorisée.
2. Tolérance de rapprochement commande/réception/facture et règle de résolution des exceptions.
3. Unités de référence et conversions (dont sac, kopo, kg, carton, pièce) par produit; facteur exact du sac d’arachides du scénario.
4. Emplacements de départ, comptes, devises des comptes, catégories d’achats et dépenses.
5. Taxes et règles d’arrondi USD/CDF.
6. Plafonds confiés, commission marketeur et règle de calcul des ventes retournées/remisées.
7. Fournisseur de stockage privé pour photos/justificatifs et destination de sauvegarde hors serveur.
8. Texte intégral de la suite de la section 18 sur les dépenses.

## Prochain ordre d’implémentation recommandé

1. Valider les décisions ci-dessus et restaurer le texte complet de la section Dépenses.
2. Compléter les modèles d’unités, frais d’achat alloués, factures/avoirs et approbations avec migrations réversibles et tests de rapprochement comptable.
3. Compléter permissions marketeur/clients, inventaires/transferts/pertes et flux de retours.
4. Ajouter P&L produit/lot, documents commerciaux, tableaux/alertes et rapports demandés.
5. Mettre en place stockage/capture mobile et scan.
6. Concevoir puis tester la synchronisation hors ligne et les conflits sur un parcours métier de bout en bout.
7. Automatiser les sauvegardes, effectuer un exercice réel de restauration sur base jetable, puis exécuter la matrice d’acceptation complète.
