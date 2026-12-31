/**
 * Tableau de bord et rapports tabulaires.
 * Définitions (uniques pour toute l'application, pour garantir la cohérence des chiffres) :
 *  - Chiffre d'affaires = Σ (total − retours − taxes) des ventes validées, converti en USD (taux du document)
 *  - Coût des ventes (CMV) = Σ coût des lots vendus − coût des retours remis en stock
 *  - Marge brute = CA − CMV ; Marge sur coût variable = CA − coûts variables des lots vendus
 *  - Charges d'exploitation = dépenses validées non imputées à la production + pertes de stock + commissions, impôts et amortissements
 *  - Résultat net = marge brute − charges d'exploitation
 */
import { eq, sql } from "drizzle-orm";
import { tenants } from "@/db/schema";
import { withTenant, type Tx } from "@/server/db/tx";
import { forbidden, notFound, num, round2, today, type Ctx } from "@/server/lib/core";
import { FX_LABEL, lockedUntil } from "./accounting";
import { marginBreakdown } from "@/lib/cost-engine";
import { EXPENSE_CATEGORIES, FIN_KIND_LABELS } from "@/lib/format";
import { listAccounts } from "./finance";
import { expiringLots, stockLevels } from "./stock";
import { posPerformance } from "./pos";
import { centerReport, type ReportFilters } from "./analysis";
import { ACTIVITIES, REPORTS } from "@/lib/reports";
export type { ReportFilters };

type Row = Record<string, unknown>;
const n = (v: unknown) => num(v as string);

export async function periodResult(tx: Tx, tenantId: string, from: string, to: string) {
  const rev = await tx.execute(sql`
    select coalesce(sum(net_revenue / fx_rate), 0) as revenue, count(*)::int as cnt,
      coalesce(sum(cost_total), 0) as cost
    from sales where tenant_id = ${tenantId} and status = 'validated' and sale_date between ${from}::date and ${to}::date`);
  const ret = await tx.execute(sql`
    select coalesce(sum(sil.returned_qty * sil.unit_cost), 0) as ret_cost
    from sale_item_lots sil join sales s on s.id = sil.sale_id
    where s.tenant_id = ${tenantId} and s.status = 'validated' and s.sale_date between ${from}::date and ${to}::date`);
  const varc = await tx.execute(sql`
    select coalesce(sum((sil.qty - sil.returned_qty) * coalesce(
      (pr.material_cost + pr.packaging_cost + pr.labor_cost + pr.electricity_cost + pr.water_cost + pr.transport_cost) / nullif(pr.sellable_qty, 0), sil.unit_cost)), 0) as variable_cost
    from sale_item_lots sil join sales s on s.id = sil.sale_id join lots l on l.id = sil.lot_id left join productions pr on pr.id = l.production_id
    where s.tenant_id = ${tenantId} and s.status = 'validated' and s.sale_date between ${from}::date and ${to}::date`);
  const exp = await tx.execute(sql`
    select coalesce(sum(amount / fx_rate), 0) as total, coalesce(sum(amount / fx_rate) filter (where not production_related), 0) as opex
    from expenses where tenant_id = ${tenantId} and status = 'validated' and expense_date between ${from}::date and ${to}::date`);
  const loss = await tx.execute(sql`
    select coalesce(-sum(qty * unit_cost), 0) as v from stock_movements
    where tenant_id = ${tenantId} and type in ('loss', 'adjustment', 'inventory') and movement_date between ${from}::date and ${to}::date`);
  const other = (await tx.execute(sql`
    select
      (select coalesce(sum(amount / fx_rate), 0) from payments where tenant_id = ${tenantId} and party_type = 'beneficiary' and status = 'validated' and payment_date between ${from}::date and ${to}::date) as training,
      (select coalesce(sum(amount / fx_rate), 0) from fin_transactions where tenant_id = ${tenantId} and kind = 'income' and tx_date between ${from}::date and ${to}::date) as income,
      (select coalesce(-sum(amount / fx_rate), 0) from fin_transactions where tenant_id = ${tenantId} and source_type = 'marketer_settlement' and tx_date between ${from}::date and ${to}::date) as commissions,
      (select coalesce(sum(l.debit - l.credit), 0) from journal_lines l join journal_entries e on e.id = l.entry_id where l.tenant_id = ${tenantId} and e.source_type = 'tax_payment' and l.account_code like '6%' and e.entry_date between ${from}::date and ${to}::date) as taxes,
      (select coalesce(sum(l.debit - l.credit), 0) from journal_lines l join journal_entries e on e.id = l.entry_id where l.tenant_id = ${tenantId} and e.source_type = 'asset_depreciation' and l.account_code like '6%' and e.entry_date between ${from}::date and ${to}::date) as depreciation,
      (select coalesce(sum(l.credit - l.debit), 0) from journal_lines l join journal_entries e on e.id = l.entry_id where l.tenant_id = ${tenantId} and l.label = ${FX_LABEL} and e.entry_date between ${from}::date and ${to}::date) as fx`)).rows[0] as Row;
  const salesRevenue = round2(n((rev.rows[0] as Row).revenue));
  const trainingRevenue = round2(n(other.training)), otherIncome = round2(n(other.income)), commissions = round2(n(other.commissions)), taxes = round2(n(other.taxes)), fxResult = round2(n(other.fx)), depreciation = round2(n(other.depreciation));
  const revenue = salesRevenue;
  const cogs = round2(n((rev.rows[0] as Row).cost) - n((ret.rows[0] as Row).ret_cost));
  const variableCosts = round2(n((varc.rows[0] as Row).variable_cost));
  const stockLosses = round2(n((loss.rows[0] as Row).v));
  const opex = round2(n((exp.rows[0] as Row).opex) + stockLosses + commissions + taxes + depreciation);
  const base = marginBreakdown({ revenue, cogs, variableCosts, operatingExpenses: opex });
  // Le résultat net ajoute aux ventes les formations, les autres recettes et les écarts de change.
  const netResult = round2(base.netResult + trainingRevenue + otherIncome + fxResult);
  const totalIncome = round2(salesRevenue + trainingRevenue + otherIncome);
  return {
    salesCount: Number((rev.rows[0] as Row).cnt), revenue, cogs, variableCosts, expensesTotal: round2(n((exp.rows[0] as Row).total)), operatingExpenses: opex, stockLosses,
    trainingRevenue, otherIncome, commissions, taxes, fxResult, depreciation,
    ...base, totalIncome, netResult, netResultPct: totalIncome > 0 ? round2((netResult / totalIncome) * 100) : 0,
  };
}

