/**
 * Finances : caisses, banques, Mobile Money. Les transactions sont immuables (corrections par contre-passation).
 * Un transfert interne n'est jamais une recette ni une dépense.
 */
import { z } from "zod";
import { and, desc, eq, sql } from "drizzle-orm";
import { withTenant, type Tx } from "@/server/db/tx";
import { accounts, cashClosures, expenses, finTransactions, payments, tenants } from "@/db/schema";
import { AppError, audit, badRequest, claimIdempotency, notFound, nextNumber, num, round2, setIdempotencyResult, toUsd, today, type Ctx } from "@/server/lib/core";
import { expenseAccount, postEntry, reverseSourceEntries, treasuryAccount } from "./accounting";

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const CURRENCIES = ["USD", "CDF"] as const;

export async function fxFor(tx: Tx, tenantId: string, currency: string) {
  if (currency === "USD") return 1;
  const [t] = await tx.select({ fx: tenants.fxRate }).from(tenants).where(eq(tenants.id, tenantId));
  return num(t?.fx) || 1;
}

export async function getAccount(tx: Tx, tenantId: string, id: string) {
  const [a] = await tx.select().from(accounts).where(and(eq(accounts.tenantId, tenantId), eq(accounts.id, id)));
  if (!a) throw notFound("Compte de trésorerie introuvable");
  if (!a.active) throw badRequest("Ce compte de trésorerie est désactivé.");
  return a;
}

export async function accountBalance(tx: Tx, tenantId: string, accountId: string, upTo?: string) {
  const r = await tx.execute(sql`
    select a.opening_balance + coalesce(sum(t.amount) filter (where ${upTo ?? null}::date is null or t.tx_date <= ${upTo ?? null}::date), 0) as bal
    from accounts a left join fin_transactions t on t.account_id = a.id
    where a.id = ${accountId} and a.tenant_id = ${tenantId} group by a.id`);
  return num((r.rows[0] as { bal: string } | undefined)?.bal);
}

/** Écrit une transaction financière immuable (montant signé en devise du compte). */
export async function recordFinTx(tx: Tx, ctx: Ctx, p: {
  accountId: string; date: string; kind: string; amount: number; category?: string; description?: string;
  sourceType?: string; sourceId?: string; groupId?: string; reference?: string; reversesId?: string; skipOverdraftCheck?: boolean;
}) {
  const acc = await getAccount(tx, ctx.tenantId, p.accountId);
  const last = await tx.select({ d: cashClosures.closureDate }).from(cashClosures)
    .where(and(eq(cashClosures.accountId, p.accountId), sql`${cashClosures.closureDate} >= ${p.date}::date`)).limit(1);
  if (last.length && !p.reversesId) throw badRequest(`La caisse « ${acc.name} » est clôturée à la date du ${p.date.split("-").reverse().join("/")} : opération impossible à cette date.`);
  const amount = round2(p.amount);
  if (amount === 0) throw badRequest("Montant nul.");
  if (amount < 0 && acc.type === "cash" && !p.skipOverdraftCheck) {
    const bal = await accountBalance(tx, ctx.tenantId, acc.id);
    if (bal + amount < -0.005) throw badRequest(`Solde insuffisant dans « ${acc.name} » (disponible ${bal.toFixed(2)} ${acc.currency}).`);
  }
  const reference = p.reference ?? (await nextNumber(tx, ctx.tenantId, "fintx", "TRX"));
  const fxRate = await fxFor(tx, ctx.tenantId, acc.currency);
  const [row] = await tx.insert(finTransactions).values({
    tenantId: ctx.tenantId, reference, accountId: acc.id, txDate: p.date, kind: p.kind, amount: String(amount), currency: acc.currency, fxRate: String(fxRate),
    category: p.category ?? null, description: p.description ?? null, sourceType: p.sourceType ?? null, sourceId: p.sourceId ?? null,
    groupId: p.groupId ?? null, reversesId: p.reversesId ?? null, createdBy: ctx.userId,
  }).returning();
  return { tx: row, account: acc, fxRate, usd: toUsd(Math.abs(amount), fxRate) };
}

