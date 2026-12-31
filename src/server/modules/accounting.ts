/**
 * Comptabilité (architecture compatible SYSCOHADA — états PROVISOIRES à valider par un professionnel comptable).
 * Montants en devise de base (USD). Toute écriture doit respecter : total débit = total crédit
 * (contrôle applicatif + contrainte PostgreSQL différée).
 */
import { z } from "zod";
import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import type { Tx } from "@/server/db/tx";
import { withTenant } from "@/server/db/tx";
import { accountingClosures, accounts, glAccounts, journalEntries, journalLines, journals, accountingAttestations, postingRules } from "@/db/schema";
import { AppError, audit, badRequest, conflict, nextNumber, num, round2, toUsd, today, type Ctx } from "@/server/lib/core";
import { todayKinshasa } from "@/lib/format";
import { isBalanced } from "@/lib/cost-engine";

export const DEFAULT_GL: [string, string, number, string][] = [
  ["101", "Capital social", 1, "equity"], ["110", "Report à nouveau", 1, "equity"], ["131", "Résultat net : bénéfice", 1, "equity"], ["139", "Résultat net : perte", 1, "equity"],
  ["244", "Matériel et mobilier", 2, "asset"], ["2844", "Amortissements du matériel", 2, "asset"],
  ["321", "Matières premières", 3, "asset"], ["338", "Emballages", 3, "asset"],
  ["361", "Produits finis", 3, "asset"], ["371", "Produits intermédiaires (semi-finis)", 3, "asset"],
  ["401", "Fournisseurs", 4, "liability"], ["411", "Clients", 4, "asset"], ["421", "Personnel, rémunérations dues", 4, "liability"],
  ["443", "État, taxes facturées aux clients", 4, "liability"], ["4194", "Clients, dettes pour emballages consignés", 4, "liability"], ["471", "Débiteurs et créditeurs divers", 4, "asset"],
  ["521", "Banques", 5, "asset"], ["541", "Instruments de monnaie électronique (Mobile Money)", 5, "asset"], ["571", "Caisse", 5, "asset"],
  ["602", "Achats de matières premières", 6, "expense"], ["603", "Variations des stocks de biens achetés", 6, "expense"], ["647", "Rémunérations et commissions des intermédiaires", 6, "expense"],
  ["605", "Autres achats", 6, "expense"], ["6051", "Électricité", 6, "expense"], ["6052", "Eau", 6, "expense"],
  ["608", "Achats d'emballages", 6, "expense"], ["612", "Transports", 6, "expense"], ["622", "Locations et charges locatives", 6, "expense"],
  ["624", "Entretien, réparations et maintenance", 6, "expense"], ["628", "Télécommunications", 6, "expense"],
  ["638", "Autres charges externes (administration)", 6, "expense"], ["658", "Charges diverses", 6, "expense"],
  ["64", "Impôts et taxes", 6, "expense"], ["661", "Rémunérations du personnel", 6, "expense"], ["659", "Pertes et ajustements de stock", 6, "expense"],
  ["681", "Dotations aux amortissements d'exploitation", 6, "expense"],
  ["702", "Ventes de produits finis", 7, "income"], ["706", "Services vendus (formations, accompagnements)", 7, "income"],
  ["656", "Pertes de change sur créances et dettes commerciales", 6, "expense"], ["756", "Gains de change sur créances et dettes commerciales", 7, "income"],
  ["736", "Variations de stocks de produits finis", 7, "income"], ["758", "Produits divers", 7, "income"],
  ["81", "Valeurs comptables des cessions d'immobilisations", 8, "expense"], ["82", "Produits des cessions d'immobilisations", 8, "income"],
];
export const DEFAULT_JOURNALS: [string, string][] = [
  ["VT", "Journal des ventes"], ["AC", "Journal des achats"], ["TR", "Journal de trésorerie"], ["OD", "Opérations diverses"],
];

/**
 * Règles d'imputation : les modules désignent une opération (« @sales », « @treasury.cash »…), jamais un numéro de compte.
 * `code` est la valeur par défaut ; un comptable peut la remplacer dans Comptabilité → Règles. Une modification ne
 * s'applique qu'aux nouvelles écritures : les écritures passées sont immuables.
 */
