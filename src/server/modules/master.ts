/** Référentiels : produits, clients, fournisseurs, points de vente. */
import { z } from "zod";
import { and, asc, eq, sql } from "drizzle-orm";
import { withTenant, type Tx } from "@/server/db/tx";
import { customers, locations, pointsOfSale, products, productUnits, suppliers } from "@/db/schema";
import { audit, badRequest, conflict, nextNumber, notFound, num, patchOf, type Ctx } from "@/server/lib/core";

const optStr = z.string().trim().nullish().transform((v) => (v ? v : null));
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

// ───────────── Produits ─────────────
const productBase = z.object({
  name: z.string().trim().min(2, "Nom requis"), sku: z.string().trim().min(2, "Code SKU requis").max(40),
  category: optStr, kind: z.enum(["raw_material", "packaging", "semi_finished", "finished"]).default("finished"),
  photoUrl: optStr, description: optStr, unit: z.string().trim().min(1).default("unité"), packaging: optStr,
  purchasePrice: z.number().min(0).default(0), costPrice: z.number().min(0).default(0), salePrice: z.number().min(0).default(0),
  minStock: z.number().min(0).default(0), maxStock: z.number().min(0).default(0), storageConditions: optStr,
  shelfLifeDays: z.number().int().positive().nullish(), shelfLifeValidatedBy: optStr, shelfLifeValidatedAt: dateStr.nullish(),
  returnableSince: dateStr.nullish(),
  rotation: z.enum(["FEFO", "FIFO"]).default("FEFO"), targetMarginPct: z.number().min(0).lt(100).nullish(),
  taxExempt: z.boolean().default(false), depositAmount: z.number().min(0).default(0),
});
const MAX_BELOW_MIN = "Le stock maximum doit être supérieur au seuil minimum (0 = pas de maximum).";
export const productSchema = productBase.superRefine((v, c) => {
  if (v.maxStock > 0 && v.maxStock < v.minStock) c.addIssue({ code: "custom", path: ["maxStock"], message: MAX_BELOW_MIN });
  // Règle métier : jamais de durée de conservation sans validation par un responsable qualité
  if (v.shelfLifeDays && !v.shelfLifeValidatedBy) c.addIssue({ code: "custom", path: ["shelfLifeValidatedBy"], message: "Une durée de conservation exige le nom du responsable qualité qui l'a validée." });
  if (v.returnableSince && v.kind !== "packaging") c.addIssue({ code: "custom", path: ["returnableSince"], message: "Seul un emballage peut être consigné." });
});
export const productPatchSchema = patchOf(productBase).extend({ active: z.boolean().optional() });