/** Contre-passation de toutes les transactions d'une source non encore corrigées. */
export async function reverseFinTx(tx: Tx, ctx: Ctx, sourceType: string, sourceId: string) {
  const rows = await tx.select().from(finTransactions).where(and(
    eq(finTransactions.tenantId, ctx.tenantId), eq(finTransactions.sourceType, sourceType), eq(finTransactions.sourceId, sourceId), sql`${finTransactions.reversesId} is null`,
    sql`not exists (select 1 from fin_transactions r where r.reverses_id = ${finTransactions.id})`));
  for (const t of rows) {
    await recordFinTx(tx, ctx, {
      accountId: t.accountId, date: today(), kind: "reversal", amount: -num(t.amount), reference: `ANN-${t.reference}`,
      description: `Annulation de ${t.reference}`, sourceType, sourceId, reversesId: t.id, skipOverdraftCheck: true, category: t.category ?? undefined,
    });
  }
}

/** Paiement (client entrant, fournisseur sortant, bénéficiaire entrant) : trésorerie + écriture comptable. */
export async function recordPayment(tx: Tx, ctx: Ctx, p: {
  direction: "in" | "out"; partyType: "customer" | "supplier" | "beneficiary"; customerId?: string | null; supplierId?: string | null; beneficiaryId?: string | null;
  saleId?: string | null; supplierInvoiceId?: string | null; accountId: string; amount: number; method?: string; date?: string; notes?: string; label: string;
}) {
  const amount = round2(p.amount);
  if (amount <= 0) throw badRequest("Le montant du paiement doit être positif.");
  const date = p.date ?? today();
  const reference = await nextNumber(tx, ctx.tenantId, p.direction === "in" ? "receipt" : "payment", p.direction === "in" ? "REC" : "PAY");
  const acc = await getAccount(tx, ctx.tenantId, p.accountId);
  const [pay] = await tx.insert(payments).values({
    tenantId: ctx.tenantId, reference, direction: p.direction, partyType: p.partyType, customerId: p.customerId ?? null, supplierId: p.supplierId ?? null,
    beneficiaryId: p.beneficiaryId ?? null, saleId: p.saleId ?? null, supplierInvoiceId: p.supplierInvoiceId ?? null, accountId: acc.id, amount: String(amount),
    currency: acc.currency, fxRate: String(await fxFor(tx, ctx.tenantId, acc.currency)), method: p.method ?? (acc.type === "cash" ? "cash" : acc.type),
    paymentDate: date, notes: p.notes ?? null, createdBy: ctx.userId,
  }).returning();
  const kind = p.partyType === "customer" ? "customer_payment" : p.partyType === "supplier" ? "supplier_payment" : "training_payment";
  const f = await recordFinTx(tx, ctx, {
    accountId: acc.id, date, kind, amount: p.direction === "in" ? amount : -amount, reference, description: p.label,
    sourceType: "payment", sourceId: pay.id,
  });
  const treasury = treasuryAccount(acc.type);
  const counterpart = p.partyType === "customer" ? "411" : p.partyType === "supplier" ? "401" : "706";
  await postEntry(tx, ctx, {
    journal: "TR", date, label: `${p.label} (${reference})`, sourceType: "payment", sourceId: pay.id,
    lines: p.direction === "in" ? [{ account: treasury, debit: f.usd }, { account: counterpart, credit: f.usd }] : [{ account: counterpart, debit: f.usd }, { account: treasury, credit: f.usd }],
  });
  return { payment: pay, usd: f.usd, account: acc };
}

export async function cancelPaymentRecord(tx: Tx, ctx: Ctx, paymentId: string) {
  await tx.update(payments).set({ status: "cancelled" }).where(eq(payments.id, paymentId));
  await reverseFinTx(tx, ctx, "payment", paymentId);
  await reverseSourceEntries(tx, ctx, "payment", paymentId, "Annulation paiement");
}