export const POSTING_RULES: Record<string, { label: string; code: string }> = {
  "stock.raw_material": { label: "Stock de matières premières", code: "321" }, "stock.packaging": { label: "Stock d'emballages", code: "338" },
  "stock.semi_finished": { label: "Stock de produits intermédiaires", code: "371" }, "stock.finished": { label: "Stock de produits finis", code: "361" },
  "stock.variation": { label: "Coût des ventes et production stockée", code: "736" }, "stock.loss": { label: "Pertes et écarts de stock", code: "659" },
  "treasury.cash": { label: "Caisse", code: "571" }, "treasury.bank": { label: "Banque", code: "521" }, "treasury.mobile_money": { label: "Mobile Money", code: "541" },
  "customers": { label: "Clients", code: "411" }, "suppliers": { label: "Fournisseurs", code: "401" },
  "sales": { label: "Ventes de produits", code: "702" }, "training": { label: "Formations et accompagnements", code: "706" }, "income.other": { label: "Autres recettes", code: "758" },
  "commission": { label: "Commissions des marketeurs", code: "647" },
  "fx.loss": { label: "Pertes de change", code: "656" }, "fx.gain": { label: "Gains de change", code: "756" },
  "tax.collected": { label: "Taxes facturées aux clients", code: "443" }, "deposit": { label: "Consignes d'emballages reçues", code: "4194" },
  "tax.IS": { label: "Impôt payé : IS", code: "64" }, "tax.IRPP": { label: "Impôt payé : IRPP", code: "64" }, "tax.VAT": { label: "Impôt payé : TVA", code: "64" },
  "tax.IPR": { label: "Impôt payé : IPR", code: "64" }, "tax.OTHER": { label: "Impôt payé : autres taxes", code: "64" },
  "asset.cost": { label: "Immobilisations : valeur d'achat", code: "244" }, "asset.depreciation": { label: "Immobilisations : amortissements cumulés", code: "2844" }, "asset.expense": { label: "Immobilisations : dotation de la période", code: "681" },
  "asset.disposal.cost": { label: "Cession : valeur nette sortie", code: "81" }, "asset.disposal.income": { label: "Cession : prix de vente", code: "82" },
  "opening": { label: "Contrepartie des soldes et stocks d'ouverture", code: "110" },
  "expense.raw_materials": { label: "Dépense : matières premières", code: "602" }, "expense.packaging": { label: "Dépense : emballages", code: "608" },
  "expense.transport": { label: "Dépense : transport", code: "612" }, "expense.salaries": { label: "Dépense : salaires", code: "661" },
  "expense.electricity": { label: "Dépense : électricité", code: "6051" }, "expense.water": { label: "Dépense : eau", code: "6052" },
  "expense.rent": { label: "Dépense : loyer", code: "622" }, "expense.maintenance": { label: "Dépense : entretien", code: "624" },
  "expense.communication": { label: "Dépense : communication", code: "628" }, "expense.administration": { label: "Dépense : administration", code: "638" },
  "expense.other": { label: "Dépense : autre", code: "658" },
};
const ruleRef = (key: string, fallback: string) => `@${key in POSTING_RULES ? key : fallback}`;
export const stockAccount = (kind: string) => ruleRef(`stock.${kind}`, "stock.raw_material");
export const treasuryAccount = (type: string) => ruleRef(`treasury.${type}`, "treasury.cash");
export const expenseAccount = (cat: string) => ruleRef(`expense.${cat}`, "expense.other");

export async function resolvedRules(tx: Tx, tenantId: string): Promise<Record<string, string>> {
  const custom = await tx.select({ key: postingRules.ruleKey, code: postingRules.accountCode }).from(postingRules).where(eq(postingRules.tenantId, tenantId));
  return { ...Object.fromEntries(Object.entries(POSTING_RULES).map(([k, v]) => [k, v.code])), ...Object.fromEntries(custom.map((r) => [r.key, r.code])) };
}

export const FX_LABEL = "Écart de change";
/** Écart de change à ajouter à une écriture dont les deux côtés n'utilisent pas le même taux. */
export const fxDifferenceLine = (debit: number, credit: number): Line[] => {
  const diff = round2(debit - credit);
  return diff > 0 ? [{ account: "@fx.gain", credit: diff, label: FX_LABEL }] : diff < 0 ? [{ account: "@fx.loss", debit: -diff, label: FX_LABEL }] : [];
};

export type Line = { account: string; debit?: number; credit?: number; label?: string };