export async function listProducts(ctx: Ctx, q: { kind?: string; search?: string; all?: boolean }) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const r = await tx.execute(sql`
      select p.*, coalesce((select sum(m.qty) from stock_movements m where m.product_id = p.id), 0) as stock_qty,
        coalesce((select json_agg(json_build_object('unit', u.unit, 'factor', u.factor::float8) order by u.factor) from product_units u where u.product_id = p.id), '[]') as units
      from products p where p.tenant_id = ${ctx.tenantId} and (${q.all ?? false} or p.active = true)
        and (${q.kind ?? null}::text is null or p.kind = ${q.kind ?? null})
        and (${q.search ?? null}::text is null or p.name ilike ${"%" + (q.search ?? "") + "%"} or p.sku ilike ${"%" + (q.search ?? "") + "%"})
      order by p.name`);
    const items = (r.rows as Record<string, unknown>[]).map((x) => ({
      id: x.id, name: x.name, sku: x.sku, category: x.category, kind: x.kind, photoUrl: x.photo_url, description: x.description, unit: x.unit, packaging: x.packaging,
      purchasePrice: num(x.purchase_price as string), costPrice: num(x.cost_price as string), salePrice: num(x.sale_price as string), minStock: num(x.min_stock as string), maxStock: num(x.max_stock as string), taxExempt: x.tax_exempt, depositAmount: num(x.deposit_amount as string), units: x.units,
      storageConditions: x.storage_conditions, shelfLifeDays: x.shelf_life_days, shelfLifeValidatedBy: x.shelf_life_validated_by, shelfLifeValidatedAt: x.shelf_life_validated_at,
      returnableSince: x.returnable_since, rotation: x.rotation, targetMarginPct: x.target_margin_pct == null ? null : num(x.target_margin_pct as string), active: x.active, stockQty: num(x.stock_qty as string),
    }));
    if (ctx.role !== "marketer") return items;
    return items.map(({ id, name, sku, category, kind, photoUrl, description, unit, units, packaging, salePrice, active }) =>
      ({ id, name, sku, category, kind, photoUrl, description, unit, units, packaging, salePrice, active }));
  });
}
const prodVals = (i: Partial<z.infer<typeof productSchema>>) => {
  const o: Record<string, unknown> = { ...i };
  for (const k of ["purchasePrice", "costPrice", "salePrice", "minStock", "maxStock", "targetMarginPct", "depositAmount"]) if (k in o && o[k] != null) o[k] = String(o[k]);
  return o;
};
export async function createProduct(ctx: Ctx, i: z.infer<typeof productSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [p] = await tx.insert(products).values({ tenantId: ctx.tenantId, ...(prodVals(i) as object), name: i.name, sku: i.sku.toUpperCase() }).returning();
    await audit(tx, ctx, "create", "product", p.id, { sku: p.sku });
    return p;
  });
}
export const productUnitsSchema = z.object({ units: z.array(z.object({ unit: z.string().trim().min(1, "Nom de l'unité requis").max(40), factor: z.number().positive("La quantité doit être positive") })).max(20) });
/** Remplace les conversions d'un produit. Les opérations passées sont déjà enregistrées dans l'unité de base : elles ne changent pas. */
export async function setProductUnits(ctx: Ctx, id: string, i: z.infer<typeof productUnitsSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [p] = await tx.select().from(products).where(and(eq(products.id, id), eq(products.tenantId, ctx.tenantId))).for("update");
    if (!p) throw notFound("Produit introuvable");
    const names = i.units.map((u) => u.unit.toLowerCase());
    if (names.includes(p.unit.toLowerCase())) throw badRequest(`« ${p.unit} » est déjà l'unité de base du produit.`);
    if (new Set(names).size !== names.length) throw badRequest("Une unité ne peut être définie qu'une fois.");
    await tx.delete(productUnits).where(eq(productUnits.productId, id));
    if (i.units.length) await tx.insert(productUnits).values(i.units.map((u) => ({ tenantId: ctx.tenantId, productId: id, unit: u.unit, factor: String(u.factor) })));
    await audit(tx, ctx, "units", "product", id, i);
    return i.units;
  });
}
export async function updateProduct(ctx: Ctx, id: string, i: z.infer<typeof productPatchSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [cur] = await tx.select().from(products).where(and(eq(products.id, id), eq(products.tenantId, ctx.tenantId)));
    if (!cur) throw notFound("Produit introuvable");
    const days = i.shelfLifeDays !== undefined ? i.shelfLifeDays : cur.shelfLifeDays;
    const by = i.shelfLifeValidatedBy !== undefined ? i.shelfLifeValidatedBy : cur.shelfLifeValidatedBy;
    if (days && !by) throw badRequest("Une durée de conservation exige le nom du responsable qualité qui l'a validée.");
    if (i.returnableSince && (i.kind ?? cur.kind) !== "packaging") throw badRequest("Seul un emballage peut être consigné.");
    const max = i.maxStock ?? num(cur.maxStock);
    if (max > 0 && max < (i.minStock ?? num(cur.minStock))) throw badRequest(MAX_BELOW_MIN);
    if (i.unit && i.unit !== cur.unit && (await tx.select({ id: productUnits.id }).from(productUnits).where(eq(productUnits.productId, id)).limit(1)).length) throw conflict("Supprimez d'abord les conversions de ce produit : elles sont exprimées dans son unité de base.");
    const patch = prodVals(i);
    if (typeof patch.sku === "string") patch.sku = patch.sku.toUpperCase();
    const [p] = await tx.update(products).set(patch).where(eq(products.id, id)).returning();
    await audit(tx, ctx, "update", "product", id, i);
    return p;
  });
}

