/**
 * Production : recettes, ordres de fabrication, consommation des matières (FEFO), coût de revient,
 * génération du lot, contrôle qualité. Une production rejetée n'est jamais commercialisable.
 */
import { z } from "zod";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { withTenant, type Tx } from "@/server/db/tx";
import { equipment, locations, lots, productionConsumptions, productions, products, qualityChecks, qualitySpecs, recipeItems, recipes, recipeVersions, users, type RecipeSnapshot } from "@/db/schema";
import { audit, badRequest, claimIdempotency, conflict, lockProducts, nextNumber, notFound, num, round2, round3, setIdempotencyResult, today, patchOf, type Ctx } from "@/server/lib/core";
import { computeProductionCost, marginRatePct, requiredPrice, unitMargin, yieldPct } from "@/lib/cost-engine";
import { postEntry, stockAccount } from "./accounting";
import { lockEquipment, requireReady } from "./equipment";
import { toBaseUnits } from "./units";
import { allocate, createLot, getMainLocation, recordMovement } from "./stock";

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

// ───────────── Recettes ─────────────
export const recipeSchema = z.object({
  name: z.string().trim().min(2), productId: z.string().uuid(), outputQty: z.number().positive(), instructions: z.string().nullish(),
  items: z.array(z.object({ productId: z.string().uuid(), qty: z.number().positive(), unit: z.string().nullish() })).min(1, "Une recette contient au moins un ingrédient"),
});
export const recipePatchSchema = patchOf(recipeSchema).extend({ active: z.boolean().optional() });