/** Verrou partagé par les écritures, exclusif pour une clôture : une écriture en cours ne peut pas se glisser après la clôture. */
export const lockClosures = (tx: Tx, ctx: Ctx, exclusive = false) => tx.execute(exclusive
  ? sql`select pg_advisory_xact_lock(hashtext(${`closure:${ctx.workspaceId}`}))` : sql`select pg_advisory_xact_lock_shared(hashtext(${`closure:${ctx.workspaceId}`}))`);
export async function lockedUntil(tx: Tx, tenantId: string): Promise<string | null> {
  const [r] = await tx.select({ d: sql<string | null>`max(${accountingClosures.periodEnd})::text` }).from(accountingClosures).where(and(eq(accountingClosures.tenantId, tenantId), isNull(accountingClosures.reopenedAt)));
  return r?.d ?? null;
}

export async function postEntry(tx: Tx, ctx: Ctx, p: {
  journal: string; date: string; label: string; sourceType?: string; sourceId?: string; lines: Line[]; reversesId?: string;
  /** Clôture annuelle seulement : l'écriture porte la date du dernier jour, déjà verrouillé. */ closing?: true;
}) {
  if (p.date > today()) throw badRequest("Une opération ne peut pas être datée dans le futur.");
  await lockClosures(tx, ctx);
  const until = await lockedUntil(tx, ctx.tenantId);
  if (!p.closing && until && p.date <= until) throw conflict(`La période comptable est clôturée jusqu'au ${until.split("-").reverse().join("/")} : datez l'opération après cette date ou demandez la réouverture.`);
  const rules = p.lines.some((l) => l.account.startsWith("@")) ? await resolvedRules(tx, ctx.tenantId) : {};
  const lines = p.lines
    .map((l) => ({ account: l.account.startsWith("@") ? rules[l.account.slice(1)] ?? l.account : l.account, debit: round2(l.debit ?? 0), credit: round2(l.credit ?? 0), label: l.label }))
    .filter((l) => l.debit > 0 || l.credit > 0);
  if (lines.length < 2) return null;
  if (!isBalanced(lines)) throw badRequest("Écriture comptable déséquilibrée : total débit ≠ total crédit.");
  const codes = [...new Set(lines.map((l) => l.account))];
  const found = await tx.select({ code: glAccounts.code }).from(glAccounts)
    .where(and(eq(glAccounts.tenantId, ctx.tenantId), sql`${glAccounts.code} in ${codes}`));
  const missing = codes.filter((c) => !found.some((f) => f.code === c));
  if (missing.length) throw badRequest(`Compte(s) comptable(s) inexistant(s) : ${missing.join(", ")}`);
  const number = await nextNumber(tx, ctx.tenantId, "journal", "ECR");
  const [e] = await tx.insert(journalEntries).values({
    tenantId: ctx.tenantId, number, journalCode: p.journal, entryDate: p.date, label: p.label,
    sourceType: p.sourceType ?? null, sourceId: p.sourceId ?? null, reversesId: p.reversesId ?? null, createdBy: ctx.userId,
  }).returning();
  await tx.insert(journalLines).values(lines.map((l) => ({
    tenantId: ctx.tenantId, entryId: e.id, accountCode: l.account, debit: String(l.debit), credit: String(l.credit), label: l.label ?? null,
  })));
  return e;
}

/** Contre-passation traçable de toutes les écritures non encore corrigées d'une source. */
export async function reverseSourceEntries(tx: Tx, ctx: Ctx, sourceType: string, sourceId: string, label: string) {
  const entries = await tx.execute(sql`
    select e.* from journal_entries e
    where e.tenant_id = ${ctx.tenantId} and e.source_type = ${sourceType} and e.source_id = ${sourceId} and e.reverses_id is null
      and not exists (select 1 from journal_entries r where r.reverses_id = e.id)`);
  for (const e of entries.rows as { id: string; journal_code: string; label: string }[]) {
    const ls = await tx.select().from(journalLines).where(eq(journalLines.entryId, e.id));
    await postEntry(tx, ctx, {
      journal: e.journal_code, date: today(), label: `${label} — contre-passation de ${e.label}`,
      sourceType, sourceId, reversesId: e.id,
      lines: ls.map((l) => ({ account: l.accountCode, debit: num(l.credit), credit: num(l.debit), label: l.label ?? undefined })),
    });
  }
}

