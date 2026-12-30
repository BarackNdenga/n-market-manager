"use client";
import { useState } from "react";
import { CalendarPlus, ChevronLeft, ChevronRight, FileText, Plus, UserPlus, Wallet } from "lucide-react";
import { api, useApi, useCan, useToast } from "@/lib/client";
import { Badge, Button, Card, DataTable, Dl, FormModal, Modal, PageHeader, Spinner, StatusBadge, Tabs, Kpi, cx } from "@/components/ui";
import { fmtDate, fmtMoney, PAYMENT_METHODS, todayKinshasa } from "@/lib/format";

type R = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const MONTHS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];

function Calendar({ sessions, onPick }: { sessions: R[]; onPick: (s: R) => void }) {
  const t = todayKinshasa();
  const [ym, setYm] = useState({ y: Number(t.slice(0, 4)), m: Number(t.slice(5, 7)) - 1 });
  const first = new Date(Date.UTC(ym.y, ym.m, 1)); const days = new Date(Date.UTC(ym.y, ym.m + 1, 0)).getUTCDate(); const offset = (first.getUTCDay() + 6) % 7;
  const cells = Array.from({ length: offset + days }, (_, i) => (i < offset ? null : i - offset + 1));
  const iso = (d: number) => `${ym.y}-${String(ym.m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const shift = (n: number) => setYm((s) => { const d = new Date(Date.UTC(s.y, s.m + n, 1)); return { y: d.getUTCFullYear(), m: d.getUTCMonth() }; });
  return (
    <Card title={<span className="capitalize">{MONTHS[ym.m]} {ym.y}</span>} actions={<><Button size="sm" variant="secondary" onClick={() => shift(-1)} aria-label="Mois précédent"><ChevronLeft className="h-4 w-4" /></Button><Button size="sm" variant="secondary" onClick={() => shift(1)} aria-label="Mois suivant"><ChevronRight className="h-4 w-4" /></Button></>}>
      <div className="grid grid-cols-7 gap-1 text-center text-xs font-semibold text-slate-500">{["Lun", "Mar", "Mer", "Jeu", "Ven", "Sam", "Dim"].map((d) => <div key={d}>{d}</div>)}</div>
      <div className="mt-1 grid grid-cols-7 gap-1">{cells.map((d, i) => (
        <div key={i} className={cx("min-h-[72px] rounded-lg border p-1 text-xs", d ? "border-slate-100 bg-white" : "border-transparent", !!d && iso(d) === t && "border-navy-700 bg-navy-50")}>
          {d && <><div className="font-medium text-slate-600">{d}</div>{sessions.filter((s) => String(s.session_date).slice(0, 10) === iso(d)).map((s) => <button key={s.id} onClick={() => onPick(s)} className={cx("mt-0.5 block w-full truncate rounded px-1 py-0.5 text-left", s.status === "done" ? "bg-emerald-100 text-emerald-800" : s.status === "cancelled" ? "bg-slate-100 text-slate-500 line-through" : "bg-navy-900 text-white")}>{s.start_time ?? ""} {s.title}</button>)}</>}
        </div>))}</div>
    </Card>
  );
}

export default function TrainingPage() {
  const can = useCan(); const toast = useToast();
  const [tab, setTab] = useState("beneficiaries");
  const bens = useApi<R[]>("/beneficiaries"); const programs = useApi<R[]>("/programs"); const sessions = useApi<R[]>("/training-sessions"); const accounts = useApi<R[]>("/finance/accounts");
  const [modal, setModal] = useState<"ben" | "program" | "session" | "pay" | "note" | null>(null); const [sel, setSel] = useState<R | null>(null); const [detail, setDetail] = useState<string | null>(null); const [sess, setSess] = useState<R | null>(null);
  const det = useApi<R>(detail ? `/beneficiaries/${detail}` : null);
  const [att, setAtt] = useState<Record<string, { present: boolean; score: string }>>({});
  const manage = can("training.manage");
  const active = (bens.data ?? []).filter((b) => b.status === "active").length;
  return (
    <div>
      <PageHeader title="Formations et accompagnements" subtitle="Dossiers bénéficiaires, programmes, calendrier, présences, paiements et recommandations" actions={manage && <>
        <Button onClick={() => setModal("ben")}><UserPlus className="h-4 w-4" />Nouveau bénéficiaire</Button><Button variant="secondary" onClick={() => setModal("session")}><CalendarPlus className="h-4 w-4" />Planifier une séance</Button><Button variant="secondary" onClick={() => setModal("program")}><Plus className="h-4 w-4" />Programme</Button></>} />
      <div className="mb-4 grid grid-cols-3 gap-3"><Kpi label="Accompagnements actifs" value={String(active)} /><Kpi label="Bénéficiaires" value={String(bens.data?.length ?? 0)} /><Kpi label="Séances à venir" value={String((sessions.data ?? []).filter((s) => s.status === "planned" && String(s.session_date).slice(0, 10) >= todayKinshasa()).length)} /></div>
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "beneficiaries", label: "Bénéficiaires" }, { id: "calendar", label: "Calendrier des séances" }, { id: "programs", label: "Programmes" }]} />
      {tab === "beneficiaries" && <DataTable<R> loading={bens.loading} rows={bens.data} searchKeys={["fullName", "code", "companyName"]} onRowClick={(b) => setDetail(b.id)} columns={[
        { key: "fullName", label: "Bénéficiaire", render: (b) => <div><div className="font-medium text-navy-900">{b.fullName}</div><div className="text-xs text-slate-500">{b.code} · {b.companyName ?? "—"}</div></div> }, { key: "projectName", label: "Projet", hideOnMobile: true }, { key: "programName", label: "Programme", render: (b) => b.programName ?? "—", hideOnMobile: true },
        { key: "attended", label: "Séances suivies", align: "right", hideOnMobile: true }, { key: "paid", label: "Payé / convenu", align: "right", render: (b) => `${fmtMoney(b.paid, b.currency)} / ${fmtMoney(b.agreedFee, b.currency)}` }, { key: "status", label: "Statut", render: (b) => <StatusBadge status={b.status} /> }]} />}
      {tab === "calendar" && <Calendar sessions={sessions.data ?? []} onPick={(s) => { setSess(s); setAtt(Object.fromEntries((s.attendees as R[]).map((a) => [a.beneficiaryId, { present: a.present, score: a.score ?? "" }]))); }} />}
      {tab === "programs" && <DataTable<R> loading={programs.loading} rows={programs.data} columns={[{ key: "name", label: "Programme" }, { key: "domain", label: "Domaine" }, { key: "durationHours", label: "Durée (h)", align: "right" }, { key: "price", label: "Tarif (USD)", align: "right", render: (p) => fmtMoney(p.price) }, { key: "active", label: "", render: (p) => <Badge tone={p.active ? "green" : "gray"}>{p.active ? "Actif" : "Inactif"}</Badge> }]} />}

      <FormModal open={modal === "ben"} onClose={() => setModal(null)} wide title="Nouveau dossier d'accompagnement" initial={{ currency: "USD", agreedFee: 0 }} fields={[{ name: "fullName", label: "Nom complet", required: true }, { name: "phone", label: "Téléphone", type: "tel" }, { name: "email", label: "E-mail", type: "email" }, { name: "address", label: "Adresse" }, { name: "companyName", label: "Entreprise" }, { name: "projectName", label: "Projet" }, { name: "domain", label: "Domaine" },
        { name: "programId", label: "Programme", type: "select", options: (programs.data ?? []).map((p) => ({ value: p.id, label: p.name })) }, { name: "startDate", label: "Date de début", type: "date" }, { name: "agreedFee", label: "Frais convenus", type: "number" }, { name: "currency", label: "Devise", type: "select", options: [{ value: "USD", label: "USD" }, { value: "CDF", label: "CDF" }] }, { name: "objectives", label: "Objectifs", type: "textarea" }]}
        onSubmit={async (v) => { await api("/beneficiaries", { body: v }); toast("Dossier créé"); bens.reload(); }} />
      <FormModal open={modal === "program"} onClose={() => setModal(null)} title="Nouveau programme" fields={[{ name: "name", label: "Nom", required: true }, { name: "domain", label: "Domaine" }, { name: "durationHours", label: "Durée (heures)", type: "number" }, { name: "price", label: "Tarif (USD)", type: "number" }, { name: "description", label: "Description", type: "textarea" }]} onSubmit={async (v) => { await api("/programs", { body: v }); toast("Programme créé"); programs.reload(); }} />
      <FormModal open={modal === "session"} onClose={() => setModal(null)} wide title="Planifier une séance" fields={[{ name: "title", label: "Intitulé", required: true }, { name: "sessionDate", label: "Date", type: "date", required: true }, { name: "startTime", label: "Début (HH:MM)" }, { name: "endTime", label: "Fin (HH:MM)" }, { name: "location", label: "Lieu" }, { name: "programId", label: "Programme", type: "select", options: (programs.data ?? []).map((p) => ({ value: p.id, label: p.name })) }, { name: "notes", label: "Notes", type: "textarea" }]}
        onSubmit={async (v) => { await api("/training-sessions", { body: { ...v, beneficiaryIds: (bens.data ?? []).filter((b) => b.status === "active" && (!v.programId || b.programId === v.programId)).map((b) => b.id) } }); toast("Séance planifiée : les bénéficiaires actifs du programme sont inscrits et un rappel sera notifié"); sessions.reload(); }} />
      <Modal open={!!sess} onClose={() => setSess(null)} wide title={sess ? `${sess.title} — ${fmtDate(String(sess.session_date).slice(0, 10))}` : ""} footer={manage && sess && <>
        <Button variant="secondary" onClick={async () => { await api(`/training-sessions/${sess.id}`, { method: "PATCH", body: { status: "cancelled" } }); toast("Séance annulée"); setSess(null); sessions.reload(); }}>Annuler la séance</Button>
        <Button onClick={async () => { await api(`/training-sessions/${sess.id}/attendance`, { method: "PUT", body: { rows: Object.entries(att).map(([beneficiaryId, a]) => ({ beneficiaryId, present: a.present, score: a.score !== "" ? Number(a.score) : undefined })) } }); await api(`/training-sessions/${sess.id}`, { method: "PATCH", body: { status: "done" } }); toast("Présences enregistrées"); setSess(null); sessions.reload(); }}>Enregistrer les présences (séance réalisée)</Button></>}>
        {sess && <div className="space-y-2"><p className="text-sm text-slate-500">{sess.start_time ?? ""} {sess.end_time ? `– ${sess.end_time}` : ""} · {sess.location ?? "lieu non précisé"} · {sess.trainer_name}</p>
          {(sess.attendees as R[]).length === 0 ? <p className="text-sm text-slate-500">Aucun bénéficiaire inscrit.</p> : (sess.attendees as R[]).map((a) => (
            <div key={a.beneficiaryId} className="flex items-center justify-between gap-2 rounded-lg border border-slate-100 p-2 text-sm"><span>{a.name}</span>
              <span className="flex items-center gap-3"><label className="flex items-center gap-1"><input type="checkbox" disabled={!manage} checked={att[a.beneficiaryId]?.present ?? false} onChange={(e) => setAtt({ ...att, [a.beneficiaryId]: { present: e.target.checked, score: att[a.beneficiaryId]?.score ?? "" } })} />Présent</label>
                <input type="number" min="0" max="100" placeholder="Note /100" disabled={!manage} className="w-24 rounded border border-slate-300 px-2 py-1" value={att[a.beneficiaryId]?.score ?? ""} onChange={(e) => setAtt({ ...att, [a.beneficiaryId]: { present: att[a.beneficiaryId]?.present ?? false, score: e.target.value } })} /></span></div>))}</div>}
      </Modal>
      <Modal open={!!detail} onClose={() => setDetail(null)} wide title={det.data ? `${det.data.beneficiary.fullName} (${det.data.beneficiary.code})` : "Dossier"}>
        {!det.data ? <Spinner /> : <div className="space-y-4">
          <div className="flex flex-wrap gap-2"><a href={`/api/beneficiaries/${detail}/report.pdf`} target="_blank" rel="noreferrer"><Button variant="secondary" size="sm"><FileText className="h-4 w-4" />Rapport PDF</Button></a>
            {manage && <Button size="sm" onClick={() => { setSel(det.data!.beneficiary); setModal("pay"); }}><Wallet className="h-4 w-4" />Enregistrer un paiement</Button>}{manage && <Button size="sm" variant="secondary" onClick={() => setModal("note")}>Ajouter résultat / recommandation</Button>}</div>
          <Dl items={[["Entreprise", det.data.beneficiary.companyName], ["Projet", det.data.beneficiary.projectName], ["Domaine", det.data.beneficiary.domain], ["Programme", det.data.program?.name], ["Objectifs", det.data.beneficiary.objectives], ["Frais convenus", fmtMoney(det.data.beneficiary.agreedFee, det.data.beneficiary.currency)], ["Payé", fmtMoney(det.data.paid, det.data.beneficiary.currency)], ["Solde", fmtMoney(det.data.balance, det.data.beneficiary.currency)]]} />
          <Card title="Séances et présences"><DataTable<R> rows={det.data.sessions} columns={[{ key: "session_date", label: "Date", render: (s) => fmtDate(String(s.session_date).slice(0, 10)) }, { key: "title", label: "Séance" }, { key: "present", label: "Présent", render: (s) => (s.present ? "Oui" : "Non") }, { key: "score", label: "Note" }]} /></Card>
          <Card title="Paiements"><DataTable<R> rows={det.data.payments} columns={[{ key: "payment_date", label: "Date", render: (p) => fmtDate(String(p.payment_date).slice(0, 10)) }, { key: "reference", label: "Reçu" }, { key: "amount", label: "Montant", align: "right", render: (p) => fmtMoney(p.amount, p.currency) }, { key: "method", label: "Mode", render: (p) => PAYMENT_METHODS[p.method] ?? p.method }]} /></Card>
          <Card title="Résultats et recommandations">{(det.data.notes as R[]).length === 0 ? <p className="text-sm text-slate-500">Aucune note.</p> : <ul className="space-y-2 text-sm">{(det.data.notes as R[]).map((n) => <li key={n.id}><Badge tone={n.type === "recommendation" ? "blue" : n.type === "result" ? "green" : "gray"}>{n.type === "result" ? "Résultat" : n.type === "recommendation" ? "Recommandation" : "Note"}</Badge> {n.content} <span className="text-xs text-slate-400">— {n.authorName}, {fmtDate(n.createdAt)}</span></li>)}</ul>}</Card>
        </div>}
      </Modal>
      <FormModal open={modal === "pay"} onClose={() => setModal(null)} title="Paiement d'accompagnement" submitLabel="Encaisser" fields={[{ name: "accountId", label: "Compte encaissé", type: "select", required: true, options: (accounts.data ?? []).filter((a) => a.currency === sel?.currency).map((a) => ({ value: a.id, label: a.name })) }, { name: "amount", label: `Montant (${sel?.currency ?? ""})`, type: "number", required: true }, { name: "method", label: "Mode", type: "select", options: Object.entries(PAYMENT_METHODS).filter(([k]) => k !== "credit").map(([value, label]) => ({ value, label })) }]}
        onSubmit={async (v, idempotencyKey) => { await api(`/beneficiaries/${sel!.id}/payments`, { body: { ...v, idempotencyKey } }); toast("Paiement enregistré"); det.reload(); bens.reload(); }} />
      <FormModal open={modal === "note"} onClose={() => setModal(null)} title="Résultat / recommandation" fields={[{ name: "type", label: "Type", type: "select", required: true, options: [{ value: "result", label: "Résultat" }, { value: "recommendation", label: "Recommandation" }, { value: "note", label: "Note" }] }, { name: "content", label: "Contenu", type: "textarea", required: true }]}
        onSubmit={async (v) => { await api(`/beneficiaries/${detail}/notes`, { body: v }); toast("Note ajoutée"); det.reload(); }} />
    </div>
  );
}
