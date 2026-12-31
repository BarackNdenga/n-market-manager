/**
 * Stocks : le stock disponible = Σ(entrées) − Σ(sorties) calculé à partir de l'historique immuable
 * des mouvements (stock_movements). Stratégie FEFO (péremption) ou FIFO selon le produit.
 */
import { z } from "zod";
import { and, desc, eq, sql } from "drizzle-orm";
import { randomBytes } from "crypto";
import type { Tx } from "@/server/db/tx";
import { withTenant } from "@/server/db/tx";
import { inventories, inventoryItems, locations, lots, products, stockMovements } from "@/db/schema";
import { audit, badRequest, claimIdempotency, lockProducts, nextNumber, notFound, num, round2, round3, setIdempotencyResult, today, type Ctx } from "@/server/lib/core";
import { postEntry, stockAccount } from "./accounting";
import { getConfig, requireApproval } from "./config";

export const dstr = (v: unknown): string | null => (v == null ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));

export async function getMainLocation(tx: Tx, tenantId: string) {
  const [l] = await tx.select().from(locations).where(and(eq(locations.tenantId, tenantId), eq(locations.type, "warehouse"))).orderBy(desc(locations.isMain)).limit(1);
  if (!l) throw badRequest("Aucun entrepôt configuré.");
  return l;
}
export async function getPosLocation(tx: Tx, tenantId: string, posId: string) {
  const [l] = await tx.select().from(locations).where(and(eq(locations.tenantId, tenantId), eq(locations.posId, posId))).limit(1);
  if (!l) throw notFound("Point de vente introuvable");
  return l;
}

export async function getProduct(tx: Tx, tenantId: string, id: string) {
  const [p] = await tx.select().from(products).where(and(eq(products.tenantId, tenantId), eq(products.id, id)));
  if (!p) throw notFound("Produit introuvable");
  return p;
}

export type LotBalance = { lotId: string; lotNumber: string; expiryDate: string | null; unitCost: number; qualityStatus: string; balance: number };

export async function lotBalances(tx: Tx, tenantId: string, productId: string, locationId: string, opts: { sellableOnly?: boolean; rotation?: string } = {}): Promise<LotBalance[]> {
  const t = today();
  const order = opts.rotation === "FIFO"
    ? sql`l.received_at asc, l.created_at asc`
    : sql`l.expiry_date asc nulls last, l.received_at asc, l.created_at asc`;
  const sellable = opts.sellableOnly ? sql`and l.quality_status = 'approved' and (l.expiry_date is null or l.expiry_date >= ${t}::date)` : sql``;
  const r = await tx.execute(sql`
    select l.id as lot_id, l.lot_number, l.expiry_date, l.unit_cost, l.quality_status, sum(m.qty) as bal
    from stock_movements m join lots l on l.id = m.lot_id
    where m.tenant_id = ${tenantId} and m.product_id = ${productId} and m.location_id = ${locationId} ${sellable}
    group by l.id having sum(m.qty) > 0 order by ${order}`);
  return (r.rows as Record<string, unknown>[]).map((x) => ({
    lotId: String(x.lot_id), lotNumber: String(x.lot_number), expiryDate: dstr(x.expiry_date), unitCost: num(x.unit_cost as string),
    qualityStatus: String(x.quality_status), balance: num(x.bal as string),
  }));
}

export async function lotBalanceAt(tx: Tx, tenantId: string, lotId: string, locationId: string) {
  const r = await tx.execute(sql`select coalesce(sum(qty),0) as bal from stock_movements where tenant_id = ${tenantId} and lot_id = ${lotId} and location_id = ${locationId}`);
  return num((r.rows[0] as { bal: string }).bal);
}

/** Alloue une quantité selon FEFO/FIFO. Lève une erreur si le stock disponible est insuffisant. */
export async function allocate(tx: Tx, tenantId: string, p: { productId: string; locationId: string; qty: number; sellableOnly: boolean }) {
  const prod = await getProduct(tx, tenantId, p.productId);
  const rows = await lotBalances(tx, tenantId, p.productId, p.locationId, { sellableOnly: p.sellableOnly, rotation: prod.rotation });
  let need = round3(p.qty);
  const out: { lotId: string; lotNumber: string; qty: number; unitCost: number }[] = [];
  for (const r of rows) {
    if (need <= 0) break;
    const take = Math.min(need, r.balance);
    out.push({ lotId: r.lotId, lotNumber: r.lotNumber, qty: round3(take), unitCost: r.unitCost });
    need = round3(need - take);
  }
  if (need > 0.0005) {
    const avail = round3(rows.reduce((s, r) => s + r.balance, 0));
    throw badRequest(`Stock insuffisant pour « ${prod.name} » : disponible ${avail}${p.sellableOnly ? " (lots approuvés et non périmés)" : ""}, demandé ${p.qty}.`);
  }
  return out;
}

