"use client";
import { useState } from "react";
import { Plus, Pencil, Power, Scale } from "lucide-react";
import { api, useApi, useCan, useToast } from "@/lib/client";
import { Badge, Button, ConfirmDialog, DataTable, FormModal, PageHeader, Select, type FieldDef } from "@/components/ui";
import { UnitsModal, type UnitDef } from "@/components/units";
import { fmtMoney, fmtNum, KIND_LABELS } from "@/lib/format";

type P = { id: string; name: string; sku: string; category: string | null; kind: string; unit: string; packaging: string | null; purchasePrice: number; costPrice: number; salePrice: number; minStock: number; maxStock: number; units: UnitDef[]; stockQty: number; active: boolean;
  shelfLifeDays: number | null; shelfLifeValidatedBy: string | null; shelfLifeValidatedAt: string | null; storageConditions: string | null; rotation: string; targetMarginPct: number | null; description: string | null; photoUrl: string | null } & Record<string, unknown>;

const fields: FieldDef[] = [
  { name: "name", label: "Nom du produit", required: true },
  { name: "sku", label: "Code SKU", required: true, help: "Unique par entreprise" },
  { name: "kind", label: "Type", type: "select", required: true, options: Object.entries(KIND_LABELS).map(([value, label]) => ({ value, label })) },
  { name: "category", label: "Catégorie" },
  { name: "unit", label: "Unité de base du stock (kg, L, pot…)", required: true },
  { name: "packaging", label: "Conditionnement", placeholder: "ex. pot de 250 g" },
  { name: "purchasePrice", label: "Prix d'achat (USD)", type: "number" },
  { name: "costPrice", label: "Coût de revient (USD)", type: "number", help: "Mis à jour automatiquement par la production" },
  { name: "salePrice", label: "Prix de vente (USD)", type: "number" },
  { name: "minStock", label: "Seuil minimum de stock", type: "number" },
  { name: "maxStock", label: "Stock maximum", type: "number", help: "0 = pas de maximum" },
  { name: "returnableSince", label: "Emballage consigné suivi depuis le", type: "date", help: "Emballages seulement : les ventes à partir de cette date comptent les bouteilles à récupérer." },
  { name: "depositAmount", label: "Consigne par emballage (USD)", type: "number", min: 0, help: "Emballages consignés seulement. 0 = aucune consigne demandée au client." },
  { name: "rotation", label: "Stratégie de sortie", type: "select", options: [{ value: "FEFO", label: "FEFO (péremption la plus proche)" }, { value: "FIFO", label: "FIFO (premier entré, premier sorti)" }] },
  { name: "targetMarginPct", label: "Taux de marge cible (%)", type: "number" },
  { name: "storageConditions", label: "Conditions de conservation", type: "textarea" },
  { name: "shelfLifeDays", label: "Durée de conservation validée (jours)", type: "number", help: "Ne renseigner que si elle a été validée par un responsable qualité compétent. Jamais estimée automatiquement." },
  { name: "shelfLifeValidatedBy", label: "Validée par (responsable qualité)" },
  { name: "shelfLifeValidatedAt", label: "Date de validation", type: "date" },
  { name: "taxExempt", label: "Produit exonéré des taxes sur facture", type: "checkbox", span: 2 },
  { name: "photoUrl", label: "Photo (URL)", span: 2 },
  { name: "description", label: "Description", type: "textarea" },
];