async function checkRecipeProducts(tx: Tx, tenantId: string, productId: string | undefined, items: { productId: string }[] | undefined) {
  if (productId) {
    const [p] = await tx.select().from(products).where(and(eq(products.id, productId), eq(products.tenantId, tenantId)));
    if (!p) throw notFound("Produit fabriqué introuvable");
    if (!["finished", "semi_finished"].includes(p.kind)) throw badRequest("Le produit fabriqué doit être un produit fini ou semi-fini.");
  }
  if (items) {
    const ids = items.map((x) => x.productId);
    const ps = await tx.select().from(products).where(and(eq(products.tenantId, tenantId), sql`${products.id} in ${ids}`));
    if (ps.length !== new Set(ids).size) throw notFound("Ingrédient introuvable");
    if (ps.some((p) => p.kind === "finished")) throw badRequest("Un produit fini ne peut pas être un ingrédient.");
    if (productId && ids.includes(productId)) throw badRequest("Un produit ne peut pas être son propre ingrédient.");
  }
}
async function currentSnapshot(tx: Tx, rec: typeof recipes.$inferSelect): Promise<RecipeSnapshot> {
  const items = await tx.execute(sql`select i.product_id as "productId", p.name, p.unit, p.kind, i.qty from recipe_items i join products p on p.id = i.product_id where i.recipe_id = ${rec.id} order by p.name`);
  return { name: rec.name, outputQty: rec.outputQty, instructions: rec.instructions, items: items.rows as RecipeSnapshot["items"] };
}
/** Enregistre la composition actuelle comme version immuable. */
async function saveRecipeVersion(tx: Tx, ctx: Ctx, rec: typeof recipes.$inferSelect) {
  await tx.insert(recipeVersions).values({ tenantId: ctx.tenantId, recipeId: rec.id, version: rec.version, snapshot: await currentSnapshot(tx, rec), createdByName: ctx.userName });
}
export async function recipeVersionsList(ctx: Ctx, recipeId: string) {
  return withTenant(ctx.tenantId, ctx.workspaceId, (tx) => tx.select().from(recipeVersions).where(and(eq(recipeVersions.recipeId, recipeId), eq(recipeVersions.tenantId, ctx.tenantId))).orderBy(desc(recipeVersions.version)));
}
export async function createRecipe(ctx: Ctx, i: z.infer<typeof recipeSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    await checkRecipeProducts(tx, ctx.tenantId, i.productId, i.items);
    const [r] = await tx.insert(recipes).values({ tenantId: ctx.tenantId, name: i.name, productId: i.productId, outputQty: String(i.outputQty), instructions: i.instructions ?? null }).returning();
    await tx.insert(recipeItems).values((await toBaseUnits(tx, ctx.tenantId, i.items)).map((x) => ({ tenantId: ctx.tenantId, recipeId: r.id, productId: x.productId, qty: String(x.qty) })));
    await saveRecipeVersion(tx, ctx, r);
    await audit(tx, ctx, "create", "recipe", r.id);
    return r;
  });
}
export async function updateRecipe(ctx: Ctx, id: string, i: z.infer<typeof recipePatchSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    await checkRecipeProducts(tx, ctx.tenantId, i.productId, i.items);
    const patch: Partial<typeof recipes.$inferInsert> = {};
    if (i.name) patch.name = i.name;
    if (i.productId) patch.productId = i.productId;
    if (i.outputQty) patch.outputQty = String(i.outputQty);
    if (i.instructions !== undefined) patch.instructions = i.instructions ?? null;
    if (i.active !== undefined) patch.active = i.active;
    const [before] = await tx.select().from(recipes).where(and(eq(recipes.id, id), eq(recipes.tenantId, ctx.tenantId))).for("update");
    if (!before) throw notFound("Recette introuvable");
    // Activer/désactiver n'est pas une nouvelle version ; changer la composition ou les consignes en est une.
    const newVersion = Boolean(i.items || patch.name || patch.productId || patch.outputQty || i.instructions !== undefined);
    if (newVersion) patch.version = before.version + 1;
    const [r] = Object.keys(patch).length
      ? await tx.update(recipes).set(patch).where(and(eq(recipes.id, id), eq(recipes.tenantId, ctx.tenantId))).returning()
      : await tx.select().from(recipes).where(and(eq(recipes.id, id), eq(recipes.tenantId, ctx.tenantId)));
    if (i.items) {
      await tx.delete(recipeItems).where(eq(recipeItems.recipeId, id));
      await tx.insert(recipeItems).values((await toBaseUnits(tx, ctx.tenantId, i.items)).map((x) => ({ tenantId: ctx.tenantId, recipeId: id, productId: x.productId, qty: String(x.qty) })));
    }
    if (newVersion) await saveRecipeVersion(tx, ctx, r);
    await audit(tx, ctx, "update", "recipe", id, { version: r.version });
    return r;
  });
}
export async function listRecipes(ctx: Ctx, all = false) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const r = await tx.execute(sql`
      select r.id, r.name, r.product_id, r.output_qty, r.instructions, r.active, r.version, p.name as product_name, p.unit as product_unit,
        coalesce((select json_agg(json_build_object('productId', i.product_id, 'name', ip.name, 'unit', ip.unit, 'kind', ip.kind, 'qty', i.qty, 'unitCost', ip.purchase_price) order by ip.name)
          from recipe_items i join products ip on ip.id = i.product_id where i.recipe_id = r.id), '[]') as items
      from recipes r join products p on p.id = r.product_id where r.tenant_id = ${ctx.tenantId} and (${all} or r.active = true) order by r.name`);
    return r.rows;
  });
}

// ───────────── Ordres de production ─────────────
export const productionSchema = z.object({
  recipeId: z.string().uuid(), plannedQty: z.number().positive(), plannedDate: dateStr.optional(), responsibleId: z.string().uuid().optional(), notes: z.string().nullish(),
  draft: z.boolean().optional(), locationId: z.string().uuid().nullish(), equipmentIds: z.array(z.string().uuid()).optional(),
});
async function checkPlace(tx: Tx, tenantId: string, locationId?: string | null, equipmentIds?: string[]) {
  if (locationId && !(await tx.select({ id: locations.id }).from(locations).where(and(eq(locations.id, locationId), eq(locations.tenantId, tenantId), eq(locations.type, "warehouse")))).length) throw notFound("Entrepôt introuvable");
  if (equipmentIds?.length) await lockEquipment(tx, tenantId, equipmentIds);
}
export async function createProduction(ctx: Ctx, i: z.infer<typeof productionSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [rec] = await tx.select().from(recipes).where(and(eq(recipes.id, i.recipeId), eq(recipes.tenantId, ctx.tenantId)));
    if (!rec || !rec.active) throw notFound("Recette introuvable ou inactive");
    await checkPlace(tx, ctx.tenantId, i.locationId, i.equipmentIds);
    let responsibleName = ctx.userName;
    let responsibleId = ctx.userId;
    if (i.responsibleId) {
      const [u] = await tx.select().from(users).where(and(eq(users.id, i.responsibleId), eq(users.tenantId, ctx.tenantId)));
      if (!u) throw notFound("Responsable introuvable");
      responsibleName = u.name; responsibleId = u.id;
    }
    const number = await nextNumber(tx, ctx.tenantId, "production", "PRD");
    const [p] = await tx.insert(productions).values({
      tenantId: ctx.tenantId, number, recipeId: rec.id, recipeVersion: rec.version, recipeSnapshot: await currentSnapshot(tx, rec), productId: rec.productId, plannedDate: i.plannedDate ?? today(), responsibleId, responsibleName,
      status: i.draft ? "draft" : "planned", locationId: i.locationId ?? null, equipmentIds: i.equipmentIds ?? [], plannedQty: String(i.plannedQty), notes: i.notes ?? null, createdBy: ctx.userId,
    }).returning();
    await audit(tx, ctx, "create", "production", p.id, { number });
    return p;
  });
}