export async function createLot(tx: Tx, ctx: Ctx, p: {
  productId: string; kind: "supplier" | "production" | "adjustment"; qty: number; unitCost: number; supplierId?: string | null; supplierLotRef?: string | null;
  receiptId?: string | null; productionId?: string | null; receivedAt?: string; expiryDate?: string | null; qualityStatus?: string; notes?: string | null;
}) {
  const lotNumber = await nextNumber(tx, ctx.tenantId, "lot", "LOT");
  const [lot] = await tx.insert(lots).values({
    tenantId: ctx.tenantId, lotNumber, productId: p.productId, kind: p.kind, supplierId: p.supplierId ?? null, supplierLotRef: p.supplierLotRef ?? null,
    receiptId: p.receiptId ?? null, productionId: p.productionId ?? null, receivedAt: p.receivedAt ?? today(), expiryDate: p.expiryDate ?? null,
    qualityStatus: p.qualityStatus ?? "approved", initialQty: String(p.qty), unitCost: String(p.unitCost), notes: p.notes ?? null,
  }).returning();
  return lot;
}

export async function recordMovement(tx: Tx, ctx: Ctx, m: {
  productId: string; lotId: string; locationId: string; qty: number; type: string; unitCost: number;
  sourceType?: string; sourceId?: string; groupId?: string; reason?: string; date?: string;
}) {
  const [lot] = await tx.select({ productId: lots.productId }).from(lots)
    .where(and(eq(lots.id, m.lotId), eq(lots.tenantId, ctx.tenantId)));
  if (!lot) throw notFound("Lot introuvable");
  if (lot.productId !== m.productId) throw badRequest("Le lot sélectionné n’appartient pas au produit indiqué.");
  const [location] = await tx.select({ id: locations.id }).from(locations)
    .where(and(eq(locations.id, m.locationId), eq(locations.tenantId, ctx.tenantId)));
  if (!location) throw notFound("Emplacement de stock introuvable");
  const q = round3(m.qty);
  if (q === 0) throw badRequest("Quantité nulle.");
  if (q < 0) {
    const bal = await lotBalanceAt(tx, ctx.tenantId, m.lotId, m.locationId);
    if (bal + q < -0.0005) throw badRequest(`Stock insuffisant sur le lot (disponible ${bal}, sortie ${-q}).`);
  }
  const d = m.date ?? today();
  const reference = `MVT-${d.replace(/-/g, "")}-${randomBytes(4).toString("hex").toUpperCase()}`;
  const [row] = await tx.insert(stockMovements).values({
    tenantId: ctx.tenantId, reference, productId: m.productId, lotId: m.lotId, locationId: m.locationId, type: m.type,
    qty: String(q), unitCost: String(m.unitCost), sourceType: m.sourceType ?? null, sourceId: m.sourceId ?? null,
    groupId: m.groupId ?? null, reason: m.reason ?? null, movementDate: d, createdBy: ctx.userId,
  }).returning();
  return row;
}

/** Transfert d'un produit entre deux emplacements (mêmes lots, FEFO/FIFO). */
export async function moveBetween(tx: Tx, ctx: Ctx, p: {
  productId: string; fromLocationId: string; toLocationId: string; qty: number; lotId?: string; typeOut: string; typeIn: string;
  sourceType: string; sourceId: string; sellableOnly: boolean; reason?: string;
}) {
  if (p.fromLocationId === p.toLocationId) throw badRequest("Les emplacements source et destination doivent être différents.");
  const groupId = crypto.randomUUID();
  const allocs = p.lotId
    ? [{ lotId: p.lotId, qty: round3(p.qty), unitCost: num((await tx.select({ c: lots.unitCost }).from(lots).where(eq(lots.id, p.lotId)))[0]?.c) }]
    : await allocate(tx, ctx.tenantId, { productId: p.productId, locationId: p.fromLocationId, qty: p.qty, sellableOnly: p.sellableOnly });
  for (const a of allocs) {
    await recordMovement(tx, ctx, { productId: p.productId, lotId: a.lotId, locationId: p.fromLocationId, qty: -a.qty, type: p.typeOut, unitCost: a.unitCost, sourceType: p.sourceType, sourceId: p.sourceId, groupId, reason: p.reason });
    await recordMovement(tx, ctx, { productId: p.productId, lotId: a.lotId, locationId: p.toLocationId, qty: a.qty, type: p.typeIn, unitCost: a.unitCost, sourceType: p.sourceType, sourceId: p.sourceId, groupId, reason: p.reason });
  }
  return allocs;
}

