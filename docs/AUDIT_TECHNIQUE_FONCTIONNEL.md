# Audit technique et fonctionnel

Date : 31 décembre 2026. Base examinée : version publiée `db8a47c`, puis version consolidée dans ce dépôt.

**Ce qui a été examiné** : le code, les migrations, la base PostgreSQL recréée localement et l'application lancée localement dans un navigateur.
Du site en production, seules les pages publiques ont été lues.
**Ce qui n'a pas été examiné** : l'intérieur du site avec un compte, la base de production, le VPS et les échanges antérieurs avec d'autres assistants.

## 1. Conclusion

L'architecture (Next.js, PostgreSQL, séparation des données par espace, mouvements immuables) est saine et a été conservée. Aucune table, donnée ou fonction existante n'a été supprimée. Les défauts trouvés touchaient surtout l'exactitude des chiffres et la mise à jour de la base.

## 2. À vérifier d'abord sur le site en production

La version publiée contient les migrations `0007` et `0008`, mais elles manquaient au journal des migrations. Elles ne s'exécutaient donc jamais, sans message d'erreur. Reproduit localement avec cette version :

- une installation neuve échoue (`column "operational_config" does not exist`) ;
- pour une entreprise existante, le tableau de bord et les paramètres échouent, tandis que les comptes de caisse fonctionnent.

Lecture publique du site le 31 décembre 2026 (`/api/health`, `/api/openapi.json`, page de connexion, sans compte) : le service répond, HTTPS est actif, l'API refuse l'accès sans session. Sa description contient `operationalConfig` : **le site utilise donc une version concernée** (commit `924fa57` ou suivant). Le tableau de bord et les paramètres y échouent, sauf si la colonne a été ajoutée à la main. Cela reste à constater avec un compte.

Correctif immédiat possible, sans attendre la mise à jour, depuis le dossier du projet sur le VPS et **après une sauvegarde**. Ces deux fichiers ajoutent une colonne et des valeurs par défaut, sans rien effacer :

```bash
cat drizzle/0007_operational_config.sql drizzle/0008_profitability_decisions.sql | docker compose exec -T db sh -c 'psql -v ON_ERROR_STOP=1 -1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
```

La mise à jour complète fonctionne ensuite dans les deux cas : elle a été rejouée avec et sans ce correctif. Un test (`tests/unit/migrations.test.ts`) empêche désormais cet oubli.

## 3. Défauts corrigés

| Défaut constaté | Conséquence | Correction |
|---|---|---|
| Migrations 0007 et 0008 non inscrites | Voir section 2 | Journal complété, test ajouté |
| Tableau de bord différent de la comptabilité | Stock initial compté comme bénéfice, formations absentes du résultat | Un seul calcul, égal au compte de résultat |
| Commission calculée sur le vendu, taux modifiable après coup | Trop-payé possible, passé modifié | Calcul sur l'encaissé, règle figée sur chaque vente, annulation tracée |
| Recette modifiable après planification | Ordres et historique changés | Versions de recette, copie figée dans chaque ordre |
| Dépenses simultanées | Caisse négative possible | Verrou sur le compte |
| Double envoi d'une recette ou d'un transfert | Montant compté deux fois | Clé d'unicité |
| Facture en CDF payée après variation du taux | Solde résiduel sur le client ou le fournisseur | Compte soldé, écart de change enregistré |
| Vente antidatée | Taux du jour appliqué au passé | Taux en vigueur à la date |
| Commande ancienne validée tardivement | Facture datée du jour de la commande | Facture à la date et au taux de sortie du stock |
| Paramètres saisis en texte technique, dont plusieurs sans effet | Réglages trompeurs | Assistant guidé limité aux paramètres qui agissent |
| Achat d'une machine | Passait en dépense du mois | Immobilisations et amortissements |
| Période passée modifiable | Chiffres déclarés pouvant changer | Clôture comptable protégée |
| Restauration incompatible avec la sauvegarde documentée | Sauvegarde inutilisable avec le script fourni | `backup.sh` et `restore.sh` cohérents et essayés |
| Image publiée sans attendre les contrôles | Version défectueuse publiable | Publication seulement après réussite des contrôles |

## 4. État des modules

**Opérationnel** : parcours exécuté par des tests. **Partiel** : utilisable, avec un manque indiqué. **Absent** : non développé.