// ───────────── Règles d'imputation ─────────────
export async function listPostingRules(ctx: Ctx) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const current = await resolvedRules(tx, ctx.tenantId);
    return Object.entries(POSTING_RULES).map(([key, r]) => ({ key, label: r.label, defaultCode: r.code, code: current[key], customized: current[key] !== r.code }));
  });
}
export const postingRuleSchema = z.object({ code: z.string().min(1) });
export async function setPostingRule(ctx: Ctx, key: string, code: string) {
  if (!(key in POSTING_RULES)) throw badRequest("Règle d'imputation inconnue.");
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [account] = await tx.select().from(glAccounts).where(and(eq(glAccounts.tenantId, ctx.tenantId), eq(glAccounts.code, code)));
    if (!account || !account.active) throw badRequest(`Le compte ${code} n'existe pas dans le plan comptable : créez-le d'abord.`);
    const before = (await resolvedRules(tx, ctx.tenantId))[key];
    await tx.insert(postingRules).values({ tenantId: ctx.tenantId, workspaceId: ctx.workspaceId, ruleKey: key, accountCode: code, updatedBy: ctx.userId })
      .onConflictDoUpdate({ target: [postingRules.tenantId, postingRules.workspaceId, postingRules.ruleKey], set: { accountCode: code, updatedBy: ctx.userId, updatedAt: new Date() } });
    await audit(tx, ctx, "update", "posting_rule", key, { before, after: code });
    return { key, code };
  });
}

/** Écriture d'ouverture d'un compte de trésorerie : débit trésorerie / crédit report à nouveau. */
export async function postOpeningEntry(tx: Tx, ctx: Ctx, a: { id: string; name: string; type: string }, usd: number, date: string) {
  return postEntry(tx, ctx, { journal: "OD", date, label: `Solde d'ouverture — ${a.name}`, sourceType: "opening", sourceId: a.id, lines: [{ account: treasuryAccount(a.type), debit: usd }, { account: "@opening", credit: usd }] });
}
export async function accountsWithoutOpening(tx: Tx, tenantId: string) {
  return tx.select().from(accounts).where(and(eq(accounts.tenantId, tenantId), sql`${accounts.openingBalance} > 0`,
    sql`not exists (select 1 from journal_entries e where e.source_type = 'opening' and e.source_id = ${accounts.id}::text and e.tenant_id = ${tenantId})`));
}

/** Reprise des soldes d'ouverture saisis avant cette règle : une écriture par compte, une seule fois. */
export async function postMissingOpenings(ctx: Ctx) {
  const { fxFor } = await import("./finance");
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const missing = await accountsWithoutOpening(tx, ctx.tenantId);
    for (const a of missing) {
      const date = todayKinshasa(a.createdAt);
      await postOpeningEntry(tx, ctx, a, toUsd(num(a.openingBalance), await fxFor(tx, ctx.tenantId, a.currency, date)), date);
    }
    if (missing.length) await audit(tx, ctx, "create", "opening_entries", null, { accounts: missing.map((a) => a.name) });
    return { count: missing.length };
  });
}

// ───────────── Consultation ─────────────
const manualSchema = z.object({
  journal: z.enum(["VT", "AC", "TR", "OD"]).default("OD"),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  label: z.string().min(3), receiptRef: z.string().trim().max(120).optional(),
  lines: z.array(z.object({ account: z.string().min(1), debit: z.number().min(0).default(0), credit: z.number().min(0).default(0), label: z.string().optional() })).min(2),
});
export const manualEntrySchema = manualSchema;

export async function createManualEntry(ctx: Ctx, input: z.infer<typeof manualSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, (tx) => postManual(tx, ctx, input));
}
export async function postManual(tx: Tx, ctx: Ctx, input: z.infer<typeof manualSchema>) {
  for (const l of input.lines) if (l.debit > 0 && l.credit > 0) throw badRequest("Une ligne ne peut pas être à la fois au débit et au crédit.");
  const e = await postEntry(tx, ctx, { journal: input.journal, date: input.date, label: input.receiptRef ? `${input.label} (pièce ${input.receiptRef})` : input.label, sourceType: "manual", lines: input.lines });
  if (!e) throw badRequest("Écriture vide.");
  await audit(tx, ctx, "create", "journal_entry", e.id, { number: e.number });
  return e;
}