// ───────────── API : consultation ─────────────
export async function stockLevels(ctx: Ctx, q: { kind?: string; search?: string }) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const r = await tx.execute(sql`
      select p.id, p.name, p.sku, p.kind, p.unit, p.min_stock, p.max_stock, p.sale_price, p.rotation,
        coalesce(sum(m.qty) filter (where loc.type = 'warehouse'), 0) as warehouse_qty,
        coalesce(sum(m.qty) filter (where loc.type = 'pos'), 0) as pos_qty,
        coalesce(sum(m.qty), 0) as total_qty,
        coalesce(sum(m.qty * m.unit_cost), 0) as value
      from products p
      left join stock_movements m on m.product_id = p.id and m.tenant_id = p.tenant_id
      left join locations loc on loc.id = m.location_id
      where p.tenant_id = ${ctx.tenantId} and p.active = true
        and (${q.kind ?? null}::text is null or p.kind = ${q.kind ?? null})
        and (${q.search ?? null}::text is null or p.name ilike ${"%" + (q.search ?? "") + "%"} or p.sku ilike ${"%" + (q.search ?? "") + "%"})
      group by p.id order by p.name`);
    return (r.rows as Record<string, string>[]).map((x) => ({
      id: x.id, name: x.name, sku: x.sku, kind: x.kind, unit: x.unit, minStock: num(x.min_stock), maxStock: num(x.max_stock), salePrice: num(x.sale_price),
      warehouseQty: num(x.warehouse_qty), posQty: num(x.pos_qty), totalQty: num(x.total_qty), value: round2(num(x.value)),
      over: num(x.max_stock) > 0 && num(x.total_qty) > num(x.max_stock),
      alert: num(x.min_stock) > 0 && num(x.warehouse_qty) + num(x.pos_qty) <= num(x.min_stock),
    }));
  });
}

export async function lotsList(ctx: Ctx, q: { productId?: string; status?: string; search?: string; withStockOnly?: boolean }) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const r = await tx.execute(sql`
      select l.id, l.product_id, l.lot_number, l.kind, l.quality_status, l.expiry_date, l.received_at, l.initial_qty, l.unit_cost, l.supplier_lot_ref,
        p.name as product_name, p.unit, s.name as supplier_name,
        coalesce((select sum(qty) from stock_movements m where m.lot_id = l.id), 0) as balance
      from lots l join products p on p.id = l.product_id left join suppliers s on s.id = l.supplier_id
      where l.tenant_id = ${ctx.tenantId}
        and (${q.productId ?? null}::uuid is null or l.product_id = ${q.productId ?? null})
        and (${q.status ?? null}::text is null or l.quality_status = ${q.status ?? null})
        and (${q.search ?? null}::text is null or l.lot_number ilike ${"%" + (q.search ?? "") + "%"} or p.name ilike ${"%" + (q.search ?? "") + "%"} or l.supplier_lot_ref ilike ${"%" + (q.search ?? "") + "%"})
      order by l.created_at desc limit 300`);
    const rows = (r.rows as Record<string, unknown>[]).map((x) => ({
      id: String(x.id), productId: String(x.product_id), lotNumber: String(x.lot_number), kind: String(x.kind), qualityStatus: String(x.quality_status), expiryDate: dstr(x.expiry_date),
      receivedAt: dstr(x.received_at), initialQty: num(x.initial_qty as string), unitCost: num(x.unit_cost as string), supplierLotRef: x.supplier_lot_ref as string | null,
      productName: String(x.product_name), unit: String(x.unit), supplierName: x.supplier_name as string | null, balance: num(x.balance as string),
    }));
    return q.withStockOnly ? rows.filter((x) => x.balance > 0) : rows;
  });
}

