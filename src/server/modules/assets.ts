/**
 * Immobilisations : un bien durable n'est pas une dépense de la période. Son coût est réparti par l'amortissement
 * (linéaire, en jours sur 360, à partir de la mise en service).
 */
import { z } from "zod";
import { and, asc, eq, sql } from "drizzle-orm";
import { withTenant, type Tx } from "@/server/db/tx";
import { assetDepreciations, fixedAssets } from "@/db/schema";
import { audit, badRequest, claimIdempotency, conflict, nextNumber, notFound, num, round2, setIdempotencyResult, today, toUsd, type Ctx } from "@/server/lib/core";
import { getConfig, requireApproval } from "./config";
import { postEntry, reverseSourceEntries, treasuryAccount } from "./accounting";
import { fxFor, getAccount, recordFinTx, reverseFinTx } from "./finance";

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const ASSET_CATEGORIES = ["material", "machine", "equipment", "furniture", "vehicle", "installation", "other"] as const;
export const assetSchema = z.object({
  name: z.string().min(2), acquisitionDate: dateStr, serviceDate: dateStr.optional(),
  /** Dans la devise du compte payeur ; en USD pour un bien déjà possédé. */
  cost: z.number().positive(), residualValue: z.number().min(0).default(0), months: z.number().int().min(1).max(600),
  accountId: z.string().uuid().optional(), priorDepreciation: z.number().min(0).default(0),
  category: z.enum(ASSET_CATEGORIES).optional(), supplierId: z.string().uuid().optional(), receiptRef: z.string().optional(), idempotencyKey: z.string().optional(),
}).superRefine((v, c) => {
  const issue = (path: string, message: string) => c.addIssue({ code: "custom", path: [path], message });
  if (v.residualValue >= v.cost) issue("residualValue", "La valeur résiduelle doit être inférieure au coût.");
  if (v.serviceDate && v.serviceDate < v.acquisitionDate) issue("serviceDate", "La mise en service ne peut pas précéder l'acquisition.");
  if (v.accountId && v.priorDepreciation) issue("priorDepreciation", "Les amortissements antérieurs ne concernent qu'un bien déjà possédé.");
  if (v.priorDepreciation > v.cost - v.residualValue) issue("priorDepreciation", "Les amortissements antérieurs dépassent la base amortissable.");
});
export const depreciationSchema = z.object({ period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Mois au format AAAA-MM") });

export const lastDay = (period: string) => { const [y, m] = period.split("-").map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };

/** Amortissement cumulé dû à la fin du mois `period`, ou au jour près si une date complète est donnée. */
export function cumulativeDepreciation(base: number, months: number, serviceDate: string, period: string) {
  const [y, m, d] = serviceDate.split("-").map(Number); const [py, pm, pd = 30] = period.split("-").map(Number);
  const days = ((py - y) * 12 + pm - m) * 30 + 1 + Math.min(pd, 30) - Math.min(d, 30);
  return days <= 0 ? 0 : round2((base * Math.min(days, months * 30)) / (months * 30));
}

/** Tableau d'amortissement prévu, par année. */
export function schedule(a: { costUsd: string | number; residualUsd: string | number; months: number; serviceDate: string }) {
  const cost = num(a.costUsd), base = cost - num(a.residualUsd), out: { year: number; amount: number; cumulative: number; net: number }[] = [];
  for (let year = Number(a.serviceDate.slice(0, 4)), done = 0; done < round2(base) && out.length < 60; year++) {
    const cumulative = cumulativeDepreciation(base, a.months, a.serviceDate, `${year}-12`);
    out.push({ year, amount: round2(cumulative - done), cumulative, net: round2(cost - cumulative) }); done = cumulative;
  }
  return out;
}

export async function createAsset(ctx: Ctx, i: z.infer<typeof assetSchema>) {
  if (i.acquisitionDate > today()) throw badRequest("Une acquisition ne peut pas être datée dans le futur.");
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const idem = await claimIdempotency(tx, ctx.tenantId, ctx.workspaceId, "asset", i.idempotencyKey);
    if (idem.replay) {
      const [done] = await tx.select().from(fixedAssets).where(eq(fixedAssets.id, idem.resultId ?? ""));
      if (!done) throw conflict("Cet enregistrement est déjà en cours.");
      return done;
    }
    const account = i.accountId ? await getAccount(tx, ctx.tenantId, i.accountId) : null;
    const fx = account ? await fxFor(tx, ctx.tenantId, account.currency, i.acquisitionDate) : 1;
    const cost = toUsd(i.cost, fx), prior = round2(i.priorDepreciation);
    const config = await getConfig(tx, ctx.tenantId);
    if (account) {
      requireApproval(ctx, cost, config.expenseApprovalThreshold, "Immobilisation");
      if (config.expenseReceiptThreshold && cost > config.expenseReceiptThreshold && !i.receiptRef) throw badRequest(`Justificatif obligatoire au-dessus de ${config.expenseReceiptThreshold} $ : indiquez la référence de la pièce.`);
    }
    const reference = await nextNumber(tx, ctx.tenantId, "asset", "IMM");
    const [a] = await tx.insert(fixedAssets).values({
      tenantId: ctx.tenantId, workspaceId: ctx.workspaceId, reference, name: i.name, acquisitionDate: i.acquisitionDate, serviceDate: i.serviceDate ?? i.acquisitionDate,
      costUsd: String(cost), residualUsd: String(toUsd(i.residualValue, fx)), priorUsd: String(prior), months: i.months, category: i.category ?? null, supplierId: i.supplierId ?? null, accountId: account?.id ?? null, receiptRef: i.receiptRef ?? null, createdBy: ctx.userId,
    }).returning();
    if (account) await recordFinTx(tx, ctx, { accountId: account.id, date: i.acquisitionDate, kind: "asset_purchase", amount: -i.cost, category: "Immobilisation", description: i.name, sourceType: "asset", sourceId: a.id, reference });
    await postEntry(tx, ctx, {
      journal: account ? "TR" : "OD", date: i.acquisitionDate, label: `${account ? "Acquisition" : "Reprise"} ${reference} — ${i.name}`, sourceType: "asset", sourceId: a.id,
      lines: [{ account: "@asset.cost", debit: cost }, { account: "@asset.depreciation", credit: prior }, { account: account ? treasuryAccount(account.type) : "@opening", credit: round2(cost - prior) }],
    });
    await audit(tx, ctx, "create", "asset", a.id, { reference, name: i.name, cost });
    await setIdempotencyResult(tx, ctx.tenantId, ctx.workspaceId, "asset", i.idempotencyKey, a.id);
    return a;
  });
}

