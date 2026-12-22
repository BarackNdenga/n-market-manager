import { z } from "zod";
import { and, eq, sql } from "drizzle-orm";
import { withTenant, type Tx } from "@/server/db/tx";
import { accounts, locations, marketerDeliveries, marketerDeliveryItems, marketerSettlements, marketers, users } from "@/db/schema";
import { audit, badRequest, claimIdempotency, nextNumber, notFound, num, round2, setIdempotencyResult, today, type Ctx } from "@/server/lib/core";
import { postEntry, treasuryAccount } from "./accounting";
import { getMainLocation, moveBetween } from "./stock";

export const marketerSchema = z.object({
  userId: z.string().uuid(),
  commissionType: z.enum(["percentage", "fixed_unit", "base_price_gap"]).default("percentage"),
  commissionValue: z.number().min(0).default(0),
  basePrice: z.number().min(0).default(0),
  stockLimit: z.number().min(0).default(0),
});
export const deliverySchema = z.object({ marketerId: z.string().uuid(), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), notes: z.string().optional(), idempotencyKey: z.string().optional(), items: z.array(z.object({ productId: z.string().uuid(), qty: z.number().positive() })).min(1) });
export const settlementSchema = z.object({ marketerId: z.string().uuid(), accountId: z.string().uuid(), amount: z.number().positive(), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), notes: z.string().optional() });

async function getMarketer(tx: Tx, ctx: Ctx, id: string) {
  const [m] = await tx.select().from(marketers).where(and(eq(marketers.id, id), eq(marketers.tenantId, ctx.tenantId), eq(marketers.workspaceId, ctx.workspaceId)));
  if (!m || !m.active) throw notFound("Marketeur introuvable ou désactivé.");
  return m;
}
export async function getMarketerById(tx: Tx, ctx: Ctx, id: string) {
  return getMarketer(tx, ctx, id);
}
export async function getMarketerForUser(tx: Tx, ctx: Ctx, userId: string) {
  const [m] = await tx.select().from(marketers).where(and(eq(marketers.userId, userId), eq(marketers.tenantId, ctx.tenantId), eq(marketers.workspaceId, ctx.workspaceId), eq(marketers.active, true)));
  if (!m) throw badRequest("Votre compte marketeur n'est pas encore configuré.");
  return m;
}
export async function getMarketerLocation(tx: Tx, ctx: Ctx, marketerId: string) {
  const [loc] = await tx.select().from(locations).where(and(eq(locations.tenantId, ctx.tenantId), eq(locations.workspaceId, ctx.workspaceId), eq(locations.marketerId, marketerId)));
  if (!loc) throw badRequest("Aucun emplacement de stock n'est configuré pour ce marketeur.");
  return loc;
}

export async function listMarketers(ctx: Ctx): Promise<Record<string, unknown>[]> {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const r = await tx.execute(sql`
      select m.id, m.user_id, m.name, m.commission_type, m.commission_value, m.base_price, m.stock_limit, m.active,
        coalesce((select sum(sm.qty * sm.unit_cost) from stock_movements sm join locations l on l.id = sm.location_id where l.marketer_id = m.id), 0) as stock_value,
        coalesce((select sum(s.total / s.fx_rate) from sales s where s.seller_id = m.user_id and s.status = 'validated'), 0) as revenue_usd,
        coalesce((select sum(s.paid / s.fx_rate) from sales s where s.seller_id = m.user_id and s.status = 'validated'), 0) as collected_usd,
        case when m.commission_type = 'percentage' then coalesce((select sum(s.paid / s.fx_rate) from sales s where s.seller_id = m.user_id and s.status = 'validated'), 0) * m.commission_value / 100
          when m.commission_type = 'fixed_unit' then coalesce((select sum((si.qty - si.returned_qty) * m.commission_value) from sales s join sale_items si on si.sale_id = s.id where s.seller_id = m.user_id and s.status = 'validated'), 0)
          else coalesce((select sum((si.qty - si.returned_qty) * greatest(si.unit_price - m.base_price, 0) / s.fx_rate) from sales s join sale_items si on si.sale_id = s.id where s.seller_id = m.user_id and s.status = 'validated'), 0) end as commission_due,
        coalesce((select sum(case when a.currency = 'USD' then ms.amount else ms.amount / nullif(t.fx_rate, 0) end) from marketer_settlements ms join accounts a on a.id = ms.account_id cross join tenants t where ms.marketer_id = m.id and t.id = m.tenant_id), 0) as settled
      from marketers m where m.tenant_id = ${ctx.tenantId} and m.workspace_id = ${ctx.workspaceId}
        and (${ctx.role === "marketer" ? ctx.userId : null}::uuid is null or m.user_id = ${ctx.role === "marketer" ? ctx.userId : null}) order by m.name`);
    return (r.rows as Record<string, unknown>[]).map((x) => ({ ...x, stock_value: round2(num(x.stock_value as string)), revenue_usd: round2(num(x.revenue_usd as string)), collected_usd: round2(num(x.collected_usd as string)), commission_due: round2(num(x.commission_due as string)), settled: round2(num(x.settled as string)) }));
  });
}

