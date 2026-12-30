-- Consolidation : migration strictement additive (aucune suppression, aucune donnée existante écrasée).
-- Retour arrière : l'ancienne version de l'application ignore ces colonnes et tables.
CREATE TABLE IF NOT EXISTS exchange_rates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE cascade,
  rate_date date NOT NULL,
  rate numeric(18,4) NOT NULL CHECK (rate > 0),
  note text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS exchange_rates_day ON exchange_rates (tenant_id, rate_date);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS posting_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE cascade,
  workspace_id uuid DEFAULT nullif(current_setting('app.workspace_id', true), '')::uuid,
  rule_key text NOT NULL,
  account_code text NOT NULL,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS posting_rules_key ON posting_rules (tenant_id, workspace_id, rule_key);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS recipe_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE cascade,
  workspace_id uuid DEFAULT nullif(current_setting('app.workspace_id', true), '')::uuid,
  recipe_id uuid NOT NULL REFERENCES recipes(id),
  version integer NOT NULL,
  snapshot jsonb NOT NULL,
  created_by_name text,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS recipe_versions_unique ON recipe_versions (recipe_id, version);
--> statement-breakpoint
ALTER TABLE recipes ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE productions ADD COLUMN IF NOT EXISTS recipe_version integer;
--> statement-breakpoint
ALTER TABLE productions ADD COLUMN IF NOT EXISTS recipe_snapshot jsonb;
--> statement-breakpoint
ALTER TABLE customers ADD COLUMN IF NOT EXISTS whatsapp text;
--> statement-breakpoint
ALTER TABLE customers ADD COLUMN IF NOT EXISTS type_label text;
--> statement-breakpoint
ALTER TABLE customers ADD COLUMN IF NOT EXISTS created_by uuid;
--> statement-breakpoint
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS receipt_ref text;
--> statement-breakpoint
ALTER TABLE tax_payments ADD COLUMN IF NOT EXISTS account_id uuid REFERENCES accounts(id);
--> statement-breakpoint
ALTER TABLE sales ADD COLUMN IF NOT EXISTS commission_type text;
--> statement-breakpoint
ALTER TABLE sales ADD COLUMN IF NOT EXISTS commission_value numeric(18,4);
--> statement-breakpoint
ALTER TABLE sales ADD COLUMN IF NOT EXISTS commission_base_price numeric(18,4);
--> statement-breakpoint
-- Reprise : version 1 de chaque recette existante = sa composition actuelle.
INSERT INTO recipe_versions (tenant_id, workspace_id, recipe_id, version, snapshot, created_by_name)
SELECT r.tenant_id, r.workspace_id, r.id, 1,
  jsonb_build_object('name', r.name, 'outputQty', r.output_qty, 'instructions', r.instructions, 'items', coalesce((
    SELECT jsonb_agg(jsonb_build_object('productId', i.product_id, 'name', p.name, 'unit', p.unit, 'kind', p.kind, 'qty', i.qty) ORDER BY p.name)
    FROM recipe_items i JOIN products p ON p.id = i.product_id WHERE i.recipe_id = r.id), '[]'::jsonb)),
  'Reprise automatique'
FROM recipes r ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- Les ordres non terminés sont figés sur la recette actuelle. Les ordres terminés gardent leurs consommations réelles.
UPDATE productions p SET recipe_version = 1, recipe_snapshot = v.snapshot
FROM recipe_versions v WHERE v.recipe_id = p.recipe_id AND v.version = 1 AND p.recipe_snapshot IS NULL AND p.status IN ('planned', 'in_progress');
--> statement-breakpoint
-- Les ventes des marketeurs déjà enregistrées gardent la règle de commission en vigueur au moment de la mise à niveau.
UPDATE sales s SET commission_type = m.commission_type, commission_value = m.commission_value, commission_base_price = m.base_price
FROM marketers m WHERE m.user_id = s.seller_id AND m.tenant_id = s.tenant_id AND m.workspace_id = s.workspace_id AND s.commission_type IS NULL;
--> statement-breakpoint
ALTER TABLE locations ADD COLUMN IF NOT EXISTS is_main boolean NOT NULL DEFAULT false;
--> statement-breakpoint
UPDATE locations l SET is_main = true WHERE l.type = 'warehouse' AND l.id = (
  SELECT x.id FROM locations x WHERE x.tenant_id = l.tenant_id AND x.workspace_id IS NOT DISTINCT FROM l.workspace_id AND x.type = 'warehouse' ORDER BY x.ctid LIMIT 1);
--> statement-breakpoint
INSERT INTO gl_accounts (tenant_id, workspace_id, code, label, account_class, type)
SELECT DISTINCT g.tenant_id, g.workspace_id, n.code, n.label, n.cls, n.type
FROM gl_accounts g CROSS JOIN (VALUES
  ('64', 'Impôts et taxes', 6, 'expense'),
  ('656', 'Pertes de change sur créances et dettes commerciales', 6, 'expense'),
  ('756', 'Gains de change sur créances et dettes commerciales', 7, 'income')) AS n(code, label, cls, type)
ON CONFLICT DO NOTHING;
