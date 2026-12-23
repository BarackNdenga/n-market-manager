Cahier des charges général : Application de gestion Néhémie Market
Document unique à remettre au développeur · Modules : Fournisseurs, Achats, Produits, Production, Stocks, Ventes et facturation, Marketeurs, Clients
0. Comment utiliser ce document
L’application existe déjà (écrans présents sur téléphone). Ce document dit ce qu’il faut ajouter ou corriger dans chaque module et comment les modules se parlent. Le but : une seule saisie par information, aucun calcul à la main, aucune erreur possible sur l’argent et le stock. La section 16 donne un scénario complet de test que le développeur doit réussir avant livraison.
1. Règles générales (valables pour tous les modules)
Historique immuable : aucune suppression, aucune modification d’un document validé. Toute correction passe par un document inverse ou rectificatif (annulation, avoir), avec motif obligatoire
Journal d’audit : qui, quoi, quand, valeur avant et après, impossible à effacer
Stock négatif interdit
Opération complète ou rien : jamais de stock ou de compte à moitié modifié en cas de coupure
Calculs automatiques et en direct : totaux, coûts, marges, soldes, commissions ne sont jamais saisis à la main
Numérotation unique automatique de chaque document (bon de commande, réception, facture, lot, bon de remise)
Devises : USD et CDF, avec taux de change défini par l’administrateur et enregistré avec chaque opération. Un prix fixé en francs reste en francs
Désactivation au lieu de suppression pour produits, fournisseurs, clients et utilisateurs
Une seule méthode de coût pour toute l’application : coût réel par lot, sortie FEFO (péremption la plus proche d’abord)
Tout est simple et rapide sur téléphone, avec photos prises directement, fonctionnement hors connexion et synchronisation
2. Rôles et droits
Administrateur principal (le propriétaire) : seul à modifier les paramètres sensibles, valider les corrections exceptionnelles, les gros ajustements, les pertes, les inventaires et les achats au-dessus du seuil. Voit tous les coûts, marges, dettes et valeurs
Acheteur : crée fournisseurs et bons de commande, ne reçoit pas et ne paie pas
Magasinier : réceptions, transferts, comptages, déclaration de pertes, sans voir les coûts
Producteur : ordres de production, consommation des matières, contrôle qualité
Vendeur ou caissier : ventes de son point de vente, encaissements
Marketeur : voit uniquement son stock, ses ventes, ses clients et son rendement
Comptable : paiements, dettes, rapports
La même personne ne doit pas commander, recevoir et payer la même opération (règle réglable)
3. La chaîne générale
Fournisseur → Achat → Réception → Stock matières → Production → Lot de produit fini en stock → Prix du produit → Vente (directe ou par marketeur) → Facture → Encaissement
Le coût réel calculé à l’achat voyage jusqu’à la vente, sans ressaisie : il donne le coût de production, le prix, le bénéfice (P&L) et la commission du marketeur.
4. Module Fournisseurs
Formulaire (garder) : nom (obligatoire), personne à contacter, téléphone, e-mail, adresse, délai de paiement, notes.
À ajouter : WhatsApp, type (matières, emballages, transport, services, occasionnel), ville ou marché, devise habituelle, mode et compte de paiement habituels, plafond de crédit, articles fournis avec dernier prix, photo, numéro d’identification (RCCM, NIF), statut actif ou désactivé.
Contrôles : alerte sur nom ou téléphone déjà existant, format du téléphone vérifié, seul l’administrateur modifie le compte de paiement.
Fiche détaillée : dette actuelle, total acheté, dernier achat, historique des commandes, factures et paiements, historique des prix par article avec courbe, note de fiabilité (retards, qualité, écarts), boutons nouveau bon, payer, appeler, WhatsApp.
Liste : fournisseur, type, dette, dernier achat, statut. Filtres : avec dette, en retard, actifs ou désactivés.
5. Module Achats
Onglets : Bons de commande, Réceptions, Factures fournisseurs, Paiements et dettes, Fournisseurs, Prix.
Bon de commande (remplace l’écran actuel trop simple)
En-tête : numéro automatique, date, fournisseur, catégorie d’achat (matière première, emballage, conditionnement, produit à revendre, consommable, équipement, service), emplacement de livraison, devise et taux, livraison prévue, lien éventuel avec une production prévue
Lignes illimitées : article du catalogue (création rapide possible), unité d’achat avec conversion automatique vers l’unité de stock (1 sac = 25 kopo), quantité, prix unitaire, remise, taxe, total de ligne automatique, rappel du dernier prix payé avec l’écart en %
Frais annexes (transport, manutention, douane, commission) répartis sur les articles (par valeur, quantité ou poids) pour obtenir le coût réel unitaire
Pièces jointes : photo du bon, devis, facture proforma
Statuts : brouillon, en attente de validation, validé, envoyé, partiellement reçu, reçu, facturé, payé, clôturé, annulé (motif obligatoire)
Approbation de l’administrateur au-dessus d’un seuil ; bon verrouillé après validation ; envoi en PDF par WhatsApp ou e-mail
Exemple de coût réel : 10 sacs à 50 $ (500 $) + 20 $ de transport + 5 $ de manutention = 525 $, soit 52,50 $ le sac et 2,10 $ le kopo.
Réception (c’est elle qui fait entrer le stock)
Totale ou partielle, plusieurs réceptions par bon, quantité reçue à côté de la quantité commandée, écarts en rouge
Numéro de lot fournisseur, péremption obligatoire si l’article en a une, contrôle (conforme, abîmé, refusé) avec photo, emplacement de stockage
La réception validée augmente le stock avec lot, coût réel et date. Dans la devise d’origine, le taux et la valeur en USD sont conservés
Refus : retour fournisseur ou quarantaine
Facture fournisseur : numéro, date, échéance, montant, photo. Rapprochement bon de commande, réception et facture avec tolérance d’écart (ex. 2 %) ; au-delà, paiement bloqué jusqu’à décision. Alerte doublon (même fournisseur et même numéro, ou même montant à la même date).
Paiements et dettes : comptant, acompte, partiel ou crédit ; plusieurs versements par facture, solde calculé automatiquement ; date, montant, devise, taux, compte débité, preuve ; reçu de paiement ; gain ou perte de change enregistré ; dettes classées par âge avec rappels.
Retours et avoirs : retour avec motif et photo, stock déduit, avoir ou remboursement enregistré en argent.
Historique des prix : par article, fournisseur et date, avec alerte de hausse et impact immédiat affiché (« ce prix augmente le coût du jus de 0,12 $ par bouteille »).
Achat comptant rapide : un écran d’une page pour les petits achats au marché (commande, réception et paiement créés en une validation), photo du reçu obligatoire au-dessus d’un montant.
6. Module Produits
Types conservés : matière première, emballage, semi-fini, produit fini.
Fiche : nom, SKU (automatique, modifiable), catégorie, unité et conversions, conditionnement, photo prise ou choisie depuis le téléphone (remplace le champ URL), seuil minimum de stock, stratégie de sortie FEFO, conditions de conservation, durée de conservation validée, validée par, date de validation. Option « Vendable » pour tout article qui se vend aussi (ex. bouteille vide), avec photo, coût, prix et gain.
Produit fini alimenté par la production : quantité, numéro de lot, date de production, péremption et coût de revient unitaire arrivent automatiquement (lecture seule). Tableau des lots : lot, date, quantité, restant, coût unitaire, péremption, statut.
Fixation du prix : l’administrateur choisit une des trois méthodes, le pourcentage restant facultatif :
il écrit directement le prix de vente
ou il écrit le montant ajouté au coût (coût 2 $ + 1 $ = 3 $)
ou il utilise un pourcentage de marge
Les champs se modifient l’un l’autre automatiquement. Le système affiche en direct : coût de revient, prix, bénéfice par unité (en montant et en %), gain estimé sur tout le stock (400 bouteilles × 1 $ = 400 $).
Devise au choix : le prix peut être saisi en USD ou en CDF, avec l’équivalent affiché dans l’autre devise au taux du jour. Coûts d’achat et de revient affichables dans les deux devises. Niveaux de prix possibles : détail, gros, marketeur.
P&L par produit : par unité, sur le stock, et sur une période (chiffre d’affaires, coût des ventes, bénéfice brut, pertes et commissions déduites, bénéfice net), avec comparaison entre lots.
Alertes : coût qui monte et marge sous l’objectif, stock minimum, péremption. Historique des changements de coût et de prix.
Droits : seul l’administrateur voit coûts, marges et P&L. Les autres voient nom, photo, prix et disponibilité.
7. Module Production
Bibliothèque de recettes (« Nouvelle recette ») : nom de la recette, produit fabriqué, quantité obtenue par lot de base, ingrédients et emballages avec quantités, mode opératoire. Une recette se duplique et garde son historique (évolution des prix et des coûts).
Planifier une production : recette, quantité prévue, date, responsable, notes. Le système calcule les besoins, compare au stock et affiche ce qui manque, avec un bouton qui prépare le bon de commande.
Fiche de production
Produit (ex. Jus Nguya), date, responsable, numéro de lot automatique
Intrants (ingrédients, emballages, conditionnement, autres) : catégorie, article, unité, quantité, prix unitaire pris automatiquement du coût d’achat réel, total de ligne automatique (arachides, kopo, 300 × 1 000 FC = 300 000 FC)
Seule la quantité réellement utilisée compte dans le coût ; le reste garde sa valeur en stock
Résultat : nombre de bouteilles obtenues (ex. 400), coût total et coût par bouteille automatiques
Contrôle qualité : pH, taux de sucre (Brix), température, durée de conservation, champs personnalisables, résultat conforme ou non (un lot non conforme reste en quarantaine)
Pertes : type (casse de bouteilles, coulage...), quantité, étape où elle a eu lieu (préparation, cuisson, filtrage, embouteillage), valeur automatique, ajoutée au coût
Observations de la production
À l’enregistrement : intrants déduits, lot créé dans le stock (bouteilles obtenues moins pertes) avec son coût, date et péremption.
Restes après production : garder (par défaut), vendre, retourner au fournisseur, passer en perte ou transférer.
8. Module Stocks
Stock = entrées moins sorties sur l’historique des mouvements (produit, lot, emplacement, quantité, unité, coût, devise, taux, utilisateur, date, source, document lié)
Emplacements : entrepôt matières, entrepôt produits finis, points de vente, stock de chaque marketeur, quarantaine, en transit, pertes
Niveaux de stock : photo, produit, emplacement, physique, réservé, disponible, valeur (admin seulement), état (OK, bas, rupture, péremption proche, quarantaine) ; seuils de réapprovisionnement et vue des produits à produire
Lots et péremptions : quantités, coût, statut (disponible, quarantaine, bloqué, périmé), alertes à 30, 15 et 7 jours, un lot périmé, bloqué ou en quarantaine ne se vend pas, traçabilité complète (achats d’origine, ingrédients, clients livrés), blocage de lot en un clic
Ajustement : motif obligatoire, coût et devise pour les entrées, validation de l’administrateur au-dessus d’un seuil
Perte : type (casse, périmé, coulage, vol, retour non revendable), étape, valeur au coût de revient, photo, validation au-dessus d’un seuil, lien avec l’ordre de production, taux de perte en %
Transfert : brouillon, envoyé, reçu ; marchandise en transit non vendable ; écarts signalés
Inventaire : stock théorique caché au compteur, écarts en quantité et en valeur, validation par l’administrateur seulement, ajustements créés automatiquement, inventaire tournant possible
Historique de tous les mouvements avec filtres et export PDF ou Excel
Retours de clients et de marketeurs : remise en stock, quarantaine ou perte
9. Module Ventes et facturation
Formulaire de vente (à compléter) : client avec type (particulier, partenaire, autre), point de vente (stock débité), devise USD ou CDF avec taux enregistré, date, « Vendu par » (marketeur), produits avec prix applicable affiché automatiquement et disponibilité vérifiée, remise par ligne et globale limitée selon les autorisations, taxes, règlement (compte encaissé, montant payé, mode de paiement, reste à payer), notes.
Statuts : payé, partiel, crédit, commande en attente. Client obligatoire pour toute vente à crédit, avec suivi des versements et reçu à chaque paiement.
Facture PDF professionnelle automatique : logo et coordonnées de Néhémie Market, numéro unique, date, client, désignations, quantités, prix, remises, taxes, total, devise, mode et statut de paiement, nom du marketeur. Factures conservées et consultables dans l’application, téléchargeables et partageables par WhatsApp et e-mail.
Autres documents : devis, bons de commande, bons de livraison, reçus de paiement.
Sécurisation : après validation, la facture est numérotée et verrouillée ; aucun utilisateur ordinaire ne la modifie ou ne la supprime ; correction par avoir ou document rectificatif ; historique d’audit complet.
Après chaque vente validée : sortie de stock FEFO sur le point de vente ou le stock du marketeur, mouvement enregistré, solde de crédit et fiche client mis à jour, coût des ventes et bénéfice calculés.
10. Module Marketeurs
Le marketeur est le vendeur associé à chaque vente. Son nom est rempli automatiquement quand il se connecte ; sinon l’administrateur le choisit, ou « Vente directe »
Remise de marchandise avec bon validé dans l’application, plafond de valeur confiée réglable
Solde à rendre = remis − vendu − retourné, avec valeur en argent ; écarts signalés ; inventaire de son stock à tout moment
Fiche et rendement : nombre de ventes, quantités, chiffre d’affaires, clients servis, montants encaissés et à crédit, par jour, semaine, mois ou période choisie
Commission réglée par l’administrateur (par marketeur ou par produit) : pourcentage, montant fixe par unité, ou écart avec un prix de base. Calcul sur les montants réellement encaissés
Argent à verser = ventes encaissées − commission − versements déjà faits ; historique des commissions payées et du solde
Classement et comparaison des marketeurs
Le marketeur ne voit que ses ventes, son stock et son rendement, et ne modifie aucune vente validée
11. Module Clients
Créé ou mis à jour automatiquement à chaque vente : nom, téléphone, date. À ajouter : type de client, adresse ou quartier, historique d’achats et total acheté, solde de crédit, dernier achat, marketeur habituel. Ajout manuel possible depuis l’option Clients, alerte sur doublon de téléphone.
12. Alertes, tableau de bord et rapports
Alertes (dans l’application, WhatsApp ou e-mail pour l’administrateur) : stock minimum, rupture, péremption, lot bloqué, écart d’inventaire, perte anormale, transfert non reçu, dette fournisseur à échéance, crédit client en retard, marketeur au-dessus de son plafond, hausse de prix d’achat qui réduit une marge
Tableau de bord : ventes du jour et du mois, bénéfice, valeur du stock, dettes et créances, pertes, produits à produire ou à acheter, top produits, top marketeurs
Rapports (PDF et Excel, en USD ou CDF) : ventes, achats, production et rendement, pertes par cause et étape, P&L par produit et par lot, rendement des marketeurs, dettes et créances, évolution des prix
13. Contrôles anti-erreurs
Champs obligatoires clairs et messages simples
Avertissement sur prix ou quantité à zéro, négatif ou très éloigné de l’habituel
Blocage des doublons (double clic, renvoi après coupure)
Pas de date future ni très ancienne sans autorisation
Unités et conversions vérifiées à chaque saisie
Récapitulatif avant chaque validation importante
Rapprochement automatique : stock des mouvements = stock affiché, alerte au moindre écart
Brouillons sauvegardés automatiquement, sauvegarde quotidienne de la base, restauration possible
14. Exigences techniques
Interface mobile d’abord, gros boutons, listes avec recherche
Photos directes depuis le téléphone (produits, reçus, pertes, réceptions)
Scan de code-barres ou QR pour produits et lots, étiquettes de lot imprimables
Fonctionnement hors connexion avec synchronisation et gestion des conflits
Partage de documents par WhatsApp et e-mail, export PDF et Excel
Données sécurisées, connexion personnelle pour chaque utilisateur
15. Ordre de développement
Phase 1 (base indispensable) : mouvements de stock immuables, emplacements, unités et conversions, fournisseurs, bon de commande complet, réception avec lot et péremption, paiements et dettes, produits avec photo, recettes et production liées au stock, ventes avec sortie FEFO, facture PDF, rôles, journal d’audit.
Phase 2 : marketeurs (stock confié, commissions), prix et P&L produit, pertes, ajustements avec validation, transferts, inventaire, factures fournisseurs avec rapprochement, retours et avoirs, devis et bons de livraison, alertes.
Phase 3 : scan QR, mode hors connexion complet, étiquettes, rappel de lot, suggestions d’achat et de production, tableau de bord avancé, comparaison des fournisseurs, gains et pertes de change.
16. Scénario de test complet (à réussir avant livraison)
Créer le fournisseur « Fournisseur A », puis un bon de commande de 10 sacs d’arachides à 50 $ avec 20 $ de transport. Le total affiche 520 $ et le coût réel 52 $ le sac
Valider le bon. Recevoir 10 sacs avec péremption. Le stock des matières passe à 10 sacs avec leur valeur
Payer 300 $ en espèces. La dette fournisseur affiche 220 $
Créer la recette « Jus Nguya », puis planifier une production. Le système affiche les besoins et ce qui manque
Enregistrer la production : 6 sacs utilisés, bouteilles et étiquettes consommées, une casse de bouteilles à l’embouteillage, 400 bouteilles obtenues, contrôle qualité conforme. Le coût total et le coût par bouteille se calculent seuls
Vérifier le stock : 4 sacs restants avec leur valeur ; un lot de jus créé avec son numéro, sa quantité nette et son coût
Dans Produits, fixer le prix (par exemple coût 2 $, prix 3 $). Le bénéfice par bouteille et le gain sur le stock s’affichent
Remettre 100 bouteilles au marketeur M. Son stock passe à 100, l’entrepôt baisse de 100
M vend 20 bouteilles à un client, dont 10 payées et 10 à crédit. La facture PDF est générée et verrouillée, le stock de M passe à 80, la fiche client est créée avec son solde de crédit, la commission de M se calcule sur le montant encaissé seulement
Essayer de modifier la facture validée avec un compte ordinaire : refus. Corriger par un avoir avec journal d’audit
Essayer de vendre un lot périmé ou de sortir plus que le stock : refus
Changer le taux de change : les anciennes ventes gardent leur taux, les prix fixés en francs restent en francs
Lire le P&L du produit : chiffre d’affaires, coût des ventes, pertes, commission, bénéfice net corrects
17. Décisions à confirmer par l’administrateur avant de coder
Méthode de coût : coût réel par lot (recommandé) ou coût moyen pondéré
Seuils de validation : achats, ajustements, pertes
Tolérance d’écart entre commande, réception et facture
Plafond de marchandise confiée par marketeur et règle de commission
Liste des unités et conversions (kopo, sac, kg, pièce, carton)
Catégories d’achat, comptes de paiement (caisse, banque, mobile money)
Nombre de points de vente et d’entrepôts au départ
Taxes applicables et arrondi des prix (au dollar ou aux 500 FC près)
18. Module Dépenses (nouveau module à créer)
Aujourd’hui l’application n’a pas d’option Dépenses. Sans elle, les « charges d’exploitation » et les « charges indirectes » de l’écran de rentabilité restent à zéro et le résultat net est faux. Ce module est donc obligatoire.
Règle importante contre le double comptage : les achats de matières, d’emballages et de produits à revendre vont dans le stock (module Achats) et ne sont pas des dépenses. Ils deviennent un coût seulement quand ils sont utilisés en production ou vendus. Le paiement d’une facture fournisseur n’est pas une dépense non plus. Les dépenses couvrent tout le reste.
Écran Dépenses : bouton « Nouvelle dépense », recherche, filtres (période, catégorie, compte, statut, créateur). Onglets : Dépenses · Catégories · Récurrentes · Budgets.

