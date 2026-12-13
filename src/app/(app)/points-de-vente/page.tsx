"use client";
import { useState } from "react";
import { Plus, Trash2, Truck, Pencil } from "lucide-react";
import { api, newKey, useApi, useCan, useToast } from "@/lib/client";
import { Badge, Button, Card, DataTable, ErrorBox, Field, FormModal, Modal, PageHeader, Spinner, Tabs, inputCls, Kpi, DateRange } from "@/components/ui";
import { fmtDate, fmtMoney, fmtNum } from "@/lib/format";

type R = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
export default function PosPage() {
  const can = useCan(); const toast = useToast();
  const [tab, setTab] = useState("ranking"); const [range, setRange] = useState({ from: "", to: "" });
  const perf = useApi<R[]>(`/pos${range.from || range.to ? `?from=${range.from}&to=${range.to}` : ""}`);
  const deliveries = useApi<R[]>("/deliveries"); const products = useApi<R[]>("/products");
  const [edit, setEdit] = useState<R | "new" | null>(null); const [deliver, setDeliver] = useState<R | null>(null); const [detail, setDetail] = useState<string | null>(null);
  const det = useApi<R>(detail ? `/pos/${detail}` : null);
  const manage = can("pos.manage");
  const [lines, setLines] = useState([{ productId: "", qty: "" }]); const [dir, setDir] = useState("out"); const [err, setErr] = useState(""); const [key] = useState(newKey);
  const send = async () => {
    setErr("");
    try {
      await api("/deliveries", { body: { posId: deliver!.id, direction: dir, idempotencyKey: key + dir, items: lines.filter((l) => l.productId).map((l) => ({ productId: l.productId, qty: Number(l.qty) })) } });
      toast(dir === "out" ? "Livraison enregistrée : stock du point de vente crédité" : "Retour enregistré"); setDeliver(null); setLines([{ productId: "", qty: "" }]); perf.reload(); deliveries.reload();
    } catch (e) { setErr((e as Error).message); }
  };
  return (
    <div>
      <PageHeader title="Points de vente" subtitle="Livraisons, ventes, retours, stock restant, performances et classement" actions={manage && <Button onClick={() => setEdit("new")}><Plus className="h-4 w-4" />Nouveau point de vente</Button>} />
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "ranking", label: "Classement et performances" }, { id: "deliveries", label: "Livraisons" }]} />
      {tab === "ranking" && <>
        <div className="mb-3"><DateRange from={range.from} to={range.to} onChange={(from, to) => setRange({ from, to })} /></div>
        <DataTable<R> loading={perf.loading} rows={perf.data} searchKeys={["name"]} onRowClick={(r) => setDetail(r.id)} columns={[
          { key: "rank", label: "Rang", align: "center", render: (r) => <Badge tone={r.rank === 1 ? "green" : "gray"}>#{r.rank}</Badge> }, { key: "name", label: "Point de vente", render: (r) => <div><div className="font-medium text-navy-900">{r.name}</div><div className="text-xs text-slate-500">{r.managerName ?? ""}</div></div> },
          { key: "delivered", label: "Livré", align: "right", render: (r) => fmtNum(r.delivered) }, { key: "sold", label: "Vendu", align: "right", render: (r) => fmtNum(r.sold) }, { key: "returned", label: "Retourné", align: "right", render: (r) => fmtNum(r.returned), hideOnMobile: true },
          { key: "remaining", label: "Stock restant", align: "right", render: (r) => fmtNum(r.remaining) }, { key: "revenueUsd", label: "CA", align: "right", render: (r) => fmtMoney(r.revenueUsd) }, { key: "marginUsd", label: "Marge", align: "right", render: (r) => fmtMoney(r.marginUsd), hideOnMobile: true },
          { key: "rotationPct", label: "Rotation", align: "right", render: (r) => `${fmtNum(r.rotationPct, 1)} %`, hideOnMobile: true },
          { key: "freq", label: "Réappro.", hideOnMobile: true, render: (r) => `${r.avgIntervalDays != null ? `tous les ${fmtNum(r.avgIntervalDays, 1)} j` : "—"}${r.restockFrequencyDays ? ` (cible ${r.restockFrequencyDays} j)` : ""}` },
          { key: "a", label: "", render: (r) => manage && <div className="flex gap-1" onClick={(e) => e.stopPropagation()}><Button size="sm" onClick={() => setDeliver(r)}><Truck className="h-4 w-4" />Livrer</Button><Button size="sm" variant="ghost" onClick={() => setEdit(r)} aria-label="Modifier"><Pencil className="h-4 w-4" /></Button></div> }]} /></>}
      {tab === "deliveries" && <DataTable<R> loading={deliveries.loading} rows={deliveries.data} searchKeys={["number", "pos_name"]} columns={[
        { key: "number", label: "N°" }, { key: "delivery_date", label: "Date", render: (r) => fmtDate(r.delivery_date) }, { key: "pos_name", label: "Point de vente" }, { key: "direction", label: "Sens", render: (r) => <Badge tone={r.direction === "out" ? "blue" : "amber"}>{r.direction === "out" ? "Livraison" : "Retour"}</Badge> },
        { key: "items", label: "Produits (lots)", render: (r) => (r.items as R[]).map((i) => `${i.product} ${fmtNum(i.qty)} [${i.lot}]`).join(" ; ") }]} />}
      <FormModal open={!!edit} onClose={() => setEdit(null)} title={edit === "new" ? "Nouveau point de vente" : "Modifier le point de vente"} initial={edit && edit !== "new" ? edit : {}}
        fields={[{ name: "name", label: "Nom", required: true }, { name: "address", label: "Adresse" }, { name: "managerName", label: "Responsable" }, { name: "phone", label: "Contact", type: "tel" }, { name: "restockFrequencyDays", label: "Fréquence de réapprovisionnement visée (jours)", type: "number" }, ...(edit && edit !== "new" ? [{ name: "active", label: "Point de vente actif", type: "checkbox" as const }] : [])]}
        onSubmit={async (v) => { if (edit === "new") await api("/pos", { body: v }); else await api(`/pos/${(edit as R).id}`, { method: "PATCH", body: v }); toast("Point de vente enregistré"); perf.reload(); }} />
      <Modal open={!!deliver} onClose={() => setDeliver(null)} wide title={`Mouvement de stock — ${deliver?.name ?? ""}`} footer={<><Button variant="secondary" onClick={() => setDeliver(null)}>Annuler</Button><Button onClick={send}>Enregistrer</Button></>}>
        <Field label="Type"><select className={inputCls} value={dir} onChange={(e) => setDir(e.target.value)}><option value="out">Livraison : entrepôt → point de vente</option><option value="return">Retour : point de vente → entrepôt</option></select></Field>
        <div className="mt-3 space-y-2">{lines.map((l, i) => (
          <div key={i} className="grid grid-cols-12 items-center gap-2"><select className={inputCls + " col-span-7"} value={l.productId} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, productId: e.target.value } : x)))}><option value="">— Produit —</option>{(products.data ?? []).filter((p) => ["finished", "semi_finished"].includes(p.kind)).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
            <input type="number" min="0" step="any" placeholder="Quantité" className={inputCls + " col-span-4"} value={l.qty} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, qty: e.target.value } : x)))} />
            <Button variant="ghost" size="sm" className="col-span-1" onClick={() => setLines(lines.length > 1 ? lines.filter((_, j) => j !== i) : lines)} aria-label="Supprimer"><Trash2 className="h-4 w-4" /></Button></div>))}
          <Button variant="secondary" size="sm" onClick={() => setLines([...lines, { productId: "", qty: "" }])}><Plus className="h-4 w-4" />Produit</Button></div>
        <p className="mt-2 text-xs text-slate-500">Les lots sont choisis automatiquement (FEFO) parmi les lots approuvés et non périmés.</p>
        {err && <div className="mt-3"><ErrorBox message={err} /></div>}
      </Modal>
      <Modal open={!!detail} onClose={() => setDetail(null)} wide title={det.data ? det.data.performance.name : "Point de vente"}>
        {!det.data ? <Spinner /> : <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4"><Kpi label="CA" value={fmtMoney(det.data.performance.revenueUsd)} /><Kpi label="Marge" value={fmtMoney(det.data.performance.marginUsd)} tone="good" /><Kpi label="Stock restant" value={fmtNum(det.data.performance.remaining)} /><Kpi label="Rotation" value={`${fmtNum(det.data.performance.rotationPct, 1)} %`} /></div>
          <Card title="Stock actuel au point de vente"><DataTable<R> rows={det.data.stock} columns={[{ key: "name", label: "Produit" }, { key: "qty", label: "Quantité", align: "right", render: (r) => `${fmtNum(r.qty)} ${r.unit}` }]} /></Card>
          <Card title="Ventes par produit"><DataTable<R> rows={det.data.soldByProduct} columns={[{ key: "name", label: "Produit" }, { key: "qty", label: "Vendu", align: "right", render: (r) => fmtNum(r.qty) }, { key: "revenue_usd", label: "CA", align: "right", render: (r) => fmtMoney(r.revenue_usd) }]} /></Card>
        </div>}
      </Modal>
    </div>
  );
}