export async function movementsList(ctx: Ctx, q: { productId?: string; lotId?: string; type?: string; limit?: number }) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const r = await tx.execute(sql`
      select m.id, m.reference, m.type, m.qty, m.unit_cost, m.movement_date, m.created_at, m.reason, m.source_type, m.source_id,
        p.name as product_name, p.unit, l.lot_number, loc.name as location_name
      from stock_movements m join products p on p.id = m.product_id join lots l on l.id = m.lot_id join locations loc on loc.id = m.location_id
      where m.tenant_id = ${ctx.tenantId}
        and (${q.productId ?? null}::uuid is null or m.product_id = ${q.productId ?? null})
        and (${q.lotId ?? null}::uuid is null or m.lot_id = ${q.lotId ?? null})
        and (${q.type ?? null}::text is null or m.type = ${q.type ?? null})
      order by m.created_at desc limit ${Math.min(q.limit ?? 200, 1000)}`);
    return r.rows;
  });
}

export async function expiringLots(ctx: Ctx, days: number) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const r = await tx.execute(sql`
      select l.id, l.lot_number, l.expiry_date, p.name as product_name, p.unit, sum(m.qty) as balance,
        (l.expiry_date - ${today()}::date) as days_left
      from lots l join products p on p.id = l.product_id join stock_movements m on m.lot_id = l.id
      where l.tenant_id = ${ctx.tenantId} and l.expiry_date is not null and l.expiry_date <= (${today()}::date + ${days}::int)
      group by l.id, p.name, p.unit having sum(m.qty) > 0 order by l.expiry_date`);
    return (r.rows as Record<string, unknown>[]).map((x) => ({
      id: String(x.id), lotNumber: String(x.lot_number), expiryDate: dstr(x.expiry_date), productName: String(x.product_name), unit: String(x.unit),
      balance: num(x.balance as string), daysLeft: Number(x.days_left), expired: Number(x.days_left) < 0,
    }));
  });
}

// ───────────── API : opérations ─────────────
export const adjustSchema = z.object({
  /** opening = stock initial (contrepartie : report à nouveau, jamais un bénéfice). */
  type: z.enum(["adjustment", "loss", "opening"]),
  productId: z.string().uuid(),
  lotId: z.string().uuid().optional(),
  locationId: z.string().uuid().optional(),
  qty: z.number().refine((n) => n !== 0, "Quantité nulle"),
  reason: z.string().min(3, "Un motif est obligatoire"),
  unitCost: z.number().min(0).optional(),
  expiryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  idempotencyKey: z.string().optional(),
});
export async function adjustStock(ctx: Ctx, i: z.infer<typeof adjustSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const idem = await claimIdempotency(tx, ctx.tenantId, ctx.workspaceId, "stock.adjust", i.idempotencyKey);
    if (idem.replay) return { replay: true };
    await lockProducts(tx, ctx.tenantId, [i.productId]);
    const prod = await getProduct(tx, ctx.tenantId, i.productId);
    const loc = i.locationId ? { id: i.locationId } : await getMainLocation(tx, ctx.tenantId);
    if (i.type === "opening" && i.qty < 0) throw badRequest("Un stock initial est une quantité positive.");
    const signed = i.type === "loss" ? -Math.abs(i.qty) : i.qty;
    const groupId = crypto.randomUUID();
    let value = 0;
    if (signed > 0) {
      const unitCost = i.unitCost ?? num(prod.costPrice);
      let lotId = i.lotId;
      if (!lotId) lotId = (await createLot(tx, ctx, { productId: prod.id, kind: "adjustment", qty: signed, unitCost, expiryDate: i.expiryDate ?? null, notes: i.reason })).id;
      const [lot] = await tx.select().from(lots).where(eq(lots.id, lotId));
      await recordMovement(tx, ctx, { productId: prod.id, lotId, locationId: loc.id, qty: signed, type: i.type, unitCost: num(lot.unitCost), sourceType: i.type, sourceId: groupId, groupId, reason: i.reason });
      value = signed * num(lot.unitCost);
    } else {
      const allocs = i.lotId
        ? [{ lotId: i.lotId, qty: -signed, unitCost: num((await tx.select({ c: lots.unitCost }).from(lots).where(eq(lots.id, i.lotId)))[0]?.c) }]
        : await allocate(tx, ctx.tenantId, { productId: prod.id, locationId: loc.id, qty: -signed, sellableOnly: false });
      for (const a of allocs) {
        await recordMovement(tx, ctx, { productId: prod.id, lotId: a.lotId, locationId: loc.id, qty: -a.qty, type: i.type, unitCost: a.unitCost, sourceType: i.type, sourceId: groupId, groupId, reason: i.reason });
        value -= a.qty * a.unitCost;
      }
    }
    value = round2(value);
    if (i.type !== "opening") {
      const limits = (await getConfig(tx, ctx.tenantId)).approvalThresholds;
      requireApproval(ctx, Math.abs(value), i.type === "loss" ? limits?.loss : limits?.adjustment, i.type === "loss" ? "Perte de stock" : "Ajustement de stock");
    }
    // Écriture comptable : perte (débit 659 / crédit stock) ou gain d'ajustement (débit stock / crédit 659)
    await postEntry(tx, ctx, {
      journal: "OD", date: today(), label: `${i.type === "loss" ? "Perte de" : i.type === "opening" ? "Entrée du" : "Ajustement de"} stock${i.type === "opening" ? " initial" : ""} — ${prod.name} : ${i.reason}`, sourceType: "stock_adjustment", sourceId: groupId,
      lines: value < 0 ? [{ account: "@stock.loss", debit: -value }, { account: stockAccount(prod.kind), credit: -value }]
        : [{ account: stockAccount(prod.kind), debit: value }, { account: i.type === "opening" ? "@opening" : "@stock.loss", credit: value }],
    });
    await audit(tx, ctx, i.type, "stock", prod.id, { qty: signed, reason: i.reason });
    await setIdempotencyResult(tx, ctx.tenantId, ctx.workspaceId, "stock.adjust", i.idempotencyKey, groupId);
    return { ok: true, groupId, value };
  });
}

