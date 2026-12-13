"use client";
import { useState } from "react";
import { Download, FileSpreadsheet, FileText } from "lucide-react";
import { qstr, useApi, useCan } from "@/lib/client";
import { Button, Card, DataTable, DateRange, ErrorBox, PageHeader, Select, Spinner } from "@/components/ui";
import { fmtDate, fmtMoney, fmtNum, KIND_LABELS, MOVEMENT_LABELS, STATUS_LABELS, todayKinshasa } from "@/lib/format";

type R = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const TYPES: [string, string][] = [["summary", "Synthèse (jour / semaine / mois / année)"], ["sales", "Ventes"], ["purchases", "Achats"], ["stock", "Stocks"], ["production", "Production"], ["losses", "Pertes"], ["finance", "Finances"], ["customers", "Clients"], ["suppliers", "Fournisseurs"], ["pos", "Points de vente"], ["traceability", "Traçabilité"], ["training", "Formations"]];
const addDays = (d: string, n: number) => { const x = new Date(d + "T00:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

export default function ReportsPage() {
  const can = useCan();
  const today = todayKinshasa();
  const [type, setType] = useState("summary"); const [range, setRange] = useState({ from: addDays(today, -29), to: today });
  const { data, error, loading } = useApi<R>(`/reports/${type}${qstr(range)}`);
  const preset = (p: string) => {
    const d = new Date(today + "T00:00:00Z");
    if (p === "day") setRange({ from: today, to: today });
    if (p === "week") setRange({ from: addDays(today, -((d.getUTCDay() + 6) % 7)), to: today });
    if (p === "month") setRange({ from: `${today.slice(0, 8)}01`, to: today });
    if (p === "year") setRange({ from: `${today.slice(0, 4)}-01-01`, to: today });
  };
  const fmt = (t: string, v: unknown) => {
    if (v == null || v === "") return "—";
    if (t === "money") return fmtMoney(v as number);
    if (t === "num") return typeof v === "number" || /^-?\d+(\.\d+)?$/.test(String(v)) ? fmtNum(v as number, 2) : String(v);
    if (t === "date") return fmtDate(String(v).slice(0, 10));
    const s = String(v); return STATUS_LABELS[s] ?? MOVEMENT_LABELS[s] ?? KIND_LABELS[s] ?? s;
  };
  const exportUrl = (f: string) => `/api/reports/${type}/export${qstr({ ...range, format: f })}`;
  return (
    <div>
      <PageHeader title="Rapports" subtitle="Rapports journaliers, hebdomadaires, mensuels et annuels — export PDF et Excel" actions={can("reports.export") && <>
        <a href={exportUrl("pdf")} target="_blank" rel="noreferrer"><Button variant="secondary"><FileText className="h-4 w-4" />PDF</Button></a><a href={exportUrl("xlsx")}><Button><FileSpreadsheet className="h-4 w-4" />Excel</Button></a></>} />
      <Card className="mb-4"><div className="flex flex-wrap items-center gap-3">
        <Select value={type} onChange={setType} options={TYPES.map(([value, label]) => ({ value, label }))} />
        <DateRange from={range.from} to={range.to} onChange={(from, to) => setRange({ from, to })} />
        <div className="flex gap-1">{[["day", "Jour"], ["week", "Semaine"], ["month", "Mois"], ["year", "Année"]].map(([p, l]) => <Button key={p} size="sm" variant="secondary" onClick={() => preset(p)}>{l}</Button>)}</div></div></Card>
      {error ? <ErrorBox message={error} /> : loading && !data ? <Spinner /> : data && (
        <Card title={data.title} actions={<span className="flex items-center gap-1 text-xs text-slate-500"><Download className="h-3.5 w-3.5" />{data.rows.length} ligne(s)</span>}>
          <p className="mb-3 text-xs text-slate-500">{data.subtitle}</p>
          <DataTable<R> rows={data.rows} pageSize={100} columns={(data.columns as R[]).map((c) => ({ key: c.key, label: c.label, align: c.type === "money" || c.type === "num" ? "right" : "left", render: (row: R) => fmt(c.type, row[c.key]) }))} />
          {data.totals && <div className="mt-2 flex flex-wrap gap-4 rounded-lg bg-navy-50 p-3 text-sm font-semibold text-navy-900">{(data.columns as R[]).filter((c) => data.totals[c.key] != null && c.type !== "text").map((c) => <span key={c.key}>{c.label} : {fmt(c.type, data.totals[c.key])}</span>)}</div>}
        </Card>)}
    </div>
  );
}
