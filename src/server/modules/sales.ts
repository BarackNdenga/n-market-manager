/**
 * Ventes : validation = sortie de stock FEFO (lots approuvés, non périmés) + créance + paiement + écritures.
 * Annulations et retours sont des opérations correctives traçables (jamais de suppression).
 */
import { z } from "zod";
import { toBaseUnits } from "./units";
import { and, asc, eq, sql } from "drizzle-orm";
import { withTenant, type Tx } from "@/server/db/tx";
import { customers, products, saleItemLots, saleItems, saleReturnItems, saleReturns, sales, payments } from "@/db/schema";
import { audit, badRequest, claimIdempotency, conflict, forbidden, lockProducts, nextNumber, notFound, num, round2, round3, setIdempotencyResult, toUsd, today, type Ctx } from "@/server/lib/core";
import { postEntry, reverseSourceEntries, stockAccount } from "./accounting";
import { getConfig } from "./config";
import { ownsCustomer } from "./master";
import { cancelPaymentRecord, fxFor, getAccount, recordPayment } from "./finance";
import { allocate, getMainLocation, getPosLocation, recordMovement } from "./stock";
import { computeTaxes } from "@/lib/taxes";
import { activeTaxes } from "./invoice-taxes";
import { getMarketerById, getMarketerForUser, getMarketerLocation, productRates } from "./marketers";

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const paymentInput = z.object({ accountId: z.string().uuid(), amount: z.number().positive(), method: z.string().optional() });

export const saleSchema = z.object({
  customerId: z.string().uuid().nullish(), posId: z.string().uuid().nullish(), marketerId: z.string().uuid().nullish(), saleDate: dateStr.optional(), currency: z.enum(["USD", "CDF"]).default("USD"),
  mode: z.enum(["sale", "order", "quote"]).default("sale"), validUntil: dateStr.optional(), notes: z.string().nullish(), discount: z.number().min(0).default(0),
  items: z.array(z.object({ productId: z.string().uuid(), qty: z.number().positive(), unit: z.string().nullish(), unitPrice: z.number().min(0), discount: z.number().min(0).default(0) })).min(1, "Ajoutez au moins un produit"),
  payment: paymentInput.optional(), idempotencyKey: z.string().optional(),
});

/** Un marketeur n'accède qu'à ses propres ventes. */
const ownsSale = (ctx: Ctx, s: { sellerId: string | null }) => ctx.role !== "marketer" || s.sellerId === ctx.userId;

async function customerBalanceUsd(tx: Tx, tenantId: string, customerId: string) {
  const r = await tx.execute(sql`select coalesce(sum(balance / fx_rate), 0) as b from sales where tenant_id = ${tenantId} and customer_id = ${customerId} and status = 'validated'`);
  return num((r.rows[0] as { b: string }).b);
}