const NOT_STARTED = ["draft", "planned", "waiting_materials"];
export const productionPatchSchema = z.object({
  plannedQty: z.number().positive().optional(), plannedDate: dateStr.optional(), notes: z.string().nullish(), locationId: z.string().uuid().nullish(), equipmentIds: z.array(z.string().uuid()).optional(),
});
async function lockProduction(tx: Tx, ctx: Ctx, id: string) {
  const [p] = await tx.select().from(productions).where(and(eq(productions.id, id), eq(productions.tenantId, ctx.tenantId))).for("update");
  if (!p) throw notFound("Production introuvable");
  return p;
}
export async function updateProduction(ctx: Ctx, id: string, i: z.infer<typeof productionPatchSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const p = await lockProduction(tx, ctx, id);
    if (!NOT_STARTED.includes(p.status)) throw conflict("Une production démarrée ne peut plus être modifiée.");
    await checkPlace(tx, ctx.tenantId, i.locationId, i.equipmentIds);
    const patch = Object.fromEntries(Object.entries({ ...i, plannedQty: i.plannedQty == null ? undefined : String(i.plannedQty) }).filter(([, v]) => v !== undefined));
    if (!Object.keys(patch).length) throw badRequest("Aucune modification.");
    const [r] = await tx.update(productions).set(patch).where(eq(productions.id, id)).returning();
    await audit(tx, ctx, "update", "production", id, i);
    return r;
  });
}
/** Étapes sans effet sur le stock : brouillon → planifiée, terminée → en contrôle qualité. */
export async function moveProduction(ctx: Ctx, id: string, step: "plan" | "control") {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const p = await lockProduction(tx, ctx, id);
    const [from, to] = step === "plan" ? ["draft", "planned"] : ["completed", "quality_control"];
    if (p.status !== from) throw conflict(step === "plan" ? "Seul un brouillon peut être planifié." : "Seule une production terminée peut passer en contrôle qualité.");
    await tx.update(productions).set({ status: to }).where(eq(productions.id, id));
    await audit(tx, ctx, step, "production", id);
    return { status: to };
  });
}

