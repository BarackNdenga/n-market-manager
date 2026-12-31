/** Demandes d'achat : saisies à la main ou créées depuis les matières manquantes d'une production ; validées par un responsable, puis transformées en bon de commande. */
import { z } from "zod";
import { and, eq, inArray, sql } from "drizzle-orm";
import { withTenant, type Tx } from "@/server/db/tx";
import { products, productions, purchaseRequestItems, purchaseRequests } from "@/db/schema";
import { audit, badRequest, conflict, nextNumber, notFound, type Ctx } from "@/server/lib/core";
import { needsFor } from "./production";
import { createOrderTx, orderSchema } from "./purchasing";
import { toBaseUnits } from "./units";

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const requestSchema = z.object({
  reason: z.string().trim().min(3, "Indiquez le motif de la demande"), neededDate: dateStr.nullish(),
  items: z.array(z.object({ productId: z.string().uuid(), qty: z.number().positive(), unit: z.string().nullish() })).min(1, "Ajoutez au moins un article"),
});
type Item = { productId: string; qty: number };
async function insertRequest(tx: Tx, ctx: Ctx, v: { reason: string; neededDate?: string | null; productionId?: string; items: Item[] }) {
  const ids = [...new Set(v.items.map((x) => x.productId))];
  if (ids.length !== v.items.length) throw badRequest("Un article ne peut apparaître qu'une fois.");
  const found = await tx.select({ id: products.id }).from(products).where(and(eq(products.tenantId, ctx.tenantId), inArray(products.id, ids)));
  if (found.length !== ids.length) throw notFound("Produit introuvable");
  const number = await nextNumber(tx, ctx.tenantId, "purchase_request", "DA");
  const [r] = await tx.insert(purchaseRequests).values({
    tenantId: ctx.tenantId, number, reason: v.reason, neededDate: v.neededDate ?? null, productionId: v.productionId ?? null, requestedBy: ctx.userId, requestedByName: ctx.userName,
  }).returning();
  await tx.insert(purchaseRequestItems).values(v.items.map((x) => ({ tenantId: ctx.tenantId, requestId: r.id, productId: x.productId, qty: String(x.qty) })));
  await audit(tx, ctx, "create", "purchase_request", r.id, { number });
  return { ...r, items: v.items };
}
export async function createRequest(ctx: Ctx, i: z.infer<typeof requestSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => insertRequest(tx, ctx, { ...i, items: await toBaseUnits(tx, ctx.tenantId, i.items) }));
}
/** Crée la demande pour ce qui manque à une production et place celle-ci en attente de matières. */
export async function requestFromNeeds(ctx: Ctx, productionId: string) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [p] = await tx.select().from(productions).where(and(eq(productions.id, productionId), eq(productions.tenantId, ctx.tenantId))).for("update");
    if (!p) throw notFound("Production introuvable");
    if (!["planned", "waiting_materials"].includes(p.status)) throw conflict("La production doit être planifiée.");
    const open = await tx.select({ number: purchaseRequests.number }).from(purchaseRequests).where(and(eq(purchaseRequests.productionId, productionId), inArray(purchaseRequests.status, ["pending", "approved", "ordered"])));
    if (open.length) throw conflict(`Une demande d'achat existe déjà pour cette production (${open[0].number}).`);
    const missing = (await needsFor(tx, ctx, p)).lines.filter((l) => l.missing > 0);
    if (!missing.length) throw badRequest("Il ne manque aucune matière pour cette production.");
    const r = await insertRequest(tx, ctx, { reason: `Matières manquantes pour la production ${p.number}`, neededDate: p.plannedDate, productionId, items: missing.map((l) => ({ productId: l.productId, qty: l.missing })) });
    await tx.update(productions).set({ status: "waiting_materials" }).where(eq(productions.id, productionId));
    return r;
  });
}
export async function listRequests(ctx: Ctx, q: { status?: string }) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => (await tx.execute(sql`
    select r.id, r.number, r.status, r.reason, r.needed_date::text as needed_date, r.requested_by_name, r.decided_by_name, r.decision_reason, r.created_at, o.number as order_number, pr.number as production_number,
      (select json_agg(json_build_object('productId', i.product_id, 'name', p.name, 'unit', p.unit, 'qty', i.qty, 'unitPrice', p.purchase_price) order by p.name)
        from purchase_request_items i join products p on p.id = i.product_id where i.request_id = r.id) as items
    from purchase_requests r left join purchase_orders o on o.id = r.order_id left join productions pr on pr.id = r.production_id
    where r.tenant_id = ${ctx.tenantId} and (${q.status ?? null}::text is null or r.status = ${q.status ?? null}) order by r.created_at desc limit 300`)).rows);
}
async function lockRequest(tx: Tx, ctx: Ctx, id: string) {
  const [r] = await tx.select().from(purchaseRequests).where(and(eq(purchaseRequests.id, id), eq(purchaseRequests.tenantId, ctx.tenantId))).for("update");
  if (!r) throw notFound("Demande introuvable");
  return r;
}
export const decisionSchema = z.object({ decision: z.enum(["approve", "reject", "cancel"]), reason: z.string().trim().nullish() });
export async function decideRequest(ctx: Ctx, id: string, i: z.infer<typeof decisionSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const r = await lockRequest(tx, ctx, id);
    if (i.decision === "cancel" ? !["pending", "approved"].includes(r.status) : r.status !== "pending") throw conflict("Cette demande a déjà été traitée.");
    if (i.decision !== "approve" && !i.reason) throw badRequest("Indiquez le motif.");
    const status = ({ approve: "approved", reject: "rejected", cancel: "cancelled" } as const)[i.decision];
    await tx.update(purchaseRequests).set({ status, decidedByName: ctx.userName, decidedAt: new Date(), decisionReason: i.reason ?? null }).where(eq(purchaseRequests.id, id));
    await audit(tx, ctx, i.decision, "purchase_request", id, { reason: i.reason });
    return { status };
  });
}
export const orderRequestSchema = orderSchema;
export async function orderRequest(ctx: Ctx, id: string, i: z.infer<typeof orderRequestSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const r = await lockRequest(tx, ctx, id);
    if (r.status !== "approved") throw conflict(r.status === "pending" ? "La demande doit d'abord être validée." : "Seule une demande validée peut être commandée.");
    const o = await createOrderTx(tx, ctx, i);
    await tx.update(purchaseRequests).set({ status: "ordered", orderId: o.id }).where(eq(purchaseRequests.id, id));
    return o;
  });
}
