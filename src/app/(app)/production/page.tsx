"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Plus, Trash2 } from "lucide-react";
import { api, useApi, useCan, useToast } from "@/lib/client";
import { Badge, Button, DataTable, ErrorBox, Field, FormModal, Modal, PageHeader, StatusBadge, Tabs, inputCls } from "@/components/ui";
import { EquipmentTab } from "@/components/equipment";
import { UnitSelect } from "@/components/units";
import { fmtDate, fmtMoney, fmtNum, KIND_LABELS } from "@/lib/format";

type R = Record<string, any>;  

function RecipeModal({ open, onClose, recipe, done }: { open: boolean; onClose: () => void; recipe: R | null; done: () => void }) {
  const toast = useToast();
  const products = useApi<R[]>("/products");
  const [f, setF] = useState({ name: "", productId: "", outputQty: "", instructions: "" });
  const [items, setItems] = useState<{ productId: string; qty: string; unit?: string }[]>([{ productId: "", qty: "" }]);
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState<string | null>(null);
  if (open && loaded !== (recipe?.id ?? "new")) {
    setLoaded(recipe?.id ?? "new");
    setF(recipe ? { name: recipe.name, productId: recipe.product_id, outputQty: String(Number(recipe.output_qty)), instructions: recipe.instructions ?? "" } : { name: "", productId: "", outputQty: "", instructions: "" });
    setItems(recipe ? (recipe.items as R[]).map((i) => ({ productId: i.productId, qty: String(Number(i.qty)) })) : [{ productId: "", qty: "" }]);
  }
  if (!open && loaded) setLoaded(null);
  const submit = async () => {
    setBusy(true); setErr("");
    try {
      const body = { name: f.name, productId: f.productId, outputQty: Number(f.outputQty), instructions: f.instructions || undefined, items: items.filter((i) => i.productId).map((i) => ({ productId: i.productId, qty: Number(i.qty), unit: i.unit || undefined })) };
      if (recipe) await api(`/recipes/${recipe.id}`, { method: "PATCH", body }); else await api("/recipes", { body });
      toast("Recette enregistrée"); onClose(); done();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const outs = (products.data ?? []).filter((p) => ["finished", "semi_finished"].includes(p.kind));
  const ings = (products.data ?? []).filter((p) => p.kind !== "finished");
  return (
    <Modal open={open} onClose={onClose} wide title={recipe ? "Modifier la recette" : "Nouvelle recette"} footer={<><Button variant="secondary" onClick={onClose}>Annuler</Button><Button loading={busy} onClick={submit}>Enregistrer</Button></>}>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Nom de la recette *"><input className={inputCls} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Produit fabriqué *"><select className={inputCls} value={f.productId} onChange={(e) => setF({ ...f, productId: e.target.value })}><option value="">—</option>{outs.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
        <Field label="Quantité obtenue par lot de base *"><input type="number" min="0" step="any" className={inputCls} value={f.outputQty} onChange={(e) => setF({ ...f, outputQty: e.target.value })} /></Field>
      </div>
      <h4 className="mb-2 mt-4 text-sm font-semibold text-navy-900">Ingrédients et emballages (pour une quantité de base)</h4>
      <div className="space-y-2">{items.map((it, i) => (
        <div key={i} className="grid grid-cols-12 items-center gap-2">
          <select className={inputCls + " col-span-12 sm:col-span-5"} value={it.productId} onChange={(e) => setItems(items.map((x, j) => (j === i ? { ...x, productId: e.target.value, unit: "" } : x)))}><option value="">—</option>{ings.map((p) => <option key={p.id} value={p.id}>{p.name} ({KIND_LABELS[p.kind]}, {p.unit})</option>)}</select>
          <input type="number" min="0" step="any" placeholder="Quantité" className={inputCls + " col-span-4 sm:col-span-3"} value={it.qty} onChange={(e) => setItems(items.map((x, j) => (j === i ? { ...x, qty: e.target.value } : x)))} />
          <UnitSelect className="col-span-6 sm:col-span-3" product={ings.find((p) => p.id === it.productId) as never} value={it.unit} onChange={(unit) => setItems(items.map((x, j) => (j === i ? { ...x, unit } : x)))} />
          <Button variant="ghost" size="sm" className="col-span-2 sm:col-span-1" onClick={() => setItems(items.length > 1 ? items.filter((_, j) => j !== i) : items)} aria-label="Supprimer"><Trash2 className="h-4 w-4" /></Button>
        </div>))}
        <Button variant="secondary" size="sm" onClick={() => setItems([...items, { productId: "", qty: "" }])}><Plus className="h-4 w-4" />Ingrédient</Button></div>
      <div className="mt-3"><Field label="Mode opératoire"><textarea rows={3} className={inputCls} value={f.instructions} onChange={(e) => setF({ ...f, instructions: e.target.value })} /></Field></div>
      {err && <ErrorBox message={err} />}
    </Modal>
  );
}

export default function ProductionPage() {
  const router = useRouter(); const can = useCan(); const toast = useToast();
  const [tab, setTab] = useState("orders");
  const prods = useApi<R[]>("/productions"); const recipes = useApi<R[]>("/recipes?all=1"); const specs = useApi<R[]>("/quality-specs"); const team = useApi<R[]>("/team"); const products = useApi<R[]>("/products");
  const [newProd, setNewProd] = useState(false); const [recipe, setRecipe] = useState<R | "new" | null>(null); const [spec, setSpec] = useState(false);
  const manage = can("production.manage");
  const places = useApi<R[]>(newProd ? "/stock/locations" : null); const machines = useApi<R[]>(newProd ? "/equipment" : null);
  const [history, setHistory] = useState<R | null>(null); const versions = useApi<R[]>(history ? `/recipes/${history.id}/versions` : null);
  return (
    <div>
      <PageHeader title="Production" subtitle="Recettes, ordres de fabrication, lots et contrôle qualité" actions={<>
        {manage && <Button variant="secondary" onClick={() => setRecipe("new")}><Plus className="h-4 w-4" />Recette</Button>}
        {manage && <Button onClick={() => setNewProd(true)}><Plus className="h-4 w-4" />Planifier une production</Button>}</>} />
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "orders", label: "Ordres de production" }, { id: "recipes", label: "Bibliothèque de recettes" }, { id: "specs", label: "Limites qualité" }, { id: "equipment", label: "Équipements" }]} />
      {tab === "orders" && <DataTable<R> loading={prods.loading} rows={prods.data} searchKeys={["number", "lot_number", "product_name"]} onRowClick={(r) => router.push(`/production/${r.id}`)} columns={[
        { key: "number", label: "N°", render: (r) => <span className="font-medium text-navy-900">{r.number}</span> }, { key: "planned_date", label: "Date", render: (r) => fmtDate(r.planned_date) }, { key: "product_name", label: "Produit" },
        { key: "lot_number", label: "Lot", render: (r) => r.lot_number ?? "—", hideOnMobile: true }, { key: "planned_qty", label: "Prévu", align: "right", render: (r) => fmtNum(r.planned_qty) },
        { key: "sellable_qty", label: "Commercialisable", align: "right", render: (r) => (["draft", "planned", "waiting_materials", "in_progress", "cancelled"].includes(r.status) ? "—" : fmtNum(r.sellable_qty)), hideOnMobile: true },
        { key: "yield_pct", label: "Rendement", align: "right", render: (r) => (Number(r.yield_pct) ? `${fmtNum(r.yield_pct, 1)} %` : "—"), hideOnMobile: true },
        { key: "unit_cost", label: "Coût unit.", align: "right", render: (r) => (Number(r.unit_cost) ? fmtMoney(r.unit_cost) : "—") }, { key: "status", label: "Statut", render: (r) => <StatusBadge status={r.status} /> }]} />}
      {tab === "recipes" && <DataTable<R> loading={recipes.loading} rows={recipes.data} searchKeys={["name", "product_name"]} onRowClick={manage ? (r) => setRecipe(r) : undefined} columns={[
        { key: "name", label: "Recette", render: (r) => <span className="font-medium text-navy-900">{r.name}</span> }, { key: "product_name", label: "Produit fabriqué" }, { key: "output_qty", label: "Quantité de base", align: "right", render: (r) => `${fmtNum(r.output_qty)} ${r.product_unit}` },
        { key: "items", label: "Ingrédients", render: (r) => (r.items as R[]).map((i) => `${i.name} ${fmtNum(i.qty)}${i.unit}`).join(", ") }, { key: "active", label: "", render: (r) => <Badge tone={r.active ? "green" : "gray"}>{r.active ? "Active" : "Inactive"}</Badge> },
        { key: "version", label: "Version", render: (r) => <Button size="sm" variant="ghost" onClick={(e) => { e.stopPropagation(); setHistory(r); }}>v{r.version}</Button> }]} />}
      {tab === "equipment" && <EquipmentTab />}
      {tab === "specs" && <>
        <p className="mb-3 text-sm text-slate-500">Les limites acceptables (pH, Brix, température…) doivent être définies et validées par un responsable qualité compétent. Elles servent de référence lors du contrôle qualité d&apos;un lot.</p>
        {can("quality.specs") && <div className="mb-3"><Button onClick={() => setSpec(true)}><Plus className="h-4 w-4" />Définir une limite</Button></div>}
        <DataTable<R> loading={specs.loading} rows={specs.data} columns={[{ key: "parameter", label: "Paramètre" }, { key: "product_name", label: "Produit", render: (r) => r.product_name ?? "Tous" }, { key: "min_value", label: "Min", align: "right" }, { key: "max_value", label: "Max", align: "right" }, { key: "unit", label: "Unité" },
          { key: "validated_by", label: "Validé par" }, { key: "validated_at", label: "Le", render: (r) => fmtDate(r.validated_at) },
          { key: "a", label: "", render: (r) => can("quality.specs") && <Button size="sm" variant="ghost" onClick={async () => { await api(`/quality-specs/${r.id}/deactivate`, { body: {} }); specs.reload(); }}>Retirer</Button> }]} /></>}
      <Modal open={!!history} onClose={() => setHistory(null)} wide title={`Versions de ${history?.name ?? ""}`}>
        <p className="mb-3 text-sm text-slate-500">Chaque ordre de production garde la version en vigueur le jour de sa planification.</p>
        <DataTable<R> loading={versions.loading} rows={versions.data} columns={[{ key: "version", label: "Version", render: (v) => `v${v.version}` }, { key: "createdAt", label: "Date", render: (v) => fmtDate(String(v.createdAt).slice(0, 10)) }, { key: "createdByName", label: "Par", render: (v) => v.createdByName ?? "—" },
          { key: "snapshot", label: "Composition", render: (v) => `Pour ${fmtNum(v.snapshot.outputQty)} : ${(v.snapshot.items as R[]).map((i) => `${i.name} ${fmtNum(i.qty)} ${i.unit}`).join(", ")}` }]} /></Modal>
      <RecipeModal open={!!recipe} onClose={() => setRecipe(null)} recipe={recipe === "new" ? null : recipe} done={recipes.reload} />
      <FormModal open={newProd} onClose={() => setNewProd(false)} title="Planifier une production" submitLabel="Planifier"
        fields={[{ name: "recipeId", label: "Recette", type: "select", required: true, options: (recipes.data ?? []).filter((r) => r.active).map((r) => ({ value: r.id, label: r.name })) }, { name: "plannedQty", label: "Quantité prévue (produit fini)", type: "number", required: true },
          { name: "plannedDate", label: "Date", type: "date" }, { name: "responsibleId", label: "Responsable", type: "select", options: (team.data ?? []).map((u) => ({ value: u.id, label: u.name })) },
          ...((places.data ?? []).filter((l) => l.type === "warehouse").length > 1 ? [{ name: "locationId", label: "Entrepôt (matières et produit fini)", type: "select" as const, options: places.data!.filter((l) => l.type === "warehouse").map((l) => ({ value: l.id, label: l.name })), help: "Vide = entrepôt principal" }] : []),
          ...(machines.data ?? []).filter((m) => m.active).map((m) => ({ name: `eq_${m.id}`, label: `Utilise : ${m.name}`, type: "checkbox" as const })),
          { name: "draft", label: "Enregistrer comme brouillon", type: "checkbox", span: 2 }, { name: "notes", label: "Notes", type: "textarea" }]}
        onSubmit={async (v) => { const body = Object.fromEntries(Object.entries(v).filter(([k]) => !k.startsWith("eq_"))); const equipmentIds = Object.keys(v).filter((k) => k.startsWith("eq_") && v[k]).map((k) => k.slice(3)); const r = await api<{ id: string }>("/productions", { body: { ...body, equipmentIds } }); toast(v.draft ? "Brouillon enregistré" : "Production planifiée"); router.push(`/production/${r.id}`); }} />
      <FormModal open={spec} onClose={() => setSpec(false)} title="Limite qualité" fields={[
        { name: "parameter", label: "Paramètre (pH, Brix, température…)", required: true }, { name: "unit", label: "Unité" }, { name: "productId", label: "Produit (vide = tous)", type: "select", options: (products.data ?? []).filter((p) => ["finished", "semi_finished"].includes(p.kind)).map((p) => ({ value: p.id, label: p.name })) },
        { name: "minValue", label: "Valeur minimale", type: "number" }, { name: "maxValue", label: "Valeur maximale", type: "number" }, { name: "validatedBy", label: "Validée par (responsable qualité)", required: true }, { name: "validatedAt", label: "Date de validation", type: "date" }]}
        onSubmit={async (v) => { await api("/quality-specs", { body: v }); toast("Limite enregistrée"); specs.reload(); }} />
    </div>
  );
}