const posted = sql<string>`(select coalesce(sum(d.amount_usd), 0) from asset_depreciations d where d.asset_id = fixed_assets.id)`;

export async function listAssets(ctx: Ctx) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const rows = await tx.select({ asset: fixedAssets, posted, lastPeriod: sql<string | null>`(select max(d.period) from asset_depreciations d where d.asset_id = fixed_assets.id)` })
      .from(fixedAssets).where(eq(fixedAssets.tenantId, ctx.tenantId)).orderBy(asc(fixedAssets.reference));
    return rows.map(({ asset: a, posted: p, lastPeriod }) => {
      const depreciated = round2(num(a.priorUsd) + num(p));
      return { ...a, cost: num(a.costUsd), depreciated, netValue: a.status === "disposed" ? 0 : round2(num(a.costUsd) - depreciated), lastPeriod, schedule: schedule(a) };
    });
  });
}

/** Dotations qui restent dues à la fin du mois. Avec `lock`, un second calcul simultané voit celles du premier. */
export async function pendingDepreciation(tx: Tx, tenantId: string, period: string, lock = false) {
  const q = tx.select().from(fixedAssets).where(and(eq(fixedAssets.tenantId, tenantId), eq(fixedAssets.status, "active"))).orderBy(asc(fixedAssets.id));
  const out: { asset: typeof fixedAssets.$inferSelect; due: number }[] = [];
  for (const asset of lock ? await q.for("update") : await q) {
    const [{ v }] = await tx.select({ v: sql<string>`coalesce(sum(${assetDepreciations.amountUsd}), 0)` }).from(assetDepreciations).where(eq(assetDepreciations.assetId, asset.id));
    const due = round2(cumulativeDepreciation(num(asset.costUsd) - num(asset.residualUsd), asset.months, asset.serviceDate, period) - num(asset.priorUsd) - num(v));
    if (due > 0) out.push({ asset, due });
  }
  return out;
}

