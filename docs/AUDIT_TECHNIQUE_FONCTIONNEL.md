# Audit technique et fonctionnel

Date : 31 décembre 2026. Base examinée : version publiée `db8a47c`, puis version consolidée dans ce dépôt.

**Ce qui a été examiné** : le code, les migrations, la base PostgreSQL recréée localement et l'application lancée localement dans un navigateur.
Du site en production, seules les pages publiques et les journaux techniques ont été lus.
**Ce qui n'a pas été examiné** : l'intérieur du site avec un compte, la base de production et les échanges antérieurs avec d'autres assistants.

## 1. Conclusion

L'architecture (Next.js, PostgreSQL, séparation des données par espace, mouvements immuables) est saine et a été conservée. Aucune table, donnée ou fonction existante n'a été supprimée. Les défauts trouvés touchaient surtout l'exactitude des chiffres et la mise à jour de la base.

## 2. À vérifier d'abord sur le site en production

La version publiée contient les migrations `0007` et `0008`, mais elles manquaient au journal des migrations. Elles ne s'exécutaient donc jamais, sans message d'erreur. Reproduit localement avec cette version :

- une installation neuve échoue (`column "operational_config" does not exist`) ;
- pour une entreprise existante, le tableau de bord et les paramètres échouent, tandis que les comptes de caisse fonctionnent.

Lecture publique du site le 31 décembre 2026 (`/api/health`, `/api/openapi.json`, page de connexion, sans compte) : le service répond, HTTPS est actif, l'API refuse l'accès sans session. Sa description contient `operationalConfig` : **le site utilise donc une version concernée** (commit `924fa57` ou suivant). Le tableau de bord et les paramètres y échouent, sauf si la colonne a été ajoutée à la main. Les journaux du serveur, lus par l'API Hostinger, confirment l'erreur `column "operational_config" does not exist`.

Correctif immédiat possible, sans attendre la mise à jour, depuis `/docker/n-market-manager` sur le VPS et **après une sauvegarde**. Ces deux fichiers ajoutent une colonne et des valeurs par défaut, sans rien effacer :