export const transferSchema = z.object({
  productId: z.string().uuid(), fromLocationId: z.string().uuid(), toLocationId: z.string().uuid(),
  qty: z.number().positive(), lotId: z.string().uuid().optional(), idempotencyKey: z.string().uuid(),
});
export async function transferStock(ctx: Ctx, i: z.infer<typeof transferSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const idem = await claimIdempotency(tx, ctx.tenantId, ctx.workspaceId, "stock.transfer", i.idempotencyKey);
    if (idem.replay) return { ok: true, replay: true, id: idem.resultId };
    await lockProducts(tx, ctx.tenantId, [i.productId]);
    const [to] = await tx.select().from(locations).where(and(eq(locations.id, i.toLocationId), eq(locations.tenantId, ctx.tenantId)));
    const [from] = await tx.select().from(locations).where(and(eq(locations.id, i.fromLocationId), eq(locations.tenantId, ctx.tenantId)));
    if (!to || !from) throw notFound("Emplacement introuvable");
    const id = crypto.randomUUID();
    const allocs = await moveBetween(tx, ctx, { ...i, typeOut: "transfer_out", typeIn: "transfer_in", sourceType: "transfer", sourceId: id, sellableOnly: to.type === "pos" });
    await audit(tx, ctx, "transfer", "stock", i.productId, { from: from.name, to: to.name, qty: i.qty });
    await setIdempotencyResult(tx, ctx.tenantId, ctx.workspaceId, "stock.transfer", i.idempotencyKey, id);
    return { ok: true, id, allocs };
  });
}

