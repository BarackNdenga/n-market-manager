UPDATE tenants
SET operational_config = operational_config || '{
  "indirectCostAllocation": "per_unit",
  "expenseApprovalThreshold": 0,
  "expenseReceiptThreshold": 0,
  "marginBasis": "on_cost",
  "monthlyBudgetsEnabled": false
}'::jsonb
WHERE NOT (operational_config ? 'indirectCostAllocation');