// ───────────── Clients ─────────────
export const CUSTOMER_TYPES = ["individual", "company", "partner", "reseller", "other"] as const;
const customerBase = z.object({
  code: optStr, name: z.string().trim().min(2), type: z.enum(CUSTOMER_TYPES).default("individual"), typeLabel: optStr,
  phone: optStr, whatsapp: optStr, email: optStr, address: optStr, creditLimit: z.number().min(0).default(0), notes: optStr,
});
const typeLabelRule = (v: { type?: string; typeLabel?: string | null }, c: z.RefinementCtx) => {
  if (v.type === "other" && !v.typeLabel) c.addIssue({ code: "custom", path: ["typeLabel"], message: "Précisez le type de client." });
};
export const customerSchema = customerBase.extend({ allowDuplicate: z.boolean().default(false) }).superRefine(typeLabelRule);
export const customerPatchSchema = patchOf(customerBase).extend({ active: z.boolean().optional() }).superRefine(typeLabelRule);

/** Numéro comparable : chiffres seuls, sans indicatif 243 ni zéro initial. */
const phoneKey = (v: string | null | undefined) => (v ?? "").replace(/\D/g, "").replace(/^(00)?243/, "").replace(/^0+/, "");
async function findDuplicateCustomer(tx: Tx, tenantId: string, i: { name: string; phone?: string | null; whatsapp?: string | null }) {
  const phones = [phoneKey(i.phone), phoneKey(i.whatsapp)].filter((p) => p.length >= 8);
  const rows = await tx.select({ name: customers.name, code: customers.code, phone: customers.phone, whatsapp: customers.whatsapp }).from(customers).where(eq(customers.tenantId, tenantId));
  return rows.find((c) => phones.includes(phoneKey(c.phone)) || phones.includes(phoneKey(c.whatsapp)) || (!phones.length && c.name.trim().toLowerCase() === i.name.trim().toLowerCase()));
}
/** Un marketeur n'accède qu'aux clients qu'il a créés ou à qui il a déjà vendu. */
export async function ownsCustomer(tx: Tx, ctx: Ctx, customerId: string) {
  const r = await tx.execute(sql`select 1 from customers c where c.id = ${customerId} and c.tenant_id = ${ctx.tenantId}
    and (c.created_by = ${ctx.userId} or exists (select 1 from sales s where s.customer_id = c.id and s.seller_id = ${ctx.userId}))`);
  return r.rows.length > 0;
}
export async function listCustomers(ctx: Ctx, q: { search?: string; all?: boolean }) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const r = await tx.execute(sql`
      select c.*, coalesce((select sum(s.balance / s.fx_rate) from sales s where s.customer_id = c.id and s.status = 'validated'), 0) as balance_usd,
        coalesce((select sum((s.total - s.returned_total) / s.fx_rate) from sales s where s.customer_id = c.id and s.status = 'validated'), 0) as purchases_usd,
        (select count(*)::int from sales s where s.customer_id = c.id and s.status = 'validated') as sales_count
      from customers c where c.tenant_id = ${ctx.tenantId} and (${q.all ?? false} or c.active = true)
        and (${ctx.role !== "marketer"} or c.created_by = ${ctx.userId} or exists (select 1 from sales s where s.customer_id = c.id and s.seller_id = ${ctx.userId}))
        and (${q.search ?? null}::text is null or c.name ilike ${"%" + (q.search ?? "") + "%"} or c.phone ilike ${"%" + (q.search ?? "") + "%"} or c.code ilike ${"%" + (q.search ?? "") + "%"})
      order by c.name`);
    return (r.rows as Record<string, unknown>[]).map((x) => ({
      id: x.id, code: x.code, name: x.name, type: x.type, typeLabel: x.type_label, phone: x.phone, whatsapp: x.whatsapp, email: x.email, address: x.address, creditLimit: num(x.credit_limit as string), notes: x.notes, active: x.active,
      balanceUsd: num(x.balance_usd as string), purchasesUsd: num(x.purchases_usd as string), salesCount: Number(x.sales_count),
    }));
  });
}
export async function createCustomer(ctx: Ctx, i: z.infer<typeof customerSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const { allowDuplicate, ...data } = i;
    if (!allowDuplicate) {
      const twin = await findDuplicateCustomer(tx, ctx.tenantId, i);
      // Un marketeur apprend seulement que le numéro existe, pas à qui il appartient.
      if (twin) throw conflict(`Doublon probable${ctx.role === "marketer" ? "" : ` : « ${twin.name} » (${twin.code ?? "sans code"})`} a le même nom ou le même numéro. Vérifiez, ou cochez « Créer quand même ».`);
    }
    const code = i.code ?? (await nextNumber(tx, ctx.tenantId, "customer", "CLI"));
    const [c] = await tx.insert(customers).values({ tenantId: ctx.tenantId, createdBy: ctx.userId, ...data, code, creditLimit: String(i.creditLimit) }).returning();
    await audit(tx, ctx, "create", "customer", c.id);
    return c;
  });
}
export async function updateCustomer(ctx: Ctx, id: string, i: z.infer<typeof customerPatchSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const { creditLimit, code, ...rest } = i;
    const [c] = await tx.update(customers).set({ ...rest, ...(code ? { code } : {}), ...(creditLimit !== undefined ? { creditLimit: String(creditLimit) } : {}) })
      .where(and(eq(customers.id, id), eq(customers.tenantId, ctx.tenantId))).returning();
    if (!c) throw notFound("Client introuvable");
    await audit(tx, ctx, "update", "customer", id, i);
    return c;
  });
}
export async function customerDetail(ctx: Ctx, id: string) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [c] = await tx.select().from(customers).where(and(eq(customers.id, id), eq(customers.tenantId, ctx.tenantId)));
    if (!c) throw notFound("Client introuvable");
    const sales = await tx.execute(sql`select id, number, invoice_number, sale_date, status, currency, total, paid, returned_total, balance from sales where customer_id = ${id} and tenant_id = ${ctx.tenantId} order by sale_date desc, created_at desc limit 100`);
    const pays = await tx.execute(sql`select p.reference, p.payment_date, p.amount, p.currency, p.method, p.status, a.name as account_name from payments p join accounts a on a.id = p.account_id where p.customer_id = ${id} and p.tenant_id = ${ctx.tenantId} order by p.created_at desc limit 100`);
    const bal = await tx.execute(sql`select coalesce(sum(balance / fx_rate), 0) as b from sales where customer_id = ${id} and status = 'validated'`);
    return { customer: c, sales: sales.rows, payments: pays.rows, balanceUsd: num((bal.rows[0] as { b: string }).b) };
  });
}

