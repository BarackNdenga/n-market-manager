"use client";
import { useState } from "react";
import { AlertTriangle, ChevronLeft, ChevronRight, Pencil, SlidersHorizontal } from "lucide-react";
import { api, useApi, useCan, useToast } from "@/lib/client";
import { Badge, Button, Card, cx, ErrorBox, FormModal, inputCls, Kpi, Modal, Select, Spinner, type FieldDef } from "@/components/ui";
import { addMonths, BUDGET_LINES, HORIZONS, LINE_KEYS, type BudgetLine, type CashRow } from "@/lib/forecast";
import { fmtMoney, fmtNum } from "@/lib/format";

type R = Record<string, any>;  
const thisMonth = () => new Date().toISOString().slice(0, 7);
export const monthLabel = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString("fr-FR", { month: "long", year: "numeric", timeZone: "UTC" });

/** Budget d'un mois comparé au réalisé. */
export function BudgetTab() {
  const can = useCan(); const toast = useToast(); const manage = can("finance.manage");
  const [month, setMonth] = useState(thisMonth()); const { data, loading, error, reload } = useApi<{ rows: R[]; totals: { planned: number; actual: number } }>(`/budget?from=${month}&to=${month}`);
  const [edit, setEdit] = useState(false); const [draft, setDraft] = useState<Record<string, { amount: string; note: string }>>({}); const [repeat, setRepeat] = useState("1"); const [saving, setSaving] = useState(false); const [failure, setFailure] = useState("");
  const open = () => { setDraft(Object.fromEntries((data?.rows ?? []).map((r) => [r.line, { amount: r.planned === null ? "" : String(r.planned), note: r.note ?? "" }]))); setRepeat("1"); setFailure(""); setEdit(true); };
  const save = async () => {
    setSaving(true); setFailure("");
    const months = Array.from({ length: Number(repeat) }, (_, i) => addMonths(month, i));
    try { await api("/budget", { method: "PUT", body: { lines: months.flatMap((m) => LINE_KEYS.map((line) => ({ month: m, line, amount: draft[line]?.amount ? Number(draft[line].amount) : null, note: draft[line]?.note || null }))) } }); toast("Budget enregistré"); setEdit(false); reload(); }
    catch (e) { setFailure((e as Error).message); } finally { setSaving(false); }
  };
  return (
    <>
      <p className="mb-3 text-sm text-slate-500">Le budget est un objectif : il ne crée aucune opération. Le réalisé vient des ventes, factures, dépenses et paiements déjà enregistrés.</p>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Button variant="secondary" aria-label="Mois précédent" onClick={() => setMonth(addMonths(month, -1))}><ChevronLeft className="h-4 w-4" /></Button>
        <b className="min-w-36 text-center capitalize text-navy-900">{monthLabel(month)}</b>
        <Button variant="secondary" aria-label="Mois suivant" onClick={() => setMonth(addMonths(month, 1))}><ChevronRight className="h-4 w-4" /></Button>
        {manage && <Button onClick={open} disabled={!data}><Pencil className="h-4 w-4" />Saisir le budget</Button>}
      </div>
      {error && <ErrorBox message={error} />}{loading && !data && <Spinner />}
      {data && <><div className="mb-3 grid grid-cols-2 gap-3"><Kpi label="Résultat prévu (recettes − charges)" value={fmtMoney(data.totals.planned)} /><Kpi label="Résultat constaté" value={fmtMoney(data.totals.actual)} tone={data.totals.actual < 0 ? "bad" : "good"} /></div>
        <div className="grid gap-2">{data.rows.map((r) => <div key={r.line} className="rounded-xl border border-slate-200 bg-white p-3">
          <div className="flex flex-wrap items-center justify-between gap-2"><b className="text-sm text-navy-900">{r.label}</b>{r.planned === null ? <Badge>Sans budget</Badge> : r.favorable === null ? <Badge tone="green">Conforme</Badge> : <Badge tone={r.favorable ? "green" : "red"}>{r.favorable ? "Favorable" : "Défavorable"}</Badge>}</div>
          <div className="mt-2 grid grid-cols-3 gap-2 text-sm"><div><div className="text-xs text-slate-500">Budget</div>{r.planned === null ? "—" : fmtMoney(r.planned)}</div><div><div className="text-xs text-slate-500">Réalisé</div>{fmtMoney(r.actual)}{r.pct !== null && <span className="text-xs text-slate-500"> ({fmtNum(r.pct, 0)} %)</span>}</div><div><div className="text-xs text-slate-500">Écart</div>{r.diff === null ? "—" : <span className={r.favorable === false ? "font-semibold text-red-600" : ""}>{r.diff > 0 ? "+" : ""}{fmtMoney(r.diff)}</span>}</div></div>
          {(r.causes.length > 0 || r.note) && <p className="mt-2 text-xs text-slate-500">{r.causes.length > 0 && <>Montants principaux : {r.causes.map((c: R) => `${c.label} ${fmtMoney(c.amount)}`).join(" · ")}. </>}{r.note && <span className="text-slate-700">Note : {r.note}</span>}</p>}
        </div>)}</div></>}
      <Modal open={edit} onClose={() => setEdit(false)} wide title={`Budget de ${monthLabel(month)} (USD)`} footer={<><Button variant="secondary" onClick={() => setEdit(false)}>Fermer</Button><Button loading={saving} onClick={save}>Enregistrer</Button></>}>
        {failure && <ErrorBox message={failure} />}
        <div className="grid gap-3">{LINE_KEYS.map((line: BudgetLine) => <div key={line} className="grid gap-2 sm:grid-cols-[12rem_9rem_1fr] sm:items-center"><label htmlFor={`b-${line}`} className="text-sm font-medium text-navy-900">{BUDGET_LINES[line].label}</label>
          <input id={`b-${line}`} type="number" min={0} step="0.01" inputMode="decimal" placeholder="Sans budget" className={inputCls} value={draft[line]?.amount ?? ""} onChange={(e) => setDraft((d) => ({ ...d, [line]: { ...d[line], amount: e.target.value } }))} />
          <input aria-label={`Explication pour ${BUDGET_LINES[line].label}`} placeholder="Explication ou cause d'écart (facultatif)" className={inputCls} value={draft[line]?.note ?? ""} onChange={(e) => setDraft((d) => ({ ...d, [line]: { ...d[line], note: e.target.value } }))} /></div>)}</div>
        <label className="mt-4 block text-sm text-slate-600">Appliquer à<Select className="mt-1" value={repeat} onChange={setRepeat} options={[{ value: "1", label: "ce mois seulement" }, { value: "3", label: "3 mois à partir de celui-ci" }, { value: "6", label: "6 mois à partir de celui-ci" }, { value: "12", label: "12 mois à partir de celui-ci" }]} /></label>
        {repeat !== "1" && <p className="mt-2 text-xs text-amber-700">Le budget déjà saisi pour ces mois sera remplacé.</p>}
      </Modal>
    </>
  );
}

