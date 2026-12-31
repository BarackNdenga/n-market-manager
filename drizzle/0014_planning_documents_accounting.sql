-- Budget, taxes sur facture, certificats, cessions, exercices, brouillons d'écriture, alertes, consignes, objectifs marketeurs : migration additive.
CREATE TABLE IF NOT EXISTS budget_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE cascade,
  workspace_id uuid DEFAULT nullif(current_setting('app.workspace_id', true), '')::uuid,
  month text NOT NULL CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  line text NOT NULL,
  amount_usd numeric(18,2) NOT NULL CHECK (amount_usd >= 0),
  note text,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS budget_lines_unique ON budget_lines (tenant_id, workspace_id, month, line);
--> statement-breakpoint
ALTER TABLE products ADD COLUMN IF NOT EXISTS tax_exempt boolean DEFAULT false NOT NULL, ADD COLUMN IF NOT EXISTS deposit_amount numeric(18,2) DEFAULT '0' NOT NULL;
--> statement-breakpoint
ALTER TABLE sales ADD COLUMN IF NOT EXISTS tax_total numeric(18,2) DEFAULT '0' NOT NULL, ADD COLUMN IF NOT EXISTS returned_tax numeric(18,2) DEFAULT '0' NOT NULL, ADD COLUMN IF NOT EXISTS tax_lines jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE sales ADD COLUMN IF NOT EXISTS net_revenue numeric(18,2) GENERATED ALWAYS AS (total - returned_total - tax_total + returned_tax) STORED;
--> statement-breakpoint
ALTER TABLE sale_items ADD COLUMN IF NOT EXISTS tax_amount numeric(18,2) DEFAULT '0' NOT NULL, ADD COLUMN IF NOT EXISTS tax_added numeric(18,2) DEFAULT '0' NOT NULL, ADD COLUMN IF NOT EXISTS commission_type text, ADD COLUMN IF NOT EXISTS commission_value numeric(18,4);
--> statement-breakpoint
ALTER TABLE beneficiaries ADD COLUMN IF NOT EXISTS diagnostic text;
--> statement-breakpoint
ALTER TABLE beneficiary_notes ADD COLUMN IF NOT EXISTS due_date date, ADD COLUMN IF NOT EXISTS done_at timestamptz;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS certificates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE cascade,
  workspace_id uuid DEFAULT nullif(current_setting('app.workspace_id', true), '')::uuid,
  number text NOT NULL,
  beneficiary_id uuid NOT NULL REFERENCES beneficiaries(id),
  program_id uuid REFERENCES programs(id),
  holder_name text NOT NULL,
  title text NOT NULL,
  mention text,
  sessions_attended integer NOT NULL,
  sessions_total integer NOT NULL,
  average_score numeric(6,2),
  duration_hours integer NOT NULL DEFAULT 0,
  issued_at date NOT NULL,
  signed_by text NOT NULL,
  revoked_at timestamptz,
  revoke_reason text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS certificates_number ON certificates (tenant_id, workspace_id, number);
