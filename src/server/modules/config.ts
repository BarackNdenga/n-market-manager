/**
 * Lecture des paramètres opérationnels par les modules métier.
 * Règle : un paramètre n'est proposé dans l'interface que s'il est lu ici et change réellement un comportement.
 * Un seuil à 0 est inactif.
 */
import { eq } from "drizzle-orm";
import type { Tx } from "@/server/db/tx";
import { tenants } from "@/db/schema";
import { AppError, type Ctx } from "@/server/lib/core";

export type OperationalConfig = Partial<typeof tenants.$inferSelect["operationalConfig"]>;

export async function getConfig(tx: Tx, tenantId: string): Promise<OperationalConfig> {
  const [t] = await tx.select({ c: tenants.operationalConfig }).from(tenants).where(eq(tenants.id, tenantId));
  return (t?.c ?? {}) as OperationalConfig;
}

/** Bloque une opération dépassant le seuil si l'utilisateur n'a pas le droit de valider. */
export function requireApproval(ctx: Ctx, amountUsd: number, threshold: number | undefined, what: string) {
  if (!threshold || amountUsd <= threshold + 0.005 || ctx.permissions.includes("approvals.manage")) return;
  throw new AppError(`${what} de ${amountUsd.toFixed(2)} $ : validation requise au-dessus de ${threshold.toFixed(2)} $. Demandez à un responsable autorisé de l'enregistrer.`, 403, "APPROVAL_REQUIRED");
}