// ───────────── Comptes ─────────────
export async function listAccounts(ctx: Ctx) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const fxEur = await fxFor(tx, ctx.tenantId, "CDF");
    const r = await tx.execute(sql`
      select a.id, a.name, a.type, a.currency, a.opening_balance, a.active,
        a.opening_balance + coalesce(sum(t.amount), 0) as balance, count(t.id)::int as tx_count
      from accounts a left join fin_transactions t on t.account_id = a.id
      where a.tenant_id = ${ctx.tenantId} group by a.id order by a.type, a.name`);
    return (r.rows as Record<string, string>[]).map((x) => ({
      id: x.id, name: x.name, type: x.type, currency: x.currency, openingBalance: num(x.opening_balance), active: x.active as unknown as boolean,
      balance: num(x.balance), balanceUsd: x.currency === "USD" ? num(x.balance) : round2(num(x.balance) / fxEur), txCount: Number(x.tx_count),
    }));
  });
}
export const accountSchema = z.object({
  name: z.string().min(2), type: z.enum(["cash", "bank", "mobile_money"]), currency: z.enum(CURRENCIES), openingBalance: z.number().min(0).default(0),
});
export async function createAccount(ctx: Ctx, i: z.infer<typeof accountSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [a] = await tx.insert(accounts).values({ tenantId: ctx.tenantId, name: i.name, type: i.type, currency: i.currency, openingBalance: String(i.openingBalance) }).returning();
    await audit(tx, ctx, "create", "account", a.id, i);
    return a;
  });
}
export const accountUpdateSchema = z.object({ name: z.string().min(2).optional(), active: z.boolean().optional() });
export async function updateAccount(ctx: Ctx, id: string, i: z.infer<typeof accountUpdateSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [a] = await tx.update(accounts).set(i).where(and(eq(accounts.id, id), eq(accounts.tenantId, ctx.tenantId))).returning();
    if (!a) throw notFound();
    await audit(tx, ctx, "update", "account", id, i);
    return a;
  });
}

export async function listTransactions(ctx: Ctx, q: { accountId?: string; from?: string; to?: string; kind?: string }) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const r = await tx.execute(sql`
      select t.id, t.reference, t.tx_date, t.kind, t.amount, t.currency, t.category, t.description, t.reverses_id, a.name as account_name
      from fin_transactions t join accounts a on a.id = t.account_id
      where t.tenant_id = ${ctx.tenantId}
        and (${q.accountId ?? null}::uuid is null or t.account_id = ${q.accountId ?? null})
        and (${q.kind ?? null}::text is null or t.kind = ${q.kind ?? null})
        and (${q.from ?? null}::date is null or t.tx_date >= ${q.from ?? null}::date)
        and (${q.to ?? null}::date is null or t.tx_date <= ${q.to ?? null}::date)
      order by t.tx_date desc, t.created_at desc limit 300`);
    return r.rows;
  });
}