export async function createSale(ctx: Ctx, i: z.infer<typeof saleSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const idem = await claimIdempotency(tx, ctx.tenantId, ctx.workspaceId, "sale.create", i.idempotencyKey);
    if (idem.replay) return { replay: true, id: idem.resultId };
    if (i.customerId) {
      const [c] = await tx.select().from(customers).where(and(eq(customers.id, i.customerId), eq(customers.tenantId, ctx.tenantId)));
      if (!c) throw notFound("Client introuvable");
      if (!c.active) throw badRequest("Ce client est désactivé.");
    }
    if (i.marketerId && ctx.role !== "marketer" && !ctx.permissions.includes("marketers.manage")) throw badRequest("Vous ne pouvez pas vendre au nom de ce marketeur.");
    const marketer = ctx.role === "marketer" ? await getMarketerForUser(tx, ctx, ctx.userId) : i.marketerId ? await getMarketerById(tx, ctx, i.marketerId) : null;
    if (marketer && i.posId) throw badRequest("Une vente marketeur ne peut pas cibler simultanément un point de vente.");
    const location = marketer ? await getMarketerLocation(tx, ctx, marketer.id) : i.posId ? await getPosLocation(tx, ctx.tenantId, i.posId) : await getMainLocation(tx, ctx.tenantId);
    const pids = [...new Set(i.items.map((x) => x.productId))];
    const prods = await tx.select().from(products).where(and(eq(products.tenantId, ctx.tenantId), sql`${products.id} in ${pids}`));
    if (prods.length !== pids.length) throw notFound("Produit introuvable");
    const inactive = prods.find((p) => !p.active || !["finished", "semi_finished"].includes(p.kind));
    if (inactive) throw badRequest(`« ${inactive.name} » ne peut pas être vendu (produit inactif ou matière/emballage).`);

    let lineSum = 0, lineDiscounts = 0;
    const entered = await toBaseUnits(tx, ctx.tenantId, i.items);
    const lines = entered.map((x) => {
      const gross = round2(x.qty * x.unitPrice);
      if (x.discount > gross) throw badRequest("Une remise ne peut pas dépasser le montant de la ligne.");
      lineSum += gross - x.discount; lineDiscounts += x.discount;
      return { ...x, lineTotal: round2(gross - x.discount) };
    });
    const subtotal = round2(lineSum);
    if (i.discount > subtotal) throw badRequest("La remise globale dépasse le montant de la vente.");
    const taxed = computeTaxes(lines.map((l) => ({ amount: l.lineTotal, exempt: prods.find((p) => p.id === l.productId)!.taxExempt })), i.discount, await activeTaxes(tx, ctx.tenantId));
    const total = taxed.total;
    const saleDate = i.saleDate ?? today();
    if (saleDate > today()) throw badRequest("Une vente ne peut pas être datée dans le futur.");
    if (i.mode === "quote" && !i.customerId) throw badRequest("Un devis s'adresse à un client identifié.");
    if (i.validUntil && i.validUntil < saleDate) throw badRequest("La date de validité ne peut pas précéder la date du devis.");
    const fx = await fxFor(tx, ctx.tenantId, i.currency, saleDate);
    // Remise réelle : remises saisies + écart avec le prix du catalogue (un prix abaissé à la main est aussi une remise).
    const maxDiscount = (await getConfig(tx, ctx.tenantId)).saleDiscountMaxPct;
    if (maxDiscount && !ctx.permissions.includes("sales.discount")) {
      const reference = entered.reduce((s, x) => s + x.qty * Math.max(x.unitPrice, num(prods.find((p) => p.id === x.productId)!.salePrice) * fx), 0);
      const pct = reference > 0 ? round2((1 - (subtotal - i.discount) / reference) * 100) : 0;
      if (pct > maxDiscount) throw forbidden(`Remise de ${pct} % : le maximum autorisé est ${maxDiscount} %. Demandez à un responsable.`);
    }
    const isQuote = i.mode === "quote"; const status = isQuote ? "quote" : "order";
    const number = isQuote ? await nextNumber(tx, ctx.tenantId, "quote", "DEV") : await nextNumber(tx, ctx.tenantId, "sale", "VTE");
    const [s] = await tx.insert(sales).values({
      tenantId: ctx.tenantId, number, status, quoteNumber: isQuote ? number : null, validUntil: i.validUntil ?? null, customerId: i.customerId ?? null, posId: i.posId ?? null, sellerId: marketer?.userId ?? ctx.userId, sellerName: marketer?.name ?? ctx.userName,
      commissionType: marketer?.commissionType ?? null, commissionValue: marketer?.commissionValue ?? null, commissionBasePrice: marketer?.basePrice ?? null,
      locationId: location.id, saleDate, currency: i.currency, fxRate: String(fx), subtotal: String(subtotal), discountTotal: String(round2(lineDiscounts + i.discount)),
      total: String(total), balance: String(total), taxTotal: String(taxed.taxTotal), taxLines: taxed.lines, notes: i.notes ?? null, createdBy: ctx.userId,
    }).returning();
    const rates = marketer ? await productRates(tx, marketer.id) : [];
    await tx.insert(saleItems).values(lines.map((l, k) => ({
      tenantId: ctx.tenantId, saleId: s.id, productId: l.productId, qty: String(l.qty), unitPrice: String(l.unitPrice), enteredUnit: l.enteredUnit, enteredQty: l.enteredQty, discount: String(l.discount), lineTotal: String(l.lineTotal),
      taxAmount: String(taxed.perLine[k].tax), taxAdded: String(taxed.perLine[k].added),
      commissionType: rates.find((r) => r.productId === l.productId)?.commissionType, commissionValue: rates.find((r) => r.productId === l.productId)?.commissionValue,
    })));
    let result: { id: string; number: string; invoiceNumber?: string | null; status: string } = { id: s.id, number, status };
    if (i.mode === "sale") {
      const f = await finalizeSale(tx, ctx, s.id, i.payment);
      result = { id: s.id, number, invoiceNumber: f.invoiceNumber, status: "validated" };
    }
    await audit(tx, ctx, "create", "sale", s.id, { number, total, mode: i.mode });
    await setIdempotencyResult(tx, ctx.tenantId, ctx.workspaceId, "sale.create", i.idempotencyKey, s.id);
    return result;
  });
}