/** Composition applicable à un ordre : celle figée à sa création (à défaut, pour les anciens ordres, la recette actuelle). */
async function orderRecipe(tx: Tx, p: typeof productions.$inferSelect): Promise<RecipeSnapshot> {
  if (p.recipeSnapshot) return p.recipeSnapshot;
  const [rec] = await tx.select().from(recipes).where(eq(recipes.id, p.recipeId));
  return currentSnapshot(tx, rec);
}
/** Entrepôt où l'on prend les matières et où entre le produit fini. */
async function placeOf(tx: Tx, ctx: Ctx, p: { locationId: string | null }) {
  if (!p.locationId) return getMainLocation(tx, ctx.tenantId);
  const [l] = await tx.select().from(locations).where(and(eq(locations.id, p.locationId), eq(locations.tenantId, ctx.tenantId)));
  if (!l) throw notFound("Entrepôt introuvable");
  return l;
}
export async function needsFor(tx: Tx, ctx: Ctx, p: typeof productions.$inferSelect) {
  const recipe = await orderRecipe(tx, p);
  const factor = num(p.plannedQty) / num(recipe.outputQty);
  const location = await placeOf(tx, ctx, p);
  const ids = recipe.items.map((x) => x.productId);
  const stock = ids.length ? (await tx.execute(sql`
    select p.id, p.purchase_price, coalesce((select sum(m.qty) from stock_movements m join lots l on l.id = m.lot_id
      where m.product_id = p.id and m.location_id = ${location.id} and l.quality_status = 'approved' and (l.expiry_date is null or l.expiry_date >= ${today()}::date)), 0) as available
    from products p where p.tenant_id = ${ctx.tenantId} and ${sql`p.id in ${ids}`}`)).rows as { id: string; available: string; purchase_price: string }[] : [];
  const lines = recipe.items.map((x) => {
    const s = stock.find((r) => r.id === x.productId);
    const required = round3(num(x.qty) * factor), available = round3(num(s?.available));
    const missing = round3(Math.max(0, required - available));
    return { productId: x.productId, name: x.name, unit: x.unit, required, available, missing, unitCost: num(s?.purchase_price), missingValue: round2(missing * num(s?.purchase_price)) };
  });
  return { lines, ready: lines.every((l) => l.missing <= 0), missingValue: round2(lines.reduce((t, l) => t + l.missingValue, 0)) };
}
/** Besoins en matières et emballages d'un ordre, comparés au stock utilisable (approuvé, non périmé). */
export async function productionNeeds(ctx: Ctx, id: string) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [p] = await tx.select().from(productions).where(and(eq(productions.id, id), eq(productions.tenantId, ctx.tenantId)));
    if (!p) throw notFound("Production introuvable");
    return needsFor(tx, ctx, p);
  });
}
export const cancelProductionSchema = z.object({ reason: z.string().trim().min(5, "Un motif justifié est obligatoire") });
/** Annulation avant clôture : aucune matière n'est encore sortie du stock, il n'y a donc rien à contre-passer. */
export async function cancelProduction(ctx: Ctx, id: string, reason: string) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [p] = await tx.select().from(productions).where(and(eq(productions.id, id), eq(productions.tenantId, ctx.tenantId))).for("update");
    if (!p) throw notFound("Production introuvable");
    if (![...NOT_STARTED, "in_progress"].includes(p.status)) throw conflict("Seule une production non terminée peut être annulée.");
    await tx.update(productions).set({ status: "cancelled", notes: `${p.notes ?? ""}\nAnnulée : ${reason}`.trim() }).where(eq(productions.id, id));
    await audit(tx, ctx, "cancel", "production", id, { reason });
    return { ok: true };
  });
}

export const startSchema = z.object({ params: z.record(z.string(), z.union([z.string(), z.number()])).default({}) });
export async function startProduction(ctx: Ctx, id: string, i: z.infer<typeof startSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [p] = await tx.select().from(productions).where(and(eq(productions.id, id), eq(productions.tenantId, ctx.tenantId))).for("update");
    if (!p) throw notFound("Production introuvable");
    if (p.status === "draft") throw conflict("Cette production est un brouillon : planifiez-la d'abord.");
    if (!["planned", "waiting_materials"].includes(p.status)) throw conflict("Seule une production planifiée peut être démarrée.");
    await requireReady(tx, ctx.tenantId, p.equipmentIds);
    const missing = (await needsFor(tx, ctx, p)).lines.filter((l) => l.missing > 0);
    if (missing.length) throw badRequest(`Stock insuffisant pour démarrer : ${missing.map((l) => `${l.name} (manque ${l.missing} ${l.unit})`).join(", ")}.`);
    await tx.update(productions).set({ status: "in_progress", params: i.params }).where(eq(productions.id, id));
    await audit(tx, ctx, "start", "production", id);
    return { ok: true };
  });
}