export async function dashboard(ctx: Ctx, from: string, to: string) {
  const accountsList = await listAccounts(ctx);
  const levels = await stockLevels(ctx, {}); const alerts = levels.filter((s) => s.alert);
  const pos = await posPerformance(ctx, { from, to });
  const [t] = await withTenant(ctx.tenantId, ctx.workspaceId, (tx) => tx.select().from(tenants).where(eq(tenants.id, ctx.tenantId)));
  const expiring = await expiringLots(ctx, t?.expiryAlertDays ?? 30);
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const res = await periodResult(tx, ctx.tenantId, from, to);
    const monthStart = `${today().slice(0, 8)}01`;
    const monthRes = await periodResult(tx, ctx.tenantId, monthStart, today());
    const one = async (q: ReturnType<typeof sql>) => (await tx.execute(q)).rows as Row[];
    const [stockVal] = await one(sql`select coalesce(sum(qty * unit_cost), 0) as v from stock_movements where tenant_id = ${ctx.tenantId}`);
    const [custs] = await one(sql`select count(*)::int as c from customers where tenant_id = ${ctx.tenantId} and active`);
    const [recv] = await one(sql`select coalesce(sum(balance / fx_rate), 0) as v from sales where tenant_id = ${ctx.tenantId} and status = 'validated'`);
    const [pay] = await one(sql`select coalesce(sum((total - paid) / fx_rate), 0) as v from supplier_invoices where tenant_id = ${ctx.tenantId}`);
    const [prodTot] = await one(sql`select coalesce(sum(sellable_qty), 0) as v from productions where tenant_id = ${ctx.tenantId} and status in ('completed','quality_control','controlled') and completed_at between ${from}::date and ${to}::date`);
    const [pend] = await one(sql`select count(*)::int as c from sales where tenant_id = ${ctx.tenantId} and status = 'order'`);
    const [act] = await one(sql`select count(*)::int as c from beneficiaries where tenant_id = ${ctx.tenantId} and status = 'active'`);
    const D = today(), week = sql`date_trunc('week', ${D}::date)`;
    const [rev] = await one(sql`select coalesce(sum(net_revenue / fx_rate) filter (where sale_date = ${D}::date), 0) as d, coalesce(sum(net_revenue / fx_rate) filter (where sale_date >= ${week}), 0) as w, coalesce(sum(net_revenue / fx_rate) filter (where sale_date >= date_trunc('month', ${D}::date)), 0) as m, coalesce(sum(net_revenue / fx_rate) filter (where sale_date >= date_trunc('year', ${D}::date)), 0) as y,
      count(*) filter (where balance > 0)::int as unpaid from sales where tenant_id = ${ctx.tenantId} and status = 'validated' and sale_date <= ${D}::date`);
    const [prod] = await one(sql`select count(*) filter (where status in ('in_progress', 'waiting_materials', 'quality_control'))::int as running, count(*) filter (where status in ('completed', 'controlled') and completed_at between ${from}::date and ${to}::date)::int as done,
      count(*) filter (where status = 'cancelled' and planned_date between ${from}::date and ${to}::date)::int as cancelled, coalesce(sum(total_cost) filter (where completed_at between ${from}::date and ${to}::date and status <> 'cancelled'), 0) as cost, coalesce(sum(loss_qty) filter (where completed_at between ${from}::date and ${to}::date and status <> 'cancelled'), 0) as loss,
      avg(yield_pct) filter (where completed_at between ${from}::date and ${to}::date and status <> 'cancelled') as yield from productions where tenant_id = ${ctx.tenantId}`);
    const [flow] = await one(sql`select coalesce(sum(amount / fx_rate) filter (where amount > 0), 0) as received, coalesce(-sum(amount / fx_rate) filter (where amount < 0), 0) as spent from fin_transactions where tenant_id = ${ctx.tenantId} and kind not in ('transfer_in', 'transfer_out') and tx_date between ${from}::date and ${to}::date`);
    const [books] = await one(sql`select coalesce(sum(l.debit - l.credit) filter (where l.account_code like '6%' or l.account_code ~ '^8[1357]'), 0) as charges, coalesce(sum(l.credit - l.debit) filter (where l.account_code like '7%' or l.account_code ~ '^8[2468]'), 0) as products from journal_lines l join journal_entries e on e.id = l.entry_id where l.tenant_id = ${ctx.tenantId} and e.source_type is distinct from 'fiscal_year' and e.entry_date between ${from}::date and ${to}::date`);
    const closed = await lockedUntil(tx, ctx.tenantId);
    const salesByDay = await one(sql`select sale_date as day, sum(net_revenue / fx_rate) as revenue, count(*)::int as count from sales where tenant_id = ${ctx.tenantId} and status = 'validated' and sale_date between ${from}::date and ${to}::date group by sale_date order by sale_date`);
    const expCat = await one(sql`select category, sum(amount / fx_rate) as total from expenses where tenant_id = ${ctx.tenantId} and status = 'validated' and expense_date between ${from}::date and ${to}::date group by category order by total desc`);
    const monthly = await one(sql`
      select to_char(m, 'YYYY-MM') as month from generate_series(date_trunc('month', ${to}::date) - interval '5 months', date_trunc('month', ${to}::date), interval '1 month') m`);
    const profitByMonth = [];
    for (const m of monthly) {
      const start = `${m.month}-01`;
      const end = new Date(Date.UTC(Number(String(m.month).slice(0, 4)), Number(String(m.month).slice(5, 7)), 0)).toISOString().slice(0, 10);
      const r = await periodResult(tx, ctx.tenantId, start, end);
      profitByMonth.push({ month: m.month, revenue: r.revenue, profit: r.netResult });
    }
    const prodPerf = await one(sql`
      select p.name, sum((si.qty - si.returned_qty)) as qty, sum(si.line_total * (si.qty - si.returned_qty) / si.qty * (s.total - s.tax_total) / nullif(s.subtotal, 0) / s.fx_rate) as revenue,
        sum(si.line_total * (si.qty - si.returned_qty) / si.qty * (s.total - s.tax_total) / nullif(s.subtotal, 0) / s.fx_rate) - sum((si.qty - si.returned_qty) * si.unit_cost) as margin
      from sale_items si join sales s on s.id = si.sale_id join products p on p.id = si.product_id
      where s.tenant_id = ${ctx.tenantId} and s.status = 'validated' and s.sale_date between ${from}::date and ${to}::date group by p.id order by revenue desc limit 8`);
    const prodByDay = await one(sql`select completed_at as day, sum(sellable_qty) as qty from productions where tenant_id = ${ctx.tenantId} and status in ('completed','quality_control','controlled') and completed_at between ${from}::date and ${to}::date group by completed_at order by completed_at`);
    const stockEvo = await one(sql`
      with days as (select d::date as day from generate_series(${from}::date, ${to}::date, interval '1 day') d),
      base as (select coalesce(sum(qty * unit_cost), 0) as v from stock_movements where tenant_id = ${ctx.tenantId} and movement_date < ${from}::date),
      delta as (select movement_date as day, sum(qty * unit_cost) as v from stock_movements where tenant_id = ${ctx.tenantId} and movement_date between ${from}::date and ${to}::date group by movement_date)
      select days.day, (select v from base) + sum(coalesce(delta.v, 0)) over (order by days.day) as value from days left join delta on delta.day = days.day order by days.day`);
    const sumBy = (type: string) => accountsList.filter((a) => a.type === type).reduce((s, a) => s + a.balanceUsd, 0);
    return {
      period: { from, to },
      kpis: {
        revenue: res.revenue, expenses: res.expensesTotal, profit: res.netResult, grossMargin: res.grossMargin, contributionMargin: res.contributionMargin,
        cash: round2(sumBy("cash")), bank: round2(sumBy("bank")), mobileMoney: round2(sumBy("mobile_money")), stockValue: round2(n(stockVal.v)),
        salesCount: res.salesCount, customers: Number(custs.c), receivables: round2(n(recv.v)), payables: round2(n(pay.v)),
        stockAlerts: alerts.length, expiring: expiring.length, production: n(prodTot.v), pendingOrders: Number(pend.c), activeBeneficiaries: Number(act.c),
        revenueDay: round2(n(rev.d)), revenueWeek: round2(n(rev.w)), revenueMonth: round2(n(rev.m)), revenueYear: round2(n(rev.y)), unpaidInvoices: Number(rev.unpaid),
        productionsRunning: Number(prod.running), productionsDone: Number(prod.done), productionsCancelled: Number(prod.cancelled), productionCost: round2(n(prod.cost)), productionLoss: n(prod.loss), productionYield: prod.yield == null ? null : round2(n(prod.yield)),
        received: round2(n(flow.received)), spent: round2(n(flow.spent)), outOfStock: levels.filter((s) => s.totalQty <= 0).length, rawMaterials: round2(levels.filter((s) => s.kind === "raw_material").reduce((s, x) => s + x.value, 0)),
      },
      accounting: { charges: round2(n(books.charges)), products: round2(n(books.products)), result: round2(n(books.products) - n(books.charges)), closedUntil: closed,
      },
      margins: res,
      profitObjective: { monthlyTarget: num(t?.profitTarget), monthResult: monthRes.netResult, monthRevenue: monthRes.revenue },
      alerts: alerts.slice(0, 8), expiringLots: expiring.slice(0, 8),
      charts: {
        salesByDay: salesByDay.map((x) => ({ day: String(x.day).slice(0, 10), revenue: round2(n(x.revenue)), count: x.count })),
        expensesByCategory: expCat.map((x) => ({ category: EXPENSE_CATEGORIES[String(x.category)] ?? String(x.category), total: round2(n(x.total)) })),
        profitByMonth,
        productPerformance: prodPerf.map((x) => ({ name: x.name, revenue: round2(n(x.revenue)), margin: round2(n(x.margin)), qty: n(x.qty) })),
        posPerformance: pos.map((p) => ({ name: p.name, revenue: p.revenueUsd, margin: p.marginUsd })),
        productionByDay: prodByDay.map((x) => ({ day: String(x.day).slice(0, 10), qty: n(x.qty) })),
        stockEvolution: stockEvo.map((x) => ({ day: String(x.day).slice(0, 10), value: round2(n(x.value)) })),
      },
    };
  });
}

