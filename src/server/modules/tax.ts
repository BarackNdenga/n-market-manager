import { and, asc, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { taxObligations, taxPayments, taxProfiles, taxRuleVersions } from "@/db/schema";
import { withTenant, type Tx } from "@/server/db/tx";
import { AppError, audit, badRequest, notFound, today, type Ctx } from "@/server/lib/core";
import { postEntry, treasuryAccount } from "./accounting";
import { getConfig } from "./config";
import { getAccount, recordFinTx } from "./finance";
import { periodResult } from "@/server/modules/reports";

export const TAX_TYPES = ["IS", "IRPP", "VAT", "IPR", "OTHER"] as const;
const dateString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date requise (AAAA-MM-JJ)");
const nullableText = z.string().trim().max(300).nullable().optional();

async function primaryProfile(tx: Tx, tenantId: string) {
  const [profile] = await tx.select().from(taxProfiles).where(eq(taxProfiles.tenantId, tenantId));
  if (!profile) throw new AppError("Le profil fiscal n'est pas initialisé. Appliquez la migration de base de données.", 500, "TAX_PROFILE_MISSING");
  return profile;
}

export async function requirePrimaryAdmin(tx: Tx, ctx: Ctx) {
  const profile = await primaryProfile(tx, ctx.tenantId);
  if (ctx.role !== "company_admin" || profile.primaryAdminId !== ctx.userId) {
    throw new AppError("Seul l'administrateur principal peut modifier les paramètres ou déclarations fiscaux.", 403, "FORBIDDEN");
  }
  return profile;
}

const salesSums = async (tx: Tx, tenantId: string, from: string, to: string) => {
  const result = await tx.execute(sql`
    select currency, coalesce(sum(net_revenue), 0) as revenue
    from sales
    where tenant_id = ${tenantId} and status = 'validated'
      and sale_date between ${from}::date and ${to}::date
    group by currency`);
  const out = { USD: 0, CDF: 0 };
  for (const r of result.rows as { currency: string; revenue: string }[]) {
    if (r.currency === "USD" || r.currency === "CDF") out[r.currency] = Number(r.revenue);
  }
  return out;
};

export async function overview(ctx: Ctx) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const profile = await primaryProfile(tx, ctx.tenantId);
    const asOf = today();
    const year = asOf.slice(0, 4);
    const month = asOf.slice(0, 7);
    const monthFrom = `${month}-01`;
    const yearFrom = `${year}-01-01`;
    const monthSales = await salesSums(tx, ctx.tenantId, monthFrom, asOf);
    const yearSales = await salesSums(tx, ctx.tenantId, yearFrom, asOf);
    const supplierInvoices = await tx.execute(sql`
      select currency, coalesce(sum(total), 0) as total from supplier_invoices
      where tenant_id = ${ctx.tenantId} and invoice_date between ${yearFrom}::date and ${asOf}::date group by currency`);
    const expenses = await tx.execute(sql`
      select currency, coalesce(sum(amount), 0) as total from expenses
      where tenant_id = ${ctx.tenantId} and status = 'validated' and expense_date between ${yearFrom}::date and ${asOf}::date group by currency`);
    const currencyTotals = (rows: { currency: string; total: string }[]) => {
      const out = { USD: 0, CDF: 0 };
      for (const row of rows) if (row.currency === "USD" || row.currency === "CDF") out[row.currency] = Number(row.total);
      return out;
    };
    const collected = await tx.execute(sql`
      select currency, coalesce(sum(tax_total - returned_tax) filter (where sale_date >= ${monthFrom}::date), 0) as month, coalesce(sum(tax_total - returned_tax), 0) as total from sales
      where tenant_id = ${ctx.tenantId} and status = 'validated' and sale_date between ${yearFrom}::date and ${asOf}::date group by currency`);
    const { taxes = [], invoiceTaxes = { enabled: false } } = await getConfig(tx, ctx.tenantId);
    const purchasesByCurrency = currencyTotals(supplierInvoices.rows as { currency: string; total: string }[]);
    const expensesByCurrency = currencyTotals(expenses.rows as { currency: string; total: string }[]);
    const [owned] = (await tx.execute(sql`
      select count(*)::int as count, coalesce(sum(a.cost_usd), 0) as cost,
        coalesce(sum(a.cost_usd - a.prior_usd - (select coalesce(sum(d.amount_usd), 0) from asset_depreciations d where d.asset_id = a.id)), 0) as net
      from fixed_assets a where a.tenant_id = ${ctx.tenantId} and a.status = 'active'`)).rows as { count: number; cost: string; net: string }[];
    const result = await periodResult(tx, ctx.tenantId, yearFrom, asOf);
    const obligations = await tx.execute(sql`
      select o.id, o.tax_type, o.period_from, o.period_to, o.due_date, o.currency, o.indicative_amount,
        o.declared_amount, o.declaration_reference, o.status, o.rule_version_id, o.notes, o.created_at,
        coalesce(p.paid_amount, 0) as paid_amount
      from tax_obligations o
      left join lateral (
        select sum(tp.amount) as paid_amount from tax_payments tp
        where tp.tenant_id = o.tenant_id and tp.obligation_id = o.id
      ) p on true
      where o.tenant_id = ${ctx.tenantId}
      order by o.due_date nulls last, o.period_to desc limit 250`);
    const rules = await tx.select().from(taxRuleVersions)
      .where(eq(taxRuleVersions.tenantId, ctx.tenantId))
      .orderBy(desc(taxRuleVersions.effectiveFrom), desc(taxRuleVersions.createdAt)).limit(100);
    const totalsRows = await tx.execute(sql`
      select o.currency, coalesce(sum(o.declared_amount), 0) as declared,
        coalesce(sum(coalesce(p.paid_amount, 0)), 0) as paid,
        coalesce(sum(greatest(coalesce(o.declared_amount, 0) - coalesce(p.paid_amount, 0), 0)), 0) as balance
      from tax_obligations o
      left join lateral (select sum(tp.amount) as paid_amount from tax_payments tp where tp.tenant_id = o.tenant_id and tp.obligation_id = o.id) p on true
      where o.tenant_id = ${ctx.tenantId} and o.status <> 'draft' group by o.currency`);
    const taxTotals = { USD: { declared: 0, paid: 0, balance: 0 }, CDF: { declared: 0, paid: 0, balance: 0 } };
    for (const row of totalsRows.rows as { currency: "USD" | "CDF"; declared: string; paid: string; balance: string }[]) {
      if (row.currency in taxTotals) taxTotals[row.currency] = { declared: Number(row.declared), paid: Number(row.paid), balance: Number(row.balance) };
    }
    const pending = (obligations.rows as Record<string, unknown>[]).filter((o) => o.status !== "paid");
    return {
      profile,
      period: { monthFrom, yearFrom, to: asOf },
      revenue: { month: monthSales, year: yearSales },
      purchases: purchasesByCurrency,
      expenses: expensesByCurrency,
      assets: { count: owned.count, cost: Number(owned.cost), netValue: Number(owned.net) },
      taxTotals,
      invoiceTaxes: { taxes, ...invoiceTaxes, month: currencyTotals((collected.rows as { currency: string; month: string }[]).map((r) => ({ currency: r.currency, total: r.month }))), year: currencyTotals(collected.rows as { currency: string; total: string }[]) },
      accountingResult: { amount: result.netResult, currency: "USD", note: "Résultat issu de la comptabilité existante, dont la devise de base est actuellement USD." },
      estimatedTax: null,
      estimatedTaxNote: "Aucun calcul automatique : régime et règles applicables à valider par un professionnel fiscal en RDC.",
      obligations: obligations.rows,
      rules,
      remainingObligations: pending.length,
      nextDeadlines: pending.filter((o) => o.due_date && String(o.due_date).slice(0, 10) >= asOf).slice(0, 10),
    };
  });
}

