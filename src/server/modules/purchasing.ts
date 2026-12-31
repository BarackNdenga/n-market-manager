/** Achats : bons de commande, réceptions (→ stock + dette fournisseur), factures fournisseurs, paiements. */
import { z } from "zod";
import { and, eq, sql } from "drizzle-orm";
import { withTenant, type Tx } from "@/server/db/tx";
import { supplierReturnItems, supplierReturns, products, purchaseOrderItems, purchaseOrders, purchaseReceiptItems, purchaseReceipts, supplierInvoices, supplierPriceHistory, suppliers, lots } from "@/db/schema";
import { AppError, audit, badRequest, claimIdempotency, conflict, forbidden, lockProducts, nextNumber, notFound, num, round2, round3, setIdempotencyResult, toUsd, today, type Ctx } from "@/server/lib/core";
import { postEntry, stockAccount } from "./accounting";
import { getConfig, requireApproval } from "./config";
import { fxFor, getAccount, recordPayment } from "./finance";
import { toBaseUnits } from "./units";
import { createLot, getMainLocation, recordMovement } from "./stock";
import { allocateMoneyByWeights, allocateReceiptShare } from "@/lib/purchase-costing";

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const orderSchema = z.object({
  supplierId: z.string().uuid(), orderDate: dateStr.optional(), expectedDate: dateStr.nullish(), currency: z.enum(["USD", "CDF"]).default("USD"), notes: z.string().nullish(),
  ancillaryCosts: z.number().min(0).default(0),
  items: z.array(z.object({ productId: z.string().uuid(), qty: z.number().positive(), unit: z.string().nullish(), unitPrice: z.number().min(0) })).min(1, "Ajoutez au moins une ligne"),
});
export const createOrder = (ctx: Ctx, i: z.infer<typeof orderSchema>) => withTenant(ctx.tenantId, ctx.workspaceId, (tx) => createOrderTx(tx, ctx, i));
export async function createOrderTx(tx: Tx, ctx: Ctx, i: z.infer<typeof orderSchema>) {
    const lines = await toBaseUnits(tx, ctx.tenantId, i.items);
    const [s] = await tx.select().from(suppliers).where(and(eq(suppliers.id, i.supplierId), eq(suppliers.tenantId, ctx.tenantId)));
    if (!s) throw notFound("Fournisseur introuvable");
    const pids = i.items.map((x) => x.productId);
    const found = await tx.select({ id: products.id }).from(products).where(and(eq(products.tenantId, ctx.tenantId), sql`${products.id} in ${pids}`));
    if (found.length !== new Set(pids).size) throw badRequest("Produit introuvable dans la commande.");
    const number = await nextNumber(tx, ctx.tenantId, "po", "BC");
    const itemTotal = i.items.reduce((t, x) => t + x.qty * x.unitPrice, 0);
    const total = round2(itemTotal + i.ancillaryCosts);
    const orderDate = i.orderDate ?? today();
    const fx = await fxFor(tx, ctx.tenantId, i.currency, orderDate);
    requireApproval(ctx, toUsd(total, fx), (await getConfig(tx, ctx.tenantId)).approvalThresholds?.purchase, "Bon de commande");
    const [o] = await tx.insert(purchaseOrders).values({
      tenantId: ctx.tenantId, number, supplierId: i.supplierId, orderDate, expectedDate: i.expectedDate ?? null, currency: i.currency,
      fxRate: String(fx), total: String(total), ancillaryCosts: String(i.ancillaryCosts), notes: i.notes ?? null, createdBy: ctx.userId,
    }).returning();
    await tx.insert(purchaseOrderItems).values(lines.map((x) => ({ tenantId: ctx.tenantId, orderId: o.id, productId: x.productId, qty: String(x.qty), unitPrice: String(x.unitPrice), enteredUnit: x.enteredUnit, enteredQty: x.enteredQty })));
    await audit(tx, ctx, "create", "purchase_order", o.id, { number, itemTotal: round2(itemTotal), ancillaryCosts: i.ancillaryCosts, total });
    return o;
}

