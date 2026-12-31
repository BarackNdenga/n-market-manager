"use client";
import { useState } from "react";
import { AlertTriangle, History, Pencil, Plus, Sparkles, Wrench } from "lucide-react";
import { api, useApi, useCan, useToast } from "@/lib/client";
import { Badge, Button, DataTable, FormModal, Modal, type FieldDef } from "@/components/ui";
import { fmtDate } from "@/lib/format";

type R = Record<string, any>;  
const TYPES: Record<string, string> = { maintenance: "Entretien ou réparation", cleaning: "Nettoyage", breakdown: "Panne" };
const FIELDS: FieldDef[] = [
  { name: "name", label: "Nom de l'équipement", required: true }, { name: "code", label: "Code ou numéro de série" },
  { name: "maintenanceEveryDays", label: "Entretien tous les (jours)", type: "number", min: 1, help: "Laissez vide s'il n'y a pas de rythme fixé." },
  { name: "cleaningRequired", label: "Nettoyage obligatoire entre deux productions", type: "checkbox", span: 2 }, { name: "notes", label: "Notes", type: "textarea" }];

export function EquipmentTab() {
  const can = useCan(); const toast = useToast(); const manage = can("production.manage");
  const { data, loading, reload } = useApi<R[]>("/equipment");
  const [edit, setEdit] = useState<R | "new" | null>(null); const [log, setLog] = useState<{ e: R; type: string } | null>(null); const [history, setHistory] = useState<R | null>(null);
  const logs = useApi<R[]>(history ? `/equipment/${history.id}/logs` : null);
  const initial = edit && edit !== "new" ? { name: edit.name, code: edit.code, notes: edit.notes, cleaningRequired: edit.cleaning_required, maintenanceEveryDays: edit.maintenance_every_days } : {};
  return (
    <>
      <p className="mb-3 text-sm text-slate-500">Une production ne démarre pas si l&apos;une de ses machines est en panne ou n&apos;a pas été nettoyée quand le nettoyage est obligatoire.</p>
      <DataTable<R> loading={loading} rows={data} searchKeys={["name", "code"]} empty="Aucun équipement enregistré." toolbar={manage && <Button onClick={() => setEdit("new")}><Plus className="h-4 w-4" />Équipement</Button>} columns={[
        { key: "name", label: "Équipement", render: (e) => <div><b className="text-navy-900">{e.name}</b>{e.code && <div className="text-xs text-slate-500">{e.code}</div>}</div> },
        { key: "status", label: "État", render: (e) => !e.active ? <Badge>Retiré</Badge> : e.status !== "available" ? <Badge tone="red">En panne</Badge> : e.needs_cleaning ? <Badge tone="amber">À nettoyer</Badge> : <Badge tone="green">Prêt</Badge> },
        { key: "next_maintenance", label: "Prochain entretien", render: (e) => e.next_maintenance ? <span className={e.maintenance_due ? "font-semibold text-red-600" : ""}>{fmtDate(e.next_maintenance)}</span> : "—", hideOnMobile: true },
        { key: "a", label: "", align: "right", render: (e) => <div className="flex flex-wrap justify-end gap-1">{manage && e.active && <>
          <Button size="sm" variant="secondary" onClick={() => setLog({ e, type: "cleaning" })}><Sparkles className="h-4 w-4" />Nettoyage</Button><Button size="sm" variant="secondary" onClick={() => setLog({ e, type: "maintenance" })}><Wrench className="h-4 w-4" />Entretien</Button>
          <Button size="sm" variant="secondary" onClick={() => setLog({ e, type: "breakdown" })}><AlertTriangle className="h-4 w-4" />Panne</Button></>}
          <Button size="sm" variant="ghost" aria-label="Historique" onClick={() => setHistory(e)}><History className="h-4 w-4" /></Button>{manage && <Button size="sm" variant="ghost" aria-label="Modifier" onClick={() => setEdit(e)}><Pencil className="h-4 w-4" /></Button>}
          {manage && <Button size="sm" variant="ghost" onClick={async () => { await api(`/equipment/${e.id}`, { method: "PATCH", body: { active: !e.active } }); toast("Équipement mis à jour"); reload(); }}>{e.active ? "Retirer" : "Remettre"}</Button>}</div> }]} />
      <FormModal open={!!edit} onClose={() => setEdit(null)} title={edit === "new" ? "Nouvel équipement" : "Modifier l'équipement"} fields={FIELDS} initial={initial}
        onSubmit={async (v) => { const body = { ...v, maintenanceEveryDays: v.maintenanceEveryDays ?? null }; if (edit === "new") await api("/equipment", { body }); else await api(`/equipment/${(edit as R).id}`, { method: "PATCH", body }); toast("Équipement enregistré"); reload(); }} />
      <FormModal open={!!log} onClose={() => setLog(null)} title={`${TYPES[log?.type ?? "cleaning"]} — ${log?.e.name ?? ""}`} fields={[{ name: "date", label: "Date (vide = aujourd'hui)", type: "date" }, { name: "performedBy", label: "Réalisé par" },
        { name: "description", label: log?.type === "breakdown" ? "Description de la panne" : "Travaux réalisés", type: "textarea", required: log?.type !== "cleaning", help: log?.type === "maintenance" ? "La dépense éventuelle s'enregistre dans Finances." : undefined }]}
        onSubmit={async (v) => { await api(`/equipment/${log!.e.id}/logs`, { body: { ...v, type: log!.type } }); toast("Intervention enregistrée"); reload(); }} />
      <Modal open={!!history} onClose={() => setHistory(null)} wide title={`Historique de ${history?.name ?? ""}`}><DataTable<R> loading={logs.loading} rows={logs.data} empty="Aucune intervention." columns={[
        { key: "logDate", label: "Date", render: (l) => fmtDate(l.logDate) }, { key: "type", label: "Intervention", render: (l) => TYPES[l.type] }, { key: "description", label: "Description", render: (l) => l.description ?? "—" }, { key: "performedBy", label: "Par" }]} /></Modal>
    </>
  );
}
