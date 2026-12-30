-- Clôtures comptables et emballages consignés : migration additive.
CREATE TABLE IF NOT EXISTS accounting_closures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE cascade,
  workspace_id uuid DEFAULT nullif(current_setting('app.workspace_id', true), '')::uuid,
  period_end date NOT NULL,
  notes text,
  closed_by uuid,
  closed_by_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  reopened_at timestamptz,
  reopened_by_name text,
  reopen_reason text
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS accounting_closures_active ON accounting_closures (tenant_id, workspace_id, period_end) WHERE reopened_at IS NULL;
--> statement-breakpoint
ALTER TABLE products ADD COLUMN IF NOT EXISTS returnable_since date;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS packaging_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE cascade,
  workspace_id uuid DEFAULT nullif(current_setting('app.workspace_id', true), '')::uuid,
  reference text NOT NULL,
  product_id uuid NOT NULL REFERENCES products(id),
  customer_id uuid REFERENCES customers(id),
  type text NOT NULL CHECK (type IN ('opening', 'returned', 'broken')),
  qty numeric(18,3) NOT NULL,
  movement_date date NOT NULL,
  notes text,
  lot_id uuid REFERENCES lots(id),
  reverses_id uuid REFERENCES packaging_movements(id),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS packaging_movements_product ON packaging_movements (tenant_id, workspace_id, product_id);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS packaging_movements_reversal ON packaging_movements (reverses_id) WHERE reverses_id IS NOT NULL;
