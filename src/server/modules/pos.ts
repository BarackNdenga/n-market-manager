/** Points de vente : livraisons (entrepôt → PDV), retours, performances et classement. */
import { z } from "zod";
import { and, eq, sql } from "drizzle-orm";
import { withTenant } from "@/server/db/tx";
import { deliveries, deliveryItems, pointsOfSale } from "@/db/schema";
import { audit, badRequest, claimIdempotency, lockProducts, nextNumber, notFound, num, round2, setIdempotencyResult, today, type Ctx } from "@/server/lib/core";
import { getMainLocation, getPosLocation, moveBetween } from "./stock";

export const deliverySchema = z.object({
  posId: z.string().uuid(), direction: z.enum(["out", "return"]).default("out"), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), notes: z.string().nullish(),
  items: z.array(z.object({ productId: z.string().uuid(), qty: z.number().positive() })).min(1), idempotencyKey: z.string().optional(),
});
export async function createDelivery(ctx: Ctx, i: z.infer<typeof deliverySchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const idem = await claimIdempotency(tx, ctx.tenantId, ctx.workspaceId, "delivery", i.idempotencyKey);
    if (idem.replay) return { replay: true, id: idem.resultId };
    const [pos] = await tx.select().from(pointsOfSale).where(and(eq(pointsOfSale.id, i.posId), eq(pointsOfSale.tenantId, ctx.tenantId)));
    if (!pos) throw notFound("Point de vente introuvable");
    if (!pos.active) throw badRequest("Ce point de vente est désactivé.");
    const main = await getMainLocation(tx, ctx.tenantId);
    const loc = await getPosLocation(tx, ctx.tenantId, i.posId);
    await lockProducts(tx, ctx.tenantId, i.items.map((x) => x.productId));
    const number = await nextNumber(tx, ctx.tenantId, "delivery", i.direction === "out" ? "LIV" : "RPV");
    const date = i.date ?? today();
    const [d] = await tx.insert(deliveries).values({ tenantId: ctx.tenantId, number, posId: i.posId, direction: i.direction, deliveryDate: date, notes: i.notes ?? null, createdBy: ctx.userId }).returning();
    for (const it of i.items) {
      const allocs = await moveBetween(tx, ctx, {
        productId: it.productId, qty: it.qty, fromLocationId: i.direction === "out" ? main.id : loc.id, toLocationId: i.direction === "out" ? loc.id : main.id,
        typeOut: i.direction === "out" ? "delivery_out" : "transfer_out", typeIn: i.direction === "out" ? "delivery_in" : "transfer_in",
        sourceType: "delivery", sourceId: d.id, sellableOnly: i.direction === "out",
      });
      await tx.insert(deliveryItems).values(allocs.map((a) => ({ tenantId: ctx.tenantId, deliveryId: d.id, productId: it.productId, lotId: a.lotId, qty: String(a.qty), unitCost: String(a.unitCost) })));
    }
    await audit(tx, ctx, "create", "delivery", d.id, { number, pos: pos.name, direction: i.direction });
    await setIdempotencyResult(tx, ctx.tenantId, ctx.workspaceId, "delivery", i.idempotencyKey, d.id);
    return { id: d.id, number };
  });
}

export async function listDeliveries(ctx: Ctx, q: { posId?: string }) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const r = await tx.execute(sql`
      select d.id, d.number, d.direction, d.delivery_date, d.notes, pos.name as pos_name,
        (select coalesce(json_agg(json_build_object('product', p.name, 'lot', l.lot_number, 'qty', di.qty)), '[]')
          from delivery_items di join products p on p.id = di.product_id join lots l on l.id = di.lot_id where di.delivery_id = d.id) as items
      from deliveries d join points_of_sale pos on pos.id = d.pos_id
      where d.tenant_id = ${ctx.tenantId} and (${q.posId ?? null}::uuid is null or d.pos_id = ${q.posId ?? null})
      order by d.delivery_date desc, d.created_at desc limit 200`);
    return r.rows;
  });
}

