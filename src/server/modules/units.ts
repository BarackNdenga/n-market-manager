/** Unités de conversion par produit : « 1 sac d'arachide = 50 kg ». Tout est enregistré dans l'unité de base du produit. */
import { sql } from "drizzle-orm";
import type { Tx } from "@/server/db/tx";
import { badRequest, num, round3 } from "@/server/lib/core";

type Entered = { productId: string; qty: number; unit?: string | null; unitPrice?: number };
/** Convertit quantités et prix vers l'unité de base, en gardant la saisie d'origine pour les documents. */
export async function toBaseUnits<T extends Entered>(tx: Tx, tenantId: string, lines: T[]): Promise<(T & { enteredUnit: string | null; enteredQty: string | null })[]> {
  const used = lines.filter((l) => l.unit);
  const rows = used.length ? (await tx.execute(sql`
    select p.id, p.name, p.unit as base, u.unit, u.factor from products p left join product_units u on u.product_id = p.id
    where p.tenant_id = ${tenantId} and p.id in ${used.map((l) => l.productId)}`)).rows as { id: string; name: string; base: string; unit: string | null; factor: string }[] : [];
  return lines.map((l) => {
    const mine = rows.filter((r) => r.id === l.productId);
    if (!l.unit || !mine.length || mine[0].base === l.unit) return { ...l, enteredUnit: null, enteredQty: null };
    const u = mine.find((r) => r.unit === l.unit);
    if (!u) throw badRequest(`L'unité « ${l.unit} » n'est pas définie pour « ${mine[0].name} ». Ajoutez-la dans la fiche du produit.`);
    const factor = num(u.factor), qty = round3(l.qty * factor);
    if (qty <= 0) throw badRequest(`Quantité trop petite pour « ${mine[0].name} ».`);
    // Le prix est ramené à la quantité réellement enregistrée : le montant de la ligne ne change pas.
    return { ...l, qty, ...(l.unitPrice != null ? { unitPrice: (l.qty * l.unitPrice) / qty } : {}), enteredUnit: l.unit, enteredQty: String(l.qty) };
  });
}
