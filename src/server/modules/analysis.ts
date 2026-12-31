/**
 * Analyse des ventes avec filtres, et rapports du centre de rapports.
 * Tout part d'une seule lecture (`saleLines`) : le chiffre d'affaires hors taxes de chaque vente est réparti entre ses lots,
 * donc chaque ventilation (jour, produit, client, commercial…) retombe sur le même total que le tableau de bord.
 */
import { sql, type SQL } from "drizzle-orm";
import { withTenant, type Tx } from "@/server/db/tx";
import { num, round2, today, type Ctx } from "@/server/lib/core";
import { ACTIVITIES } from "@/lib/reports";
import { FIN_KIND_LABELS } from "@/lib/format";
import { buildForecast } from "./budget";
import type { ReportColumn, ReportData } from "./reports";

type Row = Record<string, unknown>;
export type ReportFilters = { productId?: string; /** identifiant, ou « warehouse » pour les ventes sans point de vente */ posId?: string; activity?: string; currency?: string };
const n = (v: unknown) => num(v as string);
const C = (key: string, label: string, type: ReportColumn["type"] = "text"): ReportColumn => ({ key, label, type });
const and = (parts: (SQL | false | undefined | "")[]) => sql.join(parts.filter(Boolean) as SQL[], sql` and `);

/** Lignes de vente par lot, nettes des retours et des taxes. Avec une devise choisie : montants d'origine, sans conversion. */
function saleLines(tenantId: string, from: string, to: string, f: ReportFilters) {
  const money = f.currency ? sql`1` : sql`s.fx_rate`, cost = f.currency ? sql`s.fx_rate` : sql`1`;
  return sql`(select * from (
    select s.id as sale_id, s.sale_date, s.customer_id, s.seller_name, s.pos_id, il.product_id, case when l.production_id is null then 'resale' else 'production' end as activity, il.qty - il.returned_qty as qty,
      s.net_revenue / ${money} * w.weight / nullif(sum(w.weight) over (partition by s.id), 0) as revenue, (il.qty - il.returned_qty) * il.unit_cost * ${cost} as cost
    from sales s join sale_item_lots il on il.sale_id = s.id join sale_items si on si.id = il.sale_item_id join lots l on l.id = il.lot_id
      cross join lateral (select (si.line_total + si.tax_added - si.tax_amount) / nullif(si.qty, 0) * (il.qty - il.returned_qty) as weight) w
    where s.tenant_id = ${tenantId} and s.status = 'validated' and s.sale_date between ${from}::date and ${to}::date ${f.currency ? sql`and s.currency = ${f.currency}` : sql``}
      ${f.posId === "warehouse" ? sql`and s.pos_id is null` : f.posId ? sql`and s.pos_id = ${f.posId}` : sql``}
  ) z where ${and([sql`true`, f.productId && sql`z.product_id = ${f.productId}`, f.activity && sql`z.activity = ${f.activity}`])}) x`;
}