const costField = z.number().min(0).default(0);
export const completeSchema = z.object({
  obtainedQty: z.number().positive(), sellableQty: z.number().positive(), lossQty: z.number().min(0).optional(),
  consumptions: z.array(z.object({ productId: z.string().uuid(), qty: z.number().positive() })).optional(),
  costs: z.object({ labor: costField, electricity: costField, water: costField, transport: costField, maintenance: costField, indirect: costField, other: costField }).default({
    labor: 0, electricity: 0, water: 0, transport: 0, maintenance: 0, indirect: 0, other: 0,
  }),
  expiryDate: dateStr.nullish(), params: z.record(z.string(), z.union([z.string(), z.number()])).optional(), date: dateStr.optional(), idempotencyKey: z.string().optional(),
});
export async function completeProduction(ctx: Ctx, id: string, i: z.infer<typeof completeSchema>) {
  if (i.sellableQty > i.obtainedQty) throw badRequest("La quantité commercialisable ne peut pas dépasser la quantité obtenue.");
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const idem = await claimIdempotency(tx, ctx.tenantId, ctx.workspaceId, "production.complete", i.idempotencyKey);
    if (idem.replay) return { replay: true, lotId: idem.resultId };
    const [prod] = await tx.select().from(productions).where(and(eq(productions.id, id), eq(productions.tenantId, ctx.tenantId))).for("update");
    if (!prod) throw notFound("Production introuvable");
    if (prod.status === "draft") throw conflict("Cette production est un brouillon : planifiez-la d'abord.");
    if (!["planned", "waiting_materials", "in_progress"].includes(prod.status)) throw conflict("Cette production a déjà été validée (double validation refusée).");
    const rec = await orderRecipe(tx, prod);
    const factor = num(prod.plannedQty) / num(rec.outputQty);
    const consumptions = i.consumptions ?? rec.items.map((x) => ({ productId: x.productId, qty: round3(num(x.qty) * factor) }));
    if (!consumptions.length) throw badRequest("Aucune matière à consommer.");
    const out = await tx.select().from(products).where(eq(products.id, prod.productId)).then((r) => r[0]);
    await lockProducts(tx, ctx.tenantId, [...consumptions.map((c) => c.productId), prod.productId]);
    const location = await placeOf(tx, ctx, prod);
    const date = i.date ?? today();
    if (prod.status !== "in_progress") await requireReady(tx, ctx.tenantId, prod.equipmentIds);
    if (prod.equipmentIds.length) await tx.update(equipment).set({ needsCleaning: true }).where(and(eq(equipment.tenantId, ctx.tenantId), eq(equipment.cleaningRequired, true), inArray(equipment.id, prod.equipmentIds)));

    // 1-2. Vérification de disponibilité + déduction des consommations (FEFO, lots approuvés et non périmés)
    let materials = 0, packaging = 0;
    const costByStockAccount = new Map<string, number>();
    const rows: { productId: string; lotId: string; qty: number; unitCost: number }[] = [];
    for (const c of consumptions) {
      const [cp] = await tx.select().from(products).where(and(eq(products.id, c.productId), eq(products.tenantId, ctx.tenantId)));
      if (!cp) throw notFound("Matière introuvable");
      const allocs = await allocate(tx, ctx.tenantId, { productId: c.productId, locationId: location.id, qty: c.qty, sellableOnly: true });
      for (const a of allocs) {
        await recordMovement(tx, ctx, { productId: c.productId, lotId: a.lotId, locationId: location.id, qty: -a.qty, type: "production_out", unitCost: a.unitCost, sourceType: "production", sourceId: id, date });
        const v = a.qty * a.unitCost;
        if (cp.kind === "packaging") packaging += v; else materials += v;
        const acct = stockAccount(cp.kind);
        costByStockAccount.set(acct, (costByStockAccount.get(acct) ?? 0) + v);
        rows.push({ productId: c.productId, lotId: a.lotId, qty: a.qty, unitCost: a.unitCost });
      }
    }
    await tx.insert(productionConsumptions).values(rows.map((r) => ({ tenantId: ctx.tenantId, productionId: id, productId: r.productId, lotId: r.lotId, qty: String(r.qty), unitCost: String(r.unitCost) })));

    // 3. Coût de revient
    const cost = computeProductionCost({ materials, packaging, ...i.costs }, i.sellableQty);
    const loss = i.lossQty ?? round3(Math.max(0, num(prod.plannedQty) - i.sellableQty));

    // 6. Numéro de lot unique + 5. entrée des produits finis (lot en attente de contrôle qualité)
    let expiry = i.expiryDate ?? null;
    if (!expiry && out.shelfLifeDays && out.shelfLifeValidatedBy) {
      const d = new Date(date); d.setDate(d.getDate() + out.shelfLifeDays); expiry = d.toISOString().slice(0, 10);
    }
    const lot = await createLot(tx, ctx, { productId: prod.productId, kind: "production", qty: i.sellableQty, unitCost: cost.unitCost, productionId: id, receivedAt: date, expiryDate: expiry, qualityStatus: "pending" });
    await recordMovement(tx, ctx, { productId: prod.productId, lotId: lot.id, locationId: location.id, qty: i.sellableQty, type: "production_in", unitCost: cost.unitCost, sourceType: "production", sourceId: id, date });
    await tx.update(products).set({ costPrice: String(cost.unitCost) }).where(eq(products.id, prod.productId));

    await tx.update(productions).set({
      status: "completed", completedAt: date, lotId: lot.id, lotNumber: lot.lotNumber, obtainedQty: String(i.obtainedQty), sellableQty: String(i.sellableQty), lossQty: String(loss),
      yieldPct: String(yieldPct(i.obtainedQty, num(prod.plannedQty))), params: { ...(prod.params ?? {}), ...(i.params ?? {}) },
      materialCost: String(round2(materials)), packagingCost: String(round2(packaging)), laborCost: String(i.costs.labor), electricityCost: String(i.costs.electricity),
      waterCost: String(i.costs.water), transportCost: String(i.costs.transport), maintenanceCost: String(i.costs.maintenance), indirectCost: String(i.costs.indirect),
      otherCost: String(i.costs.other), totalCost: String(cost.total), unitCost: String(cost.unitCost),
    }).where(eq(productions.id, id));

    // Comptabilité : Dr stock produit fini ; Cr stocks consommés ; Cr 736 (autres coûts imputés)
    const total = round2(cost.total);
    const credits = [...costByStockAccount].map(([account, v]) => ({ account, credit: round2(v) }));
    const credited = round2(credits.reduce((s, c) => s + c.credit, 0));
    await postEntry(tx, ctx, {
      journal: "OD", date, label: `Production ${prod.number} — lot ${lot.lotNumber}`, sourceType: "production", sourceId: id,
      lines: [{ account: stockAccount(out.kind), debit: total }, ...credits, { account: "@stock.variation", ...(total >= credited ? { credit: round2(total - credited) } : { debit: round2(credited - total) }) }],
    });
    await audit(tx, ctx, "complete", "production", id, { lot: lot.lotNumber, unitCost: cost.unitCost });
    await setIdempotencyResult(tx, ctx.tenantId, ctx.workspaceId, "production.complete", i.idempotencyKey, lot.id);
    return { lotId: lot.id, lotNumber: lot.lotNumber, unitCost: cost.unitCost, totalCost: cost.total, yieldPct: yieldPct(i.obtainedQty, num(prod.plannedQty)) };
  });
}

