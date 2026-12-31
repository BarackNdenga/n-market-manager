/** Modifier un seul champ d'une fiche ne doit jamais remettre les autres à leur valeur par défaut. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newTenant, purgeTenant } from "../helpers";
import * as equipment from "@/server/modules/equipment";
import * as master from "@/server/modules/master";
import * as production from "@/server/modules/production";
import * as training from "@/server/modules/training";

describe("Modification partielle", () => {
  let t: Awaited<ReturnType<typeof newTenant>>;
  beforeAll(async () => { t = await newTenant("Partiel"); });
  afterAll(async () => { await purgeTenant(t.tenantId); });
  it("désactiver un produit garde ses prix, seuils, type et unité", async () => {
    const p = await master.createProduct(t.ctx, master.productSchema.parse({ sku: "P1", name: "Miel", kind: "semi_finished", unit: "kg", salePrice: 12, purchasePrice: 7, costPrice: 8, minStock: 5, maxStock: 50, rotation: "FIFO", taxExempt: true }));
    expect(await master.updateProduct(t.ctx, p.id, master.productPatchSchema.parse({ active: false }))).toMatchObject({ active: false, kind: "semi_finished", unit: "kg", salePrice: "12.0000", purchasePrice: "7.0000", minStock: "5.000", maxStock: "50.000", rotation: "FIFO", taxExempt: true });
  });
  it("aucune modification partielle n'ajoute de valeur non saisie", () => {
    for (const s of [master.productPatchSchema, master.customerPatchSchema, master.supplierPatchSchema, master.posPatchSchema, production.recipePatchSchema, equipment.equipmentPatchSchema, training.programPatchSchema, training.beneficiaryPatchSchema])
      expect(s.parse({ active: true }), JSON.stringify(Object.keys(s.shape))).toEqual(s === training.beneficiaryPatchSchema ? {} : { active: true });
  });
  it("vider un champ l'efface ou le remet à sa valeur de départ, sauf s'il est obligatoire", () => {
    const parse = (v: object) => master.productPatchSchema.safeParse(v);
    expect(parse({ minStock: null, description: null, targetMarginPct: null }).data).toEqual({ minStock: 0, description: null, targetMarginPct: null });
    expect(parse({ name: null }).success).toBe(false);
    for (const [s, keys] of [[master.customerPatchSchema, ["phone", "address", "notes"]], [master.supplierPatchSchema, ["phone", "address"]], [training.beneficiaryPatchSchema, ["phone", "objectives", "diagnostic", "programId"]]] as const)
      expect(s.safeParse(Object.fromEntries(keys.map((k) => [k, null]))).data).toEqual(Object.fromEntries(keys.map((k) => [k, null])));
  });
});