async function finalizeSale(tx: Tx, ctx: Ctx, saleId: string, payment?: z.infer<typeof paymentInput>) {
  const [s] = await tx.select().from(sales).where(and(eq(sales.id, saleId), eq(sales.tenantId, ctx.tenantId))).for("update");
  if (!s || !ownsSale(ctx, s)) throw notFound("Vente introuvable");
  if (s.status === "quote") throw conflict("Ce devis doit d'abord être accepté.");
  if (s.status !== "order") throw conflict("Cette vente est déjà validée ou annulée (double validation refusée).");
  const items = await tx.select().from(saleItems).where(eq(saleItems.saleId, saleId));
  const prods = await tx.select().from(products).where(and(eq(products.tenantId, ctx.tenantId), sql`${products.id} in ${items.map((x) => x.productId)}`));
  await lockProducts(tx, ctx.tenantId, items.map((x) => x.productId));
  const total = num(s.total);
  const fx = num(s.fxRate);
  const payAmount = payment ? round2(payment.amount) : 0;
  if (payAmount > total + 0.005) throw badRequest(`Le montant payé (${payAmount}) dépasse le total de la vente (${total}).`);
  const balance = round2(total - payAmount);
  if (balance > 0.005) {
    if (!s.customerId) throw badRequest("Une vente à crédit (paiement partiel ou nul) exige un client identifié.");
    const [c] = await tx.select().from(customers).where(eq(customers.id, s.customerId));
    const limit = num(c.creditLimit);
    if (limit > 0) {
      const after = (await customerBalanceUsd(tx, ctx.tenantId, c.id)) + toUsd(balance, fx);
      if (after > limit + 0.005) throw badRequest(`Limite de crédit dépassée pour ${c.name} : plafond ${limit.toFixed(2)} $, encours après vente ${after.toFixed(2)} $.`);
    }
  }
  if (payment) {
    const acc = await getAccount(tx, ctx.tenantId, payment.accountId);
    if (acc.currency !== s.currency) throw badRequest(`La vente est en ${s.currency} : choisissez un compte en ${s.currency}.`);
  }
  // Sortie de stock FEFO
  let costTotal = 0;
  const cogsByAccount = new Map<string, number>();
  for (const it of items) {
    const prod = prods.find((p) => p.id === it.productId)!;
    const allocs = await allocate(tx, ctx.tenantId, { productId: it.productId, locationId: s.locationId, qty: num(it.qty), sellableOnly: true });
    let itemCost = 0;
    for (const a of allocs) {
      await recordMovement(tx, ctx, { productId: it.productId, lotId: a.lotId, locationId: s.locationId, qty: -a.qty, type: "sale", unitCost: a.unitCost, sourceType: "sale", sourceId: saleId, date: s.saleDate });
      await tx.insert(saleItemLots).values({ tenantId: ctx.tenantId, saleItemId: it.id, saleId, productId: it.productId, lotId: a.lotId, qty: String(a.qty), unitCost: String(a.unitCost) });
      itemCost += a.qty * a.unitCost;
    }
    const unitCost = Math.round((itemCost / num(it.qty) + Number.EPSILON) * 10000) / 10000;
    await tx.update(saleItems).set({ unitCost: String(unitCost) }).where(eq(saleItems.id, it.id));
    costTotal += itemCost;
    const acct = stockAccount(prod.kind);
    cogsByAccount.set(acct, (cogsByAccount.get(acct) ?? 0) + itemCost);
  }
  const cogsCredits = [...cogsByAccount].map(([account, v]) => ({ account, credit: round2(v) }));
  costTotal = round2(cogsCredits.reduce((t, c) => t + c.credit, 0));
  const invoiceNumber = await nextNumber(tx, ctx.tenantId, "invoice", "FAC");
  const totalUsd = toUsd(total, fx), taxUsd = toUsd(num(s.taxTotal), fx);
  await postEntry(tx, ctx, {
    journal: "VT", date: s.saleDate, label: `Facture ${invoiceNumber} (${s.number})`, sourceType: "sale", sourceId: saleId,
    lines: [{ account: "@customers", debit: totalUsd }, { account: "@sales", credit: round2(totalUsd - taxUsd) }, { account: "@tax.collected", credit: taxUsd }],
  });
  await postEntry(tx, ctx, {
    journal: "VT", date: s.saleDate, label: `Coût des ventes ${invoiceNumber}`, sourceType: "sale", sourceId: saleId,
    lines: [{ account: "@stock.variation", debit: round2(cogsCredits.reduce((t, c) => t + c.credit, 0)) }, ...cogsCredits],
  });
  await tx.update(sales).set({ status: "validated", invoiceNumber, costTotal: String(costTotal), paid: "0", balance: String(total), paymentMethod: payment?.method ?? (payAmount > 0 ? "cash" : "credit") }).where(eq(sales.id, saleId));
  if (payment && payAmount > 0) await applyPayment(tx, ctx, saleId, { ...payment, amount: payAmount, date: s.saleDate });
  return { invoiceNumber };
}

