"use client";
import { useState } from "react";
import Link from "next/link";
import { Bar, BarChart, CartesianGrid, Cell, Legend, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis, Area, AreaChart } from "recharts";
import { AlertTriangle, Banknote, Boxes, CalendarClock, Factory, GraduationCap, Landmark, Receipt, ShoppingCart, Target, TrendingUp, Users, Wallet, Clock } from "lucide-react";
import { useApi, qstr } from "@/lib/client";
import { NO_FILTER, ReportFilters } from "@/components/report-filters";
import { Badge, Card, DataTable, DateRange, ErrorBox, Kpi, PageHeader, Spinner } from "@/components/ui";
import { fmtDate, fmtMoney, fmtNum, shiftIsoDate, todayKinshasa } from "@/lib/format";

type Dash = {
  accounting: { charges: number; products: number; result: number; closedUntil: string | null };
  kpis: Record<string, number>; margins: Record<string, number>; profitObjective: { monthlyTarget: number; monthResult: number; monthRevenue: number };
  alerts: { id: string; name: string; totalQty: number; minStock: number; unit: string }[];
  expiringLots: { id: string; lotNumber: string; productName: string; expiryDate: string; daysLeft: number; expired: boolean; balance: number; unit: string }[];
  charts: {
    salesByDay: { day: string; revenue: number }[]; expensesByCategory: { category: string; total: number }[]; profitByMonth: { month: string; revenue: number; profit: number }[];
    productPerformance: { name: string; revenue: number; margin: number }[]; posPerformance: { name: string; revenue: number; margin: number }[];
    productionByDay: { day: string; qty: number }[]; stockEvolution: { day: string; value: number }[];
  };
};
const COLORS = ["#0b1f3a", "#1b447d", "#10b981", "#f59e0b", "#ef4444", "#6366f1", "#14b8a6", "#94a3b8"];
const d = (s: string) => { const [, m, dd] = s.split("-"); return `${dd}/${m}`; };
const usd = (v: number) => fmtMoney(v, "USD");

function Chart({ title, children, empty }: { title: string; children: React.ReactNode; empty?: boolean }) {
  return <Card title={title}><div className="h-64">{empty ? <div className="grid h-full place-items-center text-sm text-slate-400">Aucune donnée sur la période</div> : <ResponsiveContainer width="100%" height="100%">{children as React.ReactElement}</ResponsiveContainer>}</div></Card>;
}

const Facts = ({ items }: { items: [string, string][] }) => <dl className="space-y-1 text-sm">{items.map(([k, v]) => <div key={k} className="flex justify-between gap-3"><dt className="text-slate-500">{k}</dt><dd className="text-right font-medium">{v}</dd></div>)}</dl>;
type Line = { name: string; sales: number; qty: number; revenue: number; margin: number; marginPct: number };
type Analysis = { currency: string; totals: { revenue: number; cost: number; margin: number; marginPct: number; qty: number; sales: number }; byProduct: Line[]; byActivity: Line[]; byPos: Line[]; bySeller: Line[] };
/** Rentabilité par produit, activité, établissement et commercial, avec filtres. */
function SalesAnalysis({ range }: { range: { from: string; to: string } }) {
  const [filters, setFilters] = useState(NO_FILTER); const { data, error } = useApi<Analysis>(`/dashboard/analysis${qstr({ ...range, ...filters })}`);
  const m = (v: number) => fmtMoney(v, data?.currency ?? "USD");
  const list = (title: string, rows: Line[]) => <div><h3 className="mb-1 text-sm font-semibold text-navy-900">{title}</h3><DataTable<Line> rows={rows} pageSize={8} empty="Aucune vente avec ces filtres." columns={[{ key: "name", label: "Nom" }, { key: "revenue", label: "CA net", align: "right", render: (r) => m(r.revenue) }, { key: "margin", label: "Marge", align: "right", render: (r) => <span className={r.margin < 0 ? "text-red-600" : ""}>{m(r.margin)} <span className="text-xs text-slate-500">{fmtNum(r.marginPct)} %</span></span> }]} /></div>;
  return <Card className="mt-4" title="Rentabilité des ventes">
    <div className="mb-3 flex flex-wrap gap-2"><ReportFilters allowed={["product", "pos", "activity", "currency"]} value={filters} onChange={setFilters} /></div>
    <p className="mb-3 text-xs text-slate-500">Ces filtres agissent sur ce bloc. Les soldes, les stocks et les dettes concernent toujours toute l&apos;entreprise.</p>
    {error ? <ErrorBox message={error} /> : !data ? <Spinner /> : <>
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4"><Kpi label="Chiffre d'affaires net" value={m(data.totals.revenue)} hint={`${data.totals.sales} vente(s)`} /><Kpi label="Coût des ventes" value={m(data.totals.cost)} /><Kpi label="Marge brute" value={m(data.totals.margin)} tone={data.totals.margin >= 0 ? "good" : "bad"} /><Kpi label="Marge" value={`${fmtNum(data.totals.marginPct)} %`} /></div>
      <div className="grid gap-5 lg:grid-cols-2">{list("Par produit", data.byProduct)}{list("Par activité", data.byActivity)}{list("Par établissement", data.byPos)}{list("Par commercial", data.bySeller)}</div></>}
  </Card>;
}