const LABELS: Record<string, string> = { ...Object.fromEntries(LINE_KEYS.map((k) => [k, BUDGET_LINES[k].label])), receivables: "Créances déjà facturées", payables: "Dettes fournisseurs déjà dues" };
const SCENARIOS = [["prudent", "Prudent"], ["normal", "Normal"], ["ambitious", "Ambitieux"]] as const;
const ASSUMPTION_FIELDS: FieldDef[] = [
  { name: "minCash", label: "Seuil d'alerte de trésorerie (USD)", type: "number", min: 0, required: true }, { name: "delayMonths", label: "Délai de paiement des ventes à crédit (mois)", type: "number", min: 0, required: true },
  { name: "cashSharePct", label: "Part des ventes payée tout de suite (%)", type: "number", min: 0, span: 2, help: "Vide : part constatée sur les ventes en USD des 90 derniers jours." },
  { name: "p_salesPct", label: "Prudent : variation des ventes (%)", type: "number", required: true, help: "Négatif pour une baisse." }, { name: "p_costsPct", label: "Prudent : variation des charges (%)", type: "number", required: true }, { name: "p_collectionPct", label: "Prudent : créances encaissées (%)", type: "number", min: 0, required: true, span: 2 },
  { name: "a_salesPct", label: "Ambitieux : variation des ventes (%)", type: "number", required: true }, { name: "a_costsPct", label: "Ambitieux : variation des charges (%)", type: "number", required: true }, { name: "a_collectionPct", label: "Ambitieux : créances encaissées (%)", type: "number", min: 0, required: true, span: 2 }];