async function applyPayment(tx: Tx, ctx: Ctx, saleId: string, p: { accountId: string; amount: number; method?: string; date?: string }) {
  const [s] = await tx.select().from(sales).where(eq(sales.id, saleId)).for("update");
  const amount = round2(p.amount);
  if (amount > num(s.balance) + 0.005) throw badRequest(`Le paiement (${amount}) dépasse le solde restant (${num(s.balance)}).`);
  const acc = await getAccount(tx, ctx.tenantId, p.accountId);
  if (acc.currency !== s.currency) throw badRequest(`La vente est en ${s.currency} : choisissez un compte en ${s.currency}.`);
  const fx = num(s.fxRate);
  const pay = await recordPayment(tx, ctx, {
    bookUsd: round2(toUsd(num(s.balance), fx) - toUsd(round2(num(s.balance) - amount), fx)),
    direction: "in", partyType: "customer", customerId: s.customerId, saleId, accountId: acc.id, amount, method: p.method, date: p.date,
    label: `Encaissement facture ${s.invoiceNumber ?? s.number}`,
  });
  const paid = round2(num(s.paid) + amount);
  await tx.update(sales).set({ paid: String(paid), balance: String(round2(num(s.total) - num(s.returnedTotal) - paid)) }).where(eq(sales.id, saleId));
  return pay.payment;
}

/** Devis accepté : il devient une commande, avec un nouveau numéro. Prix et quantités restent ceux du devis. */
export async function acceptQuote(ctx: Ctx, saleId: string) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [s] = await tx.select().from(sales).where(and(eq(sales.id, saleId), eq(sales.tenantId, ctx.tenantId))).for("update");
    if (!s || !ownsSale(ctx, s)) throw notFound("Devis introuvable");
    if (s.status !== "quote") throw conflict("Seul un devis en attente peut être accepté.");
    if (s.validUntil && s.validUntil < today()) throw conflict(`Ce devis a expiré le ${s.validUntil.split("-").reverse().join("/")} : établissez un nouveau devis aux prix du jour.`);
    const number = await nextNumber(tx, ctx.tenantId, "sale", "VTE");
    await tx.update(sales).set({ status: "order", number, saleDate: today(), fxRate: String(await fxFor(tx, ctx.tenantId, s.currency, today())) }).where(eq(sales.id, saleId));
    await audit(tx, ctx, "accept", "quote", saleId, { quote: s.number, number });
    return { id: saleId, number, status: "order" };
  });
}