export async function posPerformance(ctx: Ctx, q: { from?: string; to?: string }) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const r = await tx.execute(sql`
      select pos.id, pos.name, pos.address, pos.manager_name, pos.phone, pos.restock_frequency_days, pos.active,
        coalesce((select sum(di.qty) from deliveries d join delivery_items di on di.delivery_id = d.id where d.pos_id = pos.id and d.direction = 'out'
          and (${q.from ?? null}::date is null or d.delivery_date >= ${q.from ?? null}::date) and (${q.to ?? null}::date is null or d.delivery_date <= ${q.to ?? null}::date)), 0) as delivered,
        coalesce((select sum(di.qty) from deliveries d join delivery_items di on di.delivery_id = d.id where d.pos_id = pos.id and d.direction = 'return'
          and (${q.from ?? null}::date is null or d.delivery_date >= ${q.from ?? null}::date) and (${q.to ?? null}::date is null or d.delivery_date <= ${q.to ?? null}::date)), 0) as returned,
        coalesce((select sum(si.qty - si.returned_qty) from sales s join sale_items si on si.sale_id = s.id where s.pos_id = pos.id and s.status = 'validated'
          and (${q.from ?? null}::date is null or s.sale_date >= ${q.from ?? null}::date) and (${q.to ?? null}::date is null or s.sale_date <= ${q.to ?? null}::date)), 0) as sold,
        coalesce((select sum(m.qty) from stock_movements m join locations l on l.id = m.location_id where l.pos_id = pos.id), 0) as remaining,
        coalesce((select sum(s.net_revenue / s.fx_rate) from sales s where s.pos_id = pos.id and s.status = 'validated'
          and (${q.from ?? null}::date is null or s.sale_date >= ${q.from ?? null}::date) and (${q.to ?? null}::date is null or s.sale_date <= ${q.to ?? null}::date)), 0) as revenue_usd,
        coalesce((select sum(s.cost_total - coalesce((select sum(sil.returned_qty * sil.unit_cost) from sale_item_lots sil where sil.sale_id = s.id), 0)) from sales s where s.pos_id = pos.id and s.status = 'validated'
          and (${q.from ?? null}::date is null or s.sale_date >= ${q.from ?? null}::date) and (${q.to ?? null}::date is null or s.sale_date <= ${q.to ?? null}::date)), 0) as cogs_usd,
        (select count(*)::int from deliveries d where d.pos_id = pos.id and d.direction = 'out') as delivery_count,
        (select max(d.delivery_date) from deliveries d where d.pos_id = pos.id and d.direction = 'out') as last_delivery,
        (select case when count(*) > 1 then (max(d.delivery_date) - min(d.delivery_date))::numeric / (count(*) - 1) else null end from deliveries d where d.pos_id = pos.id and d.direction = 'out') as avg_interval_days
      from points_of_sale pos where pos.tenant_id = ${ctx.tenantId} order by pos.name`);
    const rows = (r.rows as Record<string, unknown>[]).map((x) => {
      const delivered = num(x.delivered as string), returned = num(x.returned as string), sold = num(x.sold as string);
      const revenue = round2(num(x.revenue_usd as string)), cogs = round2(num(x.cogs_usd as string));
      return {
        id: String(x.id), name: String(x.name), address: x.address as string | null, managerName: x.manager_name as string | null, phone: x.phone as string | null,
        restockFrequencyDays: x.restock_frequency_days as number | null, active: x.active as boolean, delivered, returned, sold, remaining: num(x.remaining as string),
        revenueUsd: revenue, marginUsd: round2(revenue - cogs), marginPct: revenue > 0 ? round2(((revenue - cogs) / revenue) * 100) : 0,
        rotationPct: delivered - returned > 0 ? round2((sold / (delivered - returned)) * 100) : 0, deliveryCount: Number(x.delivery_count),
        lastDelivery: x.last_delivery ? String(x.last_delivery).slice(0, 10) : null, avgIntervalDays: x.avg_interval_days == null ? null : round2(num(x.avg_interval_days as string)),
      };
    });
    return rows.sort((a, b) => b.revenueUsd - a.revenueUsd).map((x, idx) => ({ ...x, rank: idx + 1 }));
  });
}

export async function posDetail(ctx: Ctx, id: string) {
  const perf = (await posPerformance(ctx, {})).find((p) => p.id === id);
  if (!perf) throw notFound("Point de vente introuvable");
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const stock = await tx.execute(sql`
      select p.name, p.unit, sum(m.qty) as qty from stock_movements m join locations l on l.id = m.location_id join products p on p.id = m.product_id
      where l.pos_id = ${id} and m.tenant_id = ${ctx.tenantId} group by p.id having sum(m.qty) <> 0 order by p.name`);
    const sold = await tx.execute(sql`
      select p.name, sum(si.qty - si.returned_qty) as qty, sum(si.line_total * (si.qty - si.returned_qty) / si.qty * (s.total - s.tax_total) / nullif(s.subtotal, 0) / s.fx_rate) as revenue_usd
      from sales s join sale_items si on si.sale_id = s.id join products p on p.id = si.product_id
      where s.pos_id = ${id} and s.tenant_id = ${ctx.tenantId} and s.status = 'validated' group by p.id order by revenue_usd desc`);
    return { performance: perf, stock: stock.rows, soldByProduct: sold.rows };
  });
}