export async function listEntries(ctx: Ctx, q: { from?: string; to?: string; journal?: string; limit?: number }) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const r = await tx.execute(sql`
      select e.id, e.number, e.journal_code, e.entry_date, e.label, e.source_type, e.reverses_id,
        coalesce(json_agg(json_build_object('account', l.account_code, 'debit', l.debit, 'credit', l.credit) order by l.debit desc), '[]') as lines,
        sum(l.debit) as total
      from journal_entries e join journal_lines l on l.entry_id = e.id
      where e.tenant_id = ${ctx.tenantId}
        and (${q.from ?? null}::date is null or e.entry_date >= ${q.from ?? null}::date)
        and (${q.to ?? null}::date is null or e.entry_date <= ${q.to ?? null}::date)
        and (${q.journal ?? null}::text is null or e.journal_code = ${q.journal ?? null})
      group by e.id order by e.entry_date desc, e.number desc limit ${q.limit ?? 300}`);
    return r.rows;
  });
}

export async function chart(ctx: Ctx) {
  return withTenant(ctx.tenantId, ctx.workspaceId, (tx) => tx.select().from(glAccounts).where(eq(glAccounts.tenantId, ctx.tenantId)).orderBy(asc(glAccounts.code)));
}
export const glAccountSchema = z.object({
  code: z.string().regex(/^[1-9]\d{1,7}$/, "Code numérique (2 à 8 chiffres)"), label: z.string().min(2),
});
export async function addGlAccount(ctx: Ctx, i: z.infer<typeof glAccountSchema>) {
  const cls = Number(i.code[0]);
  const type = cls === 6 ? "expense" : cls === 7 ? "income" : cls === 1 ? "equity" : cls === 8 ? (Number(i.code[1] ?? 1) % 2 ? "expense" : "income") : "asset";
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const ex = await tx.select().from(glAccounts).where(and(eq(glAccounts.tenantId, ctx.tenantId), eq(glAccounts.code, i.code)));
    if (ex.length) throw new AppError("Ce compte existe déjà.", 409, "CONFLICT");
    const [a] = await tx.insert(glAccounts).values({ tenantId: ctx.tenantId, code: i.code, label: i.label, accountClass: cls, type }).returning();
    await audit(tx, ctx, "create", "gl_account", a.id);
    return a;
  });
}

type BalRow = { code: string; label: string | null; debit: number; credit: number; balance: number };
/** `beforeClosing` écarte les écritures de clôture annuelle : elles soldent les charges et produits sans changer l'activité. */
export async function balances(tx: Tx, tenantId: string, from: string | null, to: string | null, beforeClosing = false): Promise<BalRow[]> {
  const r = await tx.execute(sql`
    select l.account_code as code, max(a.label) as label, sum(l.debit) as debit, sum(l.credit) as credit
    from journal_lines l join journal_entries e on e.id = l.entry_id
    left join gl_accounts a on a.tenant_id = l.tenant_id and a.code = l.account_code
    where e.tenant_id = ${tenantId} and (not ${beforeClosing}::boolean or e.source_type is distinct from 'fiscal_year')
      and (${from}::date is null or e.entry_date >= ${from}::date) and (${to}::date is null or e.entry_date <= ${to}::date)
    group by l.account_code order by l.account_code`);
  return (r.rows as { code: string; label: string | null; debit: string; credit: string }[]).map((x) => ({
    code: x.code, label: x.label, debit: num(x.debit), credit: num(x.credit), balance: round2(num(x.debit) - num(x.credit)),
  }));
}

export const DISCLAIMER = "Document provisoire généré par N-MARKET MANAGER. Non officiellement conforme au SYSCOHADA tant qu'il n'a pas été validé par un professionnel comptable agréé.";

export async function trialBalance(ctx: Ctx, from: string | null, to: string | null) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const rows = await balances(tx, ctx.tenantId, from, to);
    const totalDebit = round2(rows.reduce((s, r) => s + r.debit, 0));
    const totalCredit = round2(rows.reduce((s, r) => s + r.credit, 0));
    return { rows, totalDebit, totalCredit, balanced: totalDebit === totalCredit, disclaimer: DISCLAIMER };
  });
}

