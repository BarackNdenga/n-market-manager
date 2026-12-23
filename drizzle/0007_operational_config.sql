ALTER TABLE tenants
  ADD COLUMN IF NOT EXISTS operational_config jsonb NOT NULL DEFAULT '{
    "costMethod": "lot_actual",
    "approvalThresholds": {"purchase": 0, "adjustment": 0, "loss": 0},
    "threeWayMatchTolerancePct": 2,
    "marketer": {"stockLimit": 0, "commissionType": "percentage", "commissionValue": 0},
    "units": [],
    "purchaseCategories": [],
    "paymentAccountTypes": ["cash", "bank", "mobile_money"],
    "initialLocations": {"warehouses": 1, "pointsOfSale": 0},
    "taxes": [],
    "priceRounding": "none"
  }'::jsonb;
