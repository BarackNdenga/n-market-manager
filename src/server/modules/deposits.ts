/**
 * Consignes d'emballages : l'argent reçu contre une bouteille est une dette envers le client (compte 4194), pas une vente.
 * Inactif tant qu'aucun montant n'est fixé dans la fiche de l'emballage. Les quantités dehors restent suivies par `packaging.ts`.
 */
import { z } from "zod";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { withTenant, type Tx } from "@/server/db/tx";
import { customers, packagingDeposits, products } from "@/db/schema";
import { audit, badRequest, claimIdempotency, conflict, nextNumber, notFound, num, round2, round3, setIdempotencyResult, today, type Ctx } from "@/server/lib/core";
import { postEntry, reverseSourceEntries, treasuryAccount } from "./accounting";
import { fxFor, getAccount, recordFinTx, reverseFinTx } from "./finance";

export const depositSchema = z.object({
  customerId: z.string().uuid(), productId: z.string().uuid(), direction: z.enum(["received", "refunded"]), qty: z.number().positive(), accountId: z.string().uuid(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), idempotencyKey: z.string().optional(),
});

async function held(tx: Tx, tenantId: string, customerId: string, productId: string) {
  const [r] = await tx.select({
    qty: sql<string>`coalesce(sum(case direction when 'received' then qty else -qty end), 0)`, usd: sql<string>`coalesce(sum(case direction when 'received' then amount_usd else -amount_usd end), 0)`,
  }).from(packagingDeposits).where(and(eq(packagingDeposits.tenantId, tenantId), eq(packagingDeposits.customerId, customerId), eq(packagingDeposits.productId, productId), isNull(packagingDeposits.cancelledAt)));
  return { qty: round3(num(r.qty)), usd: round2(num(r.usd)) };
}
const lock = (tx: Tx, i: { customerId: string; productId: string }) => tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`deposit:${i.customerId}:${i.productId}`}))`);

export async function recordDeposit(ctx: Ctx, i: z.infer<typeof depositSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const idem = await claimIdempotency(tx, ctx.tenantId, ctx.workspaceId, "deposit", i.idempotencyKey);
    if (idem.replay) return { replay: true, id: idem.resultId };
    const [p] = await tx.select().from(products).where(and(eq(products.id, i.productId), eq(products.tenantId, ctx.tenantId)));
    const [c] = await tx.select().from(customers).where(and(eq(customers.id, i.customerId), eq(customers.tenantId, ctx.tenantId)));
    if (!p) throw notFound("Emballage introuvable"); if (!c) throw notFound("Client introuvable");
    await lock(tx, i);
    const qty = round3(i.qty), h = await held(tx, ctx.tenantId, c.id, p.id); let usd: number;
    if (i.direction === "received") {
      if (!p.returnableSince || num(p.depositAmount) <= 0) throw badRequest(`Aucune consigne n'est fixée pour « ${p.name} » : indiquez son montant dans la fiche de l'emballage.`);
      usd = round2(qty * num(p.depositAmount));
    } else {
      if (qty > h.qty + 0.0005) throw badRequest(`${c.name} n'a que ${h.qty} ${p.unit} sous consigne : quantité trop élevée.`);
      usd = qty >= h.qty ? h.usd : round2((h.usd * qty) / h.qty); // montant réellement reçu, pas le tarif du jour
    }
    const received = i.direction === "received", date = i.date ?? today(), account = await getAccount(tx, ctx.tenantId, i.accountId);
    const amount = round2(usd * await fxFor(tx, ctx.tenantId, account.currency, date)), reference = await nextNumber(tx, ctx.tenantId, "deposit", "CSG");
    const [d] = await tx.insert(packagingDeposits).values({ tenantId: ctx.tenantId, workspaceId: ctx.workspaceId, reference, customerId: c.id, productId: p.id, direction: i.direction, qty: String(qty), amountUsd: String(usd), accountId: account.id, depositDate: date, createdBy: ctx.userId }).returning();
    const label = `${received ? "Consigne reçue" : "Consigne remboursée"} ${reference} — ${c.name}`;
    await recordFinTx(tx, ctx, { accountId: account.id, date, kind: received ? "deposit_in" : "deposit_out", amount: received ? amount : -amount, category: "Consignes", description: label, sourceType: "packaging_deposit", sourceId: d.id });
    const cash = { account: treasuryAccount(account.type), [received ? "debit" : "credit"]: usd }, debt = { account: "@deposit", [received ? "credit" : "debit"]: usd };
    await postEntry(tx, ctx, { journal: "TR", date, label, sourceType: "packaging_deposit", sourceId: d.id, lines: [cash, debt] });
    await audit(tx, ctx, "create", "packaging_deposit", d.id, { reference, direction: i.direction, qty, usd });
    await setIdempotencyResult(tx, ctx.tenantId, ctx.workspaceId, "deposit", i.idempotencyKey, d.id);
    return d;
  });
}

export async function cancelDeposit(ctx: Ctx, id: string, reason: string) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [d] = await tx.select().from(packagingDeposits).where(and(eq(packagingDeposits.id, id), eq(packagingDeposits.tenantId, ctx.tenantId))).for("update");
    if (!d) throw notFound("Consigne introuvable"); if (d.cancelledAt) throw conflict("Cette consigne est déjà annulée.");
    await lock(tx, d); const h = await held(tx, ctx.tenantId, d.customerId, d.productId);
    if (d.direction === "received" && (num(d.qty) > h.qty + 0.0005 || num(d.amountUsd) > h.usd + 0.005)) throw conflict("Une partie de cette consigne a déjà été remboursée : annulez d'abord le remboursement.");
    await tx.update(packagingDeposits).set({ cancelledAt: new Date(), cancelReason: reason }).where(eq(packagingDeposits.id, id));
    await reverseFinTx(tx, ctx, "packaging_deposit", id); await reverseSourceEntries(tx, ctx, "packaging_deposit", id, `Annulation ${d.reference}`);
    await audit(tx, ctx, "cancel", "packaging_deposit", id, { reason });
    return { ok: true };
  });
}

export async function listDeposits(ctx: Ctx) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const rows = await tx.select({ d: packagingDeposits, customerName: customers.name, productName: products.name }).from(packagingDeposits)
      .innerJoin(customers, eq(customers.id, packagingDeposits.customerId)).innerJoin(products, eq(products.id, packagingDeposits.productId)).where(eq(packagingDeposits.tenantId, ctx.tenantId)).orderBy(desc(packagingDeposits.createdAt));
    const balances = new Map<string, { customerId: string; productId: string; customerName: string; productName: string; qty: number; amountUsd: number }>();
    for (const { d, customerName, productName } of rows) {
      if (d.cancelledAt) continue;
      const key = `${d.customerId}:${d.productId}`, s = d.direction === "received" ? 1 : -1, b = balances.get(key) ?? { customerId: d.customerId, productId: d.productId, customerName, productName, qty: 0, amountUsd: 0 };
      balances.set(key, { ...b, qty: round3(b.qty + s * num(d.qty)), amountUsd: round2(b.amountUsd + s * num(d.amountUsd)) });
    }
    return { balances: [...balances.values()].filter((b) => b.qty || b.amountUsd), operations: rows.slice(0, 200).map(({ d, customerName, productName }) => ({ ...d, customerName, productName })) };
  });
}