// ───────────── Fournisseurs ─────────────
export const supplierSchema = z.object({
  code: optStr, name: z.string().trim().min(2), contact: optStr, phone: optStr, email: optStr, address: optStr,
  paymentTermsDays: z.number().int().min(0).default(0), notes: optStr,
});
export const supplierPatchSchema = patchOf(supplierSchema).extend({ active: z.boolean().optional() });
export async function listSuppliers(ctx: Ctx, q: { search?: string; all?: boolean }) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const r = await tx.execute(sql`
      select s.*, coalesce((select sum((i.total - i.paid) / i.fx_rate) from supplier_invoices i where i.supplier_id = s.id), 0) as payable_usd
      from suppliers s where s.tenant_id = ${ctx.tenantId} and (${q.all ?? false} or s.active = true)
        and (${q.search ?? null}::text is null or s.name ilike ${"%" + (q.search ?? "") + "%"} or s.code ilike ${"%" + (q.search ?? "") + "%"})
      order by s.name`);
    return (r.rows as Record<string, unknown>[]).map((x) => ({
      id: x.id, code: x.code, name: x.name, contact: x.contact, phone: x.phone, email: x.email, address: x.address,
      paymentTermsDays: x.payment_terms_days, notes: x.notes, active: x.active, payableUsd: num(x.payable_usd as string),
    }));
  });
}
export async function createSupplier(ctx: Ctx, i: z.infer<typeof supplierSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const code = i.code ?? (await nextNumber(tx, ctx.tenantId, "supplier", "FOU"));
    const [s] = await tx.insert(suppliers).values({ tenantId: ctx.tenantId, ...i, code }).returning();
    await audit(tx, ctx, "create", "supplier", s.id);
    return s;
  });
}
export async function updateSupplier(ctx: Ctx, id: string, i: z.infer<typeof supplierPatchSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const { code, ...rest } = i;
    const [s] = await tx.update(suppliers).set({ ...rest, ...(code ? { code } : {}) }).where(and(eq(suppliers.id, id), eq(suppliers.tenantId, ctx.tenantId))).returning();
    if (!s) throw notFound("Fournisseur introuvable");
    await audit(tx, ctx, "update", "supplier", id, i);
    return s;
  });
}
export async function supplierDetail(ctx: Ctx, id: string) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [s] = await tx.select().from(suppliers).where(and(eq(suppliers.id, id), eq(suppliers.tenantId, ctx.tenantId)));
    if (!s) throw notFound("Fournisseur introuvable");
    const prices = await tx.execute(sql`select h.price_date, h.price, h.currency, p.name as product_name from supplier_price_history h join products p on p.id = h.product_id where h.supplier_id = ${id} and h.tenant_id = ${ctx.tenantId} order by h.price_date desc, h.id limit 100`);
    const invoices = await tx.execute(sql`select id, number, invoice_date, due_date, currency, total, paid, status from supplier_invoices where supplier_id = ${id} and tenant_id = ${ctx.tenantId} order by invoice_date desc limit 100`);
    const orders = await tx.execute(sql`select id, number, order_date, status, currency, total from purchase_orders where supplier_id = ${id} and tenant_id = ${ctx.tenantId} order by order_date desc limit 100`);
    return { supplier: s, prices: prices.rows, invoices: invoices.rows, orders: orders.rows };
  });
}