// ───────────── Dépenses / recettes / transferts ─────────────
export const expenseSchema = z.object({
  date: dateStr.optional(), category: z.enum(["raw_materials", "packaging", "transport", "salaries", "electricity", "water", "rent", "maintenance", "communication", "administration", "other"]),
  description: z.string().min(2), amount: z.number().positive(), accountId: z.string().uuid(), supplierId: z.string().uuid().optional(),
  productionRelated: z.boolean().default(false), productionId: z.string().uuid().optional(), idempotencyKey: z.string().optional(),
});
export async function createExpense(ctx: Ctx, i: z.infer<typeof expenseSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const idem = await claimIdempotency(tx, ctx.tenantId, ctx.workspaceId, "expense", i.idempotencyKey);
    if (idem.replay) return (await tx.select().from(expenses).where(eq(expenses.id, idem.resultId ?? "")))[0] ?? { replay: true };
    const date = i.date ?? today();
    const reference = await nextNumber(tx, ctx.tenantId, "expense", "DEP");
    const acc = await getAccount(tx, ctx.tenantId, i.accountId);
    const [e] = await tx.insert(expenses).values({
      tenantId: ctx.tenantId, reference, expenseDate: date, category: i.category, description: i.description, amount: String(i.amount), currency: acc.currency,
      fxRate: String(await fxFor(tx, ctx.tenantId, acc.currency)), accountId: acc.id, supplierId: i.supplierId ?? null, productionId: i.productionId ?? null,
      productionRelated: i.productionRelated || !!i.productionId, createdBy: ctx.userId,
    }).returning();
    const f = await recordFinTx(tx, ctx, { accountId: acc.id, date, kind: "expense", amount: -i.amount, category: i.category, description: i.description, sourceType: "expense", sourceId: e.id, reference });
    await postEntry(tx, ctx, {
      journal: "TR", date, label: `Dépense ${reference} — ${i.description}`, sourceType: "expense", sourceId: e.id,
      lines: [{ account: expenseAccount(i.category), debit: f.usd }, { account: treasuryAccount(acc.type), credit: f.usd }],
    });
    await audit(tx, ctx, "create", "expense", e.id, { reference, amount: i.amount });
    await setIdempotencyResult(tx, ctx.tenantId, ctx.workspaceId, "expense", i.idempotencyKey, e.id);
    return e;
  });
}
export const cancelSchema = z.object({ reason: z.string().min(5, "Un motif justifié est obligatoire") });
export async function cancelExpense(ctx: Ctx, id: string, reason: string) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [e] = await tx.select().from(expenses).where(and(eq(expenses.id, id), eq(expenses.tenantId, ctx.tenantId))).for("update");
    if (!e) throw notFound();
    if (e.status === "cancelled") throw new AppError("Dépense déjà annulée.", 409, "CONFLICT");
    await tx.update(expenses).set({ status: "cancelled", cancelReason: reason }).where(eq(expenses.id, id));
    await reverseFinTx(tx, ctx, "expense", id);
    await reverseSourceEntries(tx, ctx, "expense", id, `Annulation ${e.reference}`);
    await audit(tx, ctx, "cancel", "expense", id, { reason });
    return { ok: true };
  });
}
export async function listExpenses(ctx: Ctx, q: { from?: string; to?: string; category?: string; accountId?: string; status?: string; createdBy?: string }) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const r = await tx.execute(sql`
      select e.*, a.name as account_name from expenses e join accounts a on a.id = e.account_id
      where e.tenant_id = ${ctx.tenantId}
        and (${q.category ?? null}::text is null or e.category = ${q.category ?? null})
        and (${q.accountId ?? null}::uuid is null or e.account_id = ${q.accountId ?? null})
        and (${q.status ?? null}::text is null or e.status = ${q.status ?? null})
        and (${q.createdBy ?? null}::uuid is null or e.created_by = ${q.createdBy ?? null})
        and (${q.from ?? null}::date is null or e.expense_date >= ${q.from ?? null}::date)
        and (${q.to ?? null}::date is null or e.expense_date <= ${q.to ?? null}::date)
      order by e.expense_date desc, e.created_at desc limit 300`);
    return r.rows;
  });
}

export const incomeSchema = z.object({ date: dateStr.optional(), description: z.string().min(2), amount: z.number().positive(), accountId: z.string().uuid(), category: z.string().default("Autre recette") });
export async function createIncome(ctx: Ctx, i: z.infer<typeof incomeSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const date = i.date ?? today();
    const f = await recordFinTx(tx, ctx, { accountId: i.accountId, date, kind: "income", amount: i.amount, category: i.category, description: i.description, reference: await nextNumber(tx, ctx.tenantId, "income", "REV") });
    await postEntry(tx, ctx, {
      journal: "TR", date, label: `Recette ${f.tx.reference} — ${i.description}`, sourceType: "income", sourceId: f.tx.id,
      lines: [{ account: treasuryAccount(f.account.type), debit: f.usd }, { account: "758", credit: f.usd }],
    });
    await audit(tx, ctx, "create", "income", f.tx.id, { amount: i.amount });
    return f.tx;
  });
}

export const transferSchema = z.object({ date: dateStr.optional(), fromAccountId: z.string().uuid(), toAccountId: z.string().uuid(), amount: z.number().positive(), description: z.string().optional() });
export async function createTransfer(ctx: Ctx, i: z.infer<typeof transferSchema>) {
  if (i.fromAccountId === i.toAccountId) throw badRequest("Les comptes source et destination doivent être différents.");
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const from = await getAccount(tx, ctx.tenantId, i.fromAccountId);
    const to = await getAccount(tx, ctx.tenantId, i.toAccountId);
    if (from.currency !== to.currency) throw badRequest("Un transfert interne exige deux comptes de même devise (utilisez un change séparé).");
    const date = i.date ?? today();
    const groupId = crypto.randomUUID();
    const base = await nextNumber(tx, ctx.tenantId, "transfer", "TRF");
    const desc = i.description ?? `Transfert ${from.name} → ${to.name}`;
    const out = await recordFinTx(tx, ctx, { accountId: from.id, date, kind: "transfer_out", amount: -i.amount, description: desc, groupId, reference: `${base}-S`, sourceType: "transfer", sourceId: groupId });
    await recordFinTx(tx, ctx, { accountId: to.id, date, kind: "transfer_in", amount: i.amount, description: desc, groupId, reference: `${base}-E`, sourceType: "transfer", sourceId: groupId });
    await postEntry(tx, ctx, {
      journal: "TR", date, label: `${desc} (${base})`, sourceType: "transfer", sourceId: groupId,
      lines: [{ account: treasuryAccount(to.type), debit: out.usd }, { account: treasuryAccount(from.type), credit: out.usd }],
    });
    await audit(tx, ctx, "create", "transfer", groupId, { base, amount: i.amount });
    return { reference: base, groupId };
  });
}

