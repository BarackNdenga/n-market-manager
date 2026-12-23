# Configuration préalable — section 17

Cette configuration doit être validée par l’administrateur principal avant la mise en production. Elle est enregistrée dans `tenants.operational_config` depuis **Administration → Paramètres de l’entreprise**. Le formulaire accepte le JSON affiché dans l’écran ; une erreur de syntaxe ou une valeur invalide est refusée par l’API.

Le dépôt ne choisit pas de valeur métier à la place de l’administrateur. Les valeurs par défaut techniques signifient seulement « non confirmé » pour les seuils, taxes, unités et catégories.

```json
{
  "costMethod": "lot_actual",
  "approvalThresholds": {
    "purchase": 0,
    "adjustment": 0,
    "loss": 0
  },
  "threeWayMatchTolerancePct": 2,
  "marketer": {
    "stockLimit": 0,
    "commissionType": "percentage",
    "commissionValue": 0
  },
  "units": [
    { "name": "sac", "symbol": "sac", "baseUnit": "kg", "factor": 25 },
    { "name": "kopo", "symbol": "kopo", "baseUnit": "kg", "factor": 0.5 },
    { "name": "pièce", "symbol": "pc", "baseUnit": "pièce", "factor": 1 },
    { "name": "carton", "symbol": "carton", "baseUnit": "pièce", "factor": 12 }
  ],
  "purchaseCategories": [
    "matière première",
    "emballage",
    "conditionnement",
    "produit à revendre",
    "consommable",
    "équipement",
    "service"
  ],
  "paymentAccountTypes": ["cash", "bank", "mobile_money"],
  "initialLocations": {
    "warehouses": 1,
    "pointsOfSale": 0
  },
  "taxes": [],
  "priceRounding": "none"
}
```

## Décisions à prendre

- `costMethod` : `lot_actual` pour le coût réel par lot, ou `weighted_average` pour le coût moyen pondéré.
- `approvalThresholds` : montants au-delà desquels un achat, un ajustement ou une perte exige l’approbation de l’administrateur.
- `threeWayMatchTolerancePct` : écart maximal accepté entre commande, réception et facture ; au-delà, le paiement doit être bloqué pour décision.
- `marketer.stockLimit` et la règle de commission : plafond de marchandise confiée, puis `percentage`, `fixed_unit` ou `base_price_gap` avec sa valeur.
- `units` : unités exactes et conversions utilisées par produit. Le facteur est exprimé vers `baseUnit`.
- `purchaseCategories` : catégories réellement utilisées par l’entreprise.
- `paymentAccountTypes` : comptes autorisés parmi caisse, banque et mobile money ; les comptes concrets sont créés ensuite dans Finances.
- `initialLocations` : nombre de lieux à préparer avant l’exploitation. La création des lieux et points de vente reste une opération séparée.
- `taxes` : code, libellé, taux et indication d’inclusion dans le prix. Une liste vide signifie qu’aucune taxe n’est appliquée automatiquement.
- `priceRounding` : `none`, `usd_1` ou `cdf_500`.

Les montants des seuils, les taxes et les conversions doivent être confirmés par écrit avant de figer les assertions du scénario section 16. La migration correspondante est `drizzle/0007_operational_config.sql`.