export const profileSchema = z.object({
  legalName: z.string().trim().min(2).max(200),
  legalForm: z.literal("SARLU"),
  regimeStatus: z.enum(["pending_verification", "simplified_if_eligible", "confirmed"]),
  regimeName: nullableText,
  accountingCurrency: z.literal("CDF"),
  commercialCurrencies: z.array(z.enum(["USD", "CDF"])).min(1).max(2),
  activities: z.array(z.string().trim().min(2).max(100)).max(20),
  nifStatus: z.enum(["in_progress", "registered", "not_applicable"]),
  nif: nullableText,
  rccm: nullableText,
  idnat: nullableText,
  taxRegistrationDate: dateString.nullable().optional(),
  taxCenter: nullableText,
  vatStatus: z.enum(["pending_verification", "not_subject", "subject"]),
  vatThreshold: z.number().positive().nullable().optional(),
}).refine((p) => p.commercialCurrencies.includes("USD") || p.commercialCurrencies.includes("CDF"));
export async function updateProfile(ctx: Ctx, input: z.infer<typeof profileSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const before = await requirePrimaryAdmin(tx, ctx);
    const patch = {
      ...input,
      regimeName: input.regimeName ?? null,
      nif: input.nif ?? null,
      rccm: input.rccm ?? null,
      idnat: input.idnat ?? null,
      taxRegistrationDate: input.taxRegistrationDate ?? null,
      taxCenter: input.taxCenter ?? null,
      vatThreshold: input.vatThreshold == null ? null : String(input.vatThreshold),
      updatedBy: ctx.userId,
      updatedAt: new Date(),
    };
    const [updated] = await tx.update(taxProfiles).set(patch).where(eq(taxProfiles.tenantId, ctx.tenantId)).returning();
    await audit(tx, ctx, "update", "tax_profile", before.id, { before, after: updated });
    return updated;
  });
}

