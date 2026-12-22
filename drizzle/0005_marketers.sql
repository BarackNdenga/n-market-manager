ALTER TABLE "locations" ADD COLUMN IF NOT EXISTS "marketer_id" uuid;

CREATE TABLE IF NOT EXISTS "marketers" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "workspace_id" uuid,
  "user_id" uuid NOT NULL REFERENCES "users"("id"),
  "name" text NOT NULL,
  "commission_type" text NOT NULL DEFAULT 'percentage',
  "commission_value" numeric(18,4) NOT NULL DEFAULT '0',
  "base_price" numeric(18,4) NOT NULL DEFAULT '0',
  "stock_limit" numeric(18,2) NOT NULL DEFAULT '0',
  "active" boolean NOT NULL DEFAULT true,
  "created_at" timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "marketers_user" ON "marketers" ("tenant_id", "workspace_id", "user_id");
ALTER TABLE "locations" ADD CONSTRAINT "locations_marketer_fk" FOREIGN KEY ("marketer_id") REFERENCES "marketers"("id") ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS "marketer_deliveries" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "workspace_id" uuid,
  "number" text NOT NULL,
  "marketer_id" uuid NOT NULL REFERENCES "marketers"("id"),
  "delivery_date" date NOT NULL,
  "notes" text,
  "created_by" uuid,
  "created_at" timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "marketer_delivery_number" ON "marketer_deliveries" ("tenant_id", "workspace_id", "number");

CREATE TABLE IF NOT EXISTS "marketer_delivery_items" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "workspace_id" uuid,
  "delivery_id" uuid NOT NULL REFERENCES "marketer_deliveries"("id"),
  "product_id" uuid NOT NULL REFERENCES "products"("id"),
  "lot_id" uuid NOT NULL REFERENCES "lots"("id"),
  "qty" numeric(18,3) NOT NULL DEFAULT '0',
  "unit_cost" numeric(18,4) NOT NULL DEFAULT '0'
);

CREATE TABLE IF NOT EXISTS "marketer_settlements" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "workspace_id" uuid,
  "marketer_id" uuid NOT NULL REFERENCES "marketers"("id"),
  "account_id" uuid NOT NULL REFERENCES "accounts"("id"),
  "amount" numeric(18,2) NOT NULL DEFAULT '0',
  "settlement_date" date NOT NULL,
  "notes" text,
  "created_by" uuid,
  "created_at" timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE "marketers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "marketer_deliveries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "marketer_delivery_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "marketer_settlements" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "marketers_tenant" ON "marketers" USING (tenant_id = current_setting('app.tenant_id', true)::uuid);
CREATE POLICY "marketer_deliveries_tenant" ON "marketer_deliveries" USING (tenant_id = current_setting('app.tenant_id', true)::uuid);
CREATE POLICY "marketer_delivery_items_tenant" ON "marketer_delivery_items" USING (tenant_id = current_setting('app.tenant_id', true)::uuid);
CREATE POLICY "marketer_settlements_tenant" ON "marketer_settlements" USING (tenant_id = current_setting('app.tenant_id', true)::uuid);

CREATE OR REPLACE FUNCTION prevent_marketer_settlement_mutation() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Les règlements marketeurs sont immuables'; END; $$;
CREATE TRIGGER marketer_settlements_immutable BEFORE UPDATE OR DELETE ON marketer_settlements FOR EACH ROW EXECUTE FUNCTION prevent_marketer_settlement_mutation();