// ───────────── Rapports tabulaires ─────────────
export type ReportColumn = { key: string; label: string; type: "text" | "money" | "num" | "date" };
export type ReportData = { type: string; title: string; subtitle: string; columns: ReportColumn[]; rows: Row[]; totals?: Row; /** Devise des colonnes « money » (USD par défaut). */ currency?: string };

export const REPORT_TYPES = REPORTS.map((r) => r.key);
const C = (key: string, label: string, type: ReportColumn["type"] = "text"): ReportColumn => ({ key, label, type });

/** Rappelle les filtres dans l'en-tête, pour qu'un document exporté se lise seul. */
async function describeFilters(tx: Tx, ctx: Ctx, allowed: string[], f: ReportFilters) {
  const out: string[] = [];
  if (f.productId && allowed.includes("product")) out.push(`produit : ${((await tx.execute(sql`select name from products where id = ${f.productId}`)).rows[0] as Row | undefined)?.name ?? "inconnu"}`);
  if (f.posId && allowed.includes("pos")) out.push(`établissement : ${f.posId === "warehouse" ? "entrepôt / comptoir" : ((await tx.execute(sql`select name from points_of_sale where id = ${f.posId}`)).rows[0] as Row | undefined)?.name ?? "inconnu"}`);
  if (f.activity && allowed.includes("activity")) out.push(`activité : ${ACTIVITIES[f.activity]}`);
  return out.length ? ` — ${out.join(", ")}` : "";
}

