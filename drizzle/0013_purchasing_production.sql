-- Unités par produit, demandes d'achat, rapprochement et retours fournisseur, étapes de production, équipements : migration additive.
ALTER TABLE products ADD COLUMN IF NOT EXISTS max_stock numeric(18,3) DEFAULT '0' NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS product_units (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE cascade,
  workspace_id uuid DEFAULT nullif(current_setting('app.workspace_id', true), '')::uuid,
  product_id uuid NOT NULL REFERENCES products(id) ON DELETE cascade,
  unit text NOT NULL,
  factor numeric(18,6) NOT NULL CHECK (factor > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS product_units_unique ON product_units (product_id, lower(unit));
--> statement-breakpoint
ALTER TABLE purchase_order_items ALTER COLUMN unit_price TYPE numeric(20,8);
--> statement-breakpoint
ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS entered_unit text, ADD COLUMN IF NOT EXISTS entered_qty numeric(18,3);
--> statement-breakpoint
ALTER TABLE purchase_receipt_items ALTER COLUMN unit_price TYPE numeric(20,8);
--> statement-breakpoint
ALTER TABLE purchase_receipt_items ADD COLUMN IF NOT EXISTS returned_qty numeric(18,3) DEFAULT '0' NOT NULL;
--> statement-breakpoint
ALTER TABLE sale_items ADD COLUMN IF NOT EXISTS entered_unit text, ADD COLUMN IF NOT EXISTS entered_qty numeric(18,3);
--> statement-breakpoint
ALTER TABLE supplier_invoices ADD COLUMN IF NOT EXISTS match_status text, ADD COLUMN IF NOT EXISTS invoiced_total numeric(18,2), ADD COLUMN IF NOT EXISTS match_note text;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS purchase_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE cascade,
  workspace_id uuid DEFAULT nullif(current_setting('app.workspace_id', true), '')::uuid,
  number text NOT NULL,
  status text DEFAULT 'pending' NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'ordered', 'cancelled')),
  reason text NOT NULL,
  needed_date date,
  production_id uuid REFERENCES productions(id),
  order_id uuid REFERENCES purchase_orders(id),
  requested_by uuid,
  requested_by_name text,
  decided_by_name text,
  decided_at timestamptz,
  decision_reason text,
  created_at timestamptz DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS purchase_requests_number ON purchase_requests (tenant_id, workspace_id, number);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS purchase_request_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE cascade,
  workspace_id uuid DEFAULT nullif(current_setting('app.workspace_id', true), '')::uuid,
  request_id uuid NOT NULL REFERENCES purchase_requests(id) ON DELETE cascade,
  product_id uuid NOT NULL REFERENCES products(id),
  qty numeric(18,3) NOT NULL CHECK (qty > 0)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS supplier_returns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE cascade,
  workspace_id uuid DEFAULT nullif(current_setting('app.workspace_id', true), '')::uuid,
  number text NOT NULL,
  receipt_id uuid NOT NULL REFERENCES purchase_receipts(id),
  invoice_id uuid REFERENCES supplier_invoices(id),
  supplier_id uuid NOT NULL REFERENCES suppliers(id),
  return_date date NOT NULL,
  reason text NOT NULL,
  currency text NOT NULL,
  total numeric(18,2) NOT NULL,
  refund_amount numeric(18,2) DEFAULT '0' NOT NULL,
  created_by uuid,
  created_at timestamptz DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS supplier_returns_number ON supplier_returns (tenant_id, workspace_id, number);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS supplier_return_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE cascade,
  workspace_id uuid DEFAULT nullif(current_setting('app.workspace_id', true), '')::uuid,
  return_id uuid NOT NULL REFERENCES supplier_returns(id),
  receipt_item_id uuid NOT NULL REFERENCES purchase_receipt_items(id),
  product_id uuid NOT NULL REFERENCES products(id),
  lot_id uuid NOT NULL REFERENCES lots(id),
  qty numeric(18,3) NOT NULL CHECK (qty > 0),
  value numeric(18,2) NOT NULL
);
--> statement-breakpoint
ALTER TABLE productions ADD COLUMN IF NOT EXISTS location_id uuid REFERENCES locations(id);
--> statement-breakpoint
ALTER TABLE productions ADD COLUMN IF NOT EXISTS equipment_ids jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS equipment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE cascade,
  workspace_id uuid DEFAULT nullif(current_setting('app.workspace_id', true), '')::uuid,
  name text NOT NULL,
  code text,
  notes text,
  status text DEFAULT 'available' NOT NULL CHECK (status IN ('available', 'out_of_service')),
  cleaning_required boolean DEFAULT false NOT NULL,
  needs_cleaning boolean DEFAULT false NOT NULL,
  maintenance_every_days integer,
  next_maintenance date,
  active boolean DEFAULT true NOT NULL,
  created_at timestamptz DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS equipment_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE cascade,
  workspace_id uuid DEFAULT nullif(current_setting('app.workspace_id', true), '')::uuid,
  equipment_id uuid NOT NULL REFERENCES equipment(id),
  type text NOT NULL CHECK (type IN ('maintenance', 'cleaning', 'breakdown')),
  log_date date NOT NULL,
  description text,
  performed_by text,
  created_at timestamptz DEFAULT now() NOT NULL
);