type Dimension = "day" | "month" | "year" | "product" | "customer" | "seller" | "pos" | "activity";
const DIM: Record<Dimension, { label: string; type?: ReportColumn["type"]; join?: SQL; key: SQL; order?: SQL }> = {
  day: { label: "Date", type: "date", key: sql`x.sale_date::text`, order: sql`1` },
  month: { label: "Mois", key: sql`to_char(x.sale_date, 'YYYY-MM')`, order: sql`1` },
  year: { label: "Année", key: sql`to_char(x.sale_date, 'YYYY')`, order: sql`1` },
  product: { label: "Produit", join: sql`join products d on d.id = x.product_id`, key: sql`d.name` },
  customer: { label: "Client", join: sql`left join customers d on d.id = x.customer_id`, key: sql`coalesce(d.name, 'Clients comptoir')` },
  seller: { label: "Commercial", key: sql`coalesce(x.seller_name, 'Non précisé')` },
  pos: { label: "Point de vente", join: sql`left join points_of_sale d on d.id = x.pos_id`, key: sql`coalesce(d.name, 'Entrepôt / comptoir')` },
  activity: { label: "Activité", key: sql`x.activity` },
};
async function group(tx: Tx, tenantId: string, from: string, to: string, f: ReportFilters, dim: Dimension) {
  const { join, key, order } = DIM[dim];
  // Produits et clients : deux fiches du même nom restent séparées.
  const id = dim === "product" ? sql`x.product_id` : dim === "customer" ? sql`x.customer_id` : dim === "pos" ? sql`x.pos_id` : sql`null::uuid`;
  const rows = (await tx.execute(sql`select ${key} as name, ${id} as id, count(distinct x.sale_id)::int as sales, sum(x.qty) as qty, sum(x.revenue) as revenue, sum(x.cost) as cost from ${saleLines(tenantId, from, to, f)} ${join ?? sql``} group by 1, 2 order by ${order ?? sql`revenue desc nulls last`}`)).rows as Row[];
  return rows.map((r) => {
    const revenue = round2(n(r.revenue)), cost = round2(n(r.cost)), margin = round2(n(r.revenue) - n(r.cost));
    return { name: dim === "activity" ? ACTIVITIES[String(r.name)] : String(r.name), sales: Number(r.sales), qty: n(r.qty), revenue, cost, margin, marginPct: revenue > 0 ? round2((margin / revenue) * 100) : 0 };
  });
}

/** Formations encaissées : une activité à part, sans coût de marchandise. */
async function trainingRevenue(tx: Tx, tenantId: string, from: string, to: string, currency?: string) {
  const r = await tx.execute(sql`select coalesce(sum(amount / ${currency ? sql`1` : sql`fx_rate`}), 0) as v, count(*)::int as c from payments where tenant_id = ${tenantId} and party_type = 'beneficiary' and status = 'validated' and payment_date between ${from}::date and ${to}::date ${currency ? sql`and currency = ${currency}` : sql``}`);
  const row = r.rows[0] as Row; return { revenue: round2(n(row.v)), count: Number(row.c) };
}

export async function analysis(ctx: Ctx, from: string, to: string, f: ReportFilters) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const by = (d: Dimension) => group(tx, ctx.tenantId, from, to, f, d);
    const byProduct = await by("product"), byActivity = await by("activity"), byPos = await by("pos"), bySeller = await by("seller"), byDay = await by("day");
    if (!f.productId && !f.posId && !f.activity) {
      const x = await trainingRevenue(tx, ctx.tenantId, from, to, f.currency);
      if (x.count) byActivity.push({ name: "Formations et accompagnements (encaissé)", sales: x.count, qty: 0, revenue: x.revenue, cost: 0, margin: x.revenue, marginPct: x.revenue > 0 ? 100 : 0 });
    }
    const [c] = (await tx.execute(sql`select count(distinct x.sale_id)::int as sales, coalesce(sum(x.qty), 0) as qty, coalesce(sum(x.revenue), 0) as revenue, coalesce(sum(x.cost), 0) as cost from ${saleLines(ctx.tenantId, from, to, f)}`)).rows as Row[];
    const revenue = round2(n(c.revenue)), cost = round2(n(c.cost)), margin = round2(n(c.revenue) - n(c.cost));
    return { currency: f.currency ?? "USD", totals: { revenue, cost, margin, marginPct: revenue > 0 ? round2((margin / revenue) * 100) : 0, qty: n(c.qty), sales: Number(c.sales) }, byDay, byProduct: byProduct.slice(0, 15), byActivity, byPos, bySeller };
  });
}