export function ForecastTab() {
  const can = useCan(); const toast = useToast(); const [horizon, setHorizon] = useState("3"); const [pick, setPick] = useState<(typeof SCENARIOS)[number][0]>("normal"); const [settings, setSettings] = useState(false);
  const { data, loading, error, reload } = useApi<R>(`/forecast?months=${horizon}`);
  const s = data?.scenarios[pick] as { rows: CashRow[]; tension: string[]; lowest: number } | undefined; const a = data?.assumptions; const rule = pick === "normal" ? null : a?.[pick];
  return (
    <>
      <div className="mb-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">Ces montants sont des <b>prévisions</b>, pas des opérations réelles. Elles viennent du budget saisi, sinon de la moyenne des derniers mois. Les pourcentages des scénarios sont des hypothèses à ajuster par vous.</div>
      <div className="mb-3 flex flex-wrap items-center gap-2"><Select value={horizon} onChange={setHorizon} options={HORIZONS.map((h) => ({ value: String(h), label: `${h} mois` }))} />
        <div role="group" aria-label="Scénario" className="inline-flex overflow-hidden rounded-lg border border-slate-300">{SCENARIOS.map(([id, label]) => <button key={id} aria-pressed={pick === id} onClick={() => setPick(id)} className={cx("px-3 py-2 text-sm", pick === id ? "bg-navy-900 text-white" : "bg-white text-slate-700")}>{label}</button>)}</div>
        {can("finance.manage") && <Button variant="secondary" disabled={!a} onClick={() => setSettings(true)}><SlidersHorizontal className="h-4 w-4" />Hypothèses</Button>}</div>
      {error && <ErrorBox message={error} />}{loading && !data && <Spinner />}
      {data && s && <>
        <div className="mb-3 grid grid-cols-1 gap-3 sm:grid-cols-3"><Kpi label="Trésorerie réelle aujourd'hui" value={fmtMoney(data.opening)} /><Kpi label={`Solde prévu fin ${monthLabel(s.rows[s.rows.length - 1].month)}`} value={fmtMoney(s.rows[s.rows.length - 1].closing)} tone={s.tension.length ? "bad" : "good"} /><Kpi label="Solde le plus bas prévu" value={fmtMoney(s.lowest)} tone={s.lowest < a.minCash ? "bad" : "default"} /></div>
        {s.tension.length > 0 && <p className="mb-3 flex items-start gap-2 rounded-lg bg-red-50 p-3 text-sm text-red-800"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />Trésorerie sous {fmtMoney(a.minCash)} en {s.tension.map(monthLabel).join(", ")}.</p>}
        <p className="mb-3 text-xs text-slate-500">{rule ? `Hypothèses : ventes ${rule.salesPct > 0 ? "+" : ""}${rule.salesPct} %, charges ${rule.costsPct > 0 ? "+" : ""}${rule.costsPct} %, ${rule.collectionPct} % des créances encaissées. ` : "Budget repris tel quel, toutes les créances encaissées. "}{fmtNum(data.cashShare.value, 0)} % des ventes payées tout de suite {data.cashShare.source === "observed" ? "(constaté sur 90 jours)" : data.cashShare.source === "setting" ? "(réglage)" : "(aucune vente récente : 100 % par défaut)"}, le reste après {a.delayMonths} mois.</p>
        <div className="grid gap-3 lg:grid-cols-2 xl:grid-cols-3">{s.rows.map((r, i) => { const missing = LINE_KEYS.filter((k) => data.sources[r.month][k] === "none"); const trend = LINE_KEYS.filter((k) => data.sources[r.month][k] === "trend" && r.lines[k]); return (
          <Card key={r.month} title={monthLabel(r.month) + (i === 0 ? " (reste du mois)" : "")}>
            <dl className="grid gap-1 text-sm"><div className="flex justify-between"><dt>Solde de départ</dt><dd>{fmtMoney(r.opening)}</dd></div>
              {Object.entries(r.lines).map(([k, v]) => { const minus = k === "payables" || (k in BUDGET_LINES && BUDGET_LINES[k as BudgetLine].sign < 0); return <div key={k} className="flex justify-between text-slate-600"><dt>{LABELS[k]}{trend.includes(k as BudgetLine) && <span className="text-xs text-slate-400"> (tendance)</span>}</dt><dd className={minus ? "text-red-600" : "text-emerald-700"}>{minus ? "−" : "+"}{fmtMoney(v)}</dd></div>; })}
              <div className="mt-1 flex justify-between border-t border-slate-200 pt-1 font-semibold"><dt>Solde prévu</dt><dd className={r.closing < a.minCash ? "text-red-600" : "text-navy-900"}>{fmtMoney(r.closing)}</dd></div></dl>
            {missing.length > 0 && <p className="mt-2 text-xs text-slate-400">Aucune donnée pour : {missing.map((k) => BUDGET_LINES[k].label.toLowerCase()).join(", ")}.</p>}
          </Card>); })}</div></>}
      <FormModal open={settings} onClose={() => setSettings(false)} title="Hypothèses de prévision" fields={ASSUMPTION_FIELDS} initial={a ? { minCash: a.minCash, delayMonths: a.delayMonths, cashSharePct: a.cashSharePct ?? undefined, ...Object.fromEntries((["prudent", "ambitious"] as const).flatMap((k) => ["salesPct", "costsPct", "collectionPct"].map((f) => [`${k[0]}_${f}`, a[k][f]]))) } : {}}
        onSubmit={async (v: R) => { const part = (p: string) => ({ salesPct: Number(v[`${p}_salesPct`]), costsPct: Number(v[`${p}_costsPct`]), collectionPct: Number(v[`${p}_collectionPct`]) }); await api("/forecast/assumptions", { method: "PUT", body: { minCash: Number(v.minCash), delayMonths: Number(v.delayMonths), cashSharePct: v.cashSharePct ?? null, prudent: part("p"), ambitious: part("a") } }); toast("Hypothèses enregistrées"); reload(); }} />
    </>
  );
}
