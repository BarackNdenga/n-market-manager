-- Séparation additive par espace d'administrateur.
-- Les lignes historiques non attribuables restent en place avec workspace_id NULL :
-- les politiques RLS les rendent invisibles aux opérations normales jusqu'à attribution vérifiée.

CREATE TABLE IF NOT EXISTS admin_workspaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  owner_admin_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT admin_workspace_tenant_id_unique UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS admin_workspace_owner_unique ON admin_workspaces(owner_admin_id);

ALTER TABLE users ADD COLUMN IF NOT EXISTS workspace_id uuid;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS workspace_id uuid;
ALTER TABLE admin_invitations ADD COLUMN IF NOT EXISTS invited_role text NOT NULL DEFAULT 'company_admin';

-- Un espace indépendant pour chaque administrateur existant.
INSERT INTO admin_workspaces (tenant_id, owner_admin_id)
SELECT u.tenant_id, u.id
FROM users u
WHERE u.tenant_id IS NOT NULL AND u.role = 'company_admin'
ON CONFLICT (owner_admin_id) DO NOTHING;
UPDATE users u
SET workspace_id = w.id
FROM admin_workspaces w
WHERE w.owner_admin_id = u.id AND u.tenant_id = w.tenant_id;
-- With exactly one administrator workspace, pre-existing non-admin accounts
-- have a unique, non-ambiguous destination. Multi-admin tenants remain quarantined.
UPDATE users u
SET workspace_id = (SELECT min(w.id::text)::uuid FROM admin_workspaces w WHERE w.tenant_id = u.tenant_id)
WHERE u.tenant_id IS NOT NULL AND u.role NOT IN ('company_admin', 'super_admin') AND u.workspace_id IS NULL
  AND (SELECT count(*) FROM admin_workspaces w WHERE w.tenant_id = u.tenant_id) = 1;