export const closureSchema = z.object({ accountId: z.string().uuid(), date: dateStr.optional(), countedBalance: z.number(), notes: z.string().optional() });
export async function closeDay(ctx: Ctx, i: z.infer<typeof closureSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const date = i.date ?? today();
    const acc = await getAccount(tx, ctx.tenantId, i.accountId);
    const later = await tx.select().from(cashClosures).where(and(eq(cashClosures.accountId, acc.id), sql`${cashClosures.closureDate} >= ${date}::date`));
    if (later.length) throw new AppError("Cette date est déjà clôturée (ou une clôture plus récente existe).", 409, "CONFLICT");
    const expected = await accountBalance(tx, ctx.tenantId, acc.id, date);
    const diff = round2(i.countedBalance - expected);
    if (diff !== 0 && !i.notes?.trim()) throw badRequest(`Écart de ${diff} ${acc.currency} : une explication est obligatoire.`);
    const [c] = await tx.insert(cashClosures).values({
      tenantId: ctx.tenantId, accountId: acc.id, closureDate: date, expectedBalance: String(expected), countedBalance: String(i.countedBalance),
      difference: String(diff), notes: i.notes ?? null, closedBy: ctx.userId,
    }).returning();
    await audit(tx, ctx, "close", "cash_closure", c.id, { date, diff });
    return c;
  });
}
export async function listClosures(ctx: Ctx) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const r = await tx.execute(sql`select c.*, a.name as account_name, a.currency from cash_closures c join accounts a on a.id = c.account_id where c.tenant_id = ${ctx.tenantId} order by c.closure_date desc limit 100`);
    return r.rows;
  });
}

export async function receivables(ctx: Ctx) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const r = await tx.execute(sql`
      select c.id, c.name, c.phone, s.currency, sum(s.balance) as balance, sum(s.balance / s.fx_rate) as balance_usd, count(*)::int as invoices, min(s.sale_date) as oldest
      from sales s join customers c on c.id = s.customer_id
      where s.tenant_id = ${ctx.tenantId} and s.status = 'validated' and s.balance > 0
      group by c.id, s.currency order by balance_usd desc`);
    return r.rows;
  });
}
export async function payables(ctx: Ctx) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const r = await tx.execute(sql`
      select i.id, i.number, i.invoice_date, i.due_date, i.currency, i.total, i.paid, (i.total - i.paid) as balance, i.status, s.name as supplier_name,
        ((i.total - i.paid) / i.fx_rate) as balance_usd
      from supplier_invoices i join suppliers s on s.id = i.supplier_id
      where i.tenant_id = ${ctx.tenantId} and i.total - i.paid > 0 order by i.due_date nulls last, i.invoice_date`);
    return r.rows;
  });
}
export async function listPayments(ctx: Ctx, q: { customerId?: string; supplierId?: string; limit?: number }) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const r = await tx.execute(sql`
      select p.id, p.reference, p.direction, p.party_type, p.amount, p.currency, p.method, p.payment_date, p.status, p.sale_id, p.supplier_invoice_id, a.name as account_name,
        coalesce(c.name, s.name) as party_name
      from payments p join accounts a on a.id = p.account_id left join customers c on c.id = p.customer_id left join suppliers s on s.id = p.supplier_id
      where p.tenant_id = ${ctx.tenantId}
        and (${q.customerId ?? null}::uuid is null or p.customer_id = ${q.customerId ?? null})
        and (${q.supplierId ?? null}::uuid is null or p.supplier_id = ${q.supplierId ?? null})
      order by p.created_at desc limit ${q.limit ?? 200}`);
    return r.rows;
  });
}
export { desc };
