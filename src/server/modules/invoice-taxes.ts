/** Taxes portées sur les factures. Aucun taux n'est fourni par le logiciel ; l'activation est réservée à l'administrateur principal. */
import { z } from "zod";
import { eq } from "drizzle-orm";
import { withTenant, type Tx } from "@/server/db/tx";
import { tenants } from "@/db/schema";
import { audit, badRequest, type Ctx } from "@/server/lib/core";
import type { TaxRate } from "@/lib/taxes";
import { getConfig } from "./config";
import { requirePrimaryAdmin } from "./tax";

const rate = z.object({ code: z.string().trim().min(1, "Code requis").max(20), label: z.string().trim().min(1, "Libellé requis").max(80), ratePct: z.number().positive("Taux supérieur à 0 requis").max(100), includedInPrice: z.boolean() });
export const invoiceTaxesSchema = z.object({
  enabled: z.boolean(), taxes: z.array(rate).max(5), validatedBy: z.string().trim().max(120).optional(), reference: z.string().trim().max(300).optional(),
}).superRefine((v, c) => {
  const issue = (path: string, message: string) => c.addIssue({ code: "custom", path: [path], message });
  if (new Set(v.taxes.map((t) => t.code.toLowerCase())).size !== v.taxes.length) issue("taxes", "Deux taxes portent le même code.");
  if (!v.enabled) return;
  if (!v.taxes.length) issue("taxes", "Indiquez au moins une taxe avant d'activer.");
  if (!v.validatedBy) issue("validatedBy", "Nom du professionnel qui a validé ces taux requis.");
  if (!v.reference) issue("reference", "Référence du texte ou du document qui justifie ces taux requise.");
});

/** Taxes à appliquer à une nouvelle vente ; une vente enregistrée garde les siennes. */
export async function activeTaxes(tx: Tx, tenantId: string): Promise<TaxRate[]> {
  const c = await getConfig(tx, tenantId);
  return c.invoiceTaxes?.enabled ? c.taxes ?? [] : [];
}

export async function saveInvoiceTaxes(ctx: Ctx, i: z.infer<typeof invoiceTaxesSchema>) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const profile = await requirePrimaryAdmin(tx, ctx);
    if (i.enabled && profile.vatStatus !== "subject" && i.taxes.some((t) => /tva|vat/i.test(`${t.code} ${t.label}`))) throw badRequest("La TVA ne peut être facturée que par une entreprise assujettie : confirmez d'abord le statut TVA dans le profil fiscal.");
    const [t] = await tx.select({ c: tenants.operationalConfig }).from(tenants).where(eq(tenants.id, ctx.tenantId)).for("update");
    const invoiceTaxes = { enabled: i.enabled, validatedBy: i.validatedBy ?? t.c?.invoiceTaxes?.validatedBy, reference: i.reference ?? t.c?.invoiceTaxes?.reference };
    await tx.update(tenants).set({ operationalConfig: { ...t.c, taxes: i.taxes, invoiceTaxes } }).where(eq(tenants.id, ctx.tenantId));
    await audit(tx, ctx, "update", "invoice_taxes", null, { before: { taxes: t.c?.taxes, ...t.c?.invoiceTaxes }, after: i });
    return { taxes: i.taxes, ...invoiceTaxes };
  });
}
