/**
 * Finances : caisses, banques, Mobile Money. Les transactions sont immuables (corrections par contre-passation).
 * Un transfert interne n'est jamais une recette ni une dépense.
 */
import { z } from "zod";
import { and, desc, eq, sql } from "drizzle-orm";
import { withTenant, type Tx } from "@/server/db/tx";
import { accounts, cashClosures, exchangeRates, expenses, finTransactions, payments, tenants } from "@/db/schema";
import { AppError, audit, badRequest, claimIdempotency, notFound, nextNumber, num, round2, setIdempotencyResult, toUsd, today, type Ctx } from "@/server/lib/core";
import { expenseAccount, fxDifferenceLine, postEntry, postOpeningEntry, reverseSourceEntries, treasuryAccount } from "./accounting";
import { getConfig, requireApproval } from "./config";

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const CURRENCIES = ["USD", "CDF"] as const;

/** Taux (unités de la devise pour 1 USD) en vigueur à la date demandée ; à défaut d'historique, le taux courant. */
export async function fxFor(tx: Tx, tenantId: string, currency: string, date: string = today()) {
  if (currency === "USD") return 1;
  const [h] = await tx.select({ rate: exchangeRates.rate }).from(exchangeRates)
    .where(and(eq(exchangeRates.tenantId, tenantId), sql`${exchangeRates.rateDate} <= ${date}::date`)).orderBy(desc(exchangeRates.rateDate)).limit(1);
  if (h) return num(h.rate);
  const [t] = await tx.select({ fx: tenants.fxRate }).from(tenants).where(eq(tenants.id, tenantId));
  return num(t?.fx) || 1;
}