export async function listOrders(ctx: Ctx, q: { status?: string }) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const r = await tx.execute(sql`
      select o.id, o.number, o.order_date, o.expected_date, o.status, o.currency, o.total, s.name as supplier_name
      from purchase_orders o join suppliers s on s.id = o.supplier_id
      where o.tenant_id = ${ctx.tenantId} and (${q.status ?? null}::text is null or o.status = ${q.status ?? null}) order by o.order_date desc, o.created_at desc limit 300`);
    return r.rows;
  });
}
export async function getOrder(ctx: Ctx, id: string) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [o] = await tx.select().from(purchaseOrders).where(and(eq(purchaseOrders.id, id), eq(purchaseOrders.tenantId, ctx.tenantId)));
    if (!o) throw notFound("Commande introuvable");
    const items = await tx.execute(sql`select i.id, i.product_id, i.qty, i.unit_price, i.received_qty, i.entered_unit, i.entered_qty, p.name as product_name, p.unit, p.kind from purchase_order_items i join products p on p.id = i.product_id where i.order_id = ${id} order by p.name`);
    const receipts = await tx.execute(sql`select id, number, receipt_date, delivery_ref, ancillary_costs from purchase_receipts where order_id = ${id} order by created_at`);
    const receiptItems = await tx.execute(sql`select ri.id, ri.receipt_id, ri.qty, ri.returned_qty, ri.unit_price, p.name as product_name, p.unit, l.lot_number from purchase_receipt_items ri
      join purchase_receipts r on r.id = ri.receipt_id join products p on p.id = ri.product_id join lots l on l.id = ri.lot_id where r.order_id = ${id} order by r.created_at, p.name`);
    const returns = await tx.execute(sql`select sr.id, sr.number, sr.return_date, sr.reason, sr.total, sr.refund_amount from supplier_returns sr join purchase_receipts r on r.id = sr.receipt_id where r.order_id = ${id} order by sr.created_at`);
    const invoices = await tx.execute(sql`select id, number, total, paid, status, due_date, currency, receipt_id, match_status, invoiced_total, match_note, supplier_ref from supplier_invoices where order_id = ${id} order by created_at`);
    const [s] = await tx.select().from(suppliers).where(eq(suppliers.id, o.supplierId));
    return { order: o, supplier: s, items: items.rows, receipts: receipts.rows, receiptItems: receiptItems.rows, returns: returns.rows, invoices: invoices.rows };
  });
}
export async function cancelOrder(ctx: Ctx, id: string, reason: string) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [o] = await tx.select().from(purchaseOrders).where(and(eq(purchaseOrders.id, id), eq(purchaseOrders.tenantId, ctx.tenantId))).for("update");
    if (!o) throw notFound("Commande introuvable");
    if (o.status !== "ordered") throw conflict("Seule une commande sans réception peut être annulée.");
    await tx.update(purchaseOrders).set({ status: "cancelled", notes: `${o.notes ?? ""}\nAnnulée : ${reason}`.trim() }).where(eq(purchaseOrders.id, id));
    await audit(tx, ctx, "cancel", "purchase_order", id, { reason });
    return { ok: true };
  });
}

async function payInvoiceTx(tx: Tx, ctx: Ctx, invoiceId: string, p: { accountId: string; amount: number; method?: string; date?: string }) {
  const [inv] = await tx.select().from(supplierInvoices).where(and(eq(supplierInvoices.id, invoiceId), eq(supplierInvoices.tenantId, ctx.tenantId))).for("update");
  if (!inv) throw notFound("Facture fournisseur introuvable");
  if (inv.matchStatus === "disputed") throw conflict(`La facture ${inv.number} présente un écart avec la réception (${inv.invoicedTotal} facturés contre ${inv.total} reçus) : faites valider l'écart avant de payer.`);
  const remaining = round2(num(inv.total) - num(inv.paid));
  const amount = round2(p.amount);
  if (amount <= 0) throw badRequest("Montant invalide.");
  if (amount > remaining + 0.005) throw badRequest(`Le paiement (${amount}) dépasse le solde restant dû (${remaining}).`);
  const acc = await getAccount(tx, ctx.tenantId, p.accountId);
  if (acc.currency !== inv.currency) throw badRequest(`La facture est en ${inv.currency} : choisissez un compte en ${inv.currency}.`);
  const fx = num(inv.fxRate);
  const pay = await recordPayment(tx, ctx, {
    bookUsd: round2(toUsd(remaining, fx) - toUsd(round2(remaining - amount), fx)),
    direction: "out", partyType: "supplier", supplierId: inv.supplierId, supplierInvoiceId: inv.id, accountId: acc.id, amount, method: p.method, date: p.date,
    label: `Paiement fournisseur — facture ${inv.number}`,
  });
  const paid = round2(num(inv.paid) + amount);
  await tx.update(supplierInvoices).set({ paid: String(paid), status: paid >= num(inv.total) - 0.005 ? "paid" : "partial" }).where(eq(supplierInvoices.id, inv.id));
  await audit(tx, ctx, "pay", "supplier_invoice", inv.id, { amount, ref: pay.payment.reference });
  return pay.payment;
}