export const controlSchema = z.object({
  decision: z.enum(["approve", "reject"]), rejectionReason: z.string().nullish(),
  checks: z.array(z.object({
    parameter: z.string().min(1), unit: z.string().nullish(), valueNum: z.number().nullish(), valueText: z.string().nullish(),
    minValue: z.number().nullish(), maxValue: z.number().nullish(), passed: z.boolean().nullish(), notes: z.string().nullish(),
  })).default([]),
});
export async function controlProduction(ctx: Ctx, id: string, i: z.infer<typeof controlSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [prod] = await tx.select().from(productions).where(and(eq(productions.id, id), eq(productions.tenantId, ctx.tenantId))).for("update");
    if (!prod) throw notFound("Production introuvable");
    if (!["completed", "quality_control"].includes(prod.status)) throw conflict("Seule une production terminée (non encore contrôlée) peut être contrôlée.");
    const evaluated = i.checks.map((c) => {
      let pass: boolean;
      if (c.valueNum != null && (c.minValue != null || c.maxValue != null)) pass = (c.minValue == null || c.valueNum >= c.minValue) && (c.maxValue == null || c.valueNum <= c.maxValue);
      else if (c.passed != null) pass = c.passed;
      else throw badRequest(`Contrôle « ${c.parameter} » : indiquez une valeur avec ses limites, ou le résultat conforme/non conforme.`);
      return { ...c, pass };
    });
    if (i.decision === "approve") {
      if (!evaluated.length) throw badRequest("Au moins un contrôle qualité est requis pour approuver un lot.");
      const failed = evaluated.filter((c) => !c.pass);
      if (failed.length) throw badRequest(`Contrôle non conforme (${failed.map((f) => f.parameter).join(", ")}) : le lot ne peut pas être approuvé, il doit être rejeté.`);
    } else if (!i.rejectionReason?.trim()) throw badRequest("Un motif de rejet est obligatoire.");
    if (evaluated.length) {
      await tx.insert(qualityChecks).values(evaluated.map((c) => ({
        tenantId: ctx.tenantId, productionId: id, lotId: prod.lotId, parameter: c.parameter, unit: c.unit ?? null, valueNum: c.valueNum != null ? String(c.valueNum) : null,
        valueText: c.valueText ?? null, minValue: c.minValue != null ? String(c.minValue) : null, maxValue: c.maxValue != null ? String(c.maxValue) : null,
        result: c.pass ? "pass" : "fail", notes: c.notes ?? null, checkedBy: ctx.userName,
      })));
    }
    const approved = i.decision === "approve";
    await tx.update(productions).set({ status: approved ? "controlled" : "rejected", rejectionReason: approved ? null : i.rejectionReason ?? null }).where(eq(productions.id, id));
    if (prod.lotId) await tx.update(lots).set({ qualityStatus: approved ? "approved" : "rejected" }).where(eq(lots.id, prod.lotId));
    await audit(tx, ctx, approved ? "approve" : "reject", "production", id, { lot: prod.lotNumber, reason: i.rejectionReason });
    return { status: approved ? "controlled" : "rejected" };
  });
}

