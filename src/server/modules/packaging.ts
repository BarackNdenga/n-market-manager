/**
 * Emballages et bouteilles consignées. Achats, stock et consommations viennent des mouvements de stock ; les livraisons
 * viennent des ventes validées et de la recette du lot vendu : rien n'est ressaisi. Seuls les retours, la casse et les
 * bouteilles déjà dehors au démarrage s'enregistrent ici. Un retour n'est ni une vente ni une recette : l'emballage
 * revient en stock à coût nul, car son coût est déjà dans celui du produit vendu.
 */
import { z } from "zod";
import { and, desc, eq, sql } from "drizzle-orm";
import { withTenant, type Tx } from "@/server/db/tx";
import { customers, packagingMovements, products } from "@/db/schema";
import { audit, badRequest, claimIdempotency, conflict, nextNumber, notFound, num, round3, setIdempotencyResult, today, type Ctx } from "@/server/lib/core";
import { createLot, getMainLocation, recordMovement } from "./stock";

export const packagingSchema = z.object({
  productId: z.string().uuid(), customerId: z.string().uuid().nullish(), type: z.enum(["returned", "broken", "opening"]), qty: z.number().positive(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), notes: z.string().optional(), idempotencyKey: z.string().optional(),
});

type Holder = { product_id: string; customer_id: string | null; delivered: string; opening: string; returned: string; broken: string };
/** Par emballage consigné et par client : livré (ventes) + déjà dehors au démarrage − retourné − cassé ou perdu. */
async function holders(tx: Tx, tenantId: string) {
  const r = await tx.execute(sql`
    with delivered as (
      select s.customer_id, p.id as product_id, sum((x.qty - x.returned_qty) * (item->>'qty')::numeric / nullif((snap->>'outputQty')::numeric, 0)) as qty
      from sale_item_lots x join sales s on s.id = x.sale_id and s.status = 'validated' join lots l on l.id = x.lot_id left join productions pr on pr.id = l.production_id
      cross join lateral (select coalesce(pr.recipe_snapshot, (
        select v.snapshot from recipe_versions v join recipes r on r.id = v.recipe_id
        where r.id = pr.recipe_id or (pr.id is null and r.product_id = l.product_id and r.active)
        order by case when pr.id is null then -v.version else v.version end limit 1)) as snap) rec
      cross join lateral jsonb_array_elements(rec.snap->'items') item
      join products p on p.id = (item->>'productId')::uuid and p.returnable_since is not null and s.sale_date >= p.returnable_since
      where s.tenant_id = ${tenantId} group by 1, 2),
    entered as (
      select customer_id, product_id, sum(qty) filter (where type = 'opening') as opening, sum(qty) filter (where type = 'returned') as returned, sum(qty) filter (where type = 'broken') as broken
      from packaging_movements where tenant_id = ${tenantId} group by 1, 2)
    select coalesce(d.product_id, e.product_id) as product_id, coalesce(d.customer_id, e.customer_id) as customer_id,
      coalesce(d.qty, 0) as delivered, coalesce(e.opening, 0) as opening, coalesce(e.returned, 0) as returned, coalesce(e.broken, 0) as broken
    from (select *, coalesce(customer_id::text, '') as k from delivered) d
    full join (select *, coalesce(customer_id::text, '') as k from entered) e on e.product_id = d.product_id and e.k = d.k`);
  return (r.rows as Holder[]).map((h) => {
    const v = { delivered: round3(num(h.delivered)), opening: round3(num(h.opening)), returned: round3(num(h.returned)), broken: round3(num(h.broken)) };
    return { productId: h.product_id, customerId: h.customer_id, ...v, remaining: round3(v.delivered + v.opening - v.returned - v.broken) };
  });
}

export async function packagingOverview(ctx: Ctx) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const held = await holders(tx, ctx.tenantId);
    const rows = (await tx.execute(sql`
      select p.id, p.name, p.unit, p.returnable_since, p.deposit_amount,
        coalesce(m.purchased, 0) as purchased, coalesce(m.available, 0) as available, coalesce(m.consumed, 0) as consumed, coalesce(m.lost, 0) as lost,
        coalesce((select sum((item->>'qty')::numeric * o.planned_qty / nullif((o.recipe_snapshot->>'outputQty')::numeric, 0))
          from productions o cross join lateral jsonb_array_elements(o.recipe_snapshot->'items') item
          where o.tenant_id = p.tenant_id and o.status in ('planned', 'waiting_materials', 'in_progress') and item->>'productId' = p.id::text), 0) as assigned
      from products p left join (
        select product_id, sum(qty) filter (where type = 'receipt') as purchased, sum(qty) as available,
          -sum(qty) filter (where type = 'production_out') as consumed, -sum(qty) filter (where type = 'loss') as lost
        from stock_movements where tenant_id = ${ctx.tenantId} group by product_id) m on m.product_id = p.id
      where p.tenant_id = ${ctx.tenantId} and p.kind = 'packaging' and p.active order by p.name`)).rows as Record<string, string>[];
    const items = rows.map((p) => {
      const mine = held.filter((h) => h.productId === p.id); const sum = (k: "delivered" | "returned" | "broken" | "remaining") => round3(mine.reduce((s, h) => s + h[k], 0));
      return {
        id: p.id, name: p.name, unit: p.unit, returnableSince: p.returnable_since as string | null, depositAmount: num(p.deposit_amount), purchased: num(p.purchased), available: num(p.available), assigned: round3(num(p.assigned)), consumed: num(p.consumed),
        delivered: sum("delivered"), returned: sum("returned"), broken: round3(sum("broken") + num(p.lost)), atCustomers: sum("remaining"),
      };
    });
    const names = new Map((await tx.select({ id: customers.id, name: customers.name }).from(customers).where(eq(customers.tenantId, ctx.tenantId))).map((c) => [c.id, c.name]));
    const customerName = (id: string | null) => (id ? names.get(id) ?? "Client" : "Ventes sans client identifié");
    const productName = new Map(items.map((i) => [i.id, i.name]));
    const movements = await tx.select().from(packagingMovements).where(eq(packagingMovements.tenantId, ctx.tenantId)).orderBy(desc(packagingMovements.createdAt)).limit(200);
    return {
      items,
      holders: held.filter((h) => h.remaining !== 0).map((h) => ({ ...h, productName: productName.get(h.productId) ?? "Emballage", customerName: customerName(h.customerId) })).sort((a, b) => b.remaining - a.remaining),
      movements: movements.map((m) => ({ ...m, qty: num(m.qty), productName: productName.get(m.productId) ?? "Emballage", customerName: customerName(m.customerId), cancelled: movements.some((x) => x.reversesId === m.id) })),
    };
  });
}

