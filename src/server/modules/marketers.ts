import { z } from "zod";
import { and, eq, sql } from "drizzle-orm";
import { withTenant, type Tx } from "@/server/db/tx";
import { marketerProductRates, accounts, locations, marketerDeliveries, marketerDeliveryItems, marketerSettlements, marketers, users } from "@/db/schema";
import { audit, badRequest, claimIdempotency, conflict, nextNumber, notFound, num, round2, setIdempotencyResult, toUsd, today, type Ctx } from "@/server/lib/core";
import { postEntry, reverseSourceEntries, treasuryAccount } from "./accounting";
import { getConfig } from "./config";
import { fxFor, getAccount, recordFinTx, reverseFinTx } from "./finance";
import { getMainLocation, moveBetween } from "./stock";

export const marketerSchema = z.object({
  userId: z.string().uuid(),
  // Sans valeur, les réglages par défaut de l'entreprise s'appliquent (Paramètres → Marketeurs).
  commissionType: z.enum(["percentage", "fixed_unit", "base_price_gap"]).optional(),
  commissionValue: z.number().min(0).optional(),
  basePrice: z.number().min(0).default(0),
  stockLimit: z.number().min(0).optional(), monthlyTarget: z.number().min(0).default(0),
});
export const marketerPatchSchema = z.object({ commissionType: z.enum(["percentage", "fixed_unit", "base_price_gap"]).optional(), commissionValue: z.number().min(0).optional(), basePrice: z.number().min(0).optional(), stockLimit: z.number().min(0).optional(), monthlyTarget: z.number().min(0).optional(), active: z.boolean().optional() });
export const deliverySchema = z.object({ marketerId: z.string().uuid(), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), notes: z.string().optional(), idempotencyKey: z.string().optional(), items: z.array(z.object({ productId: z.string().uuid(), qty: z.number().positive() })).min(1) });
export const settlementSchema = z.object({ marketerId: z.string().uuid(), accountId: z.string().uuid(), amount: z.number().positive(), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), notes: z.string().optional(), idempotencyKey: z.string().optional() });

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

/**
 * Commission acquise = règle figée sur chaque vente, au prorata du montant réellement encaissé.
 * Prix net unitaire = prix après remises de ligne et remise globale, converti en USD.
 */