export default function ProductsPage() {
  const can = useCan(); const toast = useToast();
  const [kind, setKind] = useState("");
  const [all, setAll] = useState(false);
  const { data, loading, reload } = useApi<P[]>(`/products?${kind ? `kind=${kind}&` : ""}${all ? "all=1" : ""}`);
  const [edit, setEdit] = useState<P | "new" | null>(null);
  const [units, setUnits] = useState<P | null>(null);
  const [toggle, setToggle] = useState<P | null>(null);
  const manage = can("products.manage");
  return (
    <div>
      <PageHeader title="Produits" subtitle="Catalogue : matières premières, emballages, semi-finis et produits finis"
        actions={manage && <Button onClick={() => setEdit("new")}><Plus className="h-4 w-4" />Nouveau produit</Button>} />
      <DataTable<P> loading={loading} rows={data} searchKeys={["name", "sku", "category"]}
        toolbar={<><Select value={kind} onChange={setKind} placeholder="Tous les types" options={Object.entries(KIND_LABELS).map(([value, label]) => ({ value, label }))} />
          <label className="flex items-center gap-2 text-sm text-slate-600"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />Afficher les désactivés</label></>}
        columns={[
          { key: "name", label: "Produit", render: (p) => <div><div className="font-medium text-navy-900">{p.name}</div><div className="text-xs text-slate-500">{p.sku}{p.category ? ` · ${p.category}` : ""}</div></div> },
          { key: "kind", label: "Type", render: (p) => <Badge tone="blue">{KIND_LABELS[p.kind]}</Badge>, hideOnMobile: true },
          { key: "unit", label: "Unité", render: (p) => <div>{p.unit}{p.units?.map((u) => <div key={u.unit} className="text-xs text-slate-500">1 {u.unit} = {fmtNum(u.factor)} {p.unit}</div>)}</div>, hideOnMobile: true },
          { key: "purchasePrice", label: "Prix d'achat", align: "right", render: (p) => fmtMoney(p.purchasePrice), hideOnMobile: true },
          { key: "costPrice", label: "Coût de revient", align: "right", render: (p) => fmtMoney(p.costPrice), hideOnMobile: true },
          { key: "salePrice", label: "Prix de vente", align: "right", render: (p) => fmtMoney(p.salePrice) },
          { key: "stockQty", label: "Stock", align: "right", render: (p) => <span className={p.minStock > 0 && p.stockQty <= p.minStock ? "font-semibold text-red-600" : ""}>{fmtNum(p.stockQty)} {p.unit}</span> },
          { key: "active", label: "Statut", render: (p) => <Badge tone={p.active ? "green" : "gray"}>{p.active ? "Actif" : "Désactivé"}</Badge> },
          { key: "actions", label: "", align: "right", render: (p) => manage && (
            <div className="flex justify-end gap-1">
              <Button size="sm" variant="ghost" onClick={() => setEdit(p)} aria-label="Modifier"><Pencil className="h-4 w-4" /></Button>
              <Button size="sm" variant="ghost" onClick={() => setUnits(p)} aria-label="Unités de conversion" title="Unités de conversion"><Scale className="h-4 w-4" /></Button>
              <Button size="sm" variant="ghost" onClick={() => setToggle(p)} aria-label={p.active ? "Désactiver" : "Réactiver"}><Power className="h-4 w-4" /></Button>
            </div>) },
        ]} />
      <FormModal clearable={edit !== "new"} open={!!edit} onClose={() => setEdit(null)} wide title={edit === "new" ? "Nouveau produit" : "Modifier le produit"} fields={fields}
        initial={edit && edit !== "new" ? edit : { kind: "finished", unit: "unité", rotation: "FEFO" }}
        onSubmit={async (v) => {
          if (edit === "new") await api("/products", { body: v }); else await api(`/products/${(edit as P).id}`, { method: "PATCH", body: { ...v, shelfLifeValidatedAt: v.shelfLifeValidatedAt } });
          toast("Produit enregistré"); reload();
        }} />
      <UnitsModal product={units} onClose={() => setUnits(null)} done={reload} />
      <ConfirmDialog open={!!toggle} onClose={() => setToggle(null)} title={toggle?.active ? "Désactiver le produit" : "Réactiver le produit"}
        message="Un produit désactivé n'apparaît plus dans les ventes ni les recettes ; son historique est conservé." confirmLabel="Confirmer"
        onConfirm={async () => { await api(`/products/${toggle!.id}`, { method: "PATCH", body: { active: !toggle!.active } }); toast("Statut modifié"); reload(); }} />
    </div>
  );
}