// ───────────── Points de vente ─────────────
export const posSchema = z.object({
  name: z.string().trim().min(2), address: optStr, managerName: optStr, phone: optStr, restockFrequencyDays: z.number().int().positive().nullish(),
});
export const posPatchSchema = patchOf(posSchema).extend({ active: z.boolean().optional() });
export async function createPos(ctx: Ctx, i: z.infer<typeof posSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [p] = await tx.insert(pointsOfSale).values({ tenantId: ctx.tenantId, ...i, restockFrequencyDays: i.restockFrequencyDays ?? null }).returning();
    await tx.insert(locations).values({ tenantId: ctx.tenantId, name: `PDV — ${p.name}`, type: "pos", posId: p.id });
    await audit(tx, ctx, "create", "pos", p.id);
    return p;
  });
}
export async function updatePos(ctx: Ctx, id: string, i: z.infer<typeof posPatchSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [p] = await tx.update(pointsOfSale).set(i).where(and(eq(pointsOfSale.id, id), eq(pointsOfSale.tenantId, ctx.tenantId))).returning();
    if (!p) throw notFound("Point de vente introuvable");
    await audit(tx, ctx, "update", "pos", id, i);
    return p;
  });
}
export async function listPosBasic(ctx: Ctx) {
  return withTenant(ctx.tenantId, ctx.workspaceId, (tx) => tx.select().from(pointsOfSale).where(eq(pointsOfSale.tenantId, ctx.tenantId)).orderBy(asc(pointsOfSale.name)));
}
