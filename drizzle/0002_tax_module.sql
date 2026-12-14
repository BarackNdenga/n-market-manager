CREATE TABLE IF NOT EXISTS tax_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL UNIQUE REFERENCES tenants(id) ON DELETE CASCADE,
  legal_name text NOT NULL,
  legal_form text NOT NULL DEFAULT 'SARLU',
  regime_status text NOT NULL DEFAULT 'pending_verification',
  regime_name text,
  accounting_currency text NOT NULL DEFAULT 'CDF',
  commercial_currencies jsonb NOT NULL DEFAULT '["USD","CDF"]'::jsonb,
  activities jsonb NOT NULL DEFAULT '[]'::jsonb,
  nif_status text NOT NULL DEFAULT 'in_progress',
  nif text,
  rccm text,
  idnat text,
  tax_registration_date date,
  tax_center text,
  vat_status text NOT NULL DEFAULT 'pending_verification',
  vat_threshold numeric(18,2),
  primary_admin_id uuid NOT NULL REFERENCES users(id),
  updated_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS tax_rule_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  tax_type text NOT NULL CHECK (tax_type IN ('IS','IRPP','VAT','IPR','OTHER')),
  version integer NOT NULL CHECK (version > 0),
  legal_reference text NOT NULL,
  rate numeric(9,4) CHECK (rate IS NULL OR rate >= 0),
  threshold numeric(18,2) CHECK (threshold IS NULL OR threshold >= 0),
  publication_date date,
  effective_from date NOT NULL,
  effective_to date,
  justification text NOT NULL,
  evidence_reference text,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tax_rule_date_order CHECK (effective_to IS NULL OR effective_to >= effective_from),
  CONSTRAINT tax_rule_version_unique UNIQUE (tenant_id, tax_type, version)
);
CREATE INDEX IF NOT EXISTS tax_rule_effective_idx ON tax_rule_versions(tenant_id, tax_type, effective_from);

CREATE TABLE IF NOT EXISTS tax_obligations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  tax_type text NOT NULL CHECK (tax_type IN ('IS','IRPP','VAT','IPR','OTHER')),
  period_from date NOT NULL,
  period_to date NOT NULL,
  due_date date,
  currency text NOT NULL DEFAULT 'CDF' CHECK (currency IN ('CDF','USD')),
  indicative_amount numeric(18,2) NOT NULL DEFAULT 0 CHECK (indicative_amount >= 0),
  declared_amount numeric(18,2) CHECK (declared_amount IS NULL OR declared_amount >= 0),
  declaration_reference text,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','declared','paid')),
  rule_version_id uuid REFERENCES tax_rule_versions(id),
  notes text,
  created_by uuid NOT NULL REFERENCES users(id),
  declared_by uuid REFERENCES users(id),
  declared_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tax_obligation_period_order CHECK (period_to >= period_from)
);
CREATE INDEX IF NOT EXISTS tax_obligation_period_idx ON tax_obligations(tenant_id, period_from, period_to);
CREATE INDEX IF NOT EXISTS tax_obligation_due_idx ON tax_obligations(tenant_id, due_date);

CREATE TABLE IF NOT EXISTS tax_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  obligation_id uuid NOT NULL REFERENCES tax_obligations(id),
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  currency text NOT NULL DEFAULT 'CDF' CHECK (currency IN ('CDF','USD')),
  payment_date date NOT NULL,
  reference text,
  evidence_reference text,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS tax_payment_obligation_idx ON tax_payments(tenant_id, obligation_id, payment_date);

-- Initialisation sans taux légal, NIF fictif, régime choisi ni assujettissement présumé.
INSERT INTO tax_profiles (tenant_id, legal_name, legal_form, regime_status, accounting_currency, commercial_currencies,
  activities, nif_status, nif, rccm, idnat, vat_status, primary_admin_id)
SELECT t.id, COALESCE(NULLIF(t.legal_name, ''), t.name), 'SARLU', 'pending_verification', 'CDF', '["USD","CDF"]'::jsonb,
  '["Production agroalimentaire","Transformation","Commercialisation","Formation","Accompagnement"]'::jsonb,
  'in_progress', NULL, NULL, NULL, 'pending_verification', u.id
FROM tenants t
JOIN LATERAL (
  SELECT id FROM users WHERE tenant_id = t.id AND role = 'company_admin' AND active = true ORDER BY created_at, id LIMIT 1
) u ON true
ON CONFLICT (tenant_id) DO NOTHING;
