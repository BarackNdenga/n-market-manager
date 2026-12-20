/**
 * Traçabilité : Fournisseur → Matières premières → Production → Lot fini → Stock → Livraison → Client.
 * Remontée (amont) et descente (aval) d'un lot ; rappel de lot (clients destinataires).
 */
import { sql } from "drizzle-orm";
import { withTenant, type Tx } from "@/server/db/tx";
import { notFound, num, round3, type Ctx } from "@/server/lib/core";
import { dstr } from "./stock";

type Row = Record<string, unknown>;

/** Lots dérivés (aval) d'un lot : lots produits à partir de lui, récursivement (profondeur max 5). */
async function downstreamLotIds(tx: Tx, tenantId: string, lotId: string): Promise<string[]> {
  const all = new Set<string>([lotId]);
  let frontier = [lotId];
  for (let depth = 0; depth < 5 && frontier.length; depth++) {
    const r = await tx.execute(sql`
      select distinct l.id from production_consumptions c join productions p on p.id = c.production_id join lots l on l.production_id = p.id
      where c.tenant_id = ${tenantId} and c.lot_id in ${frontier}`);
    frontier = (r.rows as { id: string }[]).map((x) => x.id).filter((id) => !all.has(id));
    frontier.forEach((id) => all.add(id));
  }
  return [...all];
}

export async function lotTrace(ctx: Ctx, lotId: string) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const lr = await tx.execute(sql`
      select l.*, p.name as product_name, p.sku, p.unit, p.kind, s.name as supplier_name
      from lots l join products p on p.id = l.product_id left join suppliers s on s.id = l.supplier_id
      where l.id = ${lotId} and l.tenant_id = ${ctx.tenantId}`);
    const lot = lr.rows[0] as Row | undefined;
    if (!lot) throw notFound("Lot introuvable");

    // Amont : origine
    let production: Row | null = null, consumptions: Row[] = [], checks: Row[] = [], receipt: Row | null = null;
    if (lot.production_id) {
      production = (await tx.execute(sql`
        select pr.id, pr.number, pr.status, pr.planned_date, pr.completed_at, pr.responsible_name, pr.params, pr.planned_qty, pr.obtained_qty, pr.sellable_qty, pr.loss_qty,
          pr.yield_pct, pr.total_cost, pr.unit_cost, r.name as recipe_name
        from productions pr join recipes r on r.id = pr.recipe_id where pr.id = ${lot.production_id as string}`)).rows[0] as Row;
      consumptions = (await tx.execute(sql`
        select c.qty, c.unit_cost, p.name as product_name, p.unit, l.id as lot_id, l.lot_number, l.supplier_lot_ref, l.received_at, l.expiry_date, s.name as supplier_name,
          rc.number as receipt_number, rc.delivery_ref
        from production_consumptions c join products p on p.id = c.product_id join lots l on l.id = c.lot_id
        left join suppliers s on s.id = l.supplier_id left join purchase_receipts rc on rc.id = l.receipt_id
        where c.production_id = ${lot.production_id as string} order by p.name`)).rows as Row[];
      checks = (await tx.execute(sql`select parameter, unit, value_num, value_text, min_value, max_value, result, notes, checked_by, checked_at from quality_checks where production_id = ${lot.production_id as string} order by checked_at`)).rows as Row[];
    }
    if (lot.receipt_id) {
      receipt = (await tx.execute(sql`select rc.number, rc.receipt_date, rc.delivery_ref, po.number as order_number from purchase_receipts rc join purchase_orders po on po.id = rc.order_id where rc.id = ${lot.receipt_id as string}`)).rows[0] as Row;
    }

    // Aval : quantités et destinataires
    const lotIds = await downstreamLotIds(tx, ctx.tenantId, lotId);
    const stock = await tx.execute(sql`
      select loc.name as location, sum(m.qty) as qty from stock_movements m join locations loc on loc.id = m.location_id where m.lot_id = ${lotId} group by loc.id having sum(m.qty) <> 0`);
    const sold = await tx.execute(sql`
      select coalesce(sum(sil.qty - sil.returned_qty), 0) as qty from sale_item_lots sil join sales s on s.id = sil.sale_id where sil.lot_id = ${lotId} and s.status = 'validated'`);
    const recipients = await tx.execute(sql`
      select s.id as sale_id, s.number, s.invoice_number, s.sale_date, c.name as customer_name, c.phone as customer_phone, pos.name as pos_name, sum(sil.qty - sil.returned_qty) as qty
      from sale_item_lots sil join sales s on s.id = sil.sale_id left join customers c on c.id = s.customer_id left join points_of_sale pos on pos.id = s.pos_id
      where sil.lot_id = ${lotId} and s.status = 'validated' group by s.id, c.id, pos.id having sum(sil.qty - sil.returned_qty) > 0 order by s.sale_date`);
    const deliveries = await tx.execute(sql`
      select d.number, d.direction, d.delivery_date, pos.name as pos_name, di.qty from delivery_items di join deliveries d on d.id = di.delivery_id join points_of_sale pos on pos.id = d.pos_id
      where di.lot_id = ${lotId} order by d.delivery_date`);
    const derived = lotIds.length > 1 ? (await tx.execute(sql`select l.id, l.lot_number, p.name as product_name from lots l join products p on p.id = l.product_id where l.id in ${lotIds.filter((x) => x !== lotId)}`)).rows : [];
    const initial = num(lot.initial_qty as string);
    const soldQty = num((sold.rows[0] as { qty: string }).qty);
    return {
      lot: {
        id: String(lot.id), lotNumber: String(lot.lot_number), kind: lot.kind, qualityStatus: lot.quality_status, productName: lot.product_name, sku: lot.sku, unit: lot.unit, productKind: lot.kind,
        supplierName: lot.supplier_name, supplierLotRef: lot.supplier_lot_ref, receivedAt: dstr(lot.received_at), expiryDate: dstr(lot.expiry_date), initialQty: initial, unitCost: num(lot.unit_cost as string),
      },
      production, consumptions, checks, receipt,
      quantities: { produced: initial, sold: soldQty, remaining: round3((stock.rows as { qty: string }[]).reduce((s, x) => s + num(x.qty), 0)), byLocation: stock.rows },
      recipients: recipients.rows, deliveries: deliveries.rows, derivedLots: derived,
    };
  });
}