export const ruleSchema = z.object({
  taxType: z.enum(TAX_TYPES),
  legalReference: z.string().trim().min(3).max(500),
  rate: z.number().min(0).max(100).nullable().optional(),
  threshold: z.number().positive().nullable().optional(),
  publicationDate: dateString.nullable().optional(),
  effectiveFrom: dateString,
  effectiveTo: dateString.nullable().optional(),
  justification: z.string().trim().min(5).max(2000),
  evidenceReference: z.string().trim().max(500).nullable().optional(),
}).refine((r) => !r.effectiveTo || r.effectiveTo >= r.effectiveFrom, { message: "La fin d'application doit être égale ou postérieure au début." })
  .refine((r) => !r.publicationDate || r.publicationDate <= r.effectiveFrom, { message: "La publication doit précéder la date d'entrée en vigueur." });
export async function addRuleVersion(ctx: Ctx, input: z.infer<typeof ruleSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    await requirePrimaryAdmin(tx, ctx);
    await tx.execute(sql`select id from tax_profiles where tenant_id = ${ctx.tenantId} for update`);
    const existing = await tx.select({ version: taxRuleVersions.version }).from(taxRuleVersions)
      .where(and(eq(taxRuleVersions.tenantId, ctx.tenantId), eq(taxRuleVersions.taxType, input.taxType)))
      .orderBy(desc(taxRuleVersions.version)).limit(1);
    const version = (existing[0]?.version ?? 0) + 1;
    const [row] = await tx.insert(taxRuleVersions).values({
      tenantId: ctx.tenantId, taxType: input.taxType, version, legalReference: input.legalReference,
      rate: input.rate == null ? null : String(input.rate), threshold: input.threshold == null ? null : String(input.threshold),
      publicationDate: input.publicationDate ?? null, effectiveFrom: input.effectiveFrom, effectiveTo: input.effectiveTo ?? null,
      justification: input.justification, evidenceReference: input.evidenceReference ?? null, createdBy: ctx.userId,
    }).returning();
    await audit(tx, ctx, "create", "tax_rule_version", row.id, row);
    return row;
  });
}

export const obligationSchema = z.object({
  taxType: z.enum(TAX_TYPES), periodFrom: dateString, periodTo: dateString,
  dueDate: dateString.nullable().optional(), currency: z.enum(["CDF", "USD"]).default("CDF"),
  indicativeAmount: z.number().min(0).default(0), ruleVersionId: z.string().uuid().nullable().optional(), notes: z.string().trim().max(2000).nullable().optional(),
}).refine((o) => o.periodTo >= o.periodFrom, { message: "La période de fin doit être égale ou postérieure à la période de début." });
export async function createObligation(ctx: Ctx, input: z.infer<typeof obligationSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    await requirePrimaryAdmin(tx, ctx);
    if (input.ruleVersionId) {
      const [rule] = await tx.select({ id: taxRuleVersions.id }).from(taxRuleVersions)
        .where(and(eq(taxRuleVersions.id, input.ruleVersionId), eq(taxRuleVersions.tenantId, ctx.tenantId), eq(taxRuleVersions.taxType, input.taxType)));
      if (!rule) throw badRequest("Version de règle introuvable pour ce type d'impôt.");
    }
    const [row] = await tx.insert(taxObligations).values({
      tenantId: ctx.tenantId, taxType: input.taxType, periodFrom: input.periodFrom, periodTo: input.periodTo,
      dueDate: input.dueDate ?? null, currency: input.currency, indicativeAmount: String(input.indicativeAmount),
      ruleVersionId: input.ruleVersionId ?? null, notes: input.notes ?? null, createdBy: ctx.userId,
    }).returning();
    await audit(tx, ctx, "create", "tax_obligation", row.id, row);
    return row;
  });
}

