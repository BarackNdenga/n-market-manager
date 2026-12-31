"use client";
import { use, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Ban, CalendarCheck, ClipboardCheck, Factory, Pencil, Play, QrCode, ShoppingCart } from "lucide-react";
import { api, newKey, useApi, useCan, useToast } from "@/lib/client";
import { Badge, Button, Card, ConfirmDialog, DataTable, Dl, ErrorBox, Field, FormModal, Kpi, Modal, PageHeader, Spinner, StatusBadge, inputCls } from "@/components/ui";
import { fmtDate, fmtMoney, fmtNum } from "@/lib/format";

type R = Record<string, any>;  
type Row = { parameter: string; unit: string; value: string; min: string; max: string; passed: string };

function ControlModal({ d, open, onClose, done }: { d: R; open: boolean; onClose: () => void; done: () => void }) {
  const toast = useToast();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [decision, setDecision] = useState("approve"); const [reason, setReason] = useState("");
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  if (open && !rows) setRows((d.specs as R[]).map((s) => ({ parameter: s.parameter, unit: s.unit ?? "", value: "", min: s.minValue ?? "", max: s.maxValue ?? "", passed: "" })).concat([{ parameter: "Contrôle organoleptique", unit: "", value: "", min: "", max: "", passed: "" }, { parameter: "Contrôle du conditionnement", unit: "", value: "", min: "", max: "", passed: "" }]));
  if (!open && rows) setRows(null);
  const set = (i: number, p: Partial<Row>) => setRows((rs) => rs!.map((r, j) => (j === i ? { ...r, ...p } : r)));
  const submit = async () => {
    setBusy(true); setErr("");
    try {
      const checks = rows!.filter((r) => r.value !== "" || r.passed !== "").map((r) => (r.value !== "" ? { parameter: r.parameter, unit: r.unit || undefined, valueNum: Number(r.value), minValue: r.min !== "" ? Number(r.min) : undefined, maxValue: r.max !== "" ? Number(r.max) : undefined, passed: r.passed ? r.passed === "true" : undefined } : { parameter: r.parameter, passed: r.passed === "true" }));
      await api(`/productions/${d.production.id}/control`, { body: { decision, rejectionReason: reason || undefined, checks } });
      toast(decision === "approve" ? "Lot approuvé : commercialisable" : "Lot rejeté : non commercialisable"); onClose(); done();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <Modal open={open} onClose={onClose} wide title="Contrôle qualité du lot" footer={<><Button variant="secondary" onClick={onClose}>Annuler</Button><Button variant={decision === "approve" ? "success" : "danger"} loading={busy} onClick={submit}>{decision === "approve" ? "Approuver le lot" : "Rejeter le lot"}</Button></>}>
      <p className="mb-3 text-sm text-slate-500">Saisissez les mesures. Les limites proviennent des spécifications validées par le responsable qualité ; un paramètre hors limites interdit l&apos;approbation.</p>
      <div className="space-y-2">{rows?.map((r, i) => (
        <div key={i} className="grid grid-cols-12 items-center gap-2 text-sm">
          <div className="col-span-12 font-medium sm:col-span-3">{r.parameter}{r.unit ? ` (${r.unit})` : ""}</div>
          <input type="number" step="any" placeholder="Valeur mesurée" className={inputCls + " col-span-4 sm:col-span-3"} value={r.value} onChange={(e) => set(i, { value: e.target.value })} />
          <input type="number" step="any" placeholder="Min" className={inputCls + " col-span-4 sm:col-span-2"} value={r.min} onChange={(e) => set(i, { min: e.target.value })} />
          <input type="number" step="any" placeholder="Max" className={inputCls + " col-span-4 sm:col-span-2"} value={r.max} onChange={(e) => set(i, { max: e.target.value })} />
          <select className={inputCls + " col-span-12 sm:col-span-2"} value={r.passed} onChange={(e) => set(i, { passed: e.target.value })}><option value="">Auto / —</option><option value="true">Conforme</option><option value="false">Non conforme</option></select>
        </div>))}</div>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <Field label="Décision"><select className={inputCls} value={decision} onChange={(e) => setDecision(e.target.value)}><option value="approve">Approuver (commercialisable)</option><option value="reject">Rejeter</option></select></Field>
        {decision === "reject" && <Field label="Motif du rejet *"><input className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>}
      </div>
      {err && <div className="mt-3"><ErrorBox message={err} /></div>}
    </Modal>
  );
}

export default function ProductionDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data, error, reload } = useApi<R>(`/productions/${id}`);
  const can = useCan(); const toast = useToast();
  const [modal, setModal] = useState<"start" | "complete" | "control" | "cancel" | "edit" | null>(null);
  const open = ["draft", "planned", "waiting_materials", "in_progress"].includes(String((data?.production as R | undefined)?.status));
  const needs = useApi<R>(open ? `/productions/${id}/needs` : null);
  const [key] = useState(newKey);
  if (error) return <ErrorBox message={error} />;
  if (!data) return <Spinner />;
  const p = data.production as R;
  const parse = (t?: unknown) => Object.fromEntries(String(t ?? "").split(/[;\n]/).map((x) => x.split("=")).filter((x) => x[0]?.trim() && x[1]?.trim()).map(([k, v]) => [k.trim(), isNaN(Number(v)) ? v.trim() : Number(v)]));
  const costs = [["Matières premières", p.materialCost], ["Emballages", p.packagingCost], ["Main-d'œuvre directe", p.laborCost], ["Électricité", p.electricityCost], ["Eau", p.waterCost], ["Transport", p.transportCost], ["Maintenance", p.maintenanceCost], ["Charges indirectes imputées", p.indirectCost], ["Autres dépenses imputables", p.otherCost]] as [string, string][];
  const ready = ["planned", "waiting_materials"].includes(p.status), manage = can("production.manage");
  const act = async (path: string, message: string) => { try { await api(`/productions/${id}/${path}`, { method: "POST", body: {} }); toast(message); reload(); needs.reload(); } catch (e) { toast((e as Error).message, "error"); } };
  const done = ["completed", "quality_control", "controlled", "rejected"].includes(p.status);
  return (
    <div>
      <Link href="/production" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-navy-900"><ArrowLeft className="h-4 w-4" />Production</Link>
      <PageHeader title={`${p.number} — ${data.product.name}`} subtitle={`Recette ${data.recipe.name} ${p.recipeVersion ? `(v${p.recipeVersion}) ` : ""}· prévue le ${fmtDate(p.plannedDate)} · responsable ${p.responsibleName}`} actions={<>
        <StatusBadge status={p.status} />
        {p.status === "draft" && manage && <Button onClick={() => act("plan", "Production planifiée")}><CalendarCheck className="h-4 w-4" />Planifier</Button>}
        {(p.status === "draft" || ready) && manage && <Button variant="secondary" onClick={() => setModal("edit")}><Pencil className="h-4 w-4" />Modifier</Button>}
        {ready && manage && <Button variant="secondary" onClick={() => setModal("start")}><Play className="h-4 w-4" />Démarrer</Button>}
        {(ready || p.status === "in_progress") && manage && <Button onClick={() => setModal("complete")}><Factory className="h-4 w-4" />Terminer la production</Button>}
        {p.status === "completed" && (manage || can("quality.control")) && <Button variant="secondary" onClick={() => act("send-to-control", "Lot envoyé au contrôle qualité")}>Envoyer au contrôle</Button>}
        {open && can("production.manage") && <Button variant="ghost" onClick={() => setModal("cancel")}><Ban className="h-4 w-4" />Annuler</Button>}
        {["completed", "quality_control"].includes(p.status) && can("quality.control") && <Button variant="success" onClick={() => setModal("control")}><ClipboardCheck className="h-4 w-4" />Contrôle qualité</Button>}
        {p.lotId && <Link href={`/tracabilite/${p.lotId}`}><Button variant="secondary"><QrCode className="h-4 w-4" />Traçabilité du lot</Button></Link>}</>} />
      {p.status === "rejected" && <div className="mb-4"><ErrorBox message={`Production rejetée — le lot ${p.lotNumber} n'est pas commercialisable. Motif : ${p.rejectionReason}`} /></div>}
      {["completed", "quality_control"].includes(p.status) && <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">Lot {p.lotNumber} en attente de contrôle qualité : il ne peut pas être vendu tant qu&apos;il n&apos;est pas approuvé.</div>}
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-5">
        <Kpi label="Lot" value={p.lotNumber ?? "—"} /><Kpi label="Prévu" value={fmtNum(p.plannedQty)} /><Kpi label="Obtenu / commercialisable" value={done ? `${fmtNum(p.obtainedQty)} / ${fmtNum(p.sellableQty)}` : "—"} />
        <Kpi label="Pertes · rendement" value={done ? `${fmtNum(p.lossQty)} · ${fmtNum(p.yieldPct, 1)}%` : "—"} /><Kpi label="Coût unitaire" value={done ? fmtMoney(p.unitCost) : "—"} tone="good" hint={done ? `Coût total ${fmtMoney(p.totalCost)}` : undefined} />
      </div>
      <p className="mb-4 text-sm text-slate-600">Entrepôt : {data.location.name}{data.equipment.length ? ` · Équipements : ${(data.equipment as R[]).map((e) => e.name).join(", ")}` : ""}</p>
      {data.purchaseRequest && open && <p className="mb-4 rounded-lg border border-navy-100 bg-navy-50/50 p-3 text-sm">Demande d&apos;achat {data.purchaseRequest.number} : <StatusBadge status={data.purchaseRequest.status === "pending" ? "to_approve" : data.purchaseRequest.status} /></p>}
      {ready && manage && needs.data && !needs.data.ready && !["pending", "approved", "ordered"].includes(data.purchaseRequest?.status) && <div className="mb-4"><Button variant="secondary" onClick={() => act("purchase-request", "Demande d'achat créée, production en attente de matières")}><ShoppingCart className="h-4 w-4" />Demander l&apos;achat des matières manquantes</Button></div>}
      <div className="grid gap-4 lg:grid-cols-2">
        {(data.variance as R[]).length > 0 && <Card title="Prévu et réel, matière par matière" className="lg:col-span-2" pad={false}><div className="p-3"><DataTable<R> rows={data.variance} columns={[{ key: "name", label: "Matière" }, { key: "expected", label: "Prévu", align: "right", render: (r) => `${fmtNum(r.expected)} ${r.unit}` }, { key: "actual", label: "Consommé", align: "right", render: (r) => `${fmtNum(r.actual)} ${r.unit}` },
          { key: "diff", label: "Écart", align: "right", render: (r) => <span className={r.diff > 0 ? "font-semibold text-red-600" : r.diff < 0 ? "text-emerald-600" : ""}>{r.diff > 0 ? "+" : ""}{fmtNum(r.diff)}</span> }, { key: "diffValue", label: "Valeur de l'écart", align: "right", render: (r) => fmtMoney(r.diffValue) }]} /></div></Card>}
        {open && needs.data && <Card title={needs.data.ready ? "Matières disponibles" : `Matières manquantes (environ ${fmtMoney(needs.data.missingValue)} à acheter)`} className="lg:col-span-2" pad={false}><div className="p-3"><DataTable<R> rows={needs.data.lines} columns={[{ key: "name", label: "Matière ou emballage" }, { key: "required", label: "Nécessaire", align: "right", render: (r) => `${fmtNum(r.required)} ${r.unit}` }, { key: "available", label: "Disponible", align: "right", render: (r) => `${fmtNum(r.available)} ${r.unit}` },
          { key: "missing", label: "À acheter", align: "right", render: (r) => (r.missing > 0 ? <b className="text-red-600">{fmtNum(r.missing)} {r.unit}</b> : <span className="text-emerald-600">Suffisant</span>) }]} /></div></Card>}
        <Card title="Composition théorique de la recette"><DataTable<R> rows={data.recipeItems} columns={[{ key: "name", label: "Matière" }, { key: "qty", label: "Qté (base)", align: "right", render: (r) => `${fmtNum(r.qty)} ${r.unit}` }]} /></Card>
        <Card title="Décomposition du coût de revient (USD)">{done ? <><Dl items={costs.map(([k, v]) => [k, fmtMoney(v)])} /><div className="mt-2 flex justify-between border-t border-slate-200 pt-2 text-sm font-bold"><span>Coût total</span><span>{fmtMoney(p.totalCost)}</span></div></> : <p className="text-sm text-slate-500">Disponible après validation de la production.</p>}</Card>
        <Card title="Matières consommées (lots fournisseurs)" className="lg:col-span-2" pad={false}><div className="p-3"><DataTable<R> rows={data.consumptions} empty="Aucune consommation enregistrée avant validation." columns={[
          { key: "product_name", label: "Matière" }, { key: "qty", label: "Qté", align: "right", render: (r) => `${fmtNum(r.qty)} ${r.unit}` }, { key: "lot_number", label: "Lot interne" }, { key: "supplier_name", label: "Fournisseur", render: (r) => r.supplier_name ?? "—" },
          { key: "supplier_lot_ref", label: "Lot fournisseur", render: (r) => r.supplier_lot_ref ?? "—" }, { key: "unit_cost", label: "Coût unit.", align: "right", render: (r) => fmtMoney(r.unit_cost) }]} /></div></Card>
        <Card title="Paramètres de fabrication"><Dl items={Object.entries(p.params ?? {}).map(([k, v]) => [k, String(v)])} />{!Object.keys(p.params ?? {}).length && <p className="text-sm text-slate-500">Aucun paramètre enregistré.</p>}</Card>
        <Card title="Résultats du contrôle qualité"><DataTable<R> rows={data.checks} empty="Aucun contrôle enregistré." columns={[{ key: "parameter", label: "Paramètre" }, { key: "v", label: "Valeur", render: (c) => (c.valueNum != null ? `${fmtNum(c.valueNum)} ${c.unit ?? ""}` : c.valueText ?? "—") }, { key: "l", label: "Limites", render: (c) => `${c.minValue ?? "—"} / ${c.maxValue ?? "—"}` }, { key: "result", label: "Résultat", render: (c) => <Badge tone={c.result === "pass" ? "green" : "red"}>{c.result === "pass" ? "Conforme" : "Non conforme"}</Badge> }]} /></Card>
      </div>
      <FormModal open={modal === "edit"} onClose={() => setModal(null)} title="Modifier la production" initial={{ plannedQty: Number(p.plannedQty), plannedDate: p.plannedDate, notes: p.notes ?? "" }}
        fields={[{ name: "plannedQty", label: "Quantité prévue", type: "number", required: true }, { name: "plannedDate", label: "Date", type: "date", required: true }, { name: "notes", label: "Notes", type: "textarea" }]}
        onSubmit={async (v) => { await api(`/productions/${id}`, { method: "PATCH", body: v }); toast("Production modifiée"); reload(); needs.reload(); }} />
      <FormModal open={modal === "start"} onClose={() => setModal(null)} title="Démarrer la production" submitLabel="Démarrer"
        fields={[{ name: "paramsText", label: "Paramètres de fabrication", type: "textarea", help: "Un par ligne : nom=valeur (ex. température=85, durée pasteurisation=20)" }]}
        onSubmit={async (v) => { await api(`/productions/${id}/start`, { body: { params: parse(v.paramsText) } }); toast("Production démarrée"); reload(); }} />
      <FormModal open={modal === "complete"} onClose={() => setModal(null)} wide title="Terminer la production" submitLabel="Terminer (consommer et créer le lot)"
        initial={{ obtainedQty: Number(p.plannedQty), sellableQty: Number(p.plannedQty) }}
        fields={[{ name: "obtainedQty", label: "Quantité obtenue", type: "number", required: true }, { name: "sellableQty", label: "Quantité commercialisable", type: "number", required: true }, { name: "lossQty", label: "Pertes (laisser vide = calcul auto)", type: "number" },
          { name: "expiryDate", label: "Date de péremption", type: "date", help: data.product.shelfLifeDays ? `Vide = durée validée de ${data.product.shelfLifeDays} j` : "Aucune durée de conservation validée pour ce produit : à renseigner manuellement si connue." },
          { name: "labor", label: "Main-d'œuvre directe (USD)", type: "number" }, { name: "electricity", label: "Électricité (USD)", type: "number" }, { name: "water", label: "Eau (USD)", type: "number" }, { name: "transport", label: "Transport (USD)", type: "number" },
          { name: "maintenance", label: "Maintenance (USD)", type: "number" }, { name: "indirect", label: "Charges indirectes imputées (USD)", type: "number" }, { name: "other", label: "Autres dépenses imputables (USD)", type: "number" },
          { name: "paramsText", label: "Paramètres de fabrication (nom=valeur par ligne)", type: "textarea" }]}
        onSubmit={async (v) => {
          const c = (k: string) => Number(v[k] ?? 0);
          const r = await api<{ lotNumber: string; unitCost: number }>(`/productions/${id}/complete`, { body: { obtainedQty: v.obtainedQty, sellableQty: v.sellableQty, lossQty: v.lossQty, expiryDate: v.expiryDate, params: parse(v.paramsText), idempotencyKey: key,
            costs: { labor: c("labor"), electricity: c("electricity"), water: c("water"), transport: c("transport"), maintenance: c("maintenance"), indirect: c("indirect"), other: c("other") } } });
          toast(`Production validée — lot ${r.lotNumber}, coût unitaire ${fmtMoney(r.unitCost)}`); reload();
        }} />
      <ConfirmDialog open={modal === "cancel"} onClose={() => setModal(null)} danger title={`Annuler la production ${p.number}`} confirmLabel="Annuler la production" reasonLabel="Motif de l'annulation" message="Aucune matière n'est encore sortie du stock : rien n'est à corriger. L'ordre reste visible avec son motif." onConfirm={async (reason) => { await api(`/productions/${id}/cancel`, { body: { reason } }); toast("Production annulée"); reload(); }} />
      <ControlModal d={data} open={modal === "control"} onClose={() => setModal(null)} done={reload} />
    </div>
  );
}