export async function buildReport(ctx: Ctx, type: string, from: string, to: string, f: ReportFilters = {}): Promise<ReportData> {
  const def = REPORTS.find((r) => r.key === type); if (!def) throw notFound("Type de rapport inconnu.");
  if (!def.perms.some((p) => ctx.permissions.includes(p))) throw forbidden("Ce rapport demande un droit que votre rôle n'a pas.");
  const fr = (d: string) => d.split("-").reverse().join("/");
  const when = def.now ? `Situation au ${fr(today())}` : `Période du ${fr(from)} au ${fr(to)}`;
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const applied = await describeFilters(tx, ctx, def.filters, f);
    const subtitle = `${when} — montants en ${f.currency && def.filters.includes("currency") ? `${f.currency}, sans conversion` : "USD (devise de base) sauf mention contraire"}${applied}`;
    const base = { type, title: def.label, subtitle };
    const cur = (col: string) => (f.currency ? sql`and ${sql.raw(col)} = ${f.currency}` : sql``), product = (col: string) => (f.productId ? sql`and ${sql.raw(col)} = ${f.productId}` : sql``);
    const usd = f.currency ? sql`1` : sql`s.fx_rate`;
    const own = await centerReport(tx, ctx, type, from, to, f, base); if (own) return own;
    const q = async (s: ReturnType<typeof sql>) => (await tx.execute(s)).rows as Row[];
    const sumRows = (rows: Row[], keys: string[]) => Object.fromEntries(keys.map((k) => [k, round2(rows.reduce((s, r) => s + n(r[k]), 0))]));
    switch (type) {
      case "summary": {
        const r = await periodResult(tx, ctx.tenantId, from, to);
        const [prod] = await q(sql`select coalesce(sum(sellable_qty),0) as v, count(*)::int as c from productions where tenant_id = ${ctx.tenantId} and status in ('completed','quality_control','controlled') and completed_at between ${from}::date and ${to}::date`);
        const rows: Row[] = [
          { indicator: "Nombre de ventes", value: r.salesCount, kind: "num" }, { indicator: "Chiffre d'affaires net", value: r.revenue, kind: "money" },
          { indicator: "Coût des ventes", value: r.cogs, kind: "money" }, { indicator: "Marge brute", value: r.grossMargin, kind: "money" },
          { indicator: "Marge sur coût variable", value: r.contributionMargin, kind: "money" }, { indicator: "Dépenses totales", value: r.expensesTotal, kind: "money" },
          { indicator: "Charges d'exploitation (hors imputées à la production, pertes incluses)", value: r.operatingExpenses, kind: "money" }, { indicator: "Résultat net", value: r.netResult, kind: "money" },
          { indicator: "Productions terminées", value: Number(prod.c), kind: "num" }, { indicator: "Quantité produite commercialisable", value: n(prod.v), kind: "num" },
        ];
        return { ...base, columns: [C("indicator", "Indicateur"), C("value", "Valeur", "num")], rows };
      }
      case "sales": {
        const rows = await q(sql`
          select s.sale_date as date, coalesce(s.invoice_number, s.number) as number, coalesce(c.name, 'Comptoir') as customer, coalesce(p.name, 'Entrepôt') as pos, s.status,
            round(s.total / ${usd}, 2) as total_usd, round(s.returned_total / ${usd}, 2) as returned_usd, round((s.tax_total - s.returned_tax) / ${usd}, 2) as tax_usd, round(s.net_revenue / ${usd}, 2) as net_usd,
            round(s.paid / ${usd}, 2) as paid_usd, round(s.balance / ${usd}, 2) as balance_usd
          from sales s left join customers c on c.id = s.customer_id left join points_of_sale p on p.id = s.pos_id
          where s.tenant_id = ${ctx.tenantId} and s.status in ('validated','cancelled') and s.sale_date between ${from}::date and ${to}::date ${cur("s.currency")} ${f.posId === "warehouse" ? sql`and s.pos_id is null` : f.posId ? sql`and s.pos_id = ${f.posId}` : sql``} order by s.sale_date, s.number`);
        const valid = rows.filter((r) => r.status === "validated");
        return { ...base, currency: f.currency, columns: [C("date", "Date", "date"), C("number", "Facture"), C("customer", "Client"), C("pos", "Point de vente"), C("status", "Statut"), C("total_usd", "Total", "money"), C("returned_usd", "Retours", "money"), C("tax_usd", "Taxes", "money"), C("net_usd", "Net hors taxes", "money"), C("paid_usd", "Payé", "money"), C("balance_usd", "Reste dû", "money")], rows, totals: { number: "TOTAL (ventes validées)", ...sumRows(valid, ["total_usd", "returned_usd", "tax_usd", "net_usd", "paid_usd", "balance_usd"]) } };
      }
      case "purchases": {
        const rows = await q(sql`
          select rc.receipt_date as date, rc.number, s.name as supplier, p.name as product, i.qty, round(i.unit_price / ${f.currency ? sql`1` : sql`o.fx_rate`}, 4) as unit_usd, round(i.qty * i.unit_price / ${f.currency ? sql`1` : sql`o.fx_rate`}, 2) as amount_usd
          from purchase_receipt_items i join purchase_receipts rc on rc.id = i.receipt_id join purchase_orders o on o.id = rc.order_id join suppliers s on s.id = rc.supplier_id join products p on p.id = i.product_id
          where rc.tenant_id = ${ctx.tenantId} and rc.receipt_date between ${from}::date and ${to}::date ${cur("o.currency")} ${product("i.product_id")} order by rc.receipt_date, rc.number`);
        return { ...base, currency: f.currency, columns: [C("date", "Date", "date"), C("number", "Réception"), C("supplier", "Fournisseur"), C("product", "Produit"), C("qty", "Quantité", "num"), C("unit_usd", "Prix unitaire", "money"), C("amount_usd", "Montant", "money")], rows, totals: { number: "TOTAL", ...sumRows(rows, ["amount_usd"]) } };
      }
      case "stock": {
        const lv = await stockLevels(ctx, {});
        const rows: Row[] = lv.map((x) => ({ product: x.name, sku: x.sku, kind: x.kind, warehouse: x.warehouseQty, pos: x.posQty, total: x.totalQty, min: x.minStock, value: x.value, status: x.alert ? "ALERTE" : "OK" }));
        return { ...base, columns: [C("product", "Produit"), C("sku", "SKU"), C("kind", "Type"), C("warehouse", "Entrepôt", "num"), C("pos", "Points de vente", "num"), C("total", "Total", "num"), C("min", "Seuil", "num"), C("value", "Valeur", "money"), C("status", "État")], rows, totals: { product: "TOTAL", ...sumRows(rows, ["value"]) } };
      }
      case "production": {
        const rows = await q(sql`
          select pr.completed_at as date, pr.number, pr.lot_number, p.name as product, pr.planned_qty as planned, pr.obtained_qty as obtained, pr.sellable_qty as sellable, pr.loss_qty as loss, pr.yield_pct as yield,
            round(pr.total_cost, 2) as total_cost, round(pr.unit_cost, 4) as unit_cost, pr.status
          from productions pr join products p on p.id = pr.product_id
          where pr.tenant_id = ${ctx.tenantId} and pr.status not in ('draft','planned','waiting_materials','cancelled') and coalesce(pr.completed_at, pr.planned_date) between ${from}::date and ${to}::date ${product("pr.product_id")} order by pr.completed_at, pr.number`);
        return { ...base, columns: [C("date", "Date", "date"), C("number", "N°"), C("lot_number", "Lot"), C("product", "Produit"), C("planned", "Prévu", "num"), C("obtained", "Obtenu", "num"), C("sellable", "Commercialisable", "num"), C("loss", "Pertes", "num"), C("yield", "Rendement %", "num"), C("total_cost", "Coût total", "money"), C("unit_cost", "Coût unitaire", "money"), C("status", "Statut")], rows, totals: { number: "TOTAL", ...sumRows(rows, ["sellable", "loss", "total_cost"]) } };
      }
      case "losses": {
        const rows = await q(sql`
          select m.movement_date as date, p.name as product, l.lot_number, m.type, m.qty, round(m.qty * m.unit_cost, 2) as value, m.reason
          from stock_movements m join products p on p.id = m.product_id join lots l on l.id = m.lot_id
          where m.tenant_id = ${ctx.tenantId} and m.type in ('loss','adjustment','inventory') and m.qty < 0 and m.movement_date between ${from}::date and ${to}::date ${product("m.product_id")} order by m.movement_date`);
        return { ...base, columns: [C("date", "Date", "date"), C("product", "Produit"), C("lot_number", "Lot"), C("type", "Type"), C("qty", "Quantité", "num"), C("value", "Valeur", "money"), C("reason", "Motif")], rows, totals: { product: "TOTAL", ...sumRows(rows, ["value"]) } };
      }
      case "finance": {
        const rows = (await q(sql`
          select t.tx_date as date, t.reference, a.name as account, t.kind, t.amount, t.currency, t.description
          from fin_transactions t join accounts a on a.id = t.account_id
          where t.tenant_id = ${ctx.tenantId} and t.tx_date between ${from}::date and ${to}::date ${cur("t.currency")} order by t.tx_date, t.created_at`)).map((r) => ({ ...r, kind: FIN_KIND_LABELS[String(r.kind)] ?? r.kind }));
        return { ...base, subtitle, columns: [C("date", "Date", "date"), C("reference", "Référence"), C("account", "Compte"), C("kind", "Nature"), C("amount", "Montant", "num"), C("currency", "Devise"), C("description", "Description")], rows };
      }
      case "customers": {
        const rows = await q(sql`
          select c.code, c.name, c.phone, count(s.id)::int as sales, coalesce(sum((s.total - s.returned_total) / s.fx_rate), 0) as purchases_usd, coalesce(sum(s.balance / s.fx_rate), 0) as balance_usd
          from customers c left join sales s on s.customer_id = c.id and s.status = 'validated' and s.sale_date between ${from}::date and ${to}::date
          where c.tenant_id = ${ctx.tenantId} group by c.id order by purchases_usd desc`);
        return { ...base, columns: [C("code", "Code"), C("name", "Client"), C("phone", "Téléphone"), C("sales", "Ventes", "num"), C("purchases_usd", "Achats", "money"), C("balance_usd", "Solde dû", "money")], rows, totals: { name: "TOTAL", ...sumRows(rows, ["purchases_usd", "balance_usd"]) } };
      }
      case "suppliers": {
        const rows = await q(sql`
          select s.code, s.name, count(i.id)::int as invoices, coalesce(sum(i.total / i.fx_rate), 0) as billed_usd, coalesce(sum((i.total - i.paid) / i.fx_rate), 0) as due_usd
          from suppliers s left join supplier_invoices i on i.supplier_id = s.id and i.invoice_date between ${from}::date and ${to}::date
          where s.tenant_id = ${ctx.tenantId} group by s.id order by billed_usd desc`);
        return { ...base, columns: [C("code", "Code"), C("name", "Fournisseur"), C("invoices", "Factures", "num"), C("billed_usd", "Facturé", "money"), C("due_usd", "Reste à payer", "money")], rows, totals: { name: "TOTAL", ...sumRows(rows, ["billed_usd", "due_usd"]) } };
      }
      case "pos": {
        const perf = await posPerformance(ctx, { from, to });
        const rows: Row[] = perf.map((p) => ({ rank: p.rank, name: p.name, delivered: p.delivered, sold: p.sold, returned: p.returned, remaining: p.remaining, revenue: p.revenueUsd, margin: p.marginUsd, rotation: p.rotationPct }));
        return { ...base, columns: [C("rank", "Rang", "num"), C("name", "Point de vente"), C("delivered", "Livré", "num"), C("sold", "Vendu", "num"), C("returned", "Retourné", "num"), C("remaining", "Stock restant", "num"), C("revenue", "CA", "money"), C("margin", "Marge", "money"), C("rotation", "Rotation %", "num")], rows, totals: { name: "TOTAL", ...sumRows(rows, ["revenue", "margin"]) } };
      }
      case "traceability": {
        const rows = await q(sql`
          select l.lot_number, p.name as product, l.kind, coalesce(s.name, pr.responsible_name, '—') as origin, l.received_at as date, l.expiry_date as expiry, l.initial_qty as produced,
            coalesce((select sum(sil.qty - sil.returned_qty) from sale_item_lots sil join sales sa on sa.id = sil.sale_id where sil.lot_id = l.id and sa.status = 'validated'), 0) as sold,
            coalesce((select sum(m.qty) from stock_movements m where m.lot_id = l.id), 0) as remaining, l.quality_status as quality
          from lots l join products p on p.id = l.product_id left join suppliers s on s.id = l.supplier_id left join productions pr on pr.id = l.production_id
          where l.tenant_id = ${ctx.tenantId} and l.received_at between ${from}::date and ${to}::date ${product("l.product_id")} order by l.received_at, l.lot_number`);
        return { ...base, columns: [C("lot_number", "Lot"), C("product", "Produit"), C("kind", "Origine du lot"), C("origin", "Fournisseur / responsable"), C("date", "Date", "date"), C("expiry", "Péremption", "date"), C("produced", "Qté initiale", "num"), C("sold", "Vendu", "num"), C("remaining", "Restant", "num"), C("quality", "Qualité")], rows };
      }
      case "training": {
        const rows = await q(sql`
          select b.code, b.full_name as name, coalesce(p.name, '—') as program, b.status, b.agreed_fee as fee, b.currency,
            coalesce((select sum(pay.amount) from payments pay where pay.beneficiary_id = b.id and pay.status = 'validated'), 0) as paid,
            (select count(*)::int from attendances a join training_sessions s on s.id = a.session_id where a.beneficiary_id = b.id and a.present and s.session_date between ${from}::date and ${to}::date) as attended
          from beneficiaries b left join programs p on p.id = b.program_id where b.tenant_id = ${ctx.tenantId} order by b.created_at`);
        return { ...base, subtitle: `${subtitle} — frais dans la devise du dossier`, columns: [C("code", "Code"), C("name", "Bénéficiaire"), C("program", "Programme"), C("status", "Statut"), C("fee", "Frais convenus", "num"), C("currency", "Devise"), C("paid", "Payé", "num"), C("attended", "Séances suivies", "num")], rows };
      }
      default:
        throw new Error(`Type de rapport inconnu : ${type}`);
    }
  });
}

