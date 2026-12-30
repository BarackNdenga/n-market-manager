"use client";
import { useState } from "react";
import { Calculator } from "lucide-react";
import { api, qstr, useApi, useCan, useToast } from "@/lib/client";
import { Button, Card, DataTable, DateRange, Field, FormModal, Kpi, PageHeader, inputCls } from "@/components/ui";
import { fmtMoney, fmtNum, shiftIsoDate, todayKinshasa } from "@/lib/format";

type R = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
export default function CostingPage() {
  const toast = useToast(); const can = useCan();
  const to0 = todayKinshasa(); const from0 = shiftIsoDate(to0, -29);
  const [range, setRange] = useState({ from: from0, to: to0 });
  const costing = useApi<R[]>("/costing"); const margins = useApi<R>(`/margins${qstr(range)}`);
  const [edit, setEdit] = useState<R | null>(null);
  const [calc, setCalc] = useState({ unitCost: "", margin: "", totalCost: "", profit: "", qty: "" }); const [res, setRes] = useState<{ a?: number; b?: number }>({});
  const m = margins.data;
  return (
    <div>
      <PageHeader title="Coûts de revient et rentabilité" subtitle="Coût total = matières + emballages + main-d'œuvre + charges directes + charges indirectes imputées" actions={<DateRange from={range.from} to={range.to} onChange={(from, to) => setRange({ from, to })} />} />
      {m && <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-5">
        <Kpi label="Chiffre d'affaires net" value={fmtMoney(m.revenue)} /><Kpi label="Coût des ventes" value={fmtMoney(m.cogs)} />
        <Kpi label="Marge brute" value={fmtMoney(m.grossMargin)} tone={m.grossMargin >= 0 ? "good" : "bad"} hint={`${m.grossMarginPct}% du CA`} />
        <Kpi label="Marge sur coût variable" value={fmtMoney(m.contributionMargin)} tone={m.contributionMargin >= 0 ? "good" : "bad"} hint={`${m.contributionMarginPct}% du CA`} />
        <Kpi label="Résultat net" value={fmtMoney(m.netResult)} tone={m.netResult >= 0 ? "good" : "bad"} hint={`Charges ${fmtMoney(m.operatingExpenses)} · formations ${fmtMoney(m.trainingRevenue)} · autres recettes ${fmtMoney(m.otherIncome)} · change ${fmtMoney(m.fxResult)}`} /></div>}
      <Card title="Rentabilité par produit (moyenne pondérée des productions validées)" className="mb-4" pad={false}><div className="p-3">
        <DataTable<R> loading={costing.loading} rows={costing.data} searchKeys={["name"]} columns={[
          { key: "name", label: "Produit", render: (r) => <span className="font-medium text-navy-900">{r.name}</span> }, { key: "batches", label: "Lots", align: "right", hideOnMobile: true },
          { key: "avgUnitCost", label: "Coût unitaire moyen", align: "right", render: (r) => fmtMoney(r.avgUnitCost) }, { key: "salePrice", label: "Prix de vente", align: "right", render: (r) => fmtMoney(r.salePrice) },
          { key: "unitMargin", label: "Marge unitaire", align: "right", render: (r) => <span className={r.unitMargin >= 0 ? "text-emerald-600" : "text-red-600"}>{fmtMoney(r.unitMargin)}</span> },
          { key: "marginPct", label: "Taux de marge", align: "right", render: (r) => `${fmtNum(r.marginPct, 1)} %` }, { key: "targetMarginPct", label: "Marge cible", align: "right", render: (r) => (r.targetMarginPct != null ? `${r.targetMarginPct} %` : "—") },
          { key: "requiredPrice", label: "Prix requis", align: "right", render: (r) => (r.requiredPrice != null ? <b>{fmtMoney(r.requiredPrice)}</b> : "—") },
          { key: "a", label: "", render: (r) => can("products.manage") && <Button size="sm" variant="ghost" onClick={() => setEdit(r)}>Objectif</Button> }]} /></div></Card>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title={<span className="flex items-center gap-2"><Calculator className="h-4 w-4" />Prix de vente nécessaire — marge cible</span>}>
          <div className="grid gap-3 sm:grid-cols-2"><Field label="Coût unitaire (USD)"><input type="number" className={inputCls} value={calc.unitCost} onChange={(e) => setCalc({ ...calc, unitCost: e.target.value })} /></Field><Field label="Taux de marge cible (%)"><input type="number" className={inputCls} value={calc.margin} onChange={(e) => setCalc({ ...calc, margin: e.target.value })} /></Field></div>
          <Button className="mt-3" onClick={async () => { try { const r = await api<{ price: number }>("/costing/price", { body: { unitCost: Number(calc.unitCost), targetMarginPct: Number(calc.margin) } }); setRes({ ...res, a: r.price }); } catch (e) { toast((e as Error).message, "error"); } }}>Calculer</Button>
          {res.a != null && <p className="mt-3 text-lg font-bold text-navy-900">Prix de vente requis : {fmtMoney(res.a)}</p>}
        </Card>
        <Card title="Prix de vente nécessaire — bénéfice cible">
          <div className="grid gap-3 sm:grid-cols-3"><Field label="Coût total (USD)"><input type="number" className={inputCls} value={calc.totalCost} onChange={(e) => setCalc({ ...calc, totalCost: e.target.value })} /></Field><Field label="Bénéfice visé (USD)"><input type="number" className={inputCls} value={calc.profit} onChange={(e) => setCalc({ ...calc, profit: e.target.value })} /></Field><Field label="Quantité vendue"><input type="number" className={inputCls} value={calc.qty} onChange={(e) => setCalc({ ...calc, qty: e.target.value })} /></Field></div>
          <Button className="mt-3" onClick={async () => { try { const r = await api<{ price: number }>("/costing/price", { body: { totalCost: Number(calc.totalCost), targetProfit: Number(calc.profit), qty: Number(calc.qty) } }); setRes({ ...res, b: r.price }); } catch (e) { toast((e as Error).message, "error"); } }}>Calculer</Button>
          {res.b != null && <p className="mt-3 text-lg font-bold text-navy-900">Prix unitaire requis : {fmtMoney(res.b)}</p>}
        </Card>
      </div>
      <FormModal open={!!edit} onClose={() => setEdit(null)} title={`Objectif de marge — ${edit?.name ?? ""}`} fields={[{ name: "targetMarginPct", label: "Taux de marge cible (% du prix de vente)", type: "number", required: true }]} initial={{ targetMarginPct: edit?.targetMarginPct ?? "" }}
        onSubmit={async (v) => { await api(`/products/${edit!.id}`, { method: "PATCH", body: { targetMarginPct: v.targetMarginPct } }); toast("Objectif enregistré"); costing.reload(); }} />
    </div>
  );
}
