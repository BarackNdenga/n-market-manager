ALTER TABLE "purchase_orders"
  ADD COLUMN IF NOT EXISTS "ancillary_costs" numeric(18,2) NOT NULL DEFAULT 0;

ALTER TABLE "purchase_order_items"
  ADD COLUMN IF NOT EXISTS "ancillary_cost_allocated" numeric(18,2) NOT NULL DEFAULT 0;

ALTER TABLE "purchase_receipts"
  ADD COLUMN IF NOT EXISTS "ancillary_costs" numeric(18,2) NOT NULL DEFAULT 0;

ALTER TABLE "purchase_receipt_items"
  ADD COLUMN IF NOT EXISTS "ancillary_cost" numeric(18,2) NOT NULL DEFAULT 0;