/** Enregistre ce qui reste dû à la fin du mois : relancer le même mois n'ajoute rien, un mois oublié est rattrapé. */
export async function postDepreciation(ctx: Ctx, period: string) {
  const date = lastDay(period);
  if (date > today()) throw badRequest("Ce mois n'est pas terminé : l'amortissement s'enregistre à la fin du mois.");
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    let count = 0, total = 0;
    for (const { asset: a, due } of await pendingDepreciation(tx, ctx.tenantId, period, true)) {
      await tx.insert(assetDepreciations).values({ tenantId: ctx.tenantId, workspaceId: ctx.workspaceId, assetId: a.id, period, amountUsd: String(due), createdBy: ctx.userId });
      await postEntry(tx, ctx, {
        journal: "OD", date, label: `Amortissement ${period} — ${a.reference} ${a.name}`, sourceType: "asset_depreciation", sourceId: a.id,
        lines: [{ account: "@asset.expense", debit: due }, { account: "@asset.depreciation", credit: due }],
      });
      count++; total = round2(total + due);
    }
    if (count) await audit(tx, ctx, "create", "asset_depreciation", null, { period, count, total });
    return { count, total };
  });
}

export async function cancelAsset(ctx: Ctx, id: string, reason: string) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [a] = await tx.select().from(fixedAssets).where(and(eq(fixedAssets.id, id), eq(fixedAssets.tenantId, ctx.tenantId))).for("update");
    if (!a) throw notFound();
    if (a.status === "cancelled") throw conflict("Immobilisation déjà annulée.");
    if (a.status === "disposed") throw conflict("Ce bien est sorti : annulez d'abord sa sortie.");
    if ((await tx.select({ id: assetDepreciations.id }).from(assetDepreciations).where(eq(assetDepreciations.assetId, id)).limit(1)).length) throw conflict("Ce bien a déjà été amorti : il ne peut plus être annulé. Corrigez par une écriture validée avec votre comptable.");
    await tx.update(fixedAssets).set({ status: "cancelled", cancelReason: reason }).where(eq(fixedAssets.id, id));
    await reverseFinTx(tx, ctx, "asset", id);
    await reverseSourceEntries(tx, ctx, "asset", id, `Annulation ${a.reference}`);
    await audit(tx, ctx, "cancel", "asset", id, { reason });
    return { ok: true };
  });
}

export const disposalSchema = z.object({
  date: dateStr, kind: z.enum(["sale", "scrap"]), reason: z.string().trim().min(3),
  /** Vente : prix dans la devise du compte encaissé. */
  price: z.number().positive().optional(), accountId: z.string().uuid().optional(), idempotencyKey: z.string().optional(),
}).superRefine((v, c) => { if (v.kind === "sale" && (!v.price || !v.accountId)) c.addIssue({ code: "custom", path: ["price"], message: "Une vente exige un prix et le compte encaissé." }); });