```bash
docker compose exec -T app cat drizzle/0007_operational_config.sql drizzle/0008_profitability_decisions.sql | docker compose exec -T db sh -c 'psql -v ON_ERROR_STOP=1 -1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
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
| Recherche globale ouverte à tout rôle | Un marketeur retrouvait les clients et factures des autres | Limitée à ses clients et à ses ventes |
| Image publiée sans attendre les contrôles | Version défectueuse publiable | Publication seulement après réussite des contrôles |

## 4. État des modules

**Opérationnel** : parcours exécuté par des tests. **Partiel** : utilisable, avec un manque indiqué.

| Module | État | Limite connue |
|---|---|---|
| Tableau de bord | Opérationnel | Les filtres produit, établissement, activité et devise agissent sur les ventes ; soldes et stocks restent globaux |
| Clients | Opérationnel | |
| Devis, commandes, factures, reçus, bons de livraison, avoirs | Opérationnel | Document commercial interne, non normalisé DGI |
| Taxes sur facture | Opérationnel | Aucun taux fourni. La taxe payée aux fournisseurs n'est pas suivie séparément |
| Points de vente | Opérationnel | |
| Marketeurs, objectifs et commissions | Opérationnel | |
| Fournisseurs, demandes d'achat, commandes, retours | Opérationnel | |
| Stocks, lots, FEFO, entrepôts, unités | Opérationnel | Achats et production utilisent l'entrepôt principal |
| Emballages et argent des consignes | Opérationnel | Montant de la consigne à fixer |
| Production, recettes, besoins, qualité, équipements, nettoyage | Opérationnel | |
| Traçabilité et rappel de lot | Opérationnel | |
| Finances, transferts, change, clôtures | Opérationnel | |
| Budget et prévisions à 3, 6, 9 et 12 mois, trois scénarios | Opérationnel | Hypothèses à régler par vous |
| Comptabilité, validation des écritures, clôture annuelle, flux de trésorerie | Opérationnel | États provisoires, à faire valider par un comptable |
| Immobilisations, amortissements, vente, mise au rebut | Opérationnel | Durées à confirmer |
| Fiscalité | Partiel | Aucun calcul d'impôt officiel sans règle validée |
| Formations, présences, actions, certificats | Opérationnel | |
| Rapports PDF et Excel | Opérationnel | |
| Paramétrage guidé, recherche, diagnostic, modèles de documents | Opérationnel | |
| Permissions | Opérationnel | Lire, exporter, valider et annuler sont des droits séparés (achats, production, finances, comptabilité) |
| Notifications | Partiel | Dans l'application seulement, ni WhatsApp ni e-mail |
| Assistant | Partiel | Sept questions types, un lexique et la recherche. Il ne comprend pas les questions libres : un modèle d'IA demande un fournisseur et un budget |
| Photos et pièces jointes | Absent | Demande un stockage privé. Seules l'adresse web d'une photo de produit et la référence d'un justificatif sont enregistrées |

## 5. Contrôles exécutés

247 tests automatiques sur PostgreSQL 16 : tous réussis. Contrôle des types, analyse du code (aucune erreur, 2 avertissements), construction et audit des dépendances de production (aucune vulnérabilité connue) : réussis. Les mêmes contrôles sont décrits dans la CI, mais **n'ont pas encore tourné sur GitHub**.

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
| — | Budget, taxes, consignes, certificats, exercices, rapports, assistant | `budget-previsions`, `taxes-factures`, `formations-marketeurs-consignes`, `comptabilite-avancee`, `rapports`, `assistant`, `gestion.e2e` |

Essais dans un navigateur, en largeur d'ordinateur et de téléphone : trois parcours sans débordement ni erreur (ventes, achats, stocks, production, finances ; documents, emballages, clôtures ; logo, alertes, budget, immobilisations, certificats, 35 rapports, assistant, validation par une autre personne). Aucun essai sur un téléphone réel.

Mise à niveau : base remplie par l'ancien code puis migrée, mêmes nombres de lignes et même total des débits avant et après ; migrations relancées sans erreur ; structure identique à une installation neuve.

Sauvegarde : créée, contrôlée, restaurée dans une base d'essai, puis restaurée réellement après une altération volontaire.

## 6. Risques restants

- Le dépôt est public. La description de l'API demande maintenant une connexion.
- La politique de contenu (CSP) bloque tout échange avec un autre site, mais autorise les scripts en ligne nécessaires à Next.js.
- La limitation des tentatives de connexion est en mémoire et se fie à l'adresse transmise par le proxy.
- L'installateur programme une sauvegarde chaque nuit, sur le même serveur. Aucune copie n'est faite ailleurs.
- Les paramètres sont communs à toute l'entreprise, alors que chaque coadministrateur a des données séparées.
- Les paiements en CDF déjà enregistrés gardent leur ancien écart de change.
- Le rapport de traçabilité demande maintenant le droit « Traçabilité » : un comptable qui l'utilisait doit le recevoir.

## 7. Décisions du propriétaire

1. Un seul espace de données partagé, ou un espace par coadministrateur comme aujourd'hui.
2. Seuils d'approbation, remise maximale, règles de commission.
3. Poids du sac et du kopo par produit, arrondis de prix.
4. Montant de la consigne des bouteilles.
5. Avec le comptable : comptes utilisés par les règles d'imputation, durées d'amortissement, taxes, report du résultat.
6. Destination des sauvegardes hors du serveur.
7. Dépôt public ou privé.
8. Fournisseur et budget pour un assistant capable de comprendre les questions libres.

## 8. Suite proposée

1. Installer la version sur le serveur ([`DEPLOY.md`](DEPLOY.md)), puis ouvrir Administration → Diagnostic.
2. Régler les décisions de la section 7.
3. Faire valider par le comptable les comptes, les taxes et les durées d'amortissement.
4. Essayer une journée de travail réelle sur un téléphone.
5. Copier les sauvegardes hors du serveur.