Formulaire d’une dépense
Numéro unique automatique, date
Catégorie (obligatoire) et sous-catégorie
Nature (obligatoire) : directe de production, indirecte, exploitation, marketing, personnel
Description, bénéficiaire ou fournisseur
Montant, devise (USD ou CDF) et taux de change enregistré
Compte payé : caisse, banque, mobile money, avec mode de paiement
Lien facultatif avec une production, un produit, un point de vente ou un marketeur
Photo du justificatif (obligatoire au-dessus d’un montant fixé par l’administrateur)
Notes
Statuts : brouillon, en attente d’approbation, validée, annulée (motif obligatoire)

Catégories proposées par défaut (l’administrateur peut en ajouter) : loyer, salaires, main-d’œuvre de production, électricité et énergie, eau, gaz et carburant, transport et livraison, internet et communication, publicité et promotion, maintenance et réparations, location de machines, taxes et impôts, frais bancaires et mobile money, fournitures de bureau, commissions des marketeurs (alimentées automatiquement), pertes exceptionnelles, autres.

Dépenses récurrentes : loyer, salaires, abonnements. Le système les prépare automatiquement chaque mois (brouillon à valider) avec un rappel, pour qu’aucune charge fixe ne soit oubliée.

Lien avec le coût de revient
Les dépenses de nature directe liées à une production (énergie, eau, gaz, transport, location de machine, main-d’œuvre) s’ajoutent au coût de cette production
Les dépenses indirectes (loyer, salaires fixes, abonnements) sont réparties automatiquement sur les productions de la période, selon une règle choisie par l’administrateur : par bouteille produite, par heure de travail, ou par pourcentage du coût
Les dépenses d’exploitation et de marketing vont directement dans le résultat net, sans entrer dans le coût du produit
Main-d’œuvre dans la production : la fiche de production reçoit un bloc « Main-d’œuvre et charges » avec nombre de personnes, heures ou montant, et charges directes. Ces montants alimentent le coût de revient du lot.

