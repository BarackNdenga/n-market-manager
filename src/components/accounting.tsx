"use client";
/** Onglets de Comptabilité : flux de trésorerie, écritures à valider, exercices, exports. */
import { useState } from "react";
import { Download } from "lucide-react";
import { api, qstr, useApi, useCan, useToast, useUser } from "@/lib/client";
import { Badge, Button, Card, DataTable, FormModal, Kpi, Spinner } from "@/components/ui";
import { fmtDate, fmtMoney, todayKinshasa } from "@/lib/format";

type R = Record<string, any>;

export function ExportButtons({ kind, query }: { kind: string; query: Record<string, string> }) {
  const can = useCan(); if (!can("reports.export")) return null;
  return <>{(["pdf", "xlsx"] as const).map((format) => <a key={format} href={`/api/accounting/export/${kind}${qstr({ ...query, format })}`} target="_blank" rel="noreferrer"><Button size="sm" variant="secondary"><Download className="h-4 w-4" />{format === "pdf" ? "PDF" : "Excel"}</Button></a>)}</>;
}

export function CashFlowTab({ from, to }: { from: string; to: string }) {
  const { data } = useApi<R>(`/accounting/cash-flow${qstr({ from, to })}`); if (!data) return <Spinner />;
  return <div className="space-y-4">
    <p className="text-sm text-slate-600">Ce tableau explique pourquoi l&apos;argent disponible a augmenté ou baissé. Il vient des écritures ; un transfert entre deux caisses n&apos;y compte pas.</p>
    <div className="grid gap-3 sm:grid-cols-3"><Kpi label="Trésorerie au départ" value={fmtMoney(data.opening)} /><Kpi label="Variation" value={fmtMoney(data.change)} tone={data.change >= 0 ? "good" : "bad"} /><Kpi label="Trésorerie à la fin" value={fmtMoney(data.closing)} /></div>
    <div className="grid gap-4 lg:grid-cols-2">{(data.sections as R[]).map((s) => <Card key={s.key} title={`${s.label} : ${fmtMoney(s.total)}`}><DataTable<R> rows={s.rows} empty="Aucun mouvement." columns={[{ key: "code", label: "Compte" }, { key: "label", label: "Intitulé" }, { key: "amount", label: "Montant", align: "right", render: (r) => <span className={r.amount < 0 ? "text-red-600" : ""}>{fmtMoney(r.amount)}</span> }]} /></Card>)}</div>
    {!data.balanced && <Badge tone="red">La variation ne correspond pas aux soldes : prévenez votre comptable</Badge>}
  </div>;
}

export function DraftsTab() {
  const can = useCan(); const me = useUser(); const toast = useToast(); const { data, loading, reload } = useApi<R[]>("/accounting/drafts"); const [refuse, setRefuse] = useState<R | null>(null);
  const decide = async (d: R, body: object) => { await api(`/accounting/drafts/${d.id}/decision`, { body }); reload(); };
  const status: Record<string, [string, "amber" | "green" | "red"]> = { pending: ["À valider", "amber"], validated: ["Comptabilisée", "green"], rejected: ["Refusée", "red"] };
  return <><p className="mb-3 text-sm text-slate-600">Une écriture en attente ne compte dans aucun état. Ce contrôle s&apos;active dans Administration, Paramètres guidés, groupe Comptabilité.</p>
    <DataTable<R> loading={loading} rows={data} empty="Aucune écriture à valider." columns={[{ key: "entryDate", label: "Date", render: (r) => fmtDate(r.entryDate) }, { key: "label", label: "Libellé", render: (r) => <div>{r.label}<div className="text-xs text-slate-500">Saisie par {r.createdByName}{r.receiptRef && ` · pièce ${r.receiptRef}`}</div></div> },
      { key: "lines", label: "Débit / crédit", render: (r) => <div className="text-xs">{(r.lines as R[]).map((l, i) => <div key={i} className="flex gap-3"><span className="w-12 font-mono">{l.account}</span><span className="w-20 text-right">{l.debit ? fmtMoney(l.debit) : ""}</span><span className="w-20 text-right text-slate-500">{l.credit ? fmtMoney(l.credit) : ""}</span></div>)}</div> },
      { key: "status", label: "État", render: (r) => <><Badge tone={status[r.status][1]}>{status[r.status][0]}</Badge>{r.decisionReason && <div className="text-xs text-slate-500">{r.decisionReason}</div>}</> },
      { key: "a", label: "", align: "right", render: (r) => r.status === "pending" && can("accounting.validate") && <div className="flex justify-end gap-1">{r.createdBy === me.id ? <span className="text-xs text-slate-500">À valider par une autre personne</span> : <Button size="sm" onClick={async () => { try { await decide(r, { approve: true }); toast("Écriture comptabilisée"); } catch (e) { toast((e as Error).message, "error"); } }}>Valider</Button>}<Button size="sm" variant="ghost" onClick={() => setRefuse(r)}>Refuser</Button></div> }]} />
    <FormModal open={!!refuse} onClose={() => setRefuse(null)} title="Refuser cette écriture" submitLabel="Refuser" fields={[{ name: "reason", label: "Motif", required: true, span: 2 }]} onSubmit={async (v) => { await decide(refuse!, { approve: false, ...v }); toast("Écriture refusée"); }} /></>;
}

