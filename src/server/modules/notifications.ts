/** Centre de notifications : alertes calculées sur les données réelles, selon les droits, les réglages et les destinataires choisis. */
import { z } from "zod";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { withTenant, type Tx } from "@/server/db/tx";
import { notificationReads, notificationRules, notifications, tenants, users } from "@/db/schema";
import { audit, badRequest, round2, today, type Ctx } from "@/server/lib/core";
import { NOTIFICATION_TYPES, type NotificationType } from "@/lib/notification-types";
import { getConfig } from "./config";
import { lockedUntil } from "./accounting";
import { buildForecast } from "./budget";
import { expiringLots, stockLevels } from "./stock";

type Row = Record<string, unknown>;
const TYPES = NOTIFICATION_TYPES.map((x) => x.type) as [NotificationType, ...NotificationType[]];
const FR = (d: unknown) => String(d).slice(0, 10).split("-").reverse().join("/");

/** Types que cette personne reçoit : droit suffisant, type actif, et présence parmi les destinataires s'ils sont choisis. */
async function visibleTypes(tx: Tx, ctx: Ctx): Promise<Set<string>> {
  const rules = await tx.select().from(notificationRules).where(eq(notificationRules.tenantId, ctx.tenantId));
  return new Set(NOTIFICATION_TYPES.filter((x) => {
    const r = rules.find((y) => y.type === x.type);
    return x.perms.some((p) => ctx.permissions.includes(p)) && (!r || (r.enabled && (!r.userIds.length || r.userIds.includes(ctx.userId))));
  }).map((x) => x.type));
}