export const validateOrderSchema = z.object({ payment: paymentInput.optional(), idempotencyKey: z.string().optional() });
export async function validateOrder(ctx: Ctx, saleId: string, i: z.infer<typeof validateOrderSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const idem = await claimIdempotency(tx, ctx.tenantId, ctx.workspaceId, "sale.validate", i.idempotencyKey);
    if (idem.replay) return { replay: true };
    // La facture porte la date et le taux du jour où le stock sort, pas ceux de la commande.
    const [o] = await tx.select().from(sales).where(and(eq(sales.id, saleId), eq(sales.tenantId, ctx.tenantId))).for("update");
    if (o?.status === "order" && ownsSale(ctx, o) && o.saleDate !== today()) await tx.update(sales).set({ saleDate: today(), fxRate: String(await fxFor(tx, ctx.tenantId, o.currency, today())) }).where(eq(sales.id, saleId));
    const f = await finalizeSale(tx, ctx, saleId, i.payment);
    await audit(tx, ctx, "validate", "sale", saleId, f);
    await setIdempotencyResult(tx, ctx.tenantId, ctx.workspaceId, "sale.validate", i.idempotencyKey, saleId);
    return f;
  });
}

export const paySaleSchema = z.object({ accountId: z.string().uuid(), amount: z.number().positive(), method: z.string().optional(), date: dateStr.optional(), idempotencyKey: z.string().optional() });
export async function paySale(ctx: Ctx, saleId: string, i: z.infer<typeof paySaleSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const idem = await claimIdempotency(tx, ctx.tenantId, ctx.workspaceId, "sale.pay", i.idempotencyKey);
    if (idem.replay) return { replay: true };
    const [s] = await tx.select().from(sales).where(and(eq(sales.id, saleId), eq(sales.tenantId, ctx.tenantId))).for("update");
    if (!s || !ownsSale(ctx, s)) throw notFound("Vente introuvable");
    if (s.status !== "validated") throw conflict("Seule une vente validée peut être payée.");
    const p = await applyPayment(tx, ctx, saleId, i);
    await audit(tx, ctx, "pay", "sale", saleId, { amount: i.amount, ref: p.reference });
    await setIdempotencyResult(tx, ctx.tenantId, ctx.workspaceId, "sale.pay", i.idempotencyKey, p.id);
    return p;
  });
}

/** Règlement d'un client : alloué aux factures ouvertes les plus anciennes (même devise que le compte). */
export const payCustomerSchema = paySaleSchema;
export async function payCustomer(ctx: Ctx, customerId: string, i: z.infer<typeof paySaleSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const idem = await claimIdempotency(tx, ctx.tenantId, ctx.workspaceId, "customer.pay", i.idempotencyKey);
    if (idem.replay) return { replay: true };
    if (ctx.role === "marketer" && !(await ownsCustomer(tx, ctx, customerId))) throw notFound("Client introuvable");
    const acc = await getAccount(tx, ctx.tenantId, i.accountId);
    const open = await tx.select().from(sales).where(and(eq(sales.tenantId, ctx.tenantId), eq(sales.customerId, customerId), eq(sales.status, "validated"), eq(sales.currency, acc.currency), sql`${sales.balance} > 0`, ...(ctx.role === "marketer" ? [eq(sales.sellerId, ctx.userId)] : [])))
      .orderBy(asc(sales.saleDate), asc(sales.createdAt)).for("update");
    const due = round2(open.reduce((t, s) => t + num(s.balance), 0));
    if (i.amount > due + 0.005) throw badRequest(`Le règlement (${i.amount}) dépasse la dette du client en ${acc.currency} (${due}).`);
    let left = round2(i.amount);
    const receipts: string[] = [];
    for (const s of open) {
      if (left <= 0.004) break;
      const part = Math.min(left, num(s.balance));
      const p = await applyPayment(tx, ctx, s.id, { ...i, amount: part });
      receipts.push(p.reference);
      left = round2(left - part);
    }
    await audit(tx, ctx, "pay", "customer", customerId, { amount: i.amount, receipts });
    await setIdempotencyResult(tx, ctx.tenantId, ctx.workspaceId, "customer.pay", i.idempotencyKey, receipts[0] ?? "");
    return { receipts };
  });
}