export function FiscalYearsCard() {
  const can = useCan(); const toast = useToast(); const { data, reload } = useApi<R[]>("/accounting/fiscal-years"); const [modal, setModal] = useState<{ kind: "close" | "carry" | "reopen"; row?: R } | null>(null);
  const last = Number(todayKinshasa().slice(0, 4)) - 1, row = modal?.row, newest = (data ?? []).filter((f) => !f.reopenedAt)[0];
  const run = async (path: string, body: object, message: string) => { await api(`/accounting/fiscal-years${path}`, { body }); toast(message); reload(); };
  return <Card title="Exercices annuels" actions={can("accounting.validate") && <Button size="sm" onClick={() => setModal({ kind: "close" })}>Clôturer un exercice</Button>}>
    <p className="mb-3 text-sm text-slate-600">Après la clôture de décembre, l&apos;exercice se clôture : les charges et les produits repartent de zéro et le résultat passe au bilan. Quand les associés ont décidé, il est reporté à nouveau. Faites valider ces étapes par votre comptable.</p>
    <DataTable<R> rows={data} empty="Aucun exercice clôturé." columns={[{ key: "year", label: "Exercice" }, { key: "resultUsd", label: "Résultat", align: "right", render: (r) => <span className={Number(r.resultUsd) < 0 ? "text-red-600" : ""}>{fmtMoney(r.resultUsd)}</span> }, { key: "closedByName", label: "Par" },
      { key: "s", label: "État", render: (r) => r.reopenedAt ? <Badge tone="amber">Rouvert</Badge> : r.carriedAt ? <Badge tone="green">Reporté le {fmtDate(r.carriedAt)}</Badge> : <Badge tone="blue">Clôturé, résultat à affecter</Badge> },
      { key: "a", label: "", align: "right", render: (r) => !r.reopenedAt && <div className="flex justify-end gap-1">{!r.carriedAt && can("accounting.validate") && <Button size="sm" variant="secondary" onClick={() => setModal({ kind: "carry", row: r })}>Reporter à nouveau</Button>}{r === newest && can("approvals.manage") && <Button size="sm" variant="ghost" onClick={() => setModal({ kind: "reopen", row: r })}>Rouvrir</Button>}</div> }]} />
    <FormModal open={modal?.kind === "close"} onClose={() => setModal(null)} title="Clôturer un exercice" submitLabel="Clôturer" initial={{ year: last }} fields={[{ name: "year", label: "Année", type: "number", required: true, step: "1", span: 2, help: "Décembre doit déjà être clôturé." }]} onSubmit={(v) => run("", v, "Exercice clôturé")} />
    <FormModal open={modal?.kind === "carry"} onClose={() => setModal(null)} title={`Reporter le résultat ${row?.year ?? ""}`} submitLabel="Reporter" initial={{ date: todayKinshasa() }} fields={[{ name: "date", label: "Date de la décision", type: "date", required: true, span: 2, help: "Pour distribuer une partie du bénéfice, saisissez ensuite une écriture avec votre comptable." }]} onSubmit={(v) => run(`/${row!.id}/carry`, v, "Résultat reporté à nouveau")} />
    <FormModal open={modal?.kind === "reopen"} onClose={() => setModal(null)} title={`Rouvrir l'exercice ${row?.year ?? ""}`} submitLabel="Rouvrir" fields={[{ name: "reason", label: "Motif", required: true, span: 2 }]} onSubmit={(v) => run(`/${row!.id}/reopen`, v, "Exercice rouvert")} />
  </Card>;
}