async function refreshNotifications(ctx: Ctx, on: Set<string>) {
  const levels = on.has("stock") ? await stockLevels(ctx, {}) : [];
  const lv = levels.filter((s) => s.alert);
  const [t] = on.has("expiry") ? await withTenant(ctx.tenantId, ctx.workspaceId, (tx) => tx.select().from(tenants).where(eq(tenants.id, ctx.tenantId))) : [undefined];
  const exp = on.has("expiry") ? await expiringLots(ctx, t?.expiryAlertDays ?? 30) : [];
  await withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const items: { dedupeKey: string; type: string; severity: string; title: string; body: string; link: string }[] = [];
    for (const s of lv) items.push({ dedupeKey: `low:${s.id}:${today()}`, type: "stock", severity: "danger", title: `Stock bas : ${s.name}`, body: `Disponible ${s.totalQty} ${s.unit} (seuil ${s.minStock}).`, link: "/stocks" });
    for (const s of levels.filter((x) => x.over)) items.push({ dedupeKey: `over:${s.id}:${today()}`, type: "stock", severity: "info", title: `Stock au-dessus du maximum : ${s.name}`, body: `Disponible ${s.totalQty} ${s.unit} (maximum ${s.maxStock}).`, link: "/stocks" });
    if (on.has("equipment")) {
      const due = await tx.execute(sql`select id, name, next_maintenance::text as d from equipment where tenant_id = ${ctx.tenantId} and active and next_maintenance <= ${today()}::date`);
      for (const e of due.rows as Row[]) items.push({ dedupeKey: `maint:${e.id}:${e.d}`, type: "equipment", severity: "warning", title: `Entretien à faire : ${e.name}`, body: `Prévu le ${String(e.d).split("-").reverse().join("/")}`, link: "/production" });
    }
    for (const l of exp) items.push({ dedupeKey: `exp:${l.id}:${l.expired ? "x" : "w"}`, type: "expiry", severity: l.expired ? "danger" : "warning", title: `${l.expired ? "Lot périmé" : "Péremption proche"} : ${l.productName}`, body: `Lot ${l.lotNumber} — ${l.expiryDate} (${l.balance} ${l.unit} en stock).`, link: `/tracabilite/${l.id}` });
    if (on.has("training")) {
      const sess = await tx.execute(sql`select id, title, session_date, start_time from training_sessions where tenant_id = ${ctx.tenantId} and status = 'planned' and session_date between ${today()}::date and (${today()}::date + 2)`);
      for (const s of sess.rows as Row[]) items.push({ dedupeKey: `sess:${s.id}`, type: "training", severity: "info", title: `Rappel de séance : ${s.title}`, body: `Le ${String(s.session_date).slice(0, 10).split("-").reverse().join("/")} ${s.start_time ?? ""}`, link: "/accompagnements" });
    }
    if (on.has("debt")) {
      const due = await tx.execute(sql`select i.id, i.number, i.due_date, s.name from supplier_invoices i join suppliers s on s.id = i.supplier_id where i.tenant_id = ${ctx.tenantId} and i.total > i.paid and i.due_date < ${today()}::date`);
      for (const d of due.rows as Row[]) items.push({ dedupeKey: `due:${d.id}`, type: "debt", severity: "warning", title: `Facture fournisseur échue : ${d.number}`, body: `${d.name} — échéance ${String(d.due_date).slice(0, 10).split("-").reverse().join("/")}`, link: "/achats" });
    }
    if (on.has("cash")) {
      const f = await buildForecast(tx, ctx, 3); const [first] = f.scenarios.normal.tension;
      if (first) items.push({ dedupeKey: `cash:${today()}`, type: "cash", severity: "danger", title: "Risque de trésorerie", body: `Le solde prévu passe sous ${f.assumptions.minCash.toFixed(2)} $ en ${first.split("-").reverse().join("/")}.`, link: "/finances?tab=forecast" });
    }
    const q = async (type: NotificationType, s: ReturnType<typeof sql>, map: (r: Row) => Omit<(typeof items)[number], "type">) => { if (on.has(type)) for (const r of (await tx.execute(s)).rows as Row[]) items.push({ type, ...map(r) }); };
    const config = await getConfig(tx, ctx.tenantId), id = ctx.tenantId, delay = config.receivableAlertDays ?? 30;
    await q("production", sql`select id, number, status from productions where tenant_id = ${id} and status in ('waiting_materials', 'quality_control', 'completed', 'rejected') order by created_at desc limit 50`, (p) => {
      const [title, severity] = p.status === "waiting_materials" ? ["Matières manquantes", "warning"] : p.status === "rejected" ? ["Lot refusé au contrôle qualité", "danger"] : ["Contrôle qualité à faire", "info"];
      return { dedupeKey: `prod:${p.id}:${p.status}`, severity, title: `${title} : ${p.number}`, body: "Ouvrez la production pour la traiter.", link: `/production/${p.id}` };
    });
    if (delay > 0) await q("invoice", sql`select s.id, s.invoice_number, s.balance, s.currency, s.sale_date, c.name from sales s left join customers c on c.id = s.customer_id where s.tenant_id = ${id} and s.status = 'validated' and s.balance > 0 and s.sale_date <= ${today()}::date - ${delay}::int`,
      (s) => ({ dedupeKey: `unpaid:${s.id}`, severity: "warning", title: `Facture impayée : ${s.invoice_number}`, body: `${s.name ?? "Client comptoir"} — reste ${round2(Number(s.balance))} ${s.currency}, vendue le ${FR(s.sale_date)}.`, link: `/ventes/${s.id}` }));
    if ((config.expenseApprovalThreshold ?? 0) > 0) await q("expense", sql`select id, reference, description, amount, currency from expenses where tenant_id = ${id} and status = 'validated' and amount / fx_rate > ${config.expenseApprovalThreshold ?? 0} and expense_date >= ${today()}::date - 30`,
      (e) => ({ dedupeKey: `expense:${e.id}`, severity: "info", title: `Dépense importante : ${e.reference}`, body: `${e.description} — ${round2(Number(e.amount))} ${e.currency}.`, link: "/finances?tab=expenses" }));
    if (ctx.permissions.includes("approvals.manage")) {
      await q("approval", sql`select id, number, reason from purchase_requests where tenant_id = ${id} and status = 'pending'`, (r) => ({ dedupeKey: `req:${r.id}`, severity: "info", title: `Demande d'achat à valider : ${r.number}`, body: String(r.reason ?? ""), link: "/achats" }));
      await q("approval", sql`select i.id, i.number, s.name from supplier_invoices i join suppliers s on s.id = i.supplier_id where i.tenant_id = ${id} and i.match_status = 'disputed'`, (r) => ({ dedupeKey: `match:${r.id}`, severity: "warning", title: `Facture fournisseur en écart : ${r.number}`, body: String(r.name), link: "/achats" }));
    }
    if (ctx.permissions.includes("accounting.validate")) await q("approval", sql`select id, label, created_by_name from entry_drafts where tenant_id = ${id} and status = 'pending'`, (r) => ({ dedupeKey: `draft:${r.id}`, severity: "info", title: `Écriture à valider : ${r.label}`, body: `Saisie par ${r.created_by_name ?? "—"}`, link: "/comptabilite?tab=drafts" }));
    if (on.has("closure")) {
      const until = await lockedUntil(tx, id);
      await q("closure", sql`select to_char(max(entry_date), 'YYYY-MM') as period from journal_entries where tenant_id = ${id} and entry_date < date_trunc('month', ${today()}::date) and (${until}::date is null or entry_date > ${until}::date) having max(entry_date) is not null`,
        (r) => ({ dedupeKey: `close:${r.period}`, severity: "info", title: `Mois à clôturer : ${String(r.period).split("-").reverse().join("/")}`, body: "Faites les contrôles, puis clôturez la période.", link: "/comptabilite?tab=closing" }));
    }
    await q("tax", sql`select id, tax_type, due_date from tax_obligations where tenant_id = ${id} and status not in ('paid', 'cancelled', 'not_applicable') and due_date <= ${today()}::date + 15`,
      (r) => ({ dedupeKey: `tax:${r.id}:${String(r.due_date) < today() ? "late" : "soon"}`, severity: String(r.due_date) < today() ? "danger" : "warning", title: `Échéance fiscale : ${r.tax_type}`, body: `Date limite saisie : ${FR(r.due_date)}.`, link: "/fiscalite" }));
    if (items.length) await tx.insert(notifications).values(items.map((i) => ({ tenantId: ctx.tenantId, ...i }))).onConflictDoNothing();
  });
}
export async function listNotifications(ctx: Ctx) {
  const on = await withTenant(ctx.tenantId, ctx.workspaceId, (tx) => visibleTypes(tx, ctx));
  if (!on.size) return { items: [], unread: 0 };
  await refreshNotifications(ctx, on);
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const rows = await tx.select({ n: notifications, readAt: notificationReads.readAt }).from(notifications)
      .leftJoin(notificationReads, and(eq(notificationReads.notificationId, notifications.id), eq(notificationReads.userId, ctx.userId)))
      .where(and(eq(notifications.tenantId, ctx.tenantId), inArray(notifications.type, [...on]))).orderBy(desc(notifications.createdAt)).limit(100);
    const items = rows.map(({ n, readAt }) => ({ ...n, read: !!readAt }));
    return { items, unread: items.filter((r) => !r.read).length };
  });
}
/** La lecture est personnelle : elle ne fait pas disparaître l'alerte chez les autres. */
export async function markNotificationsRead(ctx: Ctx, id?: string) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    await tx.execute(sql`insert into notification_reads (tenant_id, workspace_id, notification_id, user_id) select tenant_id, workspace_id, id, ${ctx.userId}::uuid from notifications where tenant_id = ${ctx.tenantId} and (${id ?? null}::uuid is null or id = ${id ?? null}::uuid) on conflict do nothing`);
    return { ok: true };
  });
}