--> statement-breakpoint
ALTER TABLE fixed_assets ADD COLUMN IF NOT EXISTS disposed_on date, ADD COLUMN IF NOT EXISTS disposal_kind text, ADD COLUMN IF NOT EXISTS disposal_usd numeric(18,2), ADD COLUMN IF NOT EXISTS disposal_reason text, ADD COLUMN IF NOT EXISTS category text, ADD COLUMN IF NOT EXISTS supplier_id uuid REFERENCES suppliers(id);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS fiscal_years (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE cascade,
  workspace_id uuid DEFAULT nullif(current_setting('app.workspace_id', true), '')::uuid,
  year integer NOT NULL,
  result_usd numeric(18,2) NOT NULL,
  closure_id uuid REFERENCES accounting_closures(id),
  closed_by_name text,
  carried_at date,
  carried_by_name text,
  reopened_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS fiscal_years_open ON fiscal_years (tenant_id, workspace_id, year) WHERE reopened_at IS NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS entry_drafts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE cascade,
  workspace_id uuid DEFAULT nullif(current_setting('app.workspace_id', true), '')::uuid,
  journal_code text NOT NULL,
  entry_date date NOT NULL,
  label text NOT NULL,
  receipt_ref text,
  lines jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  created_by uuid,
  created_by_name text,
  decided_by_name text,
  decided_at timestamptz,
  decision_reason text,
  entry_id uuid REFERENCES journal_entries(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS notification_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE cascade,
  workspace_id uuid DEFAULT nullif(current_setting('app.workspace_id', true), '')::uuid,
  type text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  user_ids jsonb NOT NULL DEFAULT '[]'::jsonb
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS notification_rules_type ON notification_rules (tenant_id, workspace_id, type);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS notification_reads (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE cascade,
  workspace_id uuid DEFAULT nullif(current_setting('app.workspace_id', true), '')::uuid,
  notification_id uuid NOT NULL REFERENCES notifications(id) ON DELETE cascade,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE cascade,
  read_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (notification_id, user_id)
);
--> statement-breakpoint
INSERT INTO notification_reads (tenant_id, workspace_id, notification_id, user_id)
SELECT n.tenant_id, n.workspace_id, n.id, u.id FROM notifications n JOIN users u ON u.tenant_id = n.tenant_id AND u.workspace_id = n.workspace_id WHERE n.read
ON CONFLICT DO NOTHING;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS packaging_deposits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE cascade,
  workspace_id uuid DEFAULT nullif(current_setting('app.workspace_id', true), '')::uuid,
  reference text NOT NULL,
  customer_id uuid NOT NULL REFERENCES customers(id),
  product_id uuid NOT NULL REFERENCES products(id),
  direction text NOT NULL CHECK (direction IN ('received', 'refunded')),
  qty numeric(18,3) NOT NULL CHECK (qty > 0),
  amount_usd numeric(18,2) NOT NULL CHECK (amount_usd > 0),
  account_id uuid NOT NULL REFERENCES accounts(id),
  deposit_date date NOT NULL,
  cancelled_at timestamptz,
  cancel_reason text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS packaging_deposits_reference ON packaging_deposits (tenant_id, workspace_id, reference);
--> statement-breakpoint
ALTER TABLE marketers ADD COLUMN IF NOT EXISTS monthly_target numeric(18,2) DEFAULT '0' NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS marketer_product_rates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE cascade,
  workspace_id uuid DEFAULT nullif(current_setting('app.workspace_id', true), '')::uuid,
  marketer_id uuid NOT NULL REFERENCES marketers(id) ON DELETE cascade,
  product_id uuid NOT NULL REFERENCES products(id) ON DELETE cascade,
  commission_type text NOT NULL CHECK (commission_type IN ('percentage', 'fixed_unit')),
  commission_value numeric(18,4) NOT NULL CHECK (commission_value >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS marketer_product_rates_unique ON marketer_product_rates (marketer_id, product_id);
--> statement-breakpoint
INSERT INTO gl_accounts (tenant_id, workspace_id, code, label, account_class, type)
SELECT DISTINCT g.tenant_id, g.workspace_id, n.code, n.label, n.cls, n.type
FROM gl_accounts g CROSS JOIN (VALUES
  ('131', 'Résultat net : bénéfice', 1, 'equity'),
  ('139', 'Résultat net : perte', 1, 'equity'),
  ('4194', 'Clients, dettes pour emballages consignés', 4, 'liability'),
  ('443', 'État, taxes facturées aux clients', 4, 'liability'),
  ('81', 'Valeurs comptables des cessions d''immobilisations', 8, 'expense'),
  ('82', 'Produits des cessions d''immobilisations', 8, 'income')) AS n(code, label, cls, type)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- Droits détaillés : un rôle personnalisé garde ce qu'il pouvait déjà faire.
UPDATE role_permissions SET permissions = permissions || '["purchases.cancel"]'::jsonb WHERE permissions ? 'purchases.manage' AND NOT permissions ? 'purchases.cancel';
--> statement-breakpoint
UPDATE role_permissions SET permissions = permissions || '["finance.cancel"]'::jsonb WHERE permissions ? 'finance.manage' AND NOT permissions ? 'finance.cancel';
--> statement-breakpoint
UPDATE role_permissions SET permissions = permissions || '["production.cancel"]'::jsonb WHERE permissions ? 'production.manage' AND NOT permissions ? 'production.cancel';
--> statement-breakpoint
UPDATE role_permissions SET permissions = permissions || '["accounting.validate"]'::jsonb WHERE permissions ? 'accounting.manage' AND NOT permissions ? 'accounting.validate';
--> statement-breakpoint
UPDATE role_permissions SET permissions = permissions || '["training.certify"]'::jsonb WHERE permissions ? 'training.manage' AND NOT permissions ? 'training.certify';