export const cancelSaleSchema = z.object({ reason: z.string().trim().min(5, "Un motif justifié est obligatoire") });
export async function cancelSale(ctx: Ctx, saleId: string, reason: string) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [s] = await tx.select().from(sales).where(and(eq(sales.id, saleId), eq(sales.tenantId, ctx.tenantId))).for("update");
    if (!s) throw notFound("Vente introuvable");
    if (s.status === "cancelled") throw conflict("Vente déjà annulée.");
    if (s.status === "order" || s.status === "quote") {
      await tx.update(sales).set({ status: "cancelled", cancelReason: reason, cancelledAt: new Date(), balance: "0" }).where(eq(sales.id, saleId));
      await audit(tx, ctx, "cancel", "sale", saleId, { reason });
      return { ok: true };
    }
    if (num(s.returnedTotal) > 0) throw conflict("Cette vente a fait l'objet de retours : annulation impossible.");
    const sil = await tx.select().from(saleItemLots).where(eq(saleItemLots.saleId, saleId));
    await lockProducts(tx, ctx.tenantId, sil.map((x) => x.productId));
    for (const l of sil) {
      await recordMovement(tx, ctx, { productId: l.productId, lotId: l.lotId, locationId: s.locationId, qty: num(l.qty), type: "sale_cancel", unitCost: num(l.unitCost), sourceType: "sale_cancel", sourceId: saleId, reason });
    }
    const pays = await tx.select().from(payments).where(and(eq(payments.saleId, saleId), eq(payments.status, "validated"), eq(payments.direction, "in")));
    for (const p of pays) await cancelPaymentRecord(tx, ctx, p.id);
    await reverseSourceEntries(tx, ctx, "sale", saleId, `Annulation ${s.invoiceNumber ?? s.number}`);
    await tx.update(sales).set({ status: "cancelled", cancelReason: reason, cancelledAt: new Date(), balance: "0" }).where(eq(sales.id, saleId));
    await audit(tx, ctx, "cancel", "sale", saleId, { reason, refunded: pays.length });
    return { ok: true };
  });
}