export async function createMarketer(ctx: Ctx, i: z.infer<typeof marketerSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [u] = await tx.select().from(users).where(and(eq(users.id, i.userId), eq(users.tenantId, ctx.tenantId), eq(users.workspaceId, ctx.workspaceId), eq(users.role, "marketer"), eq(users.active, true)));
    if (!u) throw notFound("Utilisateur marketeur introuvable.");
    const existing = await tx.select({ id: marketers.id }).from(marketers).where(and(eq(marketers.tenantId, ctx.tenantId), eq(marketers.workspaceId, ctx.workspaceId), eq(marketers.userId, i.userId)));
    if (existing.length) throw badRequest("Cet utilisateur est déjà configuré comme marketeur.");
    const [m] = await tx.insert(marketers).values({ tenantId: ctx.tenantId, workspaceId: ctx.workspaceId, userId: u.id, name: u.name, commissionType: i.commissionType, commissionValue: String(i.commissionValue), basePrice: String(i.basePrice), stockLimit: String(i.stockLimit) }).returning();
    await tx.insert(locations).values({ tenantId: ctx.tenantId, workspaceId: ctx.workspaceId, name: `Stock marketeur — ${u.name}`, type: "marketer", marketerId: m.id });
    await audit(tx, ctx, "create", "marketer", m.id, i);
    return m;
  });
}

export async function deliver(ctx: Ctx, i: z.infer<typeof deliverySchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const idem = await claimIdempotency(tx, ctx.tenantId, ctx.workspaceId, "marketer.delivery", i.idempotencyKey);
    if (idem.replay) return { replay: true, id: idem.resultId };
    const m = await getMarketer(tx, ctx, i.marketerId); const main = await getMainLocation(tx, ctx.tenantId); const target = await getMarketerLocation(tx, ctx, m.id);
    const stockValue = await tx.execute(sql`select coalesce(sum(sm.qty * sm.unit_cost), 0) as v from stock_movements sm join locations l on l.id = sm.location_id where l.marketer_id = ${m.id}`);
    if (num(m.stockLimit) > 0 && num((stockValue.rows[0] as { v: string }).v) >= num(m.stockLimit)) throw badRequest(`Le plafond de marchandise confiée (${num(m.stockLimit).toFixed(2)} $) est déjà atteint.`);
    const number = await nextNumber(tx, ctx.tenantId, "marketer_delivery", "REM"); const date = i.date ?? today();
    const [d] = await tx.insert(marketerDeliveries).values({ tenantId: ctx.tenantId, workspaceId: ctx.workspaceId, number, marketerId: m.id, deliveryDate: date, notes: i.notes ?? null, createdBy: ctx.userId }).returning();
    for (const it of i.items) {
      const allocs = await moveBetween(tx, ctx, { productId: it.productId, qty: it.qty, fromLocationId: main.id, toLocationId: target.id, typeOut: "marketer_delivery_out", typeIn: "marketer_delivery_in", sourceType: "marketer_delivery", sourceId: d.id, sellableOnly: true });
      await tx.insert(marketerDeliveryItems).values(allocs.map((a) => ({ tenantId: ctx.tenantId, workspaceId: ctx.workspaceId, deliveryId: d.id, productId: it.productId, lotId: a.lotId, qty: String(a.qty), unitCost: String(a.unitCost) })));
    }
    const afterDelivery = await tx.execute(sql`select coalesce(sum(sm.qty * sm.unit_cost), 0) as v from stock_movements sm join locations l on l.id = sm.location_id where l.marketer_id = ${m.id}`);
    if (num(m.stockLimit) > 0 && num((afterDelivery.rows[0] as { v: string }).v) > num(m.stockLimit) + 0.005) throw badRequest(`Cette remise dépasse le plafond de marchandise confiée (${num(m.stockLimit).toFixed(2)} $).`);
    await audit(tx, ctx, "create", "marketer_delivery", d.id, { number, marketerId: m.id }); await setIdempotencyResult(tx, ctx.tenantId, ctx.workspaceId, "marketer.delivery", i.idempotencyKey, d.id);
    return { id: d.id, number };
  });
}

export async function performance(ctx: Ctx, id?: string) {
  const rows = await listMarketers(ctx); return id ? rows.filter((r) => r.id === id) : rows;
}
export async function listPaymentAccounts(ctx: Ctx) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => tx.select({ id: accounts.id, name: accounts.name, type: accounts.type, currency: accounts.currency }).from(accounts).where(and(eq(accounts.tenantId, ctx.tenantId), eq(accounts.workspaceId, ctx.workspaceId), eq(accounts.active, true))));
}
export async function settle(ctx: Ctx, i: z.infer<typeof settlementSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const m = await getMarketer(tx, ctx, i.marketerId); const account = await tx.select().from(accounts).where(and(eq(accounts.id, i.accountId), eq(accounts.tenantId, ctx.tenantId))).then((x) => x[0]);
    if (!account) throw notFound("Compte de trésorerie introuvable.");
    const [s] = await tx.insert(marketerSettlements).values({ tenantId: ctx.tenantId, workspaceId: ctx.workspaceId, marketerId: m.id, accountId: account.id, amount: String(round2(i.amount)), settlementDate: i.date ?? today(), notes: i.notes ?? null, createdBy: ctx.userId }).returning();
    const f = await import("./finance").then((x) => x.recordFinTx(tx, ctx, { accountId: account.id, date: i.date ?? today(), kind: "marketer_commission", amount: -i.amount, description: `Commission marketeur ${m.name}`, sourceType: "marketer_settlement", sourceId: s.id }));
    await postEntry(tx, ctx, { journal: "TR", date: i.date ?? today(), label: `Commission marketeur ${m.name}`, sourceType: "marketer_settlement", sourceId: s.id, lines: [{ account: "647", debit: f.usd }, { account: treasuryAccount(account.type), credit: f.usd }] });
    await audit(tx, ctx, "create", "marketer_settlement", s.id, { marketerId: m.id, amount: i.amount }); return s;
  });
}