// ───────────── Recherche globale ─────────────
export async function globalSearch(ctx: Ctx, term: string) {
  const like = `%${term}%`, own = ctx.role === "marketer"; // un marketeur ne retrouve que ses clients et ses ventes
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const p = ctx.permissions;
    const out: { type: string; label: string; sub?: string; href: string }[] = [];
    const run = async (perm: string, s: ReturnType<typeof sql>, map: (r: Row) => { type: string; label: string; sub?: string; href: string }) => {
      if (!p.includes(perm)) return;
      for (const r of (await tx.execute(s)).rows as Row[]) out.push(map(r));
    };
    await run("products.view", sql`select id, name, sku from products where tenant_id = ${ctx.tenantId} and (name ilike ${like} or sku ilike ${like}) limit 5`, (r) => ({ type: "Produit", label: String(r.name), sub: String(r.sku), href: "/produits" }));
    await run("customers.view", sql`select id, name, phone from customers where tenant_id = ${ctx.tenantId} and (${!own} or created_by = ${ctx.userId} or exists (select 1 from sales s where s.customer_id = customers.id and s.seller_id = ${ctx.userId})) and (name ilike ${like} or phone ilike ${like} or code ilike ${like}) limit 5`, (r) => ({ type: "Client", label: String(r.name), sub: String(r.phone ?? ""), href: `/clients/${r.id}` }));
    await run("suppliers.view", sql`select id, name from suppliers where tenant_id = ${ctx.tenantId} and (name ilike ${like} or code ilike ${like}) limit 5`, (r) => ({ type: "Fournisseur", label: String(r.name), href: `/fournisseurs` }));
    await run("sales.view", sql`select id, number, invoice_number from sales where tenant_id = ${ctx.tenantId} and (${!own} or seller_id = ${ctx.userId}) and (number ilike ${like} or invoice_number ilike ${like}) limit 5`, (r) => ({ type: "Vente", label: String(r.invoice_number ?? r.number), href: `/ventes/${r.id}` }));
    await run("traceability.view", sql`select l.id, l.lot_number, p.name from lots l join products p on p.id = l.product_id where l.tenant_id = ${ctx.tenantId} and (l.lot_number ilike ${like} or l.supplier_lot_ref ilike ${like}) limit 5`, (r) => ({ type: "Lot", label: String(r.lot_number), sub: String(r.name), href: `/tracabilite/${r.id}` }));
    await run("production.view", sql`select id, number, lot_number from productions where tenant_id = ${ctx.tenantId} and (number ilike ${like} or lot_number ilike ${like}) limit 5`, (r) => ({ type: "Production", label: String(r.number), sub: String(r.lot_number ?? ""), href: `/production/${r.id}` }));
    await run("training.view", sql`select id, full_name, code from beneficiaries where tenant_id = ${ctx.tenantId} and (full_name ilike ${like} or code ilike ${like}) limit 5`, (r) => ({ type: "Bénéficiaire", label: String(r.full_name), sub: String(r.code), href: `/accompagnements` }));
    return out;
  });
}