/** Rappel de lot : retrouve immédiatement tous les clients et points de vente ayant reçu le lot (et ses lots dérivés). */
export async function lotRecall(ctx: Ctx, lotId: string) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const exists = await tx.execute(sql`select 1 from lots where id = ${lotId} and tenant_id = ${ctx.tenantId}`);
    if (!exists.rows.length) throw notFound("Lot introuvable");
    const ids = await downstreamLotIds(tx, ctx.tenantId, lotId);
    const lotsR = await tx.execute(sql`
      select l.id, l.lot_number, p.name as product_name, l.quality_status, l.expiry_date,
        coalesce((select sum(m.qty) from stock_movements m where m.lot_id = l.id), 0) as remaining
      from lots l join products p on p.id = l.product_id where l.id in ${ids} order by l.created_at`);
    const customers = await tx.execute(sql`
      select c.id as customer_id, coalesce(c.name, 'Client comptoir (non identifié)') as customer_name, c.phone, s.number as sale_number, s.invoice_number, s.sale_date,
        l.lot_number, p.name as product_name, sum(sil.qty - sil.returned_qty) as qty
      from sale_item_lots sil join sales s on s.id = sil.sale_id join lots l on l.id = sil.lot_id join products p on p.id = sil.product_id left join customers c on c.id = s.customer_id
      where sil.lot_id in ${ids} and s.status = 'validated' group by c.id, s.id, l.id, p.id having sum(sil.qty - sil.returned_qty) > 0 order by s.sale_date`);
    const pos = await tx.execute(sql`
      select pos.id, pos.name, pos.phone, pos.manager_name, l.lot_number, coalesce(sum(m.qty), 0) as remaining
      from stock_movements m join locations loc on loc.id = m.location_id join points_of_sale pos on pos.id = loc.pos_id join lots l on l.id = m.lot_id
      where m.lot_id in ${ids} group by pos.id, l.id order by pos.name`);
    return {
      lots: (lotsR.rows as Row[]).map((x) => ({ id: x.id, lotNumber: x.lot_number, productName: x.product_name, qualityStatus: x.quality_status, expiryDate: dstr(x.expiry_date), remaining: num(x.remaining as string) })),
      customers: customers.rows, pointsOfSale: pos.rows,
      totals: {
        customers: new Set((customers.rows as Row[]).map((x) => x.customer_id ?? x.sale_number)).size,
        qtySold: round3((customers.rows as Row[]).reduce((s, x) => s + num(x.qty as string), 0)),
        qtyRemaining: round3((lotsR.rows as Row[]).reduce((s, x) => s + num(x.remaining as string), 0)),
      },
    };
  });
}