export const receiveSchema = z.object({
  receiptDate: dateStr.optional(), locationId: z.string().uuid().optional(), deliveryRef: z.string().nullish(), notes: z.string().nullish(), supplierInvoiceRef: z.string().nullish(),
  items: z.array(z.object({
    orderItemId: z.string().uuid(), qty: z.number().positive(), supplierLotRef: z.string().nullish(), expiryDate: dateStr.nullish(), unitPrice: z.number().min(0).optional(),
  })).min(1).superRefine((lines, ctx) => {
    const seen = new Set<string>();
    lines.forEach((line, index) => {
      if (seen.has(line.orderItemId)) ctx.addIssue({ code: "custom", path: [index, "orderItemId"], message: "Une ligne de commande ne peut apparaître qu'une fois par réception." });
      seen.add(line.orderItemId);
    });
  }),
  paidNow: z.object({ accountId: z.string().uuid(), amount: z.number().positive(), method: z.string().optional() }).optional(),
  idempotencyKey: z.string().optional(),
});
export async function receiveOrder(ctx: Ctx, orderId: string, i: z.infer<typeof receiveSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const idem = await claimIdempotency(tx, ctx.tenantId, ctx.workspaceId, "po.receive", i.idempotencyKey);
    if (idem.replay) return { replay: true, receiptId: idem.resultId };
    const [o] = await tx.select().from(purchaseOrders).where(and(eq(purchaseOrders.id, orderId), eq(purchaseOrders.tenantId, ctx.tenantId))).for("update");
    if (!o) throw notFound("Commande introuvable");
    if (o.status === "cancelled" || o.status === "received") throw conflict(`Commande déjà ${o.status === "received" ? "entièrement reçue" : "annulée"}.`);
    const [sup] = await tx.select().from(suppliers).where(eq(suppliers.id, o.supplierId));
    const oItems = await tx.select().from(purchaseOrderItems).where(eq(purchaseOrderItems.orderId, orderId));
    const prods = await tx.select().from(products).where(and(eq(products.tenantId, ctx.tenantId), sql`${products.id} in ${oItems.map((x) => x.productId)}`));
    await lockProducts(tx, ctx.tenantId, oItems.map((x) => x.productId));
    const location = i.locationId ? { id: i.locationId } : await getMainLocation(tx, ctx.tenantId);
    const date = i.receiptDate ?? today();
    const fx = num(o.fxRate);
    const number = await nextNumber(tx, ctx.tenantId, "receipt_po", "REC-ACH");
    const [rc] = await tx.insert(purchaseReceipts).values({
      tenantId: ctx.tenantId, number, orderId, supplierId: o.supplierId, receiptDate: date, locationId: location.id, deliveryRef: i.deliveryRef ?? null, notes: i.notes ?? null, createdBy: ctx.userId,
    }).returning();
    let invoiceTotal = 0;
    let receiptAncillaryCosts = 0;
    const debitByAccount = new Map<string, number>();
    const baseValue = oItems.reduce((sum, item) => sum + num(item.qty) * num(item.unitPrice), 0);
    const allocationWeights = oItems.map((item) => baseValue > 0 ? num(item.qty) * num(item.unitPrice) : num(item.qty));
    const plannedFees = allocateMoneyByWeights(num(o.ancillaryCosts), allocationWeights);
    const feePlanByItem = new Map(oItems.map((item, index) => [item.id, plannedFees[index]]));
    for (const line of i.items) {
      const oi = oItems.find((x) => x.id === line.orderItemId);
      if (!oi) throw badRequest("Ligne de commande inconnue.");
      const remaining = round3(num(oi.qty) - num(oi.receivedQty));
      if (line.qty > remaining + 0.0005) throw badRequest(`Quantité reçue (${line.qty}) supérieure au reste à recevoir (${remaining}).`);
      const prod = prods.find((p) => p.id === oi.productId)!;
      const price = line.unitPrice ?? num(oi.unitPrice);
      const fee = allocateReceiptShare({
        lineTotalCost: feePlanByItem.get(oi.id) ?? 0,
        alreadyAllocated: num(oi.ancillaryCostAllocated),
        orderedQty: num(oi.qty),
        receivedBefore: num(oi.receivedQty),
        receivingQty: line.qty,
      });
      const feePerUnitUsd = line.qty > 0 ? fee / fx / line.qty : 0;
      const unitCostUsd = Math.round(((price / fx) + feePerUnitUsd + Number.EPSILON) * 10000) / 10000;
      const lot = await createLot(tx, ctx, {
        productId: prod.id, kind: "supplier", qty: line.qty, unitCost: unitCostUsd, supplierId: o.supplierId, supplierLotRef: line.supplierLotRef ?? null,
        receiptId: rc.id, receivedAt: date, expiryDate: line.expiryDate ?? null, qualityStatus: "approved",
      });
      await recordMovement(tx, ctx, { productId: prod.id, lotId: lot.id, locationId: location.id, qty: line.qty, type: "receipt", unitCost: unitCostUsd, sourceType: "purchase_receipt", sourceId: rc.id, date });
      await tx.insert(purchaseReceiptItems).values({ tenantId: ctx.tenantId, receiptId: rc.id, orderItemId: oi.id, productId: prod.id, lotId: lot.id, qty: String(line.qty), unitPrice: String(price), ancillaryCost: String(fee) });
      await tx.update(purchaseOrderItems).set({ receivedQty: String(round3(num(oi.receivedQty) + line.qty)), ancillaryCostAllocated: String(round2(num(oi.ancillaryCostAllocated) + fee)) }).where(eq(purchaseOrderItems.id, oi.id));
      oi.receivedQty = String(round3(num(oi.receivedQty) + line.qty));
      oi.ancillaryCostAllocated = String(round2(num(oi.ancillaryCostAllocated) + fee));
      await tx.insert(supplierPriceHistory).values({ tenantId: ctx.tenantId, supplierId: o.supplierId, productId: prod.id, price: String(price), currency: o.currency, fxRate: String(fx), priceDate: date, receiptId: rc.id });
      await tx.update(products).set({ purchasePrice: String(unitCostUsd) }).where(eq(products.id, prod.id));
      invoiceTotal += line.qty * price + fee;
      receiptAncillaryCosts += fee;
      const acct = stockAccount(prod.kind);
      debitByAccount.set(acct, round2((debitByAccount.get(acct) ?? 0) + toUsd(line.qty * price + fee, fx)));
    }
    invoiceTotal = round2(invoiceTotal);
    receiptAncillaryCosts = round2(receiptAncillaryCosts);
    await tx.update(purchaseReceipts).set({ ancillaryCosts: String(receiptAncillaryCosts) }).where(eq(purchaseReceipts.id, rc.id));
    const full = oItems.every((x) => num(x.receivedQty) >= num(x.qty) - 0.0005);
    await tx.update(purchaseOrders).set({ status: full ? "received" : "partially_received" }).where(eq(purchaseOrders.id, orderId));
    // Dette fournisseur : facture créée automatiquement à la réception
    const invNumber = await nextNumber(tx, ctx.tenantId, "supplier_invoice", "FF");
    const due = new Date(date); due.setDate(due.getDate() + (sup?.paymentTermsDays ?? 0));
    const [inv] = await tx.insert(supplierInvoices).values({
      tenantId: ctx.tenantId, number: invNumber, supplierId: o.supplierId, orderId, receiptId: rc.id, supplierRef: i.supplierInvoiceRef ?? i.deliveryRef ?? null,
      invoiceDate: date, dueDate: due.toISOString().slice(0, 10), currency: o.currency, fxRate: String(fx), total: String(invoiceTotal),
    }).returning();
    // La dette vaut exactement la facture convertie ; l'écart d'arrondi (centimes) est porté par la première ligne de stock.
    const bookUsd = toUsd(invoiceTotal, fx);
    const [firstAccount, firstDebit] = [...debitByAccount][0];
    debitByAccount.set(firstAccount, round2(firstDebit + bookUsd - [...debitByAccount.values()].reduce((s, v) => s + v, 0)));
    await postEntry(tx, ctx, {
      journal: "AC", date, label: `Réception ${number} — ${sup?.name ?? ""} (facture ${invNumber})`, sourceType: "purchase_receipt", sourceId: rc.id,
      lines: [...[...debitByAccount].map(([account, debit]) => ({ account, debit })), { account: "@suppliers", credit: bookUsd }],
    });
    if (i.paidNow) await payInvoiceTx(tx, ctx, inv.id, i.paidNow);
    await audit(tx, ctx, "receive", "purchase_order", orderId, { receipt: number, ancillaryCosts: receiptAncillaryCosts, total: invoiceTotal });
    await setIdempotencyResult(tx, ctx.tenantId, ctx.workspaceId, "po.receive", i.idempotencyKey, rc.id);
    return { receiptId: rc.id, number, invoiceId: inv.id, invoiceNumber: invNumber, invoiceTotal, ancillaryCosts: receiptAncillaryCosts };
  });
}