export async function listProductions(ctx: Ctx, q: { status?: string }) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const r = await tx.execute(sql`
      select pr.id, pr.number, pr.lot_number, pr.planned_date, pr.completed_at, pr.status, pr.planned_qty, pr.obtained_qty, pr.sellable_qty, pr.loss_qty, pr.yield_pct,
        pr.total_cost, pr.unit_cost, pr.responsible_name, p.name as product_name, p.unit
      from productions pr join products p on p.id = pr.product_id
      where pr.tenant_id = ${ctx.tenantId} and (${q.status ?? null}::text is null or pr.status = ${q.status ?? null})
      order by pr.planned_date desc, pr.created_at desc limit 300`);
    return r.rows;
  });
}
export async function getProduction(ctx: Ctx, id: string) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [p] = await tx.select().from(productions).where(and(eq(productions.id, id), eq(productions.tenantId, ctx.tenantId)));
    if (!p) throw notFound("Production introuvable");
    const [prod] = await tx.select().from(products).where(eq(products.id, p.productId));
    const [rec] = await tx.select().from(recipes).where(eq(recipes.id, p.recipeId));
    const applied = await orderRecipe(tx, p);
    const cons = await tx.execute(sql`
      select c.product_id, c.qty, c.unit_cost, pr.name as product_name, pr.unit, l.lot_number, l.supplier_lot_ref, l.expiry_date, s.name as supplier_name
      from production_consumptions c join products pr on pr.id = c.product_id join lots l on l.id = c.lot_id left join suppliers s on s.id = l.supplier_id
      where c.production_id = ${id} order by pr.name`);
    const checks = await tx.select().from(qualityChecks).where(eq(qualityChecks.productionId, id)).orderBy(desc(qualityChecks.checkedAt));
    const specs = await tx.select().from(qualitySpecs).where(and(eq(qualitySpecs.tenantId, ctx.tenantId), eq(qualitySpecs.active, true)));
    // Prévu (recette × quantité planifiée) contre réel, matière par matière.
    const factor = num(p.plannedQty) / num(applied.outputQty), used = cons.rows as Record<string, string>[];
    const variance = !used.length ? [] : [...new Set([...applied.items.map((x) => x.productId), ...used.map((c) => c.product_id)])].map((productId) => {
      const item = applied.items.find((x) => x.productId === productId), mine = used.filter((c) => c.product_id === productId);
      const expected = round3(num(item?.qty) * factor), actual = round3(mine.reduce((s, c) => s + num(c.qty), 0));
      const cost = mine.reduce((s, c) => s + num(c.qty) * num(c.unit_cost), 0);
      return { productId, name: item?.name ?? mine[0].product_name, unit: item?.unit ?? mine[0].unit, expected, actual, diff: round3(actual - expected), diffValue: actual > 0 ? round2((cost / actual) * (actual - expected)) : 0 };
    });
    const machines = p.equipmentIds.length ? await tx.select({ id: equipment.id, name: equipment.name }).from(equipment).where(and(eq(equipment.tenantId, ctx.tenantId), inArray(equipment.id, p.equipmentIds))) : [];
    const place = await placeOf(tx, ctx, p);
    const request = (await tx.execute(sql`select number, status from purchase_requests where production_id = ${id} order by created_at desc limit 1`)).rows[0] ?? null;
    return { variance, equipment: machines, location: { id: place.id, name: place.name }, purchaseRequest: request, production: p, product: prod, recipe: rec, recipeItems: applied.items, consumptions: cons.rows, checks, specs: specs.filter((s) => !s.productId || s.productId === p.productId) };
  });
}