async function marketerRows(tx: Tx, ctx: Ctx, marketerId?: string) {
  const onlyUser = ctx.role === "marketer" ? ctx.userId : null;
  const r = await tx.execute(sql`
    with sale_base as (
      select s.*, s.paid / s.fx_rate as paid_usd, coalesce(s.commission_type, m.commission_type) as c_type, coalesce(s.commission_value, m.commission_value) as c_value,
        coalesce(s.commission_base_price, m.base_price) as c_base, m.id as marketer_id,
        least(1, s.paid / nullif(s.total - s.returned_total, 0)) as collected_ratio
      from sales s join marketers m on m.user_id = s.seller_id and m.tenant_id = s.tenant_id
      where s.tenant_id = ${ctx.tenantId} and s.status = 'validated'),
    earned as (
      select b.marketer_id, sum(b.net_revenue / b.fx_rate) as revenue, sum(b.paid_usd) as collected,
        coalesce(sum(b.net_revenue / b.fx_rate) filter (where b.sale_date >= date_trunc('month', ${today()}::date)), 0) as month_revenue,
        -- par ligne : la règle propre au produit passe avant celle du marketeur
        sum(coalesce(b.collected_ratio, 0) * (select sum(case
            when coalesce(si.commission_type, b.c_type) = 'percentage' then (si.qty - si.returned_qty) * u.net * coalesce(si.commission_value, b.c_value) / 100
            when coalesce(si.commission_type, b.c_type) = 'fixed_unit' then (si.qty - si.returned_qty) * coalesce(si.commission_value, b.c_value)
            else (si.qty - si.returned_qty) * greatest(u.net - b.c_base, 0) end)
          from sale_items si cross join lateral (select coalesce(si.line_total / si.qty * (b.total - b.tax_total) / nullif(b.subtotal, 0) / b.fx_rate, 0) as net) u where si.sale_id = b.id)) as commission
      from sale_base b group by b.marketer_id)
    select m.id, m.user_id, m.name, m.commission_type, m.commission_value, m.base_price, m.stock_limit, m.active, m.monthly_target, coalesce(e.month_revenue, 0) as month_revenue,
      coalesce((select sum(sm.qty * sm.unit_cost) from stock_movements sm join locations l on l.id = sm.location_id where l.marketer_id = m.id), 0) as stock_value,
      coalesce(e.revenue, 0) as revenue_usd, coalesce(e.collected, 0) as collected_usd, coalesce(e.commission, 0) as commission_due,
      -- net des versements annulés : la contre-passation porte la même source
      coalesce((select -sum(f.amount / f.fx_rate) from marketer_settlements ms join fin_transactions f on f.source_type = 'marketer_settlement' and f.source_id = ms.id::text where ms.marketer_id = m.id), 0) as settled
    from marketers m left join earned e on e.marketer_id = m.id
    where m.tenant_id = ${ctx.tenantId} and m.workspace_id = ${ctx.workspaceId}
      and (${onlyUser}::uuid is null or m.user_id = ${onlyUser}) and (${marketerId ?? null}::uuid is null or m.id = ${marketerId ?? null}) order by m.name`);
  const money = (x: Record<string, unknown>, k: string) => round2(num(x[k] as string));
  return (r.rows as Record<string, unknown>[]).map((x) => ({
    ...x, stock_value: money(x, "stock_value"), revenue_usd: money(x, "revenue_usd"), collected_usd: money(x, "collected_usd"), commission_due: money(x, "commission_due"), settled: money(x, "settled"),
    commission_remaining: round2(money(x, "commission_due") - money(x, "settled")),
    monthly_target: money(x, "monthly_target"), month_revenue: money(x, "month_revenue"), target_pct: money(x, "monthly_target") > 0 ? Math.round((money(x, "month_revenue") / money(x, "monthly_target")) * 100) : null,
  }) as Record<string, unknown> & { commission_due: number; settled: number; commission_remaining: number });
}
export async function listMarketers(ctx: Ctx) {
  return withTenant(ctx.tenantId, ctx.workspaceId, (tx) => marketerRows(tx, ctx));
}

export async function createMarketer(ctx: Ctx, i: z.infer<typeof marketerSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [u] = await tx.select().from(users).where(and(eq(users.id, i.userId), eq(users.tenantId, ctx.tenantId), eq(users.workspaceId, ctx.workspaceId), eq(users.role, "marketer"), eq(users.active, true)));
    if (!u) throw notFound("Utilisateur marketeur introuvable.");
    const existing = await tx.select({ id: marketers.id }).from(marketers).where(and(eq(marketers.tenantId, ctx.tenantId), eq(marketers.workspaceId, ctx.workspaceId), eq(marketers.userId, i.userId)));
    if (existing.length) throw badRequest("Cet utilisateur est déjà configuré comme marketeur.");
    const defaults = (await getConfig(tx, ctx.tenantId)).marketer;
    const [m] = await tx.insert(marketers).values({
      tenantId: ctx.tenantId, workspaceId: ctx.workspaceId, userId: u.id, name: u.name, commissionType: i.commissionType ?? defaults?.commissionType ?? "percentage",
      commissionValue: String(i.commissionValue ?? defaults?.commissionValue ?? 0), basePrice: String(i.basePrice), stockLimit: String(i.stockLimit ?? defaults?.stockLimit ?? 0), monthlyTarget: String(i.monthlyTarget),
    }).returning();
    await tx.insert(locations).values({ tenantId: ctx.tenantId, workspaceId: ctx.workspaceId, name: `Stock marketeur — ${u.name}`, type: "marketer", marketerId: m.id });
    await audit(tx, ctx, "create", "marketer", m.id, i);
    return m;
  });
}