export const payInvoiceSchema = z.object({ accountId: z.string().uuid(), amount: z.number().positive(), method: z.string().optional(), date: dateStr.optional(), idempotencyKey: z.string().optional() });
export async function paySupplierInvoice(ctx: Ctx, invoiceId: string, i: z.infer<typeof payInvoiceSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const idem = await claimIdempotency(tx, ctx.tenantId, ctx.workspaceId, "supplier.pay", i.idempotencyKey);
    if (idem.replay) return { replay: true };
    const p = await payInvoiceTx(tx, ctx, invoiceId, i);
    await setIdempotencyResult(tx, ctx.tenantId, ctx.workspaceId, "supplier.pay", i.idempotencyKey, p.id);
    return p;
  });
}

export const matchSchema = z.object({
  supplierRef: z.string().trim().min(1, "Indiquez le numéro de la facture reçue"), invoicedTotal: z.number().positive(), accept: z.boolean().default(false), reason: z.string().trim().nullish(),
});
/**
 * Rapprochement commande → réception → facture. La dette naît de la réception ; la facture du fournisseur la confirme.
 * Écart dans la tolérance : corrigé et accepté. Au-delà : paiement bloqué jusqu'à la validation d'un responsable.
 */
export async function matchInvoice(ctx: Ctx, id: string, i: z.infer<typeof matchSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [inv] = await tx.select().from(supplierInvoices).where(and(eq(supplierInvoices.id, id), eq(supplierInvoices.tenantId, ctx.tenantId))).for("update");
    if (!inv) throw notFound("Facture fournisseur introuvable");
    if (inv.matchStatus === "matched") throw conflict("Cette facture est déjà rapprochée.");
    const received = num(inv.total), invoiced = round2(i.invoicedTotal), diff = round2(invoiced - received);
    const tolerance = (await getConfig(tx, ctx.tenantId)).threeWayMatchTolerancePct ?? 0;
    const within = Math.abs(diff) <= round2((received * tolerance) / 100) + 0.005;
    if (i.accept && !within) {
      if (!ctx.permissions.includes("approvals.manage")) throw forbidden("Un responsable autorisé doit valider cet écart.");
      if (!i.reason) throw badRequest("Indiquez pourquoi l'écart est accepté.");
    }
    const base = { supplierRef: i.supplierRef, invoicedTotal: String(invoiced), matchNote: i.reason ?? null };
    if (!within && !i.accept) {
      await tx.update(supplierInvoices).set({ ...base, matchStatus: "disputed" }).where(eq(supplierInvoices.id, id));
      await audit(tx, ctx, "dispute", "supplier_invoice", id, { received, invoiced });
      return { status: "disputed", diff };
    }
    if (invoiced < num(inv.paid) - 0.005) throw badRequest(`La facture est déjà payée à hauteur de ${inv.paid} ${inv.currency}, plus que le montant facturé.`);
    if (diff !== 0) {
      const usd = round2(toUsd(invoiced, num(inv.fxRate)) - toUsd(received, num(inv.fxRate)));
      await postEntry(tx, ctx, { journal: "AC", date: today(), label: `Écart de facture ${inv.number} (${i.supplierRef})`, sourceType: "supplier_invoice_match", sourceId: id,
        lines: usd > 0 ? [{ account: "@stock.variation", debit: usd }, { account: "@suppliers", credit: usd }] : [{ account: "@suppliers", debit: -usd }, { account: "@stock.variation", credit: -usd }] });
    }
    await tx.update(supplierInvoices).set({ ...base, matchStatus: "matched", total: String(invoiced), status: num(inv.paid) >= invoiced - 0.005 ? "paid" : num(inv.paid) > 0 ? "partial" : "unpaid" }).where(eq(supplierInvoices.id, id));
    await audit(tx, ctx, "match", "supplier_invoice", id, { received, invoiced, reason: i.reason });
    return { status: "matched", diff };
  });
}

