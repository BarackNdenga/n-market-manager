"use client";
import { useState } from "react";
import { Check, Plus, ShoppingCart, Trash2, X } from "lucide-react";
import { api, useApi, useCan, useToast } from "@/lib/client";
import { Button, ConfirmDialog, DataTable, ErrorBox, Field, Modal, Select, StatusBadge, inputCls } from "@/components/ui";
import { UnitSelect } from "@/components/units";
import { fmtDate, fmtNum } from "@/lib/format";

type R = Record<string, any>;  
const FILTERS = [["pending", "À valider"], ["approved", "Validées"], ["ordered", "Commandées"], ["rejected", "Refusées"], ["cancelled", "Annulées"]].map(([value, label]) => ({ value, label }));

function NewRequest({ onClose, done }: { onClose: () => void; done: () => void }) {
  const toast = useToast(); const products = useApi<R[]>("/products");
  const [reason, setReason] = useState(""); const [needed, setNeeded] = useState(""); const [lines, setLines] = useState([{ productId: "", qty: "", unit: "" }]);
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const set = (i: number, p: Record<string, string>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...p } : l)));
  const submit = async () => {
    setBusy(true); setErr("");
    try {
      await api("/purchase-requests", { body: { reason, neededDate: needed || undefined, items: lines.filter((l) => l.productId).map((l) => ({ productId: l.productId, qty: Number(l.qty), unit: l.unit || undefined })) } });
      toast("Demande d'achat envoyée pour validation"); onClose(); done();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} wide title="Nouvelle demande d'achat" footer={<><Button variant="secondary" onClick={onClose}>Annuler</Button><Button loading={busy} onClick={submit}>Envoyer la demande</Button></>}>
      <div className="grid gap-3 sm:grid-cols-3"><div className="sm:col-span-2"><Field label="Motif *"><input className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} /></Field></div>
        <Field label="Souhaité pour le"><input type="date" className={inputCls} value={needed} onChange={(e) => setNeeded(e.target.value)} /></Field></div>
      <div className="mt-4 space-y-2">{lines.map((l, i) => (
        <div key={i} className="grid grid-cols-12 items-end gap-2">
          <div className="col-span-12 sm:col-span-6"><Field label="Article"><select className={inputCls} value={l.productId} onChange={(e) => set(i, { productId: e.target.value, unit: "" })}><option value="">—</option>{products.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field></div>
          <div className="col-span-4 sm:col-span-2"><Field label="Quantité"><input type="number" min="0" step="any" className={inputCls} value={l.qty} onChange={(e) => set(i, { qty: e.target.value })} /></Field></div>
          <div className="col-span-6 sm:col-span-3"><Field label="Unité"><UnitSelect product={products.data?.find((p) => p.id === l.productId) as never} value={l.unit} onChange={(unit) => set(i, { unit })} /></Field></div>
          <div className="col-span-2 sm:col-span-1"><Button variant="ghost" size="sm" aria-label="Supprimer" onClick={() => setLines(lines.length > 1 ? lines.filter((_, j) => j !== i) : lines)}><Trash2 className="h-4 w-4" /></Button></div>
        </div>))}
        <Button variant="secondary" size="sm" onClick={() => setLines([...lines, { productId: "", qty: "", unit: "" }])}><Plus className="h-4 w-4" />Article</Button></div>
      {err && <div className="mt-3"><ErrorBox message={err} /></div>}
    </Modal>
  );
}

export function RequestsTab({ onOrder, version }: { onOrder: (request: R) => void; version: number }) {
  const can = useCan(); const toast = useToast();
  const [status, setStatus] = useState(""); const { data, loading, reload } = useApi<R[]>(`/purchase-requests?v=${version}${status ? `&status=${status}` : ""}`);
  const [open, setOpen] = useState(false); const [refuse, setRefuse] = useState<{ r: R; decision: "reject" | "cancel" } | null>(null);
  const decide = async (r: R, decision: string, reason?: string) => { await api(`/purchase-requests/${r.id}/${decision === "cancel" ? "cancel" : "decide"}`, { body: decision === "cancel" ? { reason } : { decision, reason } }); toast("Demande mise à jour"); reload(); };
  const approver = can("approvals.manage"), manage = can("purchases.manage");
  return (
    <>
      <DataTable<R> loading={loading} rows={data} searchKeys={["number", "reason"]} toolbar={<><Select value={status} onChange={setStatus} placeholder="Tous les statuts" options={FILTERS} />{(manage || can("production.manage") || can("stock.manage")) && <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />Demande d&apos;achat</Button>}</>} columns={[
        { key: "number", label: "Demande", render: (r) => <div><b className="text-navy-900">{r.number}</b><div className="text-xs text-slate-500">{r.requested_by_name}{r.needed_date ? ` · pour le ${fmtDate(r.needed_date)}` : ""}</div></div> },
        { key: "reason", label: "Motif", render: (r) => <div>{r.reason}{r.decision_reason && <div className="text-xs text-slate-500">{r.decided_by_name} : {r.decision_reason}</div>}</div>, hideOnMobile: true },
        { key: "items", label: "Articles", render: (r) => (r.items as R[]).map((i) => `${i.name} ${fmtNum(i.qty)} ${i.unit}`).join(", ") },
        { key: "status", label: "Statut", render: (r) => <div><StatusBadge status={r.status === "pending" ? "to_approve" : r.status} />{r.order_number && <div className="text-xs text-slate-500">{r.order_number}</div>}</div> },
        { key: "a", label: "", align: "right", render: (r) => <div className="flex flex-wrap justify-end gap-1">
          {r.status === "pending" && approver && <><Button size="sm" variant="success" onClick={() => decide(r, "approve").catch((e) => toast(e.message, "error"))}><Check className="h-4 w-4" />Valider</Button><Button size="sm" variant="secondary" onClick={() => setRefuse({ r, decision: "reject" })}><X className="h-4 w-4" />Refuser</Button></>}
          {r.status === "approved" && manage && <><Button size="sm" onClick={() => onOrder(r)}><ShoppingCart className="h-4 w-4" />Commander</Button><Button size="sm" variant="ghost" onClick={() => setRefuse({ r, decision: "cancel" })}>Annuler</Button></>}</div> }]} />
      {open && <NewRequest onClose={() => setOpen(false)} done={reload} />}
      <ConfirmDialog open={!!refuse} onClose={() => setRefuse(null)} danger title={refuse?.decision === "cancel" ? "Annuler la demande" : "Refuser la demande"} reasonLabel="Motif" onConfirm={async (reason) => { await decide(refuse!.r, refuse!.decision, reason); }} />
    </>
  );
}