export const declareSchema = z.object({ amount: z.number().min(0), reference: z.string().trim().max(200).nullable().optional(), notes: z.string().trim().max(2000).nullable().optional() });
export async function declareObligation(ctx: Ctx, obligationId: string, input: z.infer<typeof declareSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    await requirePrimaryAdmin(tx, ctx);
    const [current] = await tx.select().from(taxObligations).where(and(eq(taxObligations.id, obligationId), eq(taxObligations.tenantId, ctx.tenantId))).for("update");
    if (!current) throw notFound("Obligation fiscale introuvable.");
    if (current.status !== "draft") throw new AppError("Seule une obligation brouillon peut être déclarée. La correction doit être tracée par une nouvelle écriture.", 409, "CONFLICT");
    const [updated] = await tx.update(taxObligations).set({
      declaredAmount: String(input.amount), declarationReference: input.reference ?? null, status: "declared",
      declaredBy: ctx.userId, declaredAt: new Date(), notes: input.notes ?? current.notes,
    }).where(eq(taxObligations.id, current.id)).returning();
    await audit(tx, ctx, "declare", "tax_obligation", current.id, { before: current, after: updated });
    return updated;
  });
}

export const paymentSchema = z.object({
  amount: z.number().positive(), paymentDate: dateString, reference: z.string().trim().max(200).nullable().optional(),
  evidenceReference: z.string().trim().max(500).nullable().optional(), accountId: z.string().uuid().optional(),
});
export async function recordTaxPayment(ctx: Ctx, obligationId: string, input: z.infer<typeof paymentSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    await requirePrimaryAdmin(tx, ctx);
    const [obligation] = await tx.select().from(taxObligations)
      .where(and(eq(taxObligations.id, obligationId), eq(taxObligations.tenantId, ctx.tenantId))).for("update");
    if (!obligation) throw notFound("Obligation fiscale introuvable.");
    if (obligation.status === "draft" || obligation.declaredAmount == null) throw badRequest("Déclarez d'abord le montant exact de l'obligation.");
    if (obligation.status === "paid") throw badRequest("Cette obligation est déjà entièrement payée.");
    const paidRows = await tx.select({ total: sql<string>`coalesce(sum(${taxPayments.amount}), 0)` }).from(taxPayments)
      .where(and(eq(taxPayments.tenantId, ctx.tenantId), eq(taxPayments.obligationId, obligation.id)));
    const alreadyPaid = Number(paidRows[0]?.total ?? 0);
    const declaredAmount = Number(obligation.declaredAmount);
    if (alreadyPaid + input.amount > declaredAmount + 0.005) throw badRequest(`Le paiement dépasse le solde déclaré (${(declaredAmount - alreadyPaid).toFixed(2)} ${obligation.currency}).`);
    const [payment] = await tx.insert(taxPayments).values({
      tenantId: ctx.tenantId, obligationId: obligation.id, amount: String(input.amount), currency: obligation.currency,
      paymentDate: input.paymentDate, reference: input.reference ?? null, evidenceReference: input.evidenceReference ?? null, accountId: input.accountId ?? null, createdBy: ctx.userId,
    }).returning();
    // Sans compte indiqué (impôt payé hors caisses suivies), le paiement reste une trace fiscale sans effet sur la trésorerie.
    if (input.accountId) {
      const account = await getAccount(tx, ctx.tenantId, input.accountId, true);
      if (account.currency !== obligation.currency) throw badRequest(`L'obligation est en ${obligation.currency} : choisissez un compte en ${obligation.currency}.`);
      const label = `Impôt ${obligation.taxType} ${obligation.periodFrom} → ${obligation.periodTo}`;
      const f = await recordFinTx(tx, ctx, { accountId: account.id, date: input.paymentDate, kind: "tax_payment", amount: -input.amount, category: obligation.taxType, description: label, sourceType: "tax_payment", sourceId: payment.id });
      await postEntry(tx, ctx, { journal: "TR", date: input.paymentDate, label, sourceType: "tax_payment", sourceId: payment.id, lines: [{ account: `@tax.${obligation.taxType}`, debit: f.usd }, { account: treasuryAccount(account.type), credit: f.usd }] });
    }
    const totalPaid = alreadyPaid + input.amount;
    if (totalPaid + 0.005 >= declaredAmount) {
      await tx.update(taxObligations).set({ status: "paid" }).where(eq(taxObligations.id, obligation.id));
    }
    await audit(tx, ctx, "payment", "tax_obligation", obligation.id, { payment, paidBefore: alreadyPaid, paidAfter: totalPaid, declaredAmount });
    return { payment, paidTotal: totalPaid, declaredAmount };
  });
}

export async function obligationPayments(ctx: Ctx, obligationId: string) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [obligation] = await tx.select({ id: taxObligations.id }).from(taxObligations)
      .where(and(eq(taxObligations.id, obligationId), eq(taxObligations.tenantId, ctx.tenantId)));
    if (!obligation) throw notFound("Obligation fiscale introuvable.");
    return tx.select().from(taxPayments).where(and(eq(taxPayments.tenantId, ctx.tenantId), eq(taxPayments.obligationId, obligationId))).orderBy(asc(taxPayments.paymentDate), asc(taxPayments.createdAt));
  });
}
