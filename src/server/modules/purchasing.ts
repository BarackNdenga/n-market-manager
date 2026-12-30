/** Achats : bons de commande, réceptions (→ stock + dette fournisseur), factures fournisseurs, paiements. */
import { z } from "zod";
import { and, eq, sql } from "drizzle-orm";
import { withTenant, type Tx } from "@/server/db/tx";
import { products, purchaseOrderItems, purchaseOrders, purchaseReceiptItems, purchaseReceipts, supplierInvoices, supplierPriceHistory, suppliers, lots } from "@/db/schema";
import { AppError, audit, badRequest, claimIdempotency, conflict, lockProducts, nextNumber, notFound, num, round2, round3, setIdempotencyResult, toUsd, today, type Ctx } from "@/server/lib/core";
import { postEntry, stockAccount } from "./accounting";
import { getConfig, requireApproval } from "./config";
import { fxFor, getAccount, recordPayment } from "./finance";
import { createLot, getMainLocation, recordMovement } from "./stock";
import { allocateMoneyByWeights, allocateReceiptShare } from "@/lib/purchase-costing";

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const orderSchema = z.object({
  supplierId: z.string().uuid(), orderDate: dateStr.optional(), expectedDate: dateStr.nullish(), currency: z.enum(["USD", "CDF"]).default("USD"), notes: z.string().nullish(),
  ancillaryCosts: z.number().min(0).default(0),
  items: z.array(z.object({ productId: z.string().uuid(), qty: z.number().positive(), unitPrice: z.number().min(0) })).min(1, "Ajoutez au moins une ligne"),
});
export async function createOrder(ctx: Ctx, i: z.infer<typeof orderSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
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
    await tx.insert(purchaseOrderItems).values(i.items.map((x) => ({ tenantId: ctx.tenantId, orderId: o.id, productId: x.productId, qty: String(x.qty), unitPrice: String(x.unitPrice) })));
    await audit(tx, ctx, "create", "purchase_order", o.id, { number, itemTotal: round2(itemTotal), ancillaryCosts: i.ancillaryCosts, total });
    return o;
  });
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
    const items = await tx.execute(sql`select i.id, i.product_id, i.qty, i.unit_price, i.received_qty, p.name as product_name, p.unit, p.kind from purchase_order_items i join products p on p.id = i.product_id where i.order_id = ${id} order by p.name`);
    const receipts = await tx.execute(sql`select id, number, receipt_date, delivery_ref, ancillary_costs from purchase_receipts where order_id = ${id} order by created_at`);
    const invoices = await tx.execute(sql`select id, number, total, paid, status, due_date, currency from supplier_invoices where order_id = ${id} order by created_at`);
    const [s] = await tx.select().from(suppliers).where(eq(suppliers.id, o.supplierId));
    return { order: o, supplier: s, items: items.rows, receipts: receipts.rows, invoices: invoices.rows };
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

export async function listSupplierInvoices(ctx: Ctx, q: { status?: string; supplierId?: string }) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const r = await tx.execute(sql`
      select i.id, i.number, i.invoice_date, i.due_date, i.currency, i.total, i.paid, i.status, i.supplier_ref, s.name as supplier_name
      from supplier_invoices i join suppliers s on s.id = i.supplier_id
      where i.tenant_id = ${ctx.tenantId} and (${q.status ?? null}::text is null or i.status = ${q.status ?? null}) and (${q.supplierId ?? null}::uuid is null or i.supplier_id = ${q.supplierId ?? null})
      order by i.invoice_date desc, i.created_at desc limit 300`);
    return r.rows;
  });
}
export { AppError, lots };