/** Une seule saisie à la fois par emballage : le reste chez le client est relu après le verrou. */
const lockPackaging = (tx: Tx, productId: string) => tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`packaging:${productId}`}))`);
const remainingAt = async (tx: Tx, tenantId: string, productId: string, customerId: string | null) => (await holders(tx, tenantId)).find((h) => h.productId === productId && h.customerId === customerId)?.remaining ?? 0;

export async function recordPackaging(ctx: Ctx, i: z.infer<typeof packagingSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const idem = await claimIdempotency(tx, ctx.tenantId, ctx.workspaceId, "packaging", i.idempotencyKey);
    if (idem.replay) return { replay: true, id: idem.resultId };
    const date = i.date ?? today(); const customerId = i.customerId ?? null; const qty = round3(i.qty);
    if (date > today()) throw badRequest("Une opération ne peut pas être datée dans le futur.");
    const [p] = await tx.select().from(products).where(and(eq(products.id, i.productId), eq(products.tenantId, ctx.tenantId)));
    if (!p) throw notFound("Emballage introuvable");
    if (!p.returnableSince) throw badRequest(`« ${p.name} » n'est pas un emballage consigné : indiquez la date de début du suivi dans sa fiche produit.`);
    if (customerId && !(await tx.select({ id: customers.id }).from(customers).where(and(eq(customers.id, customerId), eq(customers.tenantId, ctx.tenantId)))).length) throw notFound("Client introuvable");
    await lockPackaging(tx, p.id);
    if (i.type !== "opening") {
      const remaining = await remainingAt(tx, ctx.tenantId, p.id, customerId);
      if (qty > remaining + 0.0005) throw badRequest(`Il reste ${remaining} ${p.unit} à récupérer chez ce client : quantité trop élevée.`);
    }
    const reference = await nextNumber(tx, ctx.tenantId, "packaging", "EMB");
    let lotId: string | null = null;
    if (i.type === "returned") {
      const lot = await createLot(tx, ctx, { productId: p.id, kind: "adjustment", qty, unitCost: 0, receivedAt: date, notes: `Emballages retournés ${reference}` });
      const location = await getMainLocation(tx, ctx.tenantId); lotId = lot.id;
      await recordMovement(tx, ctx, { productId: p.id, lotId, locationId: location.id, qty, type: "packaging_return", unitCost: 0, sourceType: "packaging", reason: `Retour ${reference}`, date });
    }
    const [m] = await tx.insert(packagingMovements).values({ tenantId: ctx.tenantId, workspaceId: ctx.workspaceId, reference, productId: p.id, customerId, type: i.type, qty: String(qty), movementDate: date, notes: i.notes ?? null, lotId, createdBy: ctx.userId }).returning();
    await audit(tx, ctx, "create", "packaging_movement", m.id, { reference, type: i.type, qty });
    await setIdempotencyResult(tx, ctx.tenantId, ctx.workspaceId, "packaging", i.idempotencyKey, m.id);
    return m;
  });
}

export async function cancelPackaging(ctx: Ctx, id: string, reason: string) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [m] = await tx.select().from(packagingMovements).where(and(eq(packagingMovements.id, id), eq(packagingMovements.tenantId, ctx.tenantId)));
    if (!m) throw notFound("Mouvement introuvable");
    await lockPackaging(tx, m.productId);
    if (m.reversesId || (await tx.select({ id: packagingMovements.id }).from(packagingMovements).where(eq(packagingMovements.reversesId, id))).length) throw conflict("Ce mouvement est déjà annulé.");
    if (m.type === "opening" && num(m.qty) > (await remainingAt(tx, ctx.tenantId, m.productId, m.customerId)) + 0.0005) throw conflict("Une partie de ces emballages a déjà été retournée : annulez d'abord ces retours.");
    if (m.lotId) {
      const location = await getMainLocation(tx, ctx.tenantId);
      await recordMovement(tx, ctx, { productId: m.productId, lotId: m.lotId, locationId: location.id, qty: -num(m.qty), type: "packaging_return", unitCost: 0, sourceType: "packaging", sourceId: id, reason: `Annulation ${m.reference} : ${reason}` });
    }
    const [r] = await tx.insert(packagingMovements).values({ tenantId: ctx.tenantId, workspaceId: ctx.workspaceId, reference: `ANN-${m.reference}`, productId: m.productId, customerId: m.customerId, type: m.type, qty: String(-num(m.qty)), movementDate: today(), notes: reason, reversesId: id, createdBy: ctx.userId }).returning();
    await audit(tx, ctx, "cancel", "packaging_movement", id, { reason });
    return r;
  });
}