/** La nouvelle règle vaut pour les ventes à venir : les ventes passées gardent la leur. */
export async function updateMarketer(ctx: Ctx, id: string, i: z.infer<typeof marketerPatchSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const { active, commissionType, ...amounts } = i;
    const patch: Partial<typeof marketers.$inferInsert> = { ...(active !== undefined ? { active } : {}), ...(commissionType ? { commissionType } : {}) };
    for (const [k, v] of Object.entries(amounts)) if (v !== undefined) patch[k as keyof typeof amounts] = String(v);
    if (!Object.keys(patch).length) throw badRequest("Aucune modification.");
    const [m] = await tx.update(marketers).set(patch).where(and(eq(marketers.id, id), eq(marketers.tenantId, ctx.tenantId))).returning();
    if (!m) throw notFound("Marketeur introuvable.");
    await audit(tx, ctx, "update", "marketer", id, i);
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
    const idem = await claimIdempotency(tx, ctx.tenantId, ctx.workspaceId, "marketer.settle", i.idempotencyKey);
    if (idem.replay) return (await tx.select().from(marketerSettlements).where(eq(marketerSettlements.id, idem.resultId ?? "")))[0];
    // Verrou sur le marketeur : deux versements simultanés ne peuvent pas payer deux fois la même commission.
    await tx.execute(sql`select id from marketers where id = ${i.marketerId} for update`);
    const m = await getMarketer(tx, ctx, i.marketerId);
    const account = await getAccount(tx, ctx.tenantId, i.accountId);
    const date = i.date ?? today();
    const usd = toUsd(i.amount, await fxFor(tx, ctx.tenantId, account.currency, date));
    const remaining = (await marketerRows(tx, ctx, m.id))[0].commission_remaining;
    if (usd > remaining + 0.005) throw badRequest(`Le versement (${usd.toFixed(2)} $) dépasse la commission restant due à ${m.name} (${Math.max(0, remaining).toFixed(2)} $, calculée sur les ventes encaissées).`);
    const [s] = await tx.insert(marketerSettlements).values({ tenantId: ctx.tenantId, workspaceId: ctx.workspaceId, marketerId: m.id, accountId: account.id, amount: String(round2(i.amount)), settlementDate: date, notes: i.notes ?? null, createdBy: ctx.userId }).returning();
    const f = await recordFinTx(tx, ctx, { accountId: account.id, date, kind: "marketer_commission", amount: -i.amount, description: `Commission marketeur ${m.name}`, sourceType: "marketer_settlement", sourceId: s.id });
    await postEntry(tx, ctx, { journal: "TR", date, label: `Commission marketeur ${m.name}`, sourceType: "marketer_settlement", sourceId: s.id, lines: [{ account: "@commission", debit: f.usd }, { account: treasuryAccount(account.type), credit: f.usd }] });
    await audit(tx, ctx, "create", "marketer_settlement", s.id, { marketerId: m.id, amount: i.amount });
    await setIdempotencyResult(tx, ctx.tenantId, ctx.workspaceId, "marketer.settle", i.idempotencyKey, s.id);
    return s;
  });
}
export async function cancelSettlement(ctx: Ctx, id: string, reason: string) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [s] = await tx.select().from(marketerSettlements).where(and(eq(marketerSettlements.id, id), eq(marketerSettlements.tenantId, ctx.tenantId))).for("update");
    if (!s) throw notFound("Versement introuvable.");
    // Le versement est immuable : l'annulation est la contre-passation de sa sortie de trésorerie.
    const reversed = await tx.execute(sql`select 1 from fin_transactions where source_type = 'marketer_settlement' and source_id = ${id} and reverses_id is not null`);
    if (reversed.rows.length) throw conflict("Ce versement est déjà annulé.");
    await reverseFinTx(tx, ctx, "marketer_settlement", id);
    await reverseSourceEntries(tx, ctx, "marketer_settlement", id, "Annulation versement de commission");
    await audit(tx, ctx, "cancel", "marketer_settlement", id, { reason });
    return { ok: true };
  });
}
export async function listSettlements(ctx: Ctx) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => (await tx.execute(sql`
    select ms.id, ms.settlement_date, ms.amount, ms.notes,
      case when exists (select 1 from fin_transactions f where f.source_type = 'marketer_settlement' and f.source_id = ms.id::text and f.reverses_id is not null) then 'cancelled' else 'validated' end as status, a.currency, a.name as account_name, m.name as marketer_name
    from marketer_settlements ms join accounts a on a.id = ms.account_id join marketers m on m.id = ms.marketer_id
    where ms.tenant_id = ${ctx.tenantId} and (${ctx.role === "marketer" ? ctx.userId : null}::uuid is null or m.user_id = ${ctx.role === "marketer" ? ctx.userId : null})
    order by ms.settlement_date desc, ms.created_at desc limit 200`)).rows);
}

