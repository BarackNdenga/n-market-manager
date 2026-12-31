"use client";
import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { Download, FileSpreadsheet, FileText } from "lucide-react";
import { qstr, useApi, useCan, useUser } from "@/lib/client";
import { Button, Card, DataTable, DateRange, Empty, ErrorBox, PageHeader, Spinner, inputCls } from "@/components/ui";
import { ReportFilters, NO_FILTER, activeFilters } from "@/components/report-filters";
import { allowedReports } from "@/lib/reports";
import { fmtDate, fmtMoney, fmtNum, KIND_LABELS, MOVEMENT_LABELS, STATUS_LABELS, todayKinshasa } from "@/lib/format";

type R = Record<string, any>;  
const addDays = (d: string, n: number) => { const x = new Date(d + "T00:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

export default function ReportsPage() { return <Suspense fallback={<Spinner />}><Reports /></Suspense>; }

function Reports() {
  const params = useSearchParams();
  const can = useCan(); const defs = allowedReports(useUser().permissions); const groups = [...new Set(defs.map((d) => d.group))];
  const today = todayKinshasa();
  const [type, setType] = useState(() => { const asked = params.get("type"); return defs.find((d) => d.key === asked)?.key ?? defs[0]?.key ?? ""; }); const [filters, setFilters] = useState(NO_FILTER); const def = defs.find((d) => d.key === type); const [range, setRange] = useState({ from: addDays(today, -29), to: today });
  const query = { ...range, ...activeFilters(def?.filters ?? [], filters) };
  const { data, error, loading } = useApi<R>(def ? `/reports/${type}${qstr(query)}` : null);
  const preset = (p: string) => {
    const d = new Date(today + "T00:00:00Z");
    if (p === "day") setRange({ from: today, to: today });
    if (p === "week") setRange({ from: addDays(today, -((d.getUTCDay() + 6) % 7)), to: today });
    if (p === "month") setRange({ from: `${today.slice(0, 8)}01`, to: today });
    if (p === "year") setRange({ from: `${today.slice(0, 4)}-01-01`, to: today });
  };
  const fmt = (t: string, v: unknown) => {
    if (v == null || v === "") return "—";
    if (t === "money") return fmtMoney(v as number, data?.currency ?? "USD");
    if (t === "num") return typeof v === "number" || /^-?\d+(\.\d+)?$/.test(String(v)) ? fmtNum(v as number, 2) : String(v);
    if (t === "date") return fmtDate(String(v).slice(0, 10));
    const s = String(v); return STATUS_LABELS[s] ?? MOVEMENT_LABELS[s] ?? KIND_LABELS[s] ?? s;
  };
  const exportUrl = (f: string) => `/api/reports/${type}/export${qstr({ ...query, format: f })}`;
  return (
    <div>
      <PageHeader title="Rapports" subtitle="Rapports journaliers, hebdomadaires, mensuels et annuels — export PDF et Excel" actions={can("reports.export") && <>
        <a href={exportUrl("pdf")} target="_blank" rel="noreferrer"><Button variant="secondary"><FileText className="h-4 w-4" />PDF</Button></a><a href={exportUrl("xlsx")}><Button><FileSpreadsheet className="h-4 w-4" />Excel</Button></a></>} />
      <Card className="mb-4"><div className="flex flex-wrap items-center gap-3">
        <select aria-label="Rapport" className={`${inputCls} sm:w-72`} value={type} onChange={(e) => setType(e.target.value)}>{groups.map((g) => <optgroup key={g} label={g}>{defs.filter((d) => d.group === g).map((d) => <option key={d.key} value={d.key}>{d.label}</option>)}</optgroup>)}</select>
        {!def?.now && <><DateRange from={range.from} to={range.to} onChange={(from, to) => setRange({ from, to })} />
        <div className="flex gap-1">{[["day", "Jour"], ["week", "Semaine"], ["month", "Mois"], ["year", "Année"]].map(([p, l]) => <Button key={p} size="sm" variant="secondary" onClick={() => preset(p)}>{l}</Button>)}</div></>}
        <ReportFilters allowed={def?.filters ?? []} value={filters} onChange={setFilters} /></div>
        {can("accounting.view") && <p className="mt-3 text-xs text-slate-500">Journaux, grand livre, balance, bilan et compte de résultat : <Link className="underline" href="/comptabilite">ouvrir la Comptabilité</Link>, où ils s&apos;exportent aussi.</p>}</Card>
      {!def ? <Empty>Votre rôle ne donne accès à aucun rapport.</Empty> : error ? <ErrorBox message={error} /> : loading && !data ? <Spinner /> : data && (
        <Card title={data.title} actions={<span className="flex items-center gap-1 text-xs text-slate-500"><Download className="h-3.5 w-3.5" />{data.rows.length} ligne(s)</span>}>
          <p className="mb-3 text-xs text-slate-500">{data.subtitle}</p>
          <DataTable<R> rows={data.rows} pageSize={100} columns={(data.columns as R[]).map((c) => ({ key: c.key, label: c.label, align: c.type === "money" || c.type === "num" ? "right" : "left", render: (row: R) => fmt(c.type, row[c.key]) }))} />
          {data.totals && <div className="mt-2 flex flex-wrap gap-4 rounded-lg bg-navy-50 p-3 text-sm font-semibold text-navy-900">{(data.columns as R[]).filter((c) => data.totals[c.key] != null && c.type !== "text").map((c) => <span key={c.key}>{c.label} : {fmt(c.type, data.totals[c.key])}</span>)}</div>}
        </Card>)}
    </div>
  );
}