export const inventorySchema = z.object({
  locationId: z.string().uuid(), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), notes: z.string().optional(),
  lines: z.array(z.object({ productId: z.string().uuid(), lotId: z.string().uuid(), countedQty: z.number().min(0) })).min(1),
  idempotencyKey: z.string().uuid(),
});
export async function recordInventory(ctx: Ctx, i: z.infer<typeof inventorySchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const idem = await claimIdempotency(tx, ctx.tenantId, ctx.workspaceId, "stock.inventory", i.idempotencyKey);
    if (idem.replay) {
      const [existing] = idem.resultId
        ? await tx.select({ id: inventories.id, number: inventories.number }).from(inventories).where(eq(inventories.id, idem.resultId))
        : [];
      return { id: existing?.id ?? idem.resultId, number: existing?.number, replay: true, netValue: 0 };
    }
    await lockProducts(tx, ctx.tenantId, i.lines.map((l) => l.productId));
    const [location] = await tx.select({ id: locations.id }).from(locations)
      .where(and(eq(locations.id, i.locationId), eq(locations.tenantId, ctx.tenantId)));
    if (!location) throw notFound("Emplacement de stock introuvable");
    const number = await nextNumber(tx, ctx.tenantId, "inventory", "INV");
    const date = i.date ?? today();
    const [inv] = await tx.insert(inventories).values({ tenantId: ctx.tenantId, number, locationId: i.locationId, inventoryDate: date, notes: i.notes ?? null, createdBy: ctx.userId }).returning();
    let netValue = 0;
    for (const l of i.lines) {
      const prod = await getProduct(tx, ctx.tenantId, l.productId);
      const [lot] = await tx.select().from(lots).where(and(eq(lots.id, l.lotId), eq(lots.tenantId, ctx.tenantId)));
      if (!lot) throw notFound("Lot introuvable");
      if (lot.productId !== l.productId) throw badRequest("Le lot sélectionné n’appartient pas au produit indiqué.");
      const sys = await lotBalanceAt(tx, ctx.tenantId, l.lotId, i.locationId);
      const diff = round3(l.countedQty - sys);
      await tx.insert(inventoryItems).values({ tenantId: ctx.tenantId, inventoryId: inv.id, productId: l.productId, lotId: l.lotId, systemQty: String(sys), countedQty: String(l.countedQty), diff: String(diff) });
      if (diff !== 0) {
        await recordMovement(tx, ctx, { productId: l.productId, lotId: l.lotId, locationId: i.locationId, qty: diff, type: "inventory", unitCost: num(lot.unitCost), sourceType: "inventory", sourceId: inv.id, reason: `Inventaire ${number}`, date });
        const v = round2(diff * num(lot.unitCost));
        netValue += v;
        await postEntry(tx, ctx, {
          journal: "OD", date, label: `Écart d'inventaire ${number} — ${prod.name}`, sourceType: "inventory", sourceId: inv.id,
          lines: v < 0 ? [{ account: "@stock.loss", debit: -v }, { account: stockAccount(prod.kind), credit: -v }] : [{ account: stockAccount(prod.kind), debit: v }, { account: "@stock.loss", credit: v }],
        });
      }
    }
    requireApproval(ctx, Math.abs(netValue), (await getConfig(tx, ctx.tenantId)).approvalThresholds?.adjustment, "Écart d'inventaire");
    await audit(tx, ctx, "create", "inventory", inv.id, { number, lines: i.lines.length });
    await setIdempotencyResult(tx, ctx.tenantId, ctx.workspaceId, "stock.inventory", i.idempotencyKey, inv.id);
    return { id: inv.id, number, netValue: round2(netValue) };
  });
}

export const lotQualitySchema = z.object({ status: z.enum(["approved", "quarantine", "rejected"]), reason: z.string().min(3) });
export async function setLotQuality(ctx: Ctx, lotId: string, i: z.infer<typeof lotQualitySchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [lot] = await tx.select().from(lots).where(and(eq(lots.id, lotId), eq(lots.tenantId, ctx.tenantId)));
    if (!lot) throw notFound("Lot introuvable");
    if (lot.kind === "production" && lot.qualityStatus === "pending") throw badRequest("Un lot de production se valide via le contrôle qualité de la production.");
    if (lot.qualityStatus === "rejected" && i.status === "approved") throw badRequest("Un lot rejeté ne peut pas être réactivé. Créez un nouveau lot après traitement qualité.");
    await tx.update(lots).set({ qualityStatus: i.status }).where(eq(lots.id, lotId));
    await audit(tx, ctx, "quality", "lot", lotId, { from: lot.qualityStatus, to: i.status, reason: i.reason });
    return { ok: true };
  });
}

export const warehouseSchema = z.object({ name: z.string().trim().min(2, "Nom requis").max(80) });
export async function createWarehouse(ctx: Ctx, i: z.infer<typeof warehouseSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [same] = await tx.select({ id: locations.id }).from(locations).where(and(eq(locations.tenantId, ctx.tenantId), sql`lower(${locations.name}) = lower(${i.name})`));
    if (same) throw badRequest("Un emplacement portant ce nom existe déjà.");
    const [l] = await tx.insert(locations).values({ tenantId: ctx.tenantId, name: i.name, type: "warehouse" }).returning();
    await audit(tx, ctx, "create", "warehouse", l.id, i);
    return l;
  });
}
export async function listLocations(ctx: Ctx) {
  return withTenant(ctx.tenantId, ctx.workspaceId, (tx) => tx.select().from(locations).where(eq(locations.tenantId, ctx.tenantId)));
}