export default function DashboardPage() {
  const to0 = todayKinshasa();
  const from0 = shiftIsoDate(to0, -29);
  const [range, setRange] = useState({ from: from0, to: to0 });
  const { data, error, loading } = useApi<Dash>(`/dashboard${qstr(range)}`);
  if (error) return <ErrorBox message={error} />;
  if (loading && !data) return <Spinner />;
  if (!data) return null;
  const k = data.kpis, c = data.charts, o = data.profitObjective;
  const pct = o.monthlyTarget > 0 ? Math.min(100, Math.max(0, Math.round((o.monthResult / o.monthlyTarget) * 100))) : 0;
  return (
    <div>
      <PageHeader title="Tableau de bord" subtitle="Indicateurs calculés en temps réel à partir des opérations enregistrées (USD)" actions={<DateRange from={range.from} to={range.to} onChange={(from, to) => setRange({ from, to })} />} />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4">
        <Kpi label="Chiffre d'affaires" value={usd(k.revenue)} icon={<TrendingUp className="h-4 w-4" />} hint={`${k.salesCount} vente(s)`} />
        <Kpi label="Dépenses" value={usd(k.expenses)} icon={<Receipt className="h-4 w-4" />} />
        <Kpi label="Bénéfice (résultat net)" value={usd(k.profit)} tone={k.profit >= 0 ? "good" : "bad"} icon={<Banknote className="h-4 w-4" />} hint={`Marge brute ${usd(k.grossMargin)}`} />
        <Kpi label="Solde de caisse" value={usd(k.cash)} icon={<Wallet className="h-4 w-4" />} />
        <Kpi label="Solde bancaire" value={usd(k.bank)} hint={`Mobile Money : ${usd(k.mobileMoney)}`} icon={<Landmark className="h-4 w-4" />} />
        <Kpi label="Valeur du stock" value={usd(k.stockValue)} icon={<Boxes className="h-4 w-4" />} />
        <Kpi label="Clients actifs" value={fmtNum(k.customers)} icon={<Users className="h-4 w-4" />} />
        <Kpi label="Dettes clients (créances)" value={usd(k.receivables)} tone={k.receivables > 0 ? "warn" : "default"} />
        <Kpi label="Dettes fournisseurs" value={usd(k.payables)} tone={k.payables > 0 ? "warn" : "default"} />
        <Kpi label="Production commercialisable" value={fmtNum(k.production)} icon={<Factory className="h-4 w-4" />} hint="unités sur la période" />
        <Kpi label="Commandes en attente" value={fmtNum(k.pendingOrders)} icon={<Clock className="h-4 w-4" />} tone={k.pendingOrders > 0 ? "warn" : "default"} />
        <Kpi label="Accompagnements actifs" value={fmtNum(k.activeBeneficiaries)} icon={<GraduationCap className="h-4 w-4" />} />
      </div>

      <div className="mt-4 grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <Card title="Ventes à ce jour"><Facts items={[["Aujourd'hui", usd(k.revenueDay)], ["Cette semaine", usd(k.revenueWeek)], ["Ce mois", usd(k.revenueMonth)], ["Cette année", usd(k.revenueYear)], ["Factures impayées", fmtNum(k.unpaidInvoices)]]} /></Card>
        <Card title="Production"><Facts items={[["En cours", fmtNum(k.productionsRunning)], ["Terminées", fmtNum(k.productionsDone)], ["Annulées", fmtNum(k.productionsCancelled)], ["Coût", usd(k.productionCost)], ["Rendement moyen", k.productionYield == null ? "—" : `${fmtNum(k.productionYield)} %`], ["Pertes", `${fmtNum(k.productionLoss)} unités`]]} /></Card>
        <Card title="Argent et stock"><Facts items={[["Encaissements", usd(k.received)], ["Décaissements", usd(k.spent)], ["Produits en rupture", fmtNum(k.outOfStock)], ["Matières premières en stock", usd(k.rawMaterials)]]} /></Card>
        <Card title="Comptabilité"><Facts items={[["Total des produits", usd(data.accounting.products)], ["Total des charges", usd(data.accounting.charges)], ["Résultat comptable", usd(data.accounting.result)], ["Clôturé jusqu'au", data.accounting.closedUntil ? fmtDate(data.accounting.closedUntil) : "Aucune clôture"]]} /></Card>
      </div>
      <SalesAnalysis range={range} />

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card title="Objectif de bénéfice mensuel" className="lg:col-span-1">
          {o.monthlyTarget > 0 ? (<>
            <div className="flex items-baseline justify-between"><span className="text-2xl font-bold text-navy-900">{usd(o.monthResult)}</span><span className="text-sm text-slate-500">objectif {usd(o.monthlyTarget)}</span></div>
            <div className="mt-3 h-2.5 overflow-hidden rounded-full bg-slate-100"><div className={`h-full rounded-full ${pct >= 100 ? "bg-emerald-500" : "bg-navy-700"}`} style={{ width: `${pct}%` }} /></div>
            <p className="mt-2 text-xs text-slate-500">{pct}% de l&apos;objectif atteint ce mois — CA du mois {usd(o.monthRevenue)}</p>
          </>) : <p className="flex items-center gap-2 text-sm text-slate-500"><Target className="h-4 w-4" />Aucun objectif défini. Renseignez-le dans <Link href="/administration" className="text-navy-700 underline">Administration → Paramètres guidés</Link>.</p>}
          <dl className="mt-4 space-y-1 border-t border-slate-100 pt-3 text-sm">
            <div className="flex justify-between"><dt className="text-slate-500">Marge brute</dt><dd className="font-medium">{usd(data.margins.grossMargin)} ({data.margins.grossMarginPct}%)</dd></div>
            <div className="flex justify-between"><dt className="text-slate-500">Marge sur coût variable</dt><dd className="font-medium">{usd(data.margins.contributionMargin)} ({data.margins.contributionMarginPct}%)</dd></div>
            {data.margins.trainingRevenue !== 0 && <div className="flex justify-between"><dt className="text-slate-500">Formations encaissées</dt><dd className="font-medium">{usd(data.margins.trainingRevenue)}</dd></div>}
            {data.margins.otherIncome !== 0 && <div className="flex justify-between"><dt className="text-slate-500">Autres recettes</dt><dd className="font-medium">{usd(data.margins.otherIncome)}</dd></div>}
            {data.margins.depreciation > 0 && <div className="flex justify-between"><dt className="text-slate-500">Amortissements</dt><dd className="font-medium">{usd(data.margins.depreciation)}</dd></div>}
            {data.margins.fxResult !== 0 && <div className="flex justify-between"><dt className="text-slate-500">Écarts de change</dt><dd className="font-medium">{usd(data.margins.fxResult)}</dd></div>}
            <div className="flex justify-between"><dt className="text-slate-500">Résultat net</dt><dd className={`font-semibold ${data.margins.netResult >= 0 ? "text-emerald-600" : "text-red-600"}`}>{usd(data.margins.netResult)} ({data.margins.netResultPct}%)</dd></div>
          </dl>
        </Card>
        <Card title={<span className="flex items-center gap-2"><AlertTriangle className="h-4 w-4 text-red-500" />Alertes de stock ({k.stockAlerts})</span>}>
          {data.alerts.length === 0 ? <p className="text-sm text-slate-500">Aucun produit sous le seuil minimum.</p> : (
            <ul className="space-y-2 text-sm">{data.alerts.map((a) => <li key={a.id} className="flex justify-between"><span>{a.name}</span><Badge tone="red">{fmtNum(a.totalQty)} / {fmtNum(a.minStock)} {a.unit}</Badge></li>)}</ul>)}
        </Card>
        <Card title={<span className="flex items-center gap-2"><CalendarClock className="h-4 w-4 text-amber-500" />Péremptions proches ({k.expiring})</span>}>
          {data.expiringLots.length === 0 ? <p className="text-sm text-slate-500">Aucun lot proche de la péremption.</p> : (
            <ul className="space-y-2 text-sm">{data.expiringLots.map((l) => <li key={l.id} className="flex items-center justify-between gap-2"><Link href={`/tracabilite/${l.id}`} className="text-navy-800 hover:underline">{l.productName} — {l.lotNumber}</Link><Badge tone={l.expired ? "red" : "amber"}>{l.expired ? "Périmé" : `${l.daysLeft} j`} · {fmtDate(l.expiryDate)}</Badge></li>)}</ul>)}
        </Card>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Chart title="Ventes par période (CA net, USD)" empty={!c.salesByDay.length}>
          <AreaChart data={c.salesByDay}><CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" /><XAxis dataKey="day" tickFormatter={d} fontSize={11} /><YAxis fontSize={11} /><Tooltip formatter={(v) => usd(Number(v))} labelFormatter={(l) => fmtDate(String(l))} /><Area type="monotone" dataKey="revenue" name="CA" stroke="#0b1f3a" fill="#0b1f3a22" /></AreaChart>
        </Chart>
        <Chart title="Dépenses par catégorie" empty={!c.expensesByCategory.length}>
          <PieChart><Pie data={c.expensesByCategory} dataKey="total" nameKey="category" outerRadius={90} label={(e) => String(e.name)} labelLine={false}>{c.expensesByCategory.map((_, i) => <Cell key={i} fill={COLORS[i % COLORS.length]} />)}</Pie><Tooltip formatter={(v) => usd(Number(v))} /></PieChart>
        </Chart>
        <Chart title="Bénéfices (6 derniers mois)" empty={!c.profitByMonth.length}>
          <BarChart data={c.profitByMonth}><CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" /><XAxis dataKey="month" fontSize={11} /><YAxis fontSize={11} /><Tooltip formatter={(v) => usd(Number(v))} /><Legend /><Bar dataKey="revenue" name="CA" fill="#1b447d" /><Bar dataKey="profit" name="Résultat net" fill="#10b981" /></BarChart>
        </Chart>
        <Chart title="Performance des produits" empty={!c.productPerformance.length}>
          <BarChart data={c.productPerformance} layout="vertical"><CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" /><XAxis type="number" fontSize={11} /><YAxis type="category" dataKey="name" width={90} fontSize={11} /><Tooltip formatter={(v) => usd(Number(v))} /><Legend /><Bar dataKey="revenue" name="CA" fill="#0b1f3a" /><Bar dataKey="margin" name="Marge" fill="#10b981" /></BarChart>
        </Chart>
        <Chart title="Performance des points de vente" empty={!c.posPerformance.length}>
          <BarChart data={c.posPerformance}><CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" /><XAxis dataKey="name" fontSize={11} /><YAxis fontSize={11} /><Tooltip formatter={(v) => usd(Number(v))} /><Legend /><Bar dataKey="revenue" name="CA" fill="#1b447d" /><Bar dataKey="margin" name="Marge" fill="#10b981" /></BarChart>
        </Chart>
        <Chart title="Production (unités commercialisables)" empty={!c.productionByDay.length}>
          <BarChart data={c.productionByDay}><CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" /><XAxis dataKey="day" tickFormatter={d} fontSize={11} /><YAxis fontSize={11} /><Tooltip labelFormatter={(l) => fmtDate(String(l))} /><Bar dataKey="qty" name="Quantité" fill="#6366f1" /></BarChart>
        </Chart>
        <Chart title="Évolution de la valeur du stock (USD)" empty={!c.stockEvolution.length}>
          <LineChart data={c.stockEvolution}><CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" /><XAxis dataKey="day" tickFormatter={d} fontSize={11} /><YAxis fontSize={11} /><Tooltip formatter={(v) => usd(Number(v))} labelFormatter={(l) => fmtDate(String(l))} /><Line type="monotone" dataKey="value" name="Valeur du stock" stroke="#0b1f3a" dot={false} strokeWidth={2} /></LineChart>
        </Chart>
      </div>
      <p className="mt-4 flex items-center gap-2 text-xs text-slate-400"><ShoppingCart className="h-3.5 w-3.5" />Le chiffre d&apos;affaires est net des retours ; le résultat net = marge brute − charges d&apos;exploitation (hors charges imputées au coût de production) − pertes de stock.</p>
    </div>
  );
}