/** Sortie d'un bien : amorti jusqu'au jour de la sortie, puis retiré ; le prix et la valeur nette vont au résultat. */
export async function disposeAsset(ctx: Ctx, id: string, i: z.infer<typeof disposalSchema>) {
  if (i.date > today()) throw badRequest("Une sortie ne peut pas être datée dans le futur.");
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const idem = await claimIdempotency(tx, ctx.tenantId, ctx.workspaceId, "asset.dispose", i.idempotencyKey);
    if (idem.replay) return { ok: true, replay: true };
    const [a] = await tx.select().from(fixedAssets).where(and(eq(fixedAssets.id, id), eq(fixedAssets.tenantId, ctx.tenantId))).for("update");
    if (!a) throw notFound("Immobilisation introuvable");
    if (a.status !== "active") throw conflict(a.status === "disposed" ? "Ce bien est déjà sorti." : "Cette immobilisation est annulée.");
    if (i.date < a.acquisitionDate) throw badRequest("La sortie ne peut pas précéder l'achat.");
    const [{ v }] = await tx.select({ v: sql<string>`coalesce(sum(${assetDepreciations.amountUsd}), 0)` }).from(assetDepreciations).where(eq(assetDepreciations.assetId, id));
    const booked = round2(num(a.priorUsd) + num(v)), due = round2(cumulativeDepreciation(num(a.costUsd) - num(a.residualUsd), a.months, a.serviceDate, i.date) - booked);
    if (due < 0) throw badRequest("Des amortissements ont déjà été enregistrés après cette date : choisissez une date plus récente.");
    if (due > 0) {
      await tx.insert(assetDepreciations).values({ tenantId: ctx.tenantId, workspaceId: ctx.workspaceId, assetId: id, period: i.date.slice(0, 7), amountUsd: String(due), createdBy: ctx.userId })
        .onConflictDoUpdate({ target: [assetDepreciations.assetId, assetDepreciations.period], set: { amountUsd: sql`${assetDepreciations.amountUsd} + ${String(due)}::numeric` } });
      await postEntry(tx, ctx, { journal: "OD", date: i.date, label: `Amortissement avant sortie — ${a.reference} ${a.name}`, sourceType: "asset_depreciation", sourceId: id, lines: [{ account: "@asset.expense", debit: due }, { account: "@asset.depreciation", credit: due }] });
    }
    const cost = num(a.costUsd), depreciated = round2(booked + due), label = `${i.kind === "sale" ? "Vente" : "Mise au rebut"} ${a.reference} — ${a.name}`; let usd = 0;
    await postEntry(tx, ctx, { journal: "OD", date: i.date, label, sourceType: "asset_disposal", sourceId: id, lines: [{ account: "@asset.depreciation", debit: depreciated }, { account: "@asset.disposal.cost", debit: round2(cost - depreciated) }, { account: "@asset.cost", credit: cost }] });
    if (i.kind === "sale") {
      const account = await getAccount(tx, ctx.tenantId, i.accountId!);
      usd = (await recordFinTx(tx, ctx, { accountId: account.id, date: i.date, kind: "asset_sale", amount: i.price!, category: "Immobilisation", description: label, sourceType: "asset_disposal", sourceId: id })).usd;
      await postEntry(tx, ctx, { journal: "TR", date: i.date, label, sourceType: "asset_disposal", sourceId: id, lines: [{ account: treasuryAccount(account.type), debit: usd }, { account: "@asset.disposal.income", credit: usd }] });
    }
    await tx.update(fixedAssets).set({ status: "disposed", disposedOn: i.date, disposalKind: i.kind, disposalUsd: String(usd), disposalReason: i.reason }).where(eq(fixedAssets.id, id));
    await audit(tx, ctx, "dispose", "asset", id, { reference: a.reference, kind: i.kind, date: i.date, price: usd, netValue: round2(cost - depreciated), reason: i.reason });
    await setIdempotencyResult(tx, ctx.tenantId, ctx.workspaceId, "asset.dispose", i.idempotencyKey, id);
    return { ok: true, netValue: round2(cost - depreciated), price: usd };
  });
}
export async function cancelDisposal(ctx: Ctx, id: string, reason: string) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [a] = await tx.select().from(fixedAssets).where(and(eq(fixedAssets.id, id), eq(fixedAssets.tenantId, ctx.tenantId))).for("update");
    if (!a) throw notFound("Immobilisation introuvable"); if (a.status !== "disposed") throw conflict("Ce bien n'est pas sorti.");
    await reverseFinTx(tx, ctx, "asset_disposal", id); await reverseSourceEntries(tx, ctx, "asset_disposal", id, `Annulation de sortie ${a.reference}`);
    await tx.update(fixedAssets).set({ status: "active", disposedOn: null, disposalKind: null, disposalUsd: null, disposalReason: null }).where(eq(fixedAssets.id, id));
    await audit(tx, ctx, "cancel", "asset_disposal", id, { reason });
    return { ok: true };
  });
}