Budgets : budget mensuel par catégorie, avec alerte quand il est dépassé à 80 % puis à 100 %.

Caisse et comptes : chaque dépense diminue le solde du compte payé. Un compte ne peut pas devenir négatif sans alerte et autorisation.

Droits et sécurité
Le caissier ou le comptable enregistre ; l’administrateur approuve au-dessus d’un seuil et voit tout
Dépense validée verrouillée : correction par annulation et nouvelle écriture, avec journal d’audit complet
Aucune suppression
Alerte sur doublon (même montant, même catégorie, même date) et sur dépense inhabituelle
Rapports : dépenses par catégorie, par nature, par période, par compte, comparaison avec le budget et avec la période précédente, export PDF et Excel, en USD ou CDF.
19. Écran « Coûts de revient et rentabilité »
Cet écran existe déjà. Il ne demande presque aucune saisie : il lit les données des modules Achats, Production, Ventes, Pertes et Dépenses et calcule tout seul. Accès réservé à l’administrateur.
Le coût de revient complet doit suivre la formule affichée : matières + emballages + main-d’œuvre + charges directes + charges indirectes réparties, pertes de production incluses. Cela suppose le bloc main-d’œuvre dans la production et le module Dépenses (section 18).
Cartes du haut et leurs formules
Chiffre d’affaires net = ventes − remises − retours (avec le montant encaissé et le reste à crédit)
Coût des ventes = coût de revient réel des lots vendus
Marge brute = CA net − coût des ventes (en montant et en % du CA)
Marge sur coût variable = CA net − coûts variables (matières, emballages, main-d’œuvre directe, commissions)
Résultat net = marge brute − charges d’exploitation (module Dépenses) − pertes − commissions
À ajouter aux cartes : choix de période (jour, semaine, mois, année, personnalisée) avec comparaison à la période précédente (flèche et %), affichage en USD ou CDF, filtres par produit, point de vente et marketeur, et clic sur une carte pour voir le détail des opérations qui la composent.
Tableau « Rentabilité par produit » : photo, produit, quantité vendue, coût unitaire moyen, prix de vente moyen, bénéfice par unité, marge %, chiffre d’affaires, bénéfice total, part du bénéfice total. Un clic ouvre le détail par lot avec l’évolution du coût et du prix. Les produits vendus à perte ou sous la marge cible s’affichent en rouge.
Calculateurs de prix (à simplifier)
Choisir un produit : le coût unitaire se remplit automatiquement, sans saisie
Entrée au choix : prix voulu, montant ajouté au coût, ou pourcentage de marge
Devise USD ou CDF et arrondi (au dollar ou aux 500 FC près)
Résultat : prix, bénéfice par unité, bénéfice total estimé
Bouton « Appliquer ce prix au produit », avec confirmation et historique du changement
Calculateur « bénéfice cible » : ajouter le seuil de rentabilité (nombre d’unités à vendre pour couvrir les charges)
Afficher la marge calculée sur le coût et sur le prix de vente, avec la formule indiquée
À ajouter pour un rendu professionnel : graphiques (évolution du CA, du coût et du bénéfice, top 5 produits, répartition des coûts par nature), rapport par marketeur et par point de vente, alertes (marge sous l’objectif, coût en hausse, produit vendu à perte), export PDF et Excel. Les chiffres de cet écran doivent toujours correspondre aux ventes, au stock et aux dépenses enregistrés.
20. Test complémentaire et décisions
Test de validation (à ajouter au scénario de la section 16) :
Enregistrer deux dépenses : 100 $ d’électricité liée à la production du jus (directe) et 300 $ de loyer du mois (indirecte)
Avec 400 bouteilles produites, coût 2 $, prix 3 $ et 20 bouteilles vendues, l’écran affiche : CA net 60 $, coût des ventes 40 $ (plus la part de charges selon la règle choisie), marge brute et résultat net après dépenses
Changer de période : les chiffres changent et la comparaison avec la période précédente s’affiche
Annuler une dépense : le résultat net se corrige et le journal garde la trace
Vérifier qu’un achat de matières n’apparaît pas dans les dépenses (pas de double comptage)
Décisions supplémentaires pour l’administrateur
Règle de répartition des charges indirectes : par bouteille, par heure ou par % du coût
Seuil d’approbation d’une dépense et seuil au-dessus duquel la photo du justificatif est obligatoire
Liste finale des catégories de dépenses et des comptes de paiement
Marge calculée sur le coût (recommandé) ou sur le prix de vente
Budgets mensuels par catégorie, si souhaité