export async function ledger(ctx: Ctx, code: string, from: string | null, to: string | null) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const opening = from ? (await balances(tx, ctx.tenantId, null, new Date(new Date(from).getTime() - 86400000).toISOString().slice(0, 10)))
      .find((b) => b.code === code)?.balance ?? 0 : 0;
    const r = await tx.execute(sql`
      select e.entry_date, e.number, e.label, l.debit, l.credit from journal_lines l join journal_entries e on e.id = l.entry_id
      where e.tenant_id = ${ctx.tenantId} and l.account_code = ${code}
        and (${from}::date is null or e.entry_date >= ${from}::date) and (${to}::date is null or e.entry_date <= ${to}::date)
      order by e.entry_date, e.created_at`);
    let run = opening;
    const rows = (r.rows as { entry_date: string; number: string; label: string; debit: string; credit: string }[]).map((x) => {
      run = round2(run + num(x.debit) - num(x.credit));
      return { date: x.entry_date, number: x.number, label: x.label, debit: num(x.debit), credit: num(x.credit), balance: run };
    });
    return { code, opening, rows, closing: run, disclaimer: DISCLAIMER };
  });
}

export async function incomeStatement(ctx: Ctx, from: string | null, to: string | null) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    // Classe 8 (SYSCOHADA) : comptes impairs en charges, pairs en produits.
    const rows = await balances(tx, ctx.tenantId, from, to, true);
    const charges = rows.filter((r) => /^(6|8[13579])/.test(r.code)).map((r) => ({ ...r, amount: r.balance }));
    const produits = rows.filter((r) => /^(7|8[02468])/.test(r.code)).map((r) => ({ ...r, amount: round2(-r.balance) }));
    const totalCharges = round2(charges.reduce((s, r) => s + r.amount, 0));
    const totalProduits = round2(produits.reduce((s, r) => s + r.amount, 0));
    return { charges, produits, totalCharges, totalProduits, result: round2(totalProduits - totalCharges), disclaimer: DISCLAIMER };
  });
}

export async function balanceSheet(ctx: Ctx, to: string | null) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const rows = await balances(tx, ctx.tenantId, null, to);
    const bs = rows.filter((r) => /^[1-5]/.test(r.code));
    // Les amortissements (comptes 28) se présentent à l'actif, en déduction des immobilisations.
    const isAsset = (r: { code: string; balance: number }) => r.balance > 0 || r.code.startsWith("28");
    const assets = bs.filter(isAsset).map((r) => ({ code: r.code, label: r.label, amount: r.balance }));
    const liabilities = bs.filter((r) => r.balance < 0 && !isAsset(r)).map((r) => ({ code: r.code, label: r.label, amount: round2(-r.balance) }));
    const result = round2(rows.filter((r) => /^[678]/.test(r.code)).reduce((s, r) => s - r.balance, 0));
    const totalAssets = round2(assets.reduce((s, r) => s + r.amount, 0));
    const totalLiabilities = round2(liabilities.reduce((s, r) => s + r.amount, 0) + result);
    return { assets, liabilities, result, totalAssets, totalLiabilities, balanced: totalAssets === totalLiabilities, disclaimer: DISCLAIMER };
  });
}

export async function treasuryTable(ctx: Ctx, from: string, to: string) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const before = await balances(tx, ctx.tenantId, null, new Date(new Date(from).getTime() - 86400000).toISOString().slice(0, 10));
    const during = await balances(tx, ctx.tenantId, from, to);
    const codes = [...new Set([...before, ...during].map((r) => r.code).filter((c) => c.startsWith("5")))].sort();
    const rows = codes.map((code) => {
      const o = before.find((b) => b.code === code)?.balance ?? 0;
      const d = during.find((b) => b.code === code);
      return { code, label: d?.label ?? before.find((b) => b.code === code)?.label ?? code, opening: o, inflows: d?.debit ?? 0, outflows: d?.credit ?? 0, closing: round2(o + (d?.debit ?? 0) - (d?.credit ?? 0)) };
    });
    return { rows, disclaimer: DISCLAIMER };
  });
}

export const attestationSchema = z.object({
  periodFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), periodTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  accountantName: z.string().min(3), licenseNumber: z.string().optional(), notes: z.string().optional(),
});
export async function addAttestation(ctx: Ctx, i: z.infer<typeof attestationSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [a] = await tx.insert(accountingAttestations).values({ tenantId: ctx.tenantId, ...i, licenseNumber: i.licenseNumber ?? null, notes: i.notes ?? null }).returning();
    await audit(tx, ctx, "create", "accounting_attestation", a.id, i);
    return a;
  });
}
export async function listAttestations(ctx: Ctx) {
  return withTenant(ctx.tenantId, ctx.workspaceId, (tx) => tx.select().from(accountingAttestations).where(eq(accountingAttestations.tenantId, ctx.tenantId)).orderBy(desc(accountingAttestations.createdAt)));
}
export { journals };