// ───────────── Limites qualité (validées par un responsable qualité) ─────────────
export const specSchema = z.object({
  productId: z.string().uuid().nullish(), parameter: z.string().min(1), unit: z.string().nullish(), minValue: z.number().nullish(), maxValue: z.number().nullish(),
  validatedBy: z.string().min(3, "Nom du responsable qualité requis"), validatedAt: dateStr.optional(),
}).refine((v) => v.minValue != null || v.maxValue != null, "Indiquez au moins une limite (min ou max)");
export async function createSpec(ctx: Ctx, i: z.infer<typeof specSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [s] = await tx.insert(qualitySpecs).values({
      tenantId: ctx.tenantId, productId: i.productId ?? null, parameter: i.parameter, unit: i.unit ?? null, minValue: i.minValue != null ? String(i.minValue) : null,
      maxValue: i.maxValue != null ? String(i.maxValue) : null, validatedBy: i.validatedBy, validatedAt: i.validatedAt ?? today(),
    }).returning();
    await audit(tx, ctx, "create", "quality_spec", s.id, i);
    return s;
  });
}
export async function listSpecs(ctx: Ctx) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => (await tx.execute(sql`
    select q.*, p.name as product_name from quality_specs q left join products p on p.id = q.product_id where q.tenant_id = ${ctx.tenantId} and q.active order by q.parameter`)).rows);
}
export async function deactivateSpec(ctx: Ctx, id: string) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    await tx.update(qualitySpecs).set({ active: false }).where(and(eq(qualitySpecs.id, id), eq(qualitySpecs.tenantId, ctx.tenantId)));
    await audit(tx, ctx, "deactivate", "quality_spec", id);
    return { ok: true };
  });
}

// ───────────── Rentabilité ─────────────
export async function costingOverview(ctx: Ctx) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const r = await tx.execute(sql`
      select p.id, p.name, p.unit, p.sale_price, p.cost_price, p.target_margin_pct,
        coalesce(sum(pr.total_cost) filter (where pr.status in ('completed','quality_control','controlled')), 0) as total_cost,
        coalesce(sum(pr.sellable_qty) filter (where pr.status in ('completed','quality_control','controlled')), 0) as sellable,
        coalesce(sum(pr.material_cost + pr.packaging_cost) filter (where pr.status in ('completed','quality_control','controlled')), 0) as mat_cost,
        coalesce(sum(pr.labor_cost) filter (where pr.status in ('completed','quality_control','controlled')), 0) as labor,
        coalesce(sum(pr.electricity_cost + pr.water_cost + pr.transport_cost + pr.maintenance_cost + pr.other_cost) filter (where pr.status in ('completed','quality_control','controlled')), 0) as direct,
        coalesce(sum(pr.indirect_cost) filter (where pr.status in ('completed','quality_control','controlled')), 0) as indirect,
        count(pr.id) filter (where pr.status in ('completed','quality_control','controlled'))::int as batches
      from products p left join productions pr on pr.product_id = p.id
      where p.tenant_id = ${ctx.tenantId} and p.kind in ('finished','semi_finished') and p.active group by p.id order by p.name`);
    return (r.rows as Record<string, string>[]).map((x) => {
      const sellable = num(x.sellable);
      const avgCost = sellable > 0 ? round2(num(x.total_cost) / sellable * 10000) / 10000 : num(x.cost_price);
      const price = num(x.sale_price);
      const target = x.target_margin_pct == null ? null : num(x.target_margin_pct);
      return {
        id: x.id, name: x.name, unit: x.unit, salePrice: price, lastUnitCost: num(x.cost_price), avgUnitCost: avgCost, batches: Number(x.batches), sellableQty: sellable,
        breakdown: { materials: num(x.mat_cost), labor: num(x.labor), direct: num(x.direct), indirect: num(x.indirect), total: num(x.total_cost) },
        unitMargin: unitMargin(price, avgCost), marginPct: marginRatePct(price, avgCost), targetMarginPct: target,
        requiredPrice: target != null && avgCost > 0 ? requiredPrice(avgCost, target) : null,
      };
    });
  });
}