export const returnSchema = z.object({
  reason: z.string().trim().min(5, "Un motif est obligatoire"), date: dateStr.optional(),
  items: z.array(z.object({ saleItemId: z.string().uuid(), qty: z.number().positive(), restock: z.boolean().default(true) })).min(1),
  refundAccountId: z.string().uuid().optional(), idempotencyKey: z.string().optional(),
});
export async function createReturn(ctx: Ctx, saleId: string, i: z.infer<typeof returnSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const idem = await claimIdempotency(tx, ctx.tenantId, ctx.workspaceId, "sale.return", i.idempotencyKey);
    if (idem.replay) return { replay: true };
    const [s] = await tx.select().from(sales).where(and(eq(sales.id, saleId), eq(sales.tenantId, ctx.tenantId))).for("update");
    if (!s) throw notFound("Vente introuvable");
    if (s.status !== "validated") throw conflict("Seule une vente validée peut faire l'objet d'un retour.");
    const items = await tx.select().from(saleItems).where(eq(saleItems.saleId, saleId));
    await lockProducts(tx, ctx.tenantId, items.map((x) => x.productId));
    const date = i.date ?? today();
    const added = items.reduce((t, x) => t + num(x.taxAdded), 0);
    const ratio = num(s.subtotal) > 0 ? (num(s.total) - added) / num(s.subtotal) : 1;
    let returnValue = 0, returnTax = 0, restockCost = 0;
    const retRows: { saleItemId: string; productId: string; qty: number; restocked: boolean; value: number }[] = [];
    const prods = await tx.select().from(products).where(sql`${products.id} in ${items.map((x) => x.productId)}`);
    const stockCostByAcct = new Map<string, number>();
    for (const r of i.items) {
      const it = items.find((x) => x.id === r.saleItemId);
      if (!it) throw badRequest("Ligne de vente inconnue.");
      const left = round3(num(it.qty) - num(it.returnedQty));
      if (r.qty > left + 0.0005) throw badRequest(`Quantité retournée (${r.qty}) supérieure à la quantité restante retournable (${left}).`);
      const part = r.qty / num(it.qty), value = round2(round2(num(it.lineTotal) * part * ratio) + round2(num(it.taxAdded) * part));
      returnValue += value; returnTax += round2(num(it.taxAmount) * part);
      retRows.push({ saleItemId: it.id, productId: it.productId, qty: r.qty, restocked: r.restock, value });
      if (r.restock) {
        let need = r.qty;
        const lotsUsed = await tx.select().from(saleItemLots).where(eq(saleItemLots.saleItemId, it.id)).orderBy(asc(saleItemLots.id));
        for (const l of lotsUsed) {
          if (need <= 0) break;
          const room = round3(num(l.qty) - num(l.returnedQty));
          const give = Math.min(room, need);
          if (give <= 0) continue;
          await recordMovement(tx, ctx, { productId: l.productId, lotId: l.lotId, locationId: s.locationId, qty: give, type: "sale_return", unitCost: num(l.unitCost), sourceType: "sale_return", sourceId: saleId, reason: i.reason, date });
          await tx.update(saleItemLots).set({ returnedQty: String(round3(num(l.returnedQty) + give)) }).where(eq(saleItemLots.id, l.id));
          restockCost += give * num(l.unitCost);
          const acct = stockAccount(prods.find((p) => p.id === it.productId)!.kind);
          stockCostByAcct.set(acct, (stockCostByAcct.get(acct) ?? 0) + give * num(l.unitCost));
          need = round3(need - give);
        }
      }
      await tx.update(saleItems).set({ returnedQty: String(round3(num(it.returnedQty) + r.qty)) }).where(eq(saleItems.id, it.id));
      it.returnedQty = String(round3(num(it.returnedQty) + r.qty));
    }
    returnValue = round2(returnValue); returnTax = round2(returnTax);
    // Dernier retour : il solde exactement la vente, sans centime d'arrondi restant.
    if (items.every((x) => num(x.returnedQty) >= num(x.qty) - 0.0005)) {
      const rest = round2(num(s.total) - num(s.returnedTotal)), last = retRows[retRows.length - 1];
      last.value = round2(last.value + rest - returnValue); returnValue = rest; returnTax = round2(num(s.taxTotal) - num(s.returnedTax));
    }
    const applied = round2(Math.min(num(s.balance), returnValue));
    const refund = round2(returnValue - applied);
    if (refund > 0.005 && !i.refundAccountId) throw badRequest(`Le client a déjà payé : un remboursement de ${refund} ${s.currency} est dû, indiquez le compte de remboursement.`);
    const number = await nextNumber(tx, ctx.tenantId, "sale_return", "RET");
    const [ret] = await tx.insert(saleReturns).values({
      tenantId: ctx.tenantId, number, saleId, reason: i.reason, returnValue: String(returnValue), appliedToBalance: String(applied), refundAmount: String(refund),
      accountId: refund > 0.005 ? i.refundAccountId! : null, returnDate: date, createdBy: ctx.userId,
    }).returning();
    await tx.insert(saleReturnItems).values(retRows.map((r) => ({ tenantId: ctx.tenantId, returnId: ret.id, saleItemId: r.saleItemId, productId: r.productId, qty: String(r.qty), restocked: r.restocked, value: String(r.value) })));
    let paid = num(s.paid);
    const fx = num(s.fxRate);
    const balance = num(s.balance);
    if (refund > 0.005) {
      const acc = await getAccount(tx, ctx.tenantId, i.refundAccountId!);
      if (acc.currency !== s.currency) throw badRequest(`Remboursement en ${s.currency} requis : choisissez un compte en ${s.currency}.`);
      await recordPayment(tx, ctx, { bookUsd: round2(toUsd(round2(balance + refund), fx) - toUsd(balance, fx)), direction: "out", partyType: "customer", customerId: s.customerId, saleId, accountId: acc.id, amount: refund, date, label: `Remboursement ${number} (${s.invoiceNumber ?? s.number})` });
      paid = round2(paid - refund);
    }
    const returned = round2(num(s.returnedTotal) + returnValue);
    await tx.update(sales).set({ returnedTotal: String(returned), returnedTax: String(round2(num(s.returnedTax) + returnTax)), paid: String(paid), balance: String(round2(num(s.total) - returned - paid)) }).where(eq(sales.id, saleId));
    const returnUsd = round2(toUsd(round2(balance + refund), fx) - toUsd(round2(balance + refund - returnValue), fx));
    await postEntry(tx, ctx, { journal: "VT", date, label: `Retour ${number} — ${s.invoiceNumber ?? s.number}`, sourceType: "sale_return", sourceId: ret.id, lines: [{ account: "@sales", debit: round2(returnUsd - toUsd(returnTax, fx)) }, { account: "@tax.collected", debit: toUsd(returnTax, fx) }, { account: "@customers", credit: returnUsd }] });
    if (restockCost > 0) {
      const credits = [...stockCostByAcct].map(([account, v]) => ({ account, debit: round2(v) }));
      await postEntry(tx, ctx, { journal: "VT", date, label: `Remise en stock ${number}`, sourceType: "sale_return", sourceId: ret.id, lines: [...credits, { account: "@stock.variation", credit: round2(credits.reduce((t, c) => t + c.debit, 0)) }] });
    }
    await audit(tx, ctx, "return", "sale", saleId, { number, returnValue, refund });
    await setIdempotencyResult(tx, ctx.tenantId, ctx.workspaceId, "sale.return", i.idempotencyKey, ret.id);
    return { id: ret.id, number, returnValue, appliedToBalance: applied, refund };
  });
}

