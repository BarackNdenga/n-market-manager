"use client";
import { useApi, useCan } from "@/lib/client";
import { Select } from "@/components/ui";
import { ACTIVITIES, type ReportFilter } from "@/lib/reports";

export type FilterValues = { productId: string; posId: string; activity: string; currency: string };
export const NO_FILTER: FilterValues = { productId: "", posId: "", activity: "", currency: "" };

/** Filtres communs au tableau de bord et aux rapports. Seuls ceux que l'écran applique sont affichés. */
export function ReportFilters({ allowed, value, onChange }: { allowed: ReportFilter[]; value: FilterValues; onChange: (v: FilterValues) => void }) {
  const can = useCan(); const has = (f: ReportFilter) => allowed.includes(f);
  const products = useApi<{ id: string; name: string }[]>(has("product") && can("products.view") ? "/products" : null); const pos = useApi<{ id: string; name: string }[]>(has("pos") && can("pos.view") ? "/pos" : null);
  const set = (k: keyof FilterValues) => (v: string) => onChange({ ...value, [k]: v }); const opts = (l?: { id: string; name: string }[] | null) => (l ?? []).map((x) => ({ value: x.id, label: x.name }));
  return <>
    {has("product") && can("products.view") && <Select value={value.productId} onChange={set("productId")} placeholder="Tous les produits" options={opts(products.data)} />}
    {has("pos") && <Select value={value.posId} onChange={set("posId")} placeholder="Tous les établissements" options={[{ value: "warehouse", label: "Entrepôt / comptoir" }, ...opts(pos.data)]} />}
    {has("activity") && <Select value={value.activity} onChange={set("activity")} placeholder="Toutes les activités" options={Object.entries(ACTIVITIES).map(([v, label]) => ({ value: v, label }))} />}
    {has("currency") && <Select value={value.currency} onChange={set("currency")} placeholder="Toutes devises (en USD)" options={[{ value: "USD", label: "Opérations en USD" }, { value: "CDF", label: "Opérations en CDF" }]} />}
  </>;
}
/** Ne garde que les filtres reconnus par le rapport ouvert. */
export const activeFilters = (allowed: ReportFilter[], v: FilterValues) => ({ productId: allowed.includes("product") ? v.productId : "", posId: allowed.includes("pos") ? v.posId : "", activity: allowed.includes("activity") ? v.activity : "", currency: allowed.includes("currency") ? v.currency : "" });
