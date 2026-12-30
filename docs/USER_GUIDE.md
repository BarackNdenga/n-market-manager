# Guide utilisateur — N-MARKET MANAGER

## Se connecter
Ouvrez l'application, saisissez votre e-mail et votre mot de passe. Après 5 erreurs, le compte est bloqué 15 minutes. Le bouton de déconnexion se trouve en haut à droite.

## Se repérer
Menu de gauche : seuls les modules autorisés pour votre rôle apparaissent. En haut : **recherche globale** (client, lot, facture, produit), **cloche** (stocks bas, péremptions, séances à venir, factures échues) et votre profil. Sur téléphone, ouvrez le menu avec ☰. L'application s'installe comme une application (PWA) depuis le navigateur.

## Travail quotidien
- **Vendre** : Ventes → Nouvelle vente. Choisissez client (obligatoire à crédit), point de vente, produits ; saisissez le montant payé (vide = payé en totalité ; 0 = crédit). « Valider » sort le stock (lots les plus proches de la péremption d'abord) et crée la facture. « Commande en attente » ne touche pas au stock. Sur la fiche d'une vente : facture PDF, encaissement, reçu PDF, retour client, annulation (motif obligatoire).
- **Faire un devis** : Ventes → Nouvelle vente, choisissez le client, la date de validité, puis « Enregistrer comme devis ». Quand le client accepte, ouvrez le devis et cliquez « Devis accepté » : il devient une commande, à valider le jour de la sortie des produits. La fiche de la vente donne aussi le bon de livraison ; chaque retour donne un avoir.
- **Acheter** : Achats → Nouveau bon de commande. Sur le bon : saisissez quantités reçues, n° de lot fournisseur et date de péremption, puis « Valider la réception » : le stock augmente et la dette fournisseur est créée. Payez depuis l'onglet « Factures fournisseurs ».
- **Produire** : créez une recette (Production → Recette), planifiez une production, vérifiez les matières manquantes sur sa fiche, démarrez-la, puis « Valider la production » (quantités obtenues, pertes, coûts : main-d'œuvre, électricité…). Le système consomme les matières, calcule le coût unitaire et crée le lot. Le lot reste **non vendable** tant que le **contrôle qualité** n'est pas approuvé ; un rejet le bloque définitivement.
- **Livrer un point de vente** : Points de vente → Livrer. Le stock du point de vente est crédité ; ses ventes le débitent. Le classement compare chiffre d'affaires, marge et rotation.
- **Caisse** : Finances → dépense, recette, transfert interne (n'affecte ni recettes ni dépenses). En fin de journée, de semaine ou de mois : Clôture (compter la caisse ; le détail des entrées et sorties depuis la clôture précédente s'affiche ; tout écart doit être expliqué ; plus aucune opération ne peut être antidatée).
- **Changer des dollars en francs** : Finances → Transfert interne, avec le montant sorti et le montant reçu.
- **Bouteilles consignées** : dans Produits, ouvrez l'emballage et indiquez la date de début du suivi. Ensuite, Stocks → Emballages et consignes montre les bouteilles chez chaque client et permet d'enregistrer un retour ou une casse. Un retour de bouteilles vides n'est ni une vente ni une entrée d'argent.
- **Machines et équipements** : Comptabilité → Immobilisations. Enregistrez le bien et sa durée, puis cliquez chaque mois « Enregistrer les amortissements ».
- **Clôturer un mois** : Comptabilité → Clôtures. L'écran indique ce qui reste à compléter. Ensuite, plus rien ne peut entrer dans ce mois ; la réouverture exige une autorisation et un motif.
- **Traçabilité / rappel de lot** : Traçabilité → ouvrir un lot → « Problème qualité : retrouver les clients » liste immédiatement clients et points de vente concernés ; fiche PDF avec QR code.
- **Accompagnements** : dossier par bénéficiaire, programmes, calendrier de séances (rappel automatique 2 jours avant), présences, paiements, résultats et recommandations, rapport PDF.
- **Rapports** : choisissez le type et la période (jour, semaine, mois, année), exportez en PDF ou Excel.

## Comprendre les chiffres
Chiffre d'affaires = ventes validées moins retours. Marge brute = CA − coût des ventes. Marge sur coût variable = CA − coûts variables. Résultat net = marge brute − charges d'exploitation − pertes de stock. Les dépenses « imputables à la production » sont déjà dans le coût de revient : elles ne sont pas comptées deux fois.

## Corriger une erreur
Rien n'est supprimé. Une vente, une dépense ou un paiement erroné s'**annule** avec un motif : une contre-passation est enregistrée (stock, trésorerie, comptabilité) et reste visible dans l'historique et le journal d'audit.

## Administrateur
Administration → Utilisateurs permet de créer les comptes de l'équipe, de régler leurs rôles, de désactiver un compte et de réinitialiser son mot de passe. Pour prévoir une personne de remplacement, l'administrateur principal choisit **Inviter un coadministrateur**, saisit le nom et l'adresse e-mail, puis copie ou partage le lien affiché (par exemple dans WhatsApp). Le destinataire ouvre le lien, choisit son propre mot de passe et rejoint l'entreprise avec les droits d'administrateur. Le lien est utilisable une seule fois et expire après 7 jours. Il n'est pas envoyé automatiquement par e-mail : l'administrateur le transmet lui-même à la personne concernée. Un lien d'invitation donne accès à l'ensemble de l'entreprise ; ne le partagez qu'avec son destinataire.

**Paramètres guidés** : écrivez votre question (« Comment modifier le taux de change ? »), choisissez le paramètre, lisez l'explication, vérifiez l'aperçu, puis confirmez. **Diagnostic** : la liste de ce qui manque ou semble incohérent, avec la correction à faire. Les autres onglets règlent les permissions des rôles et montrent le journal d'audit. Il n'existe pas d'inscription publique.

## Règles de sécurité alimentaire
Les durées de conservation et limites qualité ne sont jamais proposées automatiquement : un responsable qualité compétent les valide et son nom est enregistré. Comptabilité : états provisoires, à faire valider par un professionnel comptable (onglet « Validation comptable »).