-- Toutes les tables métier tenant-scoped reçoivent un propriétaire de périmètre.
-- Le DEFAULT est alimenté exclusivement depuis le contexte transactionnel serveur.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.table_name
    FROM information_schema.columns c
    JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
    WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id'
      AND c.table_name NOT IN ('users', 'sessions', 'tenants', 'admin_workspaces', 'sequences')
  LOOP
    EXECUTE format('ALTER TABLE %I ADD COLUMN IF NOT EXISTS workspace_id uuid', r.table_name);
    EXECUTE format('ALTER TABLE %I ALTER COLUMN workspace_id SET DEFAULT nullif(current_setting(''app.workspace_id'', true), '''')::uuid', r.table_name);
  END LOOP;
END $$;

-- Idempotency history has no safe historical owner. Keep it quarantined (NULL workspace),
-- and scope all new keys to their workspace.
ALTER TABLE idempotency_keys DROP CONSTRAINT IF EXISTS idempotency_keys_tenant_id_scope_key_pk;
ALTER TABLE idempotency_keys DROP CONSTRAINT IF EXISTS idempotency_keys_pkey;
CREATE UNIQUE INDEX IF NOT EXISTS idem_workspace_uniq ON idempotency_keys (tenant_id, workspace_id, scope, key);

-- Re-scope tenant-wide uniqueness for independent administrator workspaces. NULL workspace
-- rows remain preserved; PostgreSQL permits them alongside assigned scoped records.
DROP INDEX IF EXISTS products_sku;
CREATE UNIQUE INDEX products_sku ON products (tenant_id, workspace_id, sku);
DROP INDEX IF EXISTS customers_code;
CREATE UNIQUE INDEX customers_code ON customers (tenant_id, workspace_id, code);
DROP INDEX IF EXISTS suppliers_code;
CREATE UNIQUE INDEX suppliers_code ON suppliers (tenant_id, workspace_id, code);
DROP INDEX IF EXISTS lots_number;
CREATE UNIQUE INDEX lots_number ON lots (tenant_id, workspace_id, lot_number);
DROP INDEX IF EXISTS po_number;
CREATE UNIQUE INDEX po_number ON purchase_orders (tenant_id, workspace_id, number);
DROP INDEX IF EXISTS pr_number;
CREATE UNIQUE INDEX pr_number ON purchase_receipts (tenant_id, workspace_id, number);
DROP INDEX IF EXISTS si_number;
CREATE UNIQUE INDEX si_number ON supplier_invoices (tenant_id, workspace_id, number);
DROP INDEX IF EXISTS fintx_ref;
CREATE UNIQUE INDEX fintx_ref ON fin_transactions (tenant_id, workspace_id, reference);
DROP INDEX IF EXISTS exp_ref;
CREATE UNIQUE INDEX exp_ref ON expenses (tenant_id, workspace_id, reference);
DROP INDEX IF EXISTS pay_ref;
CREATE UNIQUE INDEX pay_ref ON payments (tenant_id, workspace_id, reference);
DROP INDEX IF EXISTS sales_number;
CREATE UNIQUE INDEX sales_number ON sales (tenant_id, workspace_id, number);
DROP INDEX IF EXISTS sales_invoice;
CREATE UNIQUE INDEX sales_invoice ON sales (tenant_id, workspace_id, invoice_number);
DROP INDEX IF EXISTS prod_number;
CREATE UNIQUE INDEX prod_number ON productions (tenant_id, workspace_id, number);
DROP INDEX IF EXISTS gl_code;
CREATE UNIQUE INDEX gl_code ON gl_accounts (tenant_id, workspace_id, code);
DROP INDEX IF EXISTS journal_code;
CREATE UNIQUE INDEX journal_code ON journals (tenant_id, workspace_id, code);
DROP INDEX IF EXISTS je_number;
CREATE UNIQUE INDEX je_number ON journal_entries (tenant_id, workspace_id, number);
DROP INDEX IF EXISTS benef_code;
CREATE UNIQUE INDEX benef_code ON beneficiaries (tenant_id, workspace_id, code);
DROP INDEX IF EXISTS notif_dedupe;
CREATE UNIQUE INDEX notif_dedupe ON notifications (tenant_id, workspace_id, dedupe_key);

-- Existing invitations inherit the inviter's verified workspace.
UPDATE admin_invitations i
SET workspace_id = u.workspace_id
FROM users u
WHERE i.invited_by = u.id AND i.tenant_id = u.tenant_id AND i.workspace_id IS NULL AND u.workspace_id IS NOT NULL;

-- Replicate existing custom role templates into each admin workspace before scoping them.
-- Keep definitions for tenants with no proven admin workspace in explicit quarantine.
CREATE TABLE IF NOT EXISTS role_permissions_quarantine (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  role text NOT NULL,
  permissions jsonb NOT NULL,
  quarantined_at timestamptz NOT NULL DEFAULT now(),
  reason text NOT NULL DEFAULT 'Aucun espace administrateur prouvé lors de la migration',
  PRIMARY KEY (tenant_id, role)
);
ALTER TABLE role_permissions DROP CONSTRAINT IF EXISTS role_permissions_tenant_id_role_pk;
ALTER TABLE role_permissions DROP CONSTRAINT IF EXISTS role_permissions_pkey;
INSERT INTO role_permissions_quarantine (tenant_id, role, permissions)
SELECT rp.tenant_id, rp.role, rp.permissions FROM role_permissions rp
WHERE rp.workspace_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM admin_workspaces w WHERE w.tenant_id = rp.tenant_id)
ON CONFLICT (tenant_id, role) DO NOTHING;
INSERT INTO role_permissions (tenant_id, workspace_id, role, permissions)
SELECT rp.tenant_id, w.id, rp.role, rp.permissions
FROM role_permissions rp
JOIN admin_workspaces w ON w.tenant_id = rp.tenant_id
WHERE rp.workspace_id IS NULL
ON CONFLICT DO NOTHING;
DELETE FROM role_permissions rp WHERE rp.workspace_id IS NULL
  AND EXISTS (SELECT 1 FROM admin_workspaces w WHERE w.tenant_id = rp.tenant_id);
DELETE FROM role_permissions WHERE workspace_id IS NULL;
ALTER TABLE role_permissions ALTER COLUMN workspace_id SET NOT NULL;
ALTER TABLE role_permissions ADD CONSTRAINT role_permissions_tenant_id_workspace_id_role_pk PRIMARY KEY (tenant_id, workspace_id, role);

-- Reattribute immutable history only as metadata; temporarily disable only the existing
-- immutability trigger, in this migration transaction, and immediately restore it.
CREATE TEMP TABLE nm_migration_disabled_triggers (table_name text PRIMARY KEY) ON COMMIT DROP;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['stock_movements','fin_transactions','journal_entries','journal_lines','audit_logs','tax_rule_versions','tax_payments'] LOOP
    IF EXISTS (
      SELECT 1 FROM pg_trigger tr JOIN pg_class c ON c.oid = tr.tgrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = t AND tr.tgname = 'nm_immutable' AND NOT tr.tgisinternal AND tr.tgenabled <> 'D'
    ) THEN
      INSERT INTO nm_migration_disabled_triggers VALUES (t) ON CONFLICT DO NOTHING;
      EXECUTE format('ALTER TABLE %I DISABLE TRIGGER nm_immutable', t);
    END IF;
  END LOOP;
END $$;

-- A direct immutable actor or creator is authoritative only when that user has a workspace.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.table_name
    FROM information_schema.columns c
    JOIN information_schema.columns w ON w.table_schema = c.table_schema AND w.table_name = c.table_name AND w.column_name = 'workspace_id'
    WHERE c.table_schema = 'public' AND c.column_name = 'created_by'
  LOOP
    EXECUTE format(
      'UPDATE %I x SET workspace_id = u.workspace_id FROM users u WHERE x.created_by = u.id AND x.tenant_id = u.tenant_id AND x.workspace_id IS NULL AND u.workspace_id IS NOT NULL',
      r.table_name
    );
  END LOOP;
END $$;

UPDATE audit_logs a SET workspace_id = u.workspace_id
FROM users u
WHERE a.user_id = u.id AND a.tenant_id = u.tenant_id AND a.workspace_id IS NULL AND u.workspace_id IS NOT NULL;
UPDATE cash_closures c SET workspace_id = u.workspace_id
FROM users u
WHERE c.closed_by = u.id AND c.tenant_id = u.tenant_id AND c.workspace_id IS NULL AND u.workspace_id IS NOT NULL;
UPDATE tax_profiles p SET workspace_id = u.workspace_id
FROM users u
WHERE p.primary_admin_id = u.id AND p.tenant_id = u.tenant_id AND p.workspace_id IS NULL AND u.workspace_id IS NOT NULL;

-- Child rows inherit only a verified parent's workspace. Multiple-link conflicts are
-- quarantined below instead of guessing which administrator owns the record.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('sale_items','sale_id','sales'),
    ('sale_item_lots','sale_id','sales'),
    ('sale_returns','sale_id','sales'),
    ('sale_return_items','return_id','sale_returns'),
    ('delivery_items','delivery_id','deliveries'),
    ('purchase_order_items','order_id','purchase_orders'),
    ('purchase_receipts','order_id','purchase_orders'),
    ('purchase_receipt_items','receipt_id','purchase_receipts'),
    ('supplier_invoices','order_id','purchase_orders'),
    ('supplier_invoices','receipt_id','purchase_receipts'),
    ('supplier_price_history','receipt_id','purchase_receipts'),
    ('lots','receipt_id','purchase_receipts'),
    ('lots','production_id','productions'),
    ('inventory_items','inventory_id','inventories'),
    ('production_consumptions','production_id','productions'),
    ('quality_checks','production_id','productions'),
    ('recipe_items','recipe_id','recipes'),
    ('journal_lines','entry_id','journal_entries'),
    ('payments','sale_id','sales'),
    ('payments','supplier_invoice_id','supplier_invoices'),
    ('payments','beneficiary_id','beneficiaries'),
    ('expenses','production_id','productions')
  ) AS links(child_table, child_key, parent_table)
  LOOP
    EXECUTE format(
      'UPDATE %I c SET workspace_id = p.workspace_id FROM %I p WHERE c.%I = p.id AND c.tenant_id = p.tenant_id AND c.workspace_id IS NULL AND p.workspace_id IS NOT NULL',
      r.child_table, r.parent_table, r.child_key
    );
  END LOOP;
END $$;

-- If a linked parent is unassigned, or two sides disagree, quarantine the child too.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('sale_items','sale_id','sales'),('sale_item_lots','sale_id','sales'),
    ('sale_returns','sale_id','sales'),('sale_return_items','return_id','sale_returns'),
    ('delivery_items','delivery_id','deliveries'),('purchase_order_items','order_id','purchase_orders'),
    ('purchase_receipts','order_id','purchase_orders'),('purchase_receipt_items','receipt_id','purchase_receipts'),
    ('supplier_invoices','order_id','purchase_orders'),('supplier_invoices','receipt_id','purchase_receipts'),
    ('supplier_price_history','receipt_id','purchase_receipts'),('lots','receipt_id','purchase_receipts'),
    ('lots','production_id','productions'),('inventory_items','inventory_id','inventories'),
    ('production_consumptions','production_id','productions'),('quality_checks','production_id','productions'),
    ('recipe_items','recipe_id','recipes'),('journal_lines','entry_id','journal_entries'),
    ('payments','sale_id','sales'),('payments','supplier_invoice_id','supplier_invoices'),
    ('payments','beneficiary_id','beneficiaries'),('expenses','production_id','productions')
  ) AS links(child_table, child_key, parent_table)
  LOOP
    EXECUTE format(
      'UPDATE %I c SET workspace_id = NULL FROM %I p WHERE c.%I = p.id AND c.tenant_id = p.tenant_id AND (p.workspace_id IS NULL OR (c.workspace_id IS NOT NULL AND c.workspace_id <> p.workspace_id))',
      r.child_table, r.parent_table, r.child_key
    );
  END LOOP;
END $$;

-- Quarantine any remaining FK-linked record whose referenced workspace is unknown
-- or differs. This covers master references as well as the explicit transactional links above.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT child.relname AS child_table, ca.attname AS child_column,
           parent.relname AS parent_table, pa.attname AS parent_column
    FROM pg_constraint fk
    JOIN pg_class child ON child.oid = fk.conrelid
    JOIN pg_namespace cn ON cn.oid = child.relnamespace
    JOIN pg_class parent ON parent.oid = fk.confrelid
    JOIN pg_namespace pn ON pn.oid = parent.relnamespace
    JOIN pg_attribute ca ON ca.attrelid = fk.conrelid AND ca.attnum = fk.conkey[1]
    JOIN pg_attribute pa ON pa.attrelid = fk.confrelid AND pa.attnum = fk.confkey[1]
    WHERE fk.contype = 'f' AND array_length(fk.conkey, 1) = 1
      AND array_length(fk.confkey, 1) = 1 AND pa.attname = 'id'
      AND cn.nspname = 'public' AND pn.nspname = 'public'
      AND EXISTS (SELECT 1 FROM information_schema.columns x WHERE x.table_schema='public' AND x.table_name=child.relname AND x.column_name='tenant_id')
      AND EXISTS (SELECT 1 FROM information_schema.columns x WHERE x.table_schema='public' AND x.table_name=child.relname AND x.column_name='workspace_id')
      AND EXISTS (SELECT 1 FROM information_schema.columns x WHERE x.table_schema='public' AND x.table_name=parent.relname AND x.column_name='tenant_id')
      AND EXISTS (SELECT 1 FROM information_schema.columns x WHERE x.table_schema='public' AND x.table_name=parent.relname AND x.column_name='workspace_id')
  LOOP
    EXECUTE format(
      'UPDATE %I c SET workspace_id = NULL FROM %I p WHERE c.%I = p.%I AND c.tenant_id = p.tenant_id AND (p.workspace_id IS NULL OR (c.workspace_id IS NOT NULL AND c.workspace_id <> p.workspace_id))',
      r.child_table, r.parent_table, r.child_column, r.parent_column
    );
  END LOOP;
END $$;

DO $$
DECLARE t text;
BEGIN
  FOR t IN SELECT table_name FROM nm_migration_disabled_triggers LOOP
    EXECUTE format('ALTER TABLE %I ENABLE TRIGGER nm_immutable', t);
  END LOOP;
END $$;

-- Enforce that an assigned row can only refer to a workspace in the same tenant.
DO $$
DECLARE r record; c_name text;
BEGIN
  FOR r IN
    SELECT c.table_name
    FROM information_schema.columns c
    JOIN information_schema.columns w ON w.table_schema = c.table_schema AND w.table_name = c.table_name AND w.column_name = 'workspace_id'
    JOIN information_schema.columns ti ON ti.table_schema = c.table_schema AND ti.table_name = c.table_name AND ti.column_name = 'tenant_id'
    WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id'
      AND c.table_name NOT IN ('admin_workspaces')
  LOOP
    c_name := 'ws_' || substr(md5(r.table_name), 1, 20) || '_fk';
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = c_name) THEN
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY (tenant_id, workspace_id) REFERENCES admin_workspaces(tenant_id, id) ON DELETE RESTRICT NOT VALID', r.table_name, c_name);
    END IF;
    EXECUTE format('ALTER TABLE %I VALIDATE CONSTRAINT %I', r.table_name, c_name);
    EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON %I (tenant_id, workspace_id)', 'wsi_' || substr(md5(r.table_name), 1, 18), r.table_name);
  END LOOP;
END $$;

-- Existing sessions inherit only the workspace of their authenticated user. Sessions of
-- quarantined/unassigned historical accounts remain unassigned and auth rejects them.
UPDATE sessions s SET workspace_id = u.workspace_id
FROM users u WHERE s.user_id = u.id AND s.tenant_id = u.tenant_id;