export async function getAccount(tx: Tx, tenantId: string, id: string, lock = false) {
  const q = tx.select().from(accounts).where(and(eq(accounts.tenantId, tenantId), eq(accounts.id, id)));
  const [a] = lock ? await q.for("update") : await q;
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
  sourceType?: string; sourceId?: string; groupId?: string; reference?: string; reversesId?: string; skipOverdraftCheck?: boolean; fxRate?: number;
}) {
  if (p.date > today()) throw badRequest("Une opération ne peut pas être datée dans le futur.");
  // Verrou : deux sorties simultanées ne peuvent pas toutes deux lire le même solde.
  const acc = await getAccount(tx, ctx.tenantId, p.accountId, true);
  const last = await tx.select({ d: cashClosures.closureDate }).from(cashClosures)
    .where(and(eq(cashClosures.accountId, p.accountId), sql`${cashClosures.closureDate} >= ${p.date}::date`)).limit(1);
  if (last.length) throw badRequest(`La caisse « ${acc.name} » est clôturée à la date du ${p.date.split("-").reverse().join("/")} : opération impossible à cette date.${p.reversesId ? " L'annulation pourra être enregistrée à partir du prochain jour non clôturé." : ""}`);
  const amount = round2(p.amount);
  if (amount === 0) throw badRequest("Montant nul.");
  if (amount < 0 && acc.type === "cash" && !p.skipOverdraftCheck) {
    const bal = await accountBalance(tx, ctx.tenantId, acc.id);
    if (bal + amount < -0.005) throw badRequest(`Solde insuffisant dans « ${acc.name} » (disponible ${bal.toFixed(2)} ${acc.currency}).`);
  }
  const reference = p.reference ?? (await nextNumber(tx, ctx.tenantId, "fintx", "TRX"));
  const fxRate = p.fxRate ?? await fxFor(tx, ctx.tenantId, acc.currency, p.date);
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
  /** Valeur comptable (USD, au taux de la facture) de la créance ou dette soldée ; l'écart avec le taux du paiement est un résultat de change. */
  bookUsd?: number;
}) {
  const amount = round2(p.amount);
  if (amount <= 0) throw badRequest("Le montant du paiement doit être positif.");
  const date = p.date ?? today();
  const reference = await nextNumber(tx, ctx.tenantId, p.direction === "in" ? "receipt" : "payment", p.direction === "in" ? "REC" : "PAY");
  const acc = await getAccount(tx, ctx.tenantId, p.accountId);
  const [pay] = await tx.insert(payments).values({
    tenantId: ctx.tenantId, reference, direction: p.direction, partyType: p.partyType, customerId: p.customerId ?? null, supplierId: p.supplierId ?? null,
    beneficiaryId: p.beneficiaryId ?? null, saleId: p.saleId ?? null, supplierInvoiceId: p.supplierInvoiceId ?? null, accountId: acc.id, amount: String(amount),
    currency: acc.currency, fxRate: String(await fxFor(tx, ctx.tenantId, acc.currency, date)), method: p.method ?? (acc.type === "cash" ? "cash" : acc.type),
    paymentDate: date, notes: p.notes ?? null, createdBy: ctx.userId,
  }).returning();
  const kind = p.partyType === "customer" ? "customer_payment" : p.partyType === "supplier" ? "supplier_payment" : "training_payment";
  const f = await recordFinTx(tx, ctx, {
    accountId: acc.id, date, kind, amount: p.direction === "in" ? amount : -amount, reference, description: p.label,
    sourceType: "payment", sourceId: pay.id,
  });
  const treasury = treasuryAccount(acc.type);
  const counterpart = p.partyType === "customer" ? "@customers" : p.partyType === "supplier" ? "@suppliers" : "@training";
  const book = p.bookUsd ?? f.usd;
  await postEntry(tx, ctx, {
    journal: "TR", date, label: `${p.label} (${reference})`, sourceType: "payment", sourceId: pay.id,
    lines: p.direction === "in"
      ? [{ account: treasury, debit: f.usd }, { account: counterpart, credit: book }, ...fxDifferenceLine(f.usd, book)]
      : [{ account: counterpart, debit: book }, { account: treasury, credit: f.usd }, ...fxDifferenceLine(book, f.usd)],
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
    const allowed = (await getConfig(tx, ctx.tenantId)).paymentAccountTypes;
    if (allowed?.length && !allowed.includes(i.type)) throw badRequest("Ce type de compte n'est pas autorisé dans les paramètres (Administration → Paramètres guidés).");
    const [a] = await tx.insert(accounts).values({ tenantId: ctx.tenantId, name: i.name, type: i.type, currency: i.currency, openingBalance: String(i.openingBalance) }).returning();
    if (i.openingBalance > 0) await postOpeningEntry(tx, ctx, a, toUsd(i.openingBalance, await fxFor(tx, ctx.tenantId, i.currency)), today());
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
  productionRelated: z.boolean().default(false), productionId: z.string().uuid().optional(), receiptRef: z.string().trim().max(120).optional(), idempotencyKey: z.string().optional(),
});
export async function createExpense(ctx: Ctx, i: z.infer<typeof expenseSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const idem = await claimIdempotency(tx, ctx.tenantId, ctx.workspaceId, "expense", i.idempotencyKey);
    if (idem.replay) return (await tx.select().from(expenses).where(eq(expenses.id, idem.resultId ?? "")))[0] ?? { replay: true };
    const date = i.date ?? today();
    const acc = await getAccount(tx, ctx.tenantId, i.accountId);
    const fxRate = await fxFor(tx, ctx.tenantId, acc.currency, date);
    const config = await getConfig(tx, ctx.tenantId);
    requireApproval(ctx, toUsd(i.amount, fxRate), config.expenseApprovalThreshold, "Dépense");
    if (config.expenseReceiptThreshold && toUsd(i.amount, fxRate) > config.expenseReceiptThreshold && !i.receiptRef) throw badRequest(`Justificatif obligatoire au-dessus de ${config.expenseReceiptThreshold} $ : indiquez la référence de la pièce.`);
    const reference = await nextNumber(tx, ctx.tenantId, "expense", "DEP");
    const [e] = await tx.insert(expenses).values({
      tenantId: ctx.tenantId, reference, expenseDate: date, category: i.category, description: i.description, amount: String(i.amount), currency: acc.currency,
      fxRate: String(fxRate), accountId: acc.id, supplierId: i.supplierId ?? null, productionId: i.productionId ?? null, receiptRef: i.receiptRef ?? null,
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

export const incomeSchema = z.object({ date: dateStr.optional(), description: z.string().min(2), amount: z.number().positive(), accountId: z.string().uuid(), category: z.string().default("Autre recette"), idempotencyKey: z.string().optional() });
export async function createIncome(ctx: Ctx, i: z.infer<typeof incomeSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const idem = await claimIdempotency(tx, ctx.tenantId, ctx.workspaceId, "income", i.idempotencyKey);
    if (idem.replay) return (await tx.select().from(finTransactions).where(eq(finTransactions.id, idem.resultId ?? "")))[0];
    const date = i.date ?? today();
    const f = await recordFinTx(tx, ctx, { accountId: i.accountId, date, kind: "income", amount: i.amount, category: i.category, description: i.description, reference: await nextNumber(tx, ctx.tenantId, "income", "REV") });
    await postEntry(tx, ctx, {
      journal: "TR", date, label: `Recette ${f.tx.reference} — ${i.description}`, sourceType: "income", sourceId: f.tx.id,
      lines: [{ account: treasuryAccount(f.account.type), debit: f.usd }, { account: "@income.other", credit: f.usd }],
    });
    await audit(tx, ctx, "create", "income", f.tx.id, { amount: i.amount });
    await setIdempotencyResult(tx, ctx.tenantId, ctx.workspaceId, "income", i.idempotencyKey, f.tx.id);
    return f.tx;
  });
}

export const transferSchema = z.object({ date: dateStr.optional(), fromAccountId: z.string().uuid(), toAccountId: z.string().uuid(), amount: z.number().positive(), description: z.string().optional(),
  receivedAmount: z.number().positive().optional(), confirmRate: z.boolean().optional(), idempotencyKey: z.string().optional() });
/** Transfert interne ou change entre deux devises : ni recette ni dépense. Pour un change, le montant reçu fixe le taux réel. */
export async function createTransfer(ctx: Ctx, i: z.infer<typeof transferSchema>) {
  if (i.fromAccountId === i.toAccountId) throw badRequest("Les comptes source et destination doivent être différents.");
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const idem = await claimIdempotency(tx, ctx.tenantId, ctx.workspaceId, "transfer", i.idempotencyKey);
    if (idem.replay) return { replay: true, groupId: idem.resultId };
    // Verrouillage dans un ordre fixe : deux transferts croisés ne peuvent pas se bloquer mutuellement.
    for (const id of [i.fromAccountId, i.toAccountId].sort()) await getAccount(tx, ctx.tenantId, id, true);
    const from = await getAccount(tx, ctx.tenantId, i.fromAccountId);
    const to = await getAccount(tx, ctx.tenantId, i.toAccountId);
    const date = i.date ?? today();
    const exchange = from.currency !== to.currency;
    if (exchange && !i.receivedAmount) throw badRequest(`Change ${from.currency} → ${to.currency} : indiquez le montant reçu.`);
    const received = exchange ? i.receivedAmount! : i.amount;
    let fxRate: number | undefined;
    if (exchange) {
      fxRate = Math.round((from.currency === "USD" ? received / i.amount : i.amount / received) * 10000) / 10000;
      const reference = await fxFor(tx, ctx.tenantId, "CDF", date);
      if (Math.abs(fxRate / reference - 1) > 0.2 && !i.confirmRate) throw badRequest(`Taux obtenu inhabituel : ${fxRate} CDF pour 1 $ (référence ${reference}). Vérifiez les montants, ou cochez la confirmation du taux.`);
    }
    const rateOf = (currency: string) => (exchange && currency !== "USD" ? fxRate : undefined);
    const groupId = crypto.randomUUID();
    const base = await nextNumber(tx, ctx.tenantId, "transfer", "TRF");
    const desc = `${i.description ?? `${exchange ? "Change" : "Transfert"} ${from.name} → ${to.name}`}${exchange ? ` (taux ${fxRate} CDF pour 1 $)` : ""}`;
    const out = await recordFinTx(tx, ctx, { accountId: from.id, date, kind: "transfer_out", amount: -i.amount, description: desc, groupId, reference: `${base}-S`, sourceType: "transfer", sourceId: groupId, fxRate: rateOf(from.currency) });
    const into = await recordFinTx(tx, ctx, { accountId: to.id, date, kind: "transfer_in", amount: received, description: desc, groupId, reference: `${base}-E`, sourceType: "transfer", sourceId: groupId, fxRate: rateOf(to.currency) });
    const usd = from.currency === "USD" ? out.usd : into.usd;
    await postEntry(tx, ctx, {
      journal: "TR", date, label: `${desc} (${base})`, sourceType: "transfer", sourceId: groupId,
      lines: [{ account: treasuryAccount(to.type), debit: usd }, { account: treasuryAccount(from.type), credit: usd }],
    });
    await audit(tx, ctx, "create", "transfer", groupId, { base, amount: i.amount, ...(exchange ? { received, fxRate } : {}) });
    await setIdempotencyResult(tx, ctx.tenantId, ctx.workspaceId, "transfer", i.idempotencyKey, groupId);
    return { reference: base, groupId };
  });
}