export async function listSales(ctx: Ctx, q: { status?: string; customerId?: string; posId?: string; from?: string; to?: string; search?: string }) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const r = await tx.execute(sql`
      select s.id, s.number, s.invoice_number, s.status, s.sale_date, s.currency, s.total, s.paid, s.returned_total, s.balance, s.seller_name, c.name as customer_name, pos.name as pos_name
      from sales s left join customers c on c.id = s.customer_id left join points_of_sale pos on pos.id = s.pos_id
      where s.tenant_id = ${ctx.tenantId}
        and (${q.status ?? null}::text is null or s.status = ${q.status ?? null})
        and (${q.customerId ?? null}::uuid is null or s.customer_id = ${q.customerId ?? null})
        and (${q.posId ?? null}::uuid is null or s.pos_id = ${q.posId ?? null})
        and (${q.from ?? null}::date is null or s.sale_date >= ${q.from ?? null}::date)
        and (${q.to ?? null}::date is null or s.sale_date <= ${q.to ?? null}::date)
        and (${q.search ?? null}::text is null or s.number ilike ${"%" + (q.search ?? "") + "%"} or s.invoice_number ilike ${"%" + (q.search ?? "") + "%"} or c.name ilike ${"%" + (q.search ?? "") + "%"})
        and (${ctx.role === "marketer" ? ctx.userId : null}::uuid is null or s.seller_id = ${ctx.role === "marketer" ? ctx.userId : null})
      order by s.sale_date desc, s.created_at desc limit 300`);
    return r.rows;
  });
}

export async function getSale(ctx: Ctx, id: string) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [s] = await tx.select().from(sales).where(and(eq(sales.id, id), eq(sales.tenantId, ctx.tenantId)));
    if (!s || !ownsSale(ctx, s)) throw notFound("Vente introuvable");
    const items = await tx.execute(sql`
      select i.id, i.product_id, i.qty, i.unit_price, i.entered_unit, i.entered_qty, i.discount, i.line_total, i.unit_cost, i.returned_qty, p.name as product_name, p.unit, p.sku,
        coalesce((select json_agg(json_build_object('lotNumber', l.lot_number, 'qty', sl.qty, 'expiry', l.expiry_date)) from sale_item_lots sl join lots l on l.id = sl.lot_id where sl.sale_item_id = i.id), '[]') as lots
      from sale_items i join products p on p.id = i.product_id where i.sale_id = ${id} order by p.name`);
    const pays = await tx.execute(sql`select p.id, p.reference, p.direction, p.amount, p.currency, p.method, p.payment_date, p.status, a.name as account_name from payments p join accounts a on a.id = p.account_id where p.sale_id = ${id} order by p.created_at`);
    const rets = await tx.execute(sql`select id, number, reason, return_value, applied_to_balance, refund_amount, return_date from sale_returns where sale_id = ${id} order by created_at`);
    const [cust] = s.customerId ? await tx.select().from(customers).where(eq(customers.id, s.customerId)) : [null];
    const pos = s.posId ? (await tx.execute(sql`select name from points_of_sale where id = ${s.posId}`)).rows[0] as { name: string } : null;
    return { sale: s, customer: cust, posName: pos?.name ?? null, items: items.rows, payments: pays.rows, returns: rets.rows };
  });
}