export const notificationRulesSchema = z.object({ rules: z.array(z.object({ type: z.enum(TYPES), enabled: z.boolean(), userIds: z.array(z.string().uuid()).max(200) })) });
export async function listNotificationRules(ctx: Ctx) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const rules = await tx.select().from(notificationRules).where(eq(notificationRules.tenantId, ctx.tenantId));
    return NOTIFICATION_TYPES.map((x) => { const r = rules.find((y) => y.type === x.type); return { ...x, enabled: r?.enabled ?? true, userIds: r?.userIds ?? [] }; });
  });
}
export async function saveNotificationRules(ctx: Ctx, i: z.infer<typeof notificationRulesSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const known = new Set((await tx.select({ id: users.id }).from(users).where(and(eq(users.tenantId, ctx.tenantId), eq(users.workspaceId, ctx.workspaceId)))).map((u) => u.id));
    if (i.rules.some((r) => r.userIds.some((u) => !known.has(u)))) throw badRequest("Une personne choisie n'existe pas dans cet espace.");
    for (const r of i.rules) await tx.insert(notificationRules).values({ tenantId: ctx.tenantId, workspaceId: ctx.workspaceId, ...r })
      .onConflictDoUpdate({ target: [notificationRules.tenantId, notificationRules.workspaceId, notificationRules.type], set: { enabled: r.enabled, userIds: r.userIds } });
    await audit(tx, ctx, "update", "notification_rules", null, { rules: i.rules });
    return { ok: true };
  });
}