export const closureSchema = z.object({ accountId: z.string().uuid(), date: dateStr.optional(), countedBalance: z.number(), notes: z.string().optional() });
export async function closeDay(ctx: Ctx, i: z.infer<typeof closureSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const date = i.date ?? today();
    if (date > today()) throw badRequest("Une clôture ne peut pas être datée dans le futur.");
    const acc = await getAccount(tx, ctx.tenantId, i.accountId, true);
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
/** Mouvements depuis la clôture précédente : ils expliquent le solde théorique (jour, semaine ou mois selon le rythme des clôtures). */
const closureDetail = (accountId: ReturnType<typeof sql>, date: ReturnType<typeof sql>) => sql`
  select a.opening_balance + coalesce(sum(t.amount) filter (where t.tx_date <= p.d), 0) as opening,
    coalesce(sum(t.amount) filter (where t.amount > 0 and t.kind <> 'transfer_in' and t.tx_date > p.d), 0) as inflows,
    coalesce(-sum(t.amount) filter (where t.amount < 0 and t.kind <> 'transfer_out' and t.tx_date > p.d), 0) as outflows,
    coalesce(sum(t.amount) filter (where t.kind = 'transfer_in' and t.tx_date > p.d), 0) as transfers_in,
    coalesce(-sum(t.amount) filter (where t.kind = 'transfer_out' and t.tx_date > p.d), 0) as transfers_out
  from accounts a cross join (select coalesce(max(closure_date), '0001-01-01'::date) as d from cash_closures where account_id = ${accountId} and closure_date < ${date}) p
  left join fin_transactions t on t.account_id = a.id and t.tx_date <= ${date} where a.id = ${accountId} group by a.id, p.d`;
const detailOf = (r: Record<string, string>) => ({ opening: num(r.opening), inflows: num(r.inflows), outflows: num(r.outflows), transfersIn: num(r.transfers_in), transfersOut: num(r.transfers_out) });
export async function closurePreview(ctx: Ctx, accountId: string, date: string) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const account = await getAccount(tx, ctx.tenantId, accountId);
    const d = detailOf((await tx.execute(closureDetail(sql`${account.id}::uuid`, sql`${dateStr.parse(date)}::date`))).rows[0] as Record<string, string>);
    return { ...d, currency: account.currency, expected: await accountBalance(tx, ctx.tenantId, account.id, date) };
  });
}
export async function listClosures(ctx: Ctx) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const r = await tx.execute(sql`select c.*, a.name as account_name, a.currency, d.* from cash_closures c join accounts a on a.id = c.account_id cross join lateral (${closureDetail(sql`c.account_id`, sql`c.closure_date`)}) d where c.tenant_id = ${ctx.tenantId} order by c.closure_date desc limit 100`);
    return (r.rows as Record<string, string>[]).map((x) => ({ ...x, ...detailOf(x) }));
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