export const supplierReturnSchema = z.object({
  reason: z.string().trim().min(3, "Un motif est obligatoire"), date: dateStr.optional(), refundAccountId: z.string().uuid().optional(), idempotencyKey: z.string().optional(),
  items: z.array(z.object({ receiptItemId: z.string().uuid(), qty: z.number().positive() })).min(1, "Indiquez au moins une quantité"),
});
/** Retour au fournisseur : le lot reçu sort du stock, la dette diminue du prix d'achat ; ce qui a déjà été payé en trop est remboursé. */
export async function returnToSupplier(ctx: Ctx, receiptId: string, i: z.infer<typeof supplierReturnSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const idem = await claimIdempotency(tx, ctx.tenantId, ctx.workspaceId, "po.return", i.idempotencyKey);
    if (idem.replay) return { replay: true, id: idem.resultId };
    const [rc] = await tx.select().from(purchaseReceipts).where(and(eq(purchaseReceipts.id, receiptId), eq(purchaseReceipts.tenantId, ctx.tenantId))).for("update");
    if (!rc) throw notFound("Réception introuvable");
    const [inv] = await tx.select().from(supplierInvoices).where(eq(supplierInvoices.receiptId, receiptId)).for("update");
    if (!inv) throw notFound("Facture de la réception introuvable");
    if (inv.matchStatus === "disputed") throw conflict("Réglez d'abord l'écart de facture de cette réception.");
    if (new Set(i.items.map((x) => x.receiptItemId)).size !== i.items.length) throw badRequest("Une ligne ne peut apparaître qu'une fois.");
    const lines = await tx.select().from(purchaseReceiptItems).where(eq(purchaseReceiptItems.receiptId, receiptId));
    await lockProducts(tx, ctx.tenantId, lines.map((l) => l.productId));
    const date = i.date ?? today(), fx = num(inv.fxRate), number = await nextNumber(tx, ctx.tenantId, "supplier_return", "RF");
    const returnId = crypto.randomUUID(); let total = 0; const stockCredits = new Map<string, number>(); const rows: (typeof supplierReturnItems.$inferInsert)[] = [];
    for (const x of i.items) {
      const line = lines.find((l) => l.id === x.receiptItemId);
      if (!line) throw badRequest("Ligne de réception inconnue.");
      const left = round3(num(line.qty) - num(line.returnedQty));
      if (x.qty > left + 0.0005) throw badRequest(`Quantité retournée (${x.qty}) supérieure au reste de la réception (${left}).`);
      const [lot] = await tx.select().from(lots).where(eq(lots.id, line.lotId));
      const [p] = await tx.select().from(products).where(eq(products.id, line.productId));
      await recordMovement(tx, ctx, { productId: line.productId, lotId: line.lotId, locationId: rc.locationId, qty: -x.qty, type: "supplier_return", unitCost: num(lot.unitCost), sourceType: "supplier_return", sourceId: returnId, reason: i.reason, date });
      await tx.update(purchaseReceiptItems).set({ returnedQty: String(round3(num(line.returnedQty) + x.qty)) }).where(eq(purchaseReceiptItems.id, line.id));
      const value = round2(x.qty * num(line.unitPrice)); total = round2(total + value);
      const acct = stockAccount(p.kind); stockCredits.set(acct, round2((stockCredits.get(acct) ?? 0) + x.qty * num(lot.unitCost)));
      rows.push({ tenantId: ctx.tenantId, returnId, receiptItemId: line.id, productId: line.productId, lotId: line.lotId, qty: String(x.qty), value: String(value) });
    }
    if (total > num(inv.total) + 0.005) throw badRequest("Le retour dépasse le montant de la facture.");
    const newTotal = round2(num(inv.total) - total), refund = round2(Math.max(0, num(inv.paid) - newTotal));
    if (refund > 0.005 && !i.refundAccountId) throw badRequest(`La facture est déjà payée : le fournisseur vous doit ${refund} ${inv.currency}, indiquez le compte qui reçoit le remboursement.`);
    await tx.insert(supplierReturns).values({ id: returnId, tenantId: ctx.tenantId, number, receiptId, invoiceId: inv.id, supplierId: rc.supplierId, returnDate: date, reason: i.reason, currency: inv.currency, total: String(total), refundAmount: String(refund), createdBy: ctx.userId });
    await tx.insert(supplierReturnItems).values(rows);
    const debt = round2(toUsd(num(inv.total), fx) - toUsd(newTotal, fx)), out = round2([...stockCredits.values()].reduce((s, v) => s + v, 0)), gap = round2(debt - out);
    // Les frais annexes ne sont pas remboursés : l'écart avec la valeur du lot est une charge.
    await postEntry(tx, ctx, { journal: "AC", date, label: `Retour fournisseur ${number} — facture ${inv.number}`, sourceType: "supplier_return", sourceId: returnId,
      lines: [{ account: "@suppliers", debit: debt }, ...[...stockCredits].map(([account, credit]) => ({ account, credit })), gap > 0 ? { account: "@stock.variation", credit: gap } : { account: "@stock.variation", debit: -gap }] });
    if (refund > 0.005) {
      const acc = await getAccount(tx, ctx.tenantId, i.refundAccountId!);
      if (acc.currency !== inv.currency) throw badRequest(`Remboursement en ${inv.currency} : choisissez un compte en ${inv.currency}.`);
      await recordPayment(tx, ctx, { direction: "in", partyType: "supplier", supplierId: rc.supplierId, supplierInvoiceId: inv.id, accountId: acc.id, amount: refund, date, bookUsd: round2(toUsd(num(inv.paid), fx) - toUsd(round2(num(inv.paid) - refund), fx)), label: `Remboursement fournisseur ${number}` });
    }
    const paid = round2(num(inv.paid) - refund);
    await tx.update(supplierInvoices).set({ total: String(newTotal), paid: String(paid), status: paid >= newTotal - 0.005 ? "paid" : paid > 0 ? "partial" : "unpaid" }).where(eq(supplierInvoices.id, inv.id));
    await audit(tx, ctx, "return", "purchase_receipt", receiptId, { number, total, refund });
    await setIdempotencyResult(tx, ctx.tenantId, ctx.workspaceId, "po.return", i.idempotencyKey, returnId);
    return { id: returnId, number, total, refund };
  });
}

export async function listSupplierInvoices(ctx: Ctx, q: { status?: string; supplierId?: string }) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const r = await tx.execute(sql`
      select i.id, i.number, i.invoice_date, i.due_date, i.currency, i.total, i.paid, i.status, i.supplier_ref, i.match_status, i.invoiced_total, i.match_note, s.name as supplier_name
      from supplier_invoices i join suppliers s on s.id = i.supplier_id
      where i.tenant_id = ${ctx.tenantId} and (${q.status ?? null}::text is null or i.status = ${q.status ?? null}) and (${q.supplierId ?? null}::uuid is null or i.supplier_id = ${q.supplierId ?? null})
      order by i.invoice_date desc, i.created_at desc limit 300`);
    return r.rows;
  });
}
export { AppError, lots };