const SALES_BY: Record<string, Dimension> = { sales_day: "day", sales_month: "month", sales_year: "year", sales_product: "product", sales_customer: "customer", sales_seller: "seller", sales_pos: "pos", activity: "activity" };
/** Rapports construits ici ; `null` si le rapport appartient à `reports.ts`. */
export async function centerReport(tx: Tx, ctx: Ctx, type: string, from: string, to: string, f: ReportFilters, base: Pick<ReportData, "type" | "title" | "subtitle">): Promise<ReportData | null> {
  const id = ctx.tenantId, q = async (s: SQL) => (await tx.execute(s)).rows as Row[], currency = f.currency ?? "USD";
  const sum = (rows: Row[], keys: string[]) => Object.fromEntries(keys.map((k) => [k, round2(rows.reduce((s, r) => s + n(r[k]), 0))]));
  const cur = (col: string) => (f.currency ? sql`and ${sql.raw(col)} = ${f.currency}` : sql``);
  const period = (col: string) => sql`${sql.raw(col)} between ${from}::date and ${to}::date`;
  const product = (col: string) => (f.productId ? sql`and ${sql.raw(col)} = ${f.productId}` : sql``);

  const dim = SALES_BY[type];
  if (dim) {
    const rows: Row[] = await group(tx, id, from, to, f, dim);
    if (type === "activity") { const x = await trainingRevenue(tx, id, from, to, f.currency); if (x.count) rows.push({ name: "Formations et accompagnements (encaissé)", sales: x.count, qty: null, revenue: x.revenue, cost: null, margin: x.revenue, marginPct: null }); }
    return { ...base, currency, columns: [C("name", DIM[dim].label, DIM[dim].type), C("sales", type === "activity" ? "Opérations" : "Ventes", "num"), C("qty", "Quantité", "num"), C("revenue", "Chiffre d'affaires net", "money"), C("cost", "Coût des ventes", "money"), C("margin", "Marge brute", "money"), C("marginPct", "Marge %", "num")], rows,
      // Une vente de deux produits compte dans deux lignes : le nombre de ventes ne s'additionne que par période.
      totals: { ...(DIM[dim].type === "date" ? {} : { name: "TOTAL" }), ...sum(rows, ["revenue", "cost", "margin", ...(["day", "month", "year"].includes(dim) ? ["sales"] : [])]) } };
  }
  const finRows = async (sign: SQL) => (await q(sql`select t.tx_date as date, t.reference, a.name as account, t.kind, abs(t.amount) as amount, t.currency, round(abs(t.amount) / t.fx_rate, 2) as usd, t.description
    from fin_transactions t join accounts a on a.id = t.account_id where t.tenant_id = ${id} and ${sign} and t.kind not in ('transfer_in', 'transfer_out') and ${period("t.tx_date")} ${cur("t.currency")} order by t.tx_date, t.created_at`)).map((r) => ({ ...r, kind: FIN_KIND_LABELS[String(r.kind)] ?? r.kind }));
  const FIN = [C("date", "Date", "date"), C("reference", "Référence"), C("account", "Compte"), C("kind", "Nature"), C("description", "Description"), C("amount", "Montant", "num"), C("currency", "Devise"), C("usd", "Équivalent USD", "money")];
  switch (type) {
    case "consumption": {
      const rows = await q(sql`select m.movement_date as date, pr.number, fp.name as made, p.name as material, l.lot_number, sum(-m.qty) as qty, p.unit, round(sum(-m.qty * m.unit_cost), 2) as value
        from stock_movements m join products p on p.id = m.product_id join lots l on l.id = m.lot_id left join productions pr on pr.id::text = m.source_id left join products fp on fp.id = pr.product_id
        where m.tenant_id = ${id} and m.type = 'production_out' and ${period("m.movement_date")} ${f.productId ? sql`and (m.product_id = ${f.productId} or pr.product_id = ${f.productId})` : sql``} group by 1, 2, 3, 4, 5, 7 order by 1, 2, 4`);
      return { ...base, columns: [C("date", "Date", "date"), C("number", "Production"), C("made", "Produit fabriqué"), C("material", "Matière"), C("lot_number", "Lot"), C("qty", "Quantité", "num"), C("unit", "Unité"), C("value", "Valeur", "money")], rows, totals: { number: "TOTAL", ...sum(rows, ["value"]) } };
    }
    case "movements": {
      const rows = await q(sql`select m.movement_date as date, m.reference, m.type, p.name as product, l.lot_number, loc.name as location, m.qty, p.unit, round(m.qty * m.unit_cost, 2) as value, m.reason
        from stock_movements m join products p on p.id = m.product_id join lots l on l.id = m.lot_id join locations loc on loc.id = m.location_id
        where m.tenant_id = ${id} and ${period("m.movement_date")} ${product("m.product_id")} ${f.posId === "warehouse" ? sql`and loc.pos_id is null` : f.posId ? sql`and loc.pos_id = ${f.posId}` : sql``} order by m.movement_date, m.created_at`);
      return { ...base, columns: [C("date", "Date", "date"), C("reference", "Référence"), C("type", "Opération"), C("product", "Produit"), C("lot_number", "Lot"), C("location", "Lieu"), C("qty", "Quantité", "num"), C("unit", "Unité"), C("value", "Valeur", "money"), C("reason", "Motif")], rows, totals: { reference: "VARIATION", ...sum(rows, ["value"]) } };
    }
    case "inventories": {
      const rows = await q(sql`select i.inventory_date as date, i.number, loc.name as location, p.name as product, l.lot_number, it.system_qty, it.counted_qty, it.diff, p.unit
        from inventory_items it join inventories i on i.id = it.inventory_id join products p on p.id = it.product_id join lots l on l.id = it.lot_id join locations loc on loc.id = i.location_id
        where i.tenant_id = ${id} and ${period("i.inventory_date")} ${product("it.product_id")} ${f.posId === "warehouse" ? sql`and loc.pos_id is null` : f.posId ? sql`and loc.pos_id = ${f.posId}` : sql``} order by i.inventory_date, i.number, p.name`);
      return { ...base, columns: [C("date", "Date", "date"), C("number", "Inventaire"), C("location", "Lieu"), C("product", "Produit"), C("lot_number", "Lot"), C("system_qty", "Attendu", "num"), C("counted_qty", "Compté", "num"), C("diff", "Écart", "num"), C("unit", "Unité")], rows };
    }
    case "shortage": {
      const rows = await q(sql`select p.sku, p.name, p.unit, p.min_stock, coalesce(s.qty, 0) as qty, greatest(p.min_stock - coalesce(s.qty, 0), 0) as missing, case when coalesce(s.qty, 0) <= 0 then 'Rupture' else 'Stock bas' end as state
        from products p left join (select product_id, sum(qty) as qty from stock_movements where tenant_id = ${id} group by product_id) s on s.product_id = p.id
        where p.tenant_id = ${id} and p.active and (coalesce(s.qty, 0) <= 0 or coalesce(s.qty, 0) <= p.min_stock) order by state, p.name`);
      return { ...base, columns: [C("sku", "SKU"), C("name", "Produit"), C("state", "État"), C("qty", "Disponible", "num"), C("min_stock", "Seuil", "num"), C("missing", "Manque pour atteindre le seuil", "num"), C("unit", "Unité")], rows };
    }
    case "expired": {
      const rows = await q(sql`select l.lot_number, p.name as product, l.expiry_date as expiry, l.expiry_date - ${today()}::date as days, s.qty, p.unit, round(s.qty * l.unit_cost, 2) as value, case when l.expiry_date < ${today()}::date then 'Périmé' else 'À écouler' end as state
        from lots l join products p on p.id = l.product_id join (select lot_id, sum(qty) as qty from stock_movements where tenant_id = ${id} group by lot_id having sum(qty) > 0) s on s.lot_id = l.id
        where l.tenant_id = ${id} and l.expiry_date is not null and l.expiry_date <= ${today()}::date + (select expiry_alert_days from tenants where id = ${id}) ${product("l.product_id")} order by l.expiry_date`);
      return { ...base, columns: [C("lot_number", "Lot"), C("product", "Produit"), C("state", "État"), C("expiry", "Péremption", "date"), C("days", "Jours restants", "num"), C("qty", "En stock", "num"), C("unit", "Unité"), C("value", "Valeur", "money")], rows, totals: { lot_number: "TOTAL", ...sum(rows, ["value"]) } };
    }
    case "treasury": {
      const rows = await q(sql`select a.name, a.type, a.currency, a.opening_balance + coalesce(sum(t.amount) filter (where t.tx_date < ${from}::date), 0) as opening, coalesce(sum(t.amount) filter (where t.amount > 0 and ${period("t.tx_date")}), 0) as received, coalesce(-sum(t.amount) filter (where t.amount < 0 and ${period("t.tx_date")}), 0) as spent
        from accounts a left join fin_transactions t on t.account_id = a.id where a.tenant_id = ${id} ${cur("a.currency")} group by a.id order by a.type, a.name`);
      const types: Record<string, string> = { cash: "Caisse", bank: "Banque", mobile_money: "Mobile Money" };
      return { ...base, subtitle: `${base.subtitle.split(" — ")[0]} — chaque compte dans sa devise ; transferts compris`, columns: [C("name", "Compte"), C("type", "Type"), C("currency", "Devise"), C("opening", "Solde au départ", "num"), C("received", "Entrées", "num"), C("spent", "Sorties", "num"), C("closing", "Solde à la fin", "num")],
        rows: rows.map((r) => ({ ...r, type: types[String(r.type)], opening: round2(n(r.opening)), received: round2(n(r.received)), spent: round2(n(r.spent)), closing: round2(n(r.opening) + n(r.received) - n(r.spent)) })) };
    }
    case "receipts": case "disbursements": { const rows = await finRows(type === "receipts" ? sql`t.amount > 0` : sql`t.amount < 0`); return { ...base, columns: FIN, rows, totals: { reference: "TOTAL", ...sum(rows, ["usd", ...(f.currency ? ["amount"] : [])]) } }; }
    case "receivables": {
      const rows = await q(sql`select s.sale_date as date, s.invoice_number as number, coalesce(c.name, 'Client comptoir') as customer, c.phone, ${today()}::date - s.sale_date as days, s.total, s.paid, s.balance, s.currency, round(s.balance / s.fx_rate, 2) as balance_usd
        from sales s left join customers c on c.id = s.customer_id where s.tenant_id = ${id} and s.status = 'validated' and s.balance > 0 ${cur("s.currency")} order by s.sale_date`);
      return { ...base, columns: [C("date", "Date", "date"), C("number", "Facture"), C("customer", "Client"), C("phone", "Téléphone"), C("days", "Âge (jours)", "num"), C("total", "Total", "num"), C("paid", "Payé", "num"), C("balance", "Reste dû", "num"), C("currency", "Devise"), C("balance_usd", "Reste dû en USD", "money")], rows, totals: { number: "TOTAL", ...sum(rows, ["balance_usd"]) } };
    }
    case "debts": {
      const rows = await q(sql`select i.invoice_date as date, i.number, s.name as supplier, i.due_date as due, greatest(${today()}::date - i.due_date, 0) as late, i.total - i.paid as balance, i.currency, round((i.total - i.paid) / i.fx_rate, 2) as balance_usd
        from supplier_invoices i join suppliers s on s.id = i.supplier_id where i.tenant_id = ${id} and i.total > i.paid ${cur("i.currency")} order by i.due_date nulls last, i.invoice_date`);
      return { ...base, columns: [C("date", "Date", "date"), C("number", "Facture"), C("supplier", "Fournisseur"), C("due", "Échéance", "date"), C("late", "Retard (jours)", "num"), C("balance", "Reste à payer", "num"), C("currency", "Devise"), C("balance_usd", "Reste à payer en USD", "money")], rows, totals: { number: "TOTAL", ...sum(rows, ["balance_usd"]) } };
    }
    case "forecast": {
      const p = await buildForecast(tx, ctx, 12), s = p.scenarios;
      return { ...base, subtitle: "Solde prévu à la fin de chaque mois, en USD, selon les hypothèses de la page Finances. Une prévision n'est pas une certitude.", columns: [C("month", "Mois"), C("inflow", "Entrées prévues", "money"), C("outflow", "Sorties prévues", "money"), C("normal", "Solde normal", "money"), C("prudent", "Solde prudent", "money"), C("ambitious", "Solde ambitieux", "money")],
        rows: s.normal.rows.map((m, i) => ({ month: m.month, inflow: m.inflow, outflow: m.outflow, normal: m.closing, prudent: s.prudent.rows[i].closing, ambitious: s.ambitious.rows[i].closing })) };
    }
    case "training_programs": {
      const rows = await q(sql`select p.name, count(distinct b.id)::int as participants, count(distinct b.id) filter (where b.status = 'completed')::int as completed, (select count(*)::int from training_sessions s where s.program_id = p.id and s.status <> 'cancelled' and ${period("s.session_date")}) as sessions,
          (select count(*)::int from certificates c join beneficiaries x on x.id = c.beneficiary_id where x.program_id = p.id and c.revoked_at is null) as certificates,
          coalesce((select sum(y.amount / y.fx_rate) from payments y join beneficiaries x on x.id = y.beneficiary_id where x.program_id = p.id and y.status = 'validated' and ${period("y.payment_date")}), 0) as paid
        from programs p left join beneficiaries b on b.program_id = p.id where p.tenant_id = ${id} group by p.id order by p.name`);
      return { ...base, columns: [C("name", "Programme"), C("participants", "Participants", "num"), C("completed", "Terminés", "num"), C("sessions", "Séances", "num"), C("certificates", "Certificats", "num"), C("paid", "Encaissé sur la période", "money")], rows, totals: { name: "TOTAL", ...sum(rows, ["participants", "completed", "paid"]) } };
    }
    case "training_payments": {
      const rows = await q(sql`select y.payment_date as date, y.reference, b.full_name as name, coalesce(p.name, '—') as program, a.name as account, y.amount, y.currency, round(y.amount / y.fx_rate, 2) as usd
        from payments y join beneficiaries b on b.id = y.beneficiary_id left join programs p on p.id = b.program_id join accounts a on a.id = y.account_id where y.tenant_id = ${id} and y.status = 'validated' and ${period("y.payment_date")} ${cur("y.currency")} order by y.payment_date`);
      return { ...base, columns: [C("date", "Date", "date"), C("reference", "Reçu"), C("name", "Participant"), C("program", "Programme"), C("account", "Compte"), C("amount", "Montant", "num"), C("currency", "Devise"), C("usd", "Équivalent USD", "money")], rows, totals: { reference: "TOTAL", ...sum(rows, ["usd"]) } };
    }
    case "attendance": {
      const rows = (await q(sql`select s.session_date as date, s.title, coalesce(p.name, '—') as program, s.trainer_name as trainer, b.full_name as name, a.present, a.score, a.comment from attendances a join training_sessions s on s.id = a.session_id join beneficiaries b on b.id = a.beneficiary_id left join programs p on p.id = s.program_id
        where a.tenant_id = ${id} and ${period("s.session_date")} order by s.session_date, s.title, b.full_name`)).map((r) => ({ ...r, present: r.present ? "Présent" : "Absent" }));
      return { ...base, columns: [C("date", "Date", "date"), C("title", "Séance"), C("program", "Programme"), C("trainer", "Formateur"), C("name", "Participant"), C("present", "Présence"), C("score", "Note", "num"), C("comment", "Commentaire")], rows };
    }
    case "performance": {
      const rows = await q(sql`select b.code, b.full_name as name, coalesce(p.name, '—') as program, count(a.id)::int as sessions, count(a.id) filter (where a.present)::int as attended, round(100.0 * count(a.id) filter (where a.present) / nullif(count(a.id), 0), 1) as rate, round(avg(a.score), 2) as score, (select count(*)::int from certificates c where c.beneficiary_id = b.id and c.revoked_at is null) as certificates
        from beneficiaries b left join programs p on p.id = b.program_id left join (select x.* from attendances x join training_sessions s on s.id = x.session_id where ${period("s.session_date")}) a on a.beneficiary_id = b.id where b.tenant_id = ${id} group by b.id, p.name order by rate desc nulls last, b.full_name`);
      return { ...base, columns: [C("code", "Code"), C("name", "Participant"), C("program", "Programme"), C("sessions", "Séances prévues", "num"), C("attended", "Séances suivies", "num"), C("rate", "Présence %", "num"), C("score", "Note moyenne", "num"), C("certificates", "Certificats", "num")], rows };
    }
  }
  return null;
}