| Module | État | Manque |
|---|---|---|
| Tableau de bord | Partiel | Filtres par devise, produit, activité, établissement |
| Clients | Opérationnel | |
| Devis, commandes, factures, reçus, bons de livraison, avoirs | Partiel | Taxes sur facture, logo et mise en page réglables, préfixe des numéros réglable |
| Points de vente | Opérationnel | |
| Marketeurs et commissions | Partiel | Rapprochement remis, vendu, retourné |
| Fournisseurs et achats | Partiel | Demande d'achat, rapprochement avec la facture, retour fournisseur |
| Stocks, lots, FEFO, entrepôts | Partiel | Stock maximum ; achats et production utilisent l'entrepôt principal |
| Emballages consignés | Opérationnel | Montant de la consigne : décision à prendre |
| Production, recettes, besoins, qualité | Partiel | États « En attente de matières » et « En contrôle qualité », équipements, maintenance, nettoyage, conversions d'unités |
| Traçabilité et rappel de lot | Opérationnel | |
| Finances, transferts, change, clôtures | Opérationnel | |
| Budget et prévisions à 3, 6, 9 et 12 mois | Absent | |
| Comptabilité | Partiel | Report du résultat annuel, validation en deux étapes, tableau des flux SYSCOHADA |
| Immobilisations | Partiel | Vente et mise au rebut |
| Fiscalité | Partiel | Aucun taux fourni ; estimations à faire confirmer |
| Formations et accompagnements | Partiel | Certificats |
| Rapports PDF et Excel | Partiel | Export dédié du bilan et du compte de résultat |
| Paramétrage guidé, recherche, diagnostic | Opérationnel | |
| Permissions | Partiel | Valider, annuler et exporter ne sont pas séparés partout |
| Notifications | Partiel | Centre de réglage, envoi par WhatsApp ou e-mail |
| Assistant IA | Absent | Fournisseur et budget à choisir |

## 5. Contrôles exécutés

146 tests automatiques sur PostgreSQL 16 : tous réussis. Contrôle des types, analyse du code (aucune erreur, 18 avertissements) et construction : réussis. Les mêmes contrôles sont décrits dans la CI, mais **n'ont pas encore tourné sur GitHub**.

| # | Scénario demandé | Preuve |
|---|---|---|
| 1, 2 | Fournisseur, achat, réception, stock | `erp-flow` § 2 |
| 3, 4 | Recette, planification, besoins | `erp-flow` § 3, `regles` « Production » |
| 5, 6 | Production, coûts, produits finis | `erp-flow` § 3 |
| 7, 8, 9 | Vente, facture, paiement partiel, solde client | `erp-flow` § 4 |
| 10, 11 | Dépense, trésorerie, transfert | `erp-flow` § 5, `consolidation` |
| 12 | Écritures comptables | `erp-flow` § 8 |
| 13 | Immobilisation et amortissement | `immobilisations` |
| 14 | Formation et paiement | `consolidation` « Résultat » |
| 15 | Rapport PDF et Excel | `erp-flow` § 9, `api.e2e` |
| 16 | Paramètre guidé | `settings-catalog`, essai dans le navigateur |
| 17 | Permissions | `api.e2e` « Permissions », `regles` |
| 18 | Clôture et protection | `clotures-emballages` |
| 19 | Cohérence USD et CDF | `consolidation` « Devises » |
| 20 | Historique et corrections | `erp-flow` § 5 et 8, `regles` |

Essais dans un navigateur, en largeur d'ordinateur et de téléphone : 19 pages sans débordement ni erreur, puis devis, livraison, avoir, emballages, immobilisations et clôtures. Aucun essai sur un téléphone réel.

Mise à niveau : base remplie par l'ancien code puis migrée, mêmes nombres de lignes et même total des débits avant et après ; migrations relancées sans erreur ; structure identique à une installation neuve.

Sauvegarde : créée, contrôlée, restaurée dans une base d'essai, puis restaurée réellement après une altération volontaire.

## 6. Risques restants

- Le dépôt est public, ainsi que la description de l'API (`/api/openapi.json`).
- Trois vulnérabilités connues dans des dépendances de production (une moyenne, deux élevées, par `exceljs`).
- Pas de politique CSP. La limitation des tentatives de connexion est en mémoire et se fie à l'adresse transmise par le proxy.
- Les sauvegardes ne sont ni planifiées ni copiées hors du serveur.
- Les paramètres sont communs à toute l'entreprise, alors que chaque coadministrateur a des données séparées.
- Les paiements en CDF déjà enregistrés gardent leur ancien écart de change.

## 7. Décisions du propriétaire

1. Un seul espace de données partagé, ou un espace par coadministrateur comme aujourd'hui.
2. Seuils d'approbation, remise maximale, règles de commission.
3. Poids du sac et du kopo par produit, arrondis de prix.
4. Montant de la consigne des bouteilles.
5. Avec le comptable : comptes utilisés par les règles d'imputation, durées d'amortissement, taxes, report du résultat.
6. Destination des sauvegardes hors du serveur.
7. Dépôt public ou privé.

## 8. Suite proposée

1. Mettre la version consolidée en préproduction, puis en production selon [`DEPLOY.md`](DEPLOY.md).
2. Demandes d'achat, états de production, conversions d'unités, équipements et maintenance.
3. Budget, prévisions et trois scénarios.
4. Taxes sur facture, report du résultat et flux de trésorerie, après l'avis du comptable.
5. Certificats, notifications, permissions détaillées, modèles de documents.