export const productRatesSchema = z.object({ rates: z.array(z.object({ productId: z.string().uuid(), commissionType: z.enum(["percentage", "fixed_unit"]), commissionValue: z.number().min(0) })).max(500) });
/** Remplace les règles par produit d'un marketeur. Elles valent pour les ventes à venir. */
export async function setProductRates(ctx: Ctx, id: string, i: z.infer<typeof productRatesSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const m = await getMarketer(tx, ctx, id); const before = await productRates(tx, m.id);
    if (new Set(i.rates.map((r) => r.productId)).size !== i.rates.length) throw badRequest("Un produit apparaît deux fois.");
    await tx.delete(marketerProductRates).where(eq(marketerProductRates.marketerId, m.id));
    if (i.rates.length) await tx.insert(marketerProductRates).values(i.rates.map((r) => ({ tenantId: ctx.tenantId, workspaceId: ctx.workspaceId, marketerId: m.id, productId: r.productId, commissionType: r.commissionType, commissionValue: String(r.commissionValue) })));
    await audit(tx, ctx, "update", "marketer_product_rates", m.id, { before: before.map(({ productId, commissionType, commissionValue }) => ({ productId, commissionType, commissionValue })), after: i.rates });
    return { count: i.rates.length };
  });
}
export const productRates = (tx: Tx, marketerId: string) => tx.select().from(marketerProductRates).where(eq(marketerProductRates.marketerId, marketerId));

/** Relevé du stock confié, reconstruit depuis les mouvements : l'écart avec un comptage se corrige par un inventaire. */
export async function statement(ctx: Ctx, id: string) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [summary] = await marketerRows(tx, ctx, id); if (!summary) throw notFound("Marketeur introuvable.");
    const r = await tx.execute(sql`
      select p.id, p.name, p.unit, sum(m.qty) as remaining, sum(m.qty * m.unit_cost) as value, coalesce(sum(m.qty) filter (where m.type = 'marketer_delivery_in'), 0) as delivered,
        coalesce(-sum(m.qty) filter (where m.type in ('sale', 'sale_cancel')), 0) as sold, coalesce(sum(m.qty) filter (where m.type = 'sale_return'), 0) as returned
      from stock_movements m join locations l on l.id = m.location_id join products p on p.id = m.product_id where l.marketer_id = ${id} and m.tenant_id = ${ctx.tenantId} group by p.id order by p.name`);
    const rates = await productRates(tx, id);
    return { summary, rates: rates.map((x) => ({ productId: x.productId, commissionType: x.commissionType, commissionValue: num(x.commissionValue) })), products: (r.rows as Record<string, string>[]).map((x) => {
      const v = { delivered: num(x.delivered), sold: num(x.sold), returnedByCustomers: num(x.returned), remaining: num(x.remaining) };
      return { productId: x.id, name: x.name, unit: x.unit, ...v, other: Math.round((v.remaining - v.delivered + v.sold - v.returnedByCustomers) * 1000) / 1000, value: round2(num(x.value)) };
    }) };
  });
}
