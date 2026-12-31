/**
 * Durcissement PostgreSQL (idempotent) :
 *  - RLS : chaque table portant tenant_id est limitée au tenant et, si présente, au workspace admin courant
 *  - immutabilité : stock_movements, fin_transactions, journal_entries, journal_lines, audit_logs
 *  - équilibre débit/crédit des écritures (contrainte différée vérifiée au COMMIT)
 *  - contraintes CHECK de cohérence
 * Appelé au premier accès base de données du processus et par les scripts.
 */
import { Pool } from "pg";

export const HARDENING_SQL = `
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nmarket_app') THEN CREATE ROLE nmarket_app NOLOGIN; END IF;
END $$;
GRANT USAGE ON SCHEMA public TO nmarket_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO nmarket_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO nmarket_app;

DO $$ DECLARE r record; BEGIN
  FOR r IN
    SELECT c.table_name FROM information_schema.columns c
    JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
    WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND c.table_name NOT IN ('users', 'sessions', 'tenants')
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', r.table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', r.table_name);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', r.table_name);
    IF EXISTS (
      SELECT 1 FROM information_schema.columns c
      WHERE c.table_schema = 'public' AND c.table_name = r.table_name AND c.column_name = 'workspace_id'
    ) THEN
      EXECUTE format(
        'CREATE POLICY tenant_isolation ON %I USING (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid AND workspace_id = nullif(current_setting(''app.workspace_id'', true), '''')::uuid) WITH CHECK (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid AND workspace_id = nullif(current_setting(''app.workspace_id'', true), '''')::uuid)',
        r.table_name
      );
    ELSE
      EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid) WITH CHECK (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)', r.table_name);
    END IF;
  END LOOP;
END $$;

-- A public invitation URL is a bearer capability: permit a single row lookup by
-- its unguessable hash, without granting cross-workspace enumeration.
DROP POLICY IF EXISTS invitation_token_read ON admin_invitations;
CREATE POLICY invitation_token_read ON admin_invitations FOR SELECT
  USING (token_hash = current_setting('app.invitation_token_hash', true));

CREATE OR REPLACE FUNCTION nm_forbid_mutation() RETURNS trigger AS $f$
BEGIN
  IF current_setting('app.allow_purge', true) = 'on' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION 'Opération interdite : % sur % (enregistrement immuable, utiliser une écriture corrective)', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'integrity_constraint_violation';
END; $f$ LANGUAGE plpgsql;

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['stock_movements','fin_transactions','journal_entries','journal_lines','audit_logs','tax_rule_versions','tax_payments','recipe_versions','asset_depreciations','packaging_movements','supplier_returns','supplier_return_items','equipment_logs'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS nm_immutable ON %I', t);
    EXECUTE format('CREATE TRIGGER nm_immutable BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION nm_forbid_mutation()', t);
  END LOOP;
END $$;

-- Versements marketeurs : même immutabilité (déclencheur de la migration 0005), même exception de purge administrative.
CREATE OR REPLACE FUNCTION prevent_marketer_settlement_mutation() RETURNS trigger AS $f$
BEGIN
  IF current_setting('app.allow_purge', true) = 'on' AND TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'Les règlements marketeurs sont immuables' USING ERRCODE = 'integrity_constraint_violation';
END; $f$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION nm_check_entry_balance() RETURNS trigger AS $f$
DECLARE d numeric; c numeric;
BEGIN
  SELECT COALESCE(SUM(debit),0), COALESCE(SUM(credit),0) INTO d, c FROM journal_lines WHERE entry_id = NEW.entry_id;
  IF d <> c OR d = 0 THEN
    RAISE EXCEPTION 'Écriture comptable déséquilibrée (débit % <> crédit %)', d, c USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NULL;
END; $f$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS nm_balance ON journal_lines;
CREATE CONSTRAINT TRIGGER nm_balance AFTER INSERT ON journal_lines DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION nm_check_entry_balance();

ALTER TABLE journal_lines DROP CONSTRAINT IF EXISTS jl_valid;
ALTER TABLE journal_lines ADD CONSTRAINT jl_valid CHECK (debit >= 0 AND credit >= 0 AND (debit = 0 OR credit = 0));
ALTER TABLE payments DROP CONSTRAINT IF EXISTS pay_positive;
ALTER TABLE payments ADD CONSTRAINT pay_positive CHECK (amount > 0);
ALTER TABLE stock_movements DROP CONSTRAINT IF EXISTS mov_nonzero;
ALTER TABLE stock_movements ADD CONSTRAINT mov_nonzero CHECK (qty <> 0);
ALTER TABLE sale_items DROP CONSTRAINT IF EXISTS si_qty;
ALTER TABLE sale_items ADD CONSTRAINT si_qty CHECK (qty > 0 AND returned_qty >= 0 AND returned_qty <= qty);
`;

const DEADLOCK = "40P01";
/** L'entretien automatique de PostgreSQL peut verrouiller les mêmes tables : la transaction, annulée en entier, est alors recommencée. */
export async function applyHardening(pool: Pool): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try { return await applyOnce(pool); } catch (e) {
      if ((e as { code?: string }).code !== DEADLOCK || attempt >= 5) throw e;
      await new Promise((r) => setTimeout(r, attempt * 200));
    }
  }
}

async function applyOnce(pool: Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(884201)");
    await client.query(HARDENING_SQL);
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}
