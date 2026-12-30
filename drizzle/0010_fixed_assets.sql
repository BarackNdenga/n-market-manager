-- Immobilisations : migration additive. L'ancienne version de l'application ignore ces tables.
CREATE TABLE IF NOT EXISTS fixed_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE cascade,
  workspace_id uuid DEFAULT nullif(current_setting('app.workspace_id', true), '')::uuid,
  reference text NOT NULL,
  name text NOT NULL,
  acquisition_date date NOT NULL,
  service_date date NOT NULL,
  cost_usd numeric(18,2) NOT NULL CHECK (cost_usd > 0),
  residual_usd numeric(18,2) NOT NULL DEFAULT 0,
  prior_usd numeric(18,2) NOT NULL DEFAULT 0,
  months integer NOT NULL CHECK (months > 0),
  account_id uuid REFERENCES accounts(id),
  receipt_ref text,
  status text NOT NULL DEFAULT 'active',
  cancel_reason text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (residual_usd >= 0 AND prior_usd >= 0 AND residual_usd + prior_usd <= cost_usd)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS fixed_assets_tenant ON fixed_assets (tenant_id, workspace_id);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS asset_depreciations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE cascade,
  workspace_id uuid DEFAULT nullif(current_setting('app.workspace_id', true), '')::uuid,
  asset_id uuid NOT NULL REFERENCES fixed_assets(id),
  period text NOT NULL,
  amount_usd numeric(18,2) NOT NULL CHECK (amount_usd > 0),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS asset_depreciations_period ON asset_depreciations (asset_id, period);
--> statement-breakpoint
INSERT INTO gl_accounts (tenant_id, workspace_id, code, label, account_class, type)
SELECT DISTINCT g.tenant_id, g.workspace_id, n.code, n.label, n.cls, n.type
FROM gl_accounts g CROSS JOIN (VALUES
  ('244', 'Matériel et mobilier', 2, 'asset'),
  ('2844', 'Amortissements du matériel', 2, 'asset'),
  ('681', 'Dotations aux amortissements d''exploitation', 6, 'expense')) AS n(code, label, cls, type)
ON CONFLICT DO NOTHING;
