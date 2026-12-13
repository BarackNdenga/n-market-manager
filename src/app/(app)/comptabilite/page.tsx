"use client";
import { useState } from "react";
import { Plus, Trash2, ShieldCheck } from "lucide-react";
import { api, qstr, useApi, useCan, useToast } from "@/lib/client";
import { Badge, Button, Card, DataTable, DateRange, ErrorBox, Field, FormModal, Kpi, Modal, PageHeader, Select, Tabs, inputCls } from "@/components/ui";
import { fmtDate, fmtMoney, todayKinshasa } from "@/lib/format";

type R = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const Disc = ({ t }: { t?: string }) => <div className="mb-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">{t ?? "Document provisoire : non officiellement conforme au SYSCOHADA tant qu'il n'a pas été validé par un professionnel comptable agréé."}</div>;

export default function AccountingPage() {
  const can = useCan(); const toast = useToast();
  const y = todayKinshasa().slice(0, 4);
  const [tab, setTab] = useState("journal"); const [range, setRange] = useState({ from: `${y}-01-01`, to: todayKinshasa() }); const [code, setCode] = useState("571"); const [journal, setJournal] = useState("");
  const chart = useApi<R[]>("/accounting/chart");
  const entries = useApi<R[]>(tab === "journal" ? `/accounting/entries${qstr({ ...range, journal })}` : null);
  const tb = useApi<R>(tab === "balance" ? `/accounting/trial-balance${qstr(range)}` : null);
  const led = useApi<R>(tab === "ledger" ? `/accounting/ledger${qstr({ ...range, code })}` : null);
  const is = useApi<R>(tab === "result" ? `/accounting/income-statement${qstr(range)}` : null);
  const bs = useApi<R>(tab === "bilan" ? `/accounting/balance-sheet${qstr({ to: range.to })}` : null);
  const tr = useApi<R>(tab === "treasury" ? `/accounting/treasury${qstr(range)}` : null);
  const att = useApi<R[]>(tab === "validation" ? "/accounting/attestations" : null);
  const [modal, setModal] = useState<"entry" | "account" | "att" | null>(null);
  const [lines, setLines] = useState([{ account: "", debit: "", credit: "" }, { account: "", debit: "", credit: "" }]); const [f, setF] = useState({ date: todayKinshasa(), label: "" }); const [err, setErr] = useState("");
  const manage = can("accounting.manage");
  const td = lines.reduce((s, l) => s + Number(l.debit || 0), 0), tc = lines.reduce((s, l) => s + Number(l.credit || 0), 0);
  const co = (chart.data ?? []).map((a) => ({ value: a.code, label: `${a.code} — ${a.label}` }));
  const submitEntry = async () => {
    setErr("");
    try {
      await api("/accounting/entries", { body: { journal: "OD", date: f.date, label: f.label, lines: lines.filter((l) => l.account).map((l) => ({ account: l.account, debit: Number(l.debit || 0), credit: Number(l.credit || 0) })) } });
      toast("Écriture enregistrée"); setModal(null); entries.reload();
    } catch (e) { setErr((e as Error).message); }
  };
  return (
    <div>
      <PageHeader title="Comptabilité (SYSCOHADA)" subtitle="Plan comptable, journaux, grand livre, balance, résultat, bilan, trésorerie — états provisoires" actions={<>{manage && <Button onClick={() => setModal("entry")}><Plus className="h-4 w-4" />Écriture manuelle</Button>}{manage && <Button variant="secondary" onClick={() => setModal("account")}>Nouveau compte</Button>}</>} />
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "journal", label: "Journal" }, { id: "ledger", label: "Grand livre" }, { id: "balance", label: "Balance" }, { id: "result", label: "Compte de résultat" }, { id: "bilan", label: "Bilan" }, { id: "treasury", label: "Tableau de trésorerie" }, { id: "chart", label: "Plan comptable" }, { id: "validation", label: "Validation comptable" }]} />
      {!["chart", "validation"].includes(tab) && <div className="mb-3 flex flex-wrap items-center gap-2"><DateRange from={range.from} to={range.to} onChange={(from, to) => setRange({ from, to })} />
        {tab === "journal" && <Select value={journal} onChange={setJournal} placeholder="Tous les journaux" options={[{ value: "VT", label: "Ventes" }, { value: "AC", label: "Achats" }, { value: "TR", label: "Trésorerie" }, { value: "OD", label: "Opérations diverses" }]} />}
        {tab === "ledger" && <Select value={code} onChange={setCode} options={co} />}</div>}
      {tab === "journal" && <DataTable<R> loading={entries.loading} rows={entries.data} searchKeys={["number", "label"]} columns={[{ key: "entry_date", label: "Date", render: (r) => fmtDate(r.entry_date) }, { key: "number", label: "N°" }, { key: "journal_code", label: "Jnl" }, { key: "label", label: "Libellé" },
        { key: "lines", label: "Lignes (débit / crédit)", render: (r) => <div className="space-y-0.5 text-xs">{(r.lines as R[]).map((l, i) => <div key={i} className="flex gap-3"><span className="w-12 font-mono">{l.account}</span><span className="w-24 text-right">{Number(l.debit) ? fmtMoney(l.debit) : ""}</span><span className="w-24 text-right text-slate-500">{Number(l.credit) ? fmtMoney(l.credit) : ""}</span></div>)}</div> },
        { key: "reverses_id", label: "", render: (r) => (r.reverses_id ? <Badge tone="amber">Contre-passation</Badge> : null) }]} />}
      {tab === "ledger" && (led.data ? <><Disc t={led.data.disclaimer} /><DataTable<R> rows={led.data.rows} empty="Aucune écriture." toolbar={<span className="text-sm text-slate-600">Solde d&apos;ouverture : <b>{fmtMoney(led.data.opening)}</b> — clôture : <b>{fmtMoney(led.data.closing)}</b></span>} columns={[{ key: "date", label: "Date", render: (r) => fmtDate(r.date) }, { key: "number", label: "Pièce" }, { key: "label", label: "Libellé" }, { key: "debit", label: "Débit", align: "right", render: (r) => (r.debit ? fmtMoney(r.debit) : "") }, { key: "credit", label: "Crédit", align: "right", render: (r) => (r.credit ? fmtMoney(r.credit) : "") }, { key: "balance", label: "Solde", align: "right", render: (r) => fmtMoney(r.balance) }]} /></> : led.error ? <ErrorBox message={led.error} /> : null)}
      {tab === "balance" && tb.data && <><Disc t={tb.data.disclaimer} /><div className="mb-3 grid grid-cols-3 gap-3"><Kpi label="Total débit" value={fmtMoney(tb.data.totalDebit)} /><Kpi label="Total crédit" value={fmtMoney(tb.data.totalCredit)} /><Kpi label="Équilibre" value={tb.data.balanced ? "Débit = Crédit ✓" : "DÉSÉQUILIBRE"} tone={tb.data.balanced ? "good" : "bad"} /></div>
        <DataTable<R> rows={tb.data.rows} columns={[{ key: "code", label: "Compte" }, { key: "label", label: "Intitulé" }, { key: "debit", label: "Débit", align: "right", render: (r) => fmtMoney(r.debit) }, { key: "credit", label: "Crédit", align: "right", render: (r) => fmtMoney(r.credit) }, { key: "balance", label: "Solde", align: "right", render: (r) => fmtMoney(r.balance) }]} /></>}
      {tab === "result" && is.data && <><Disc t={is.data.disclaimer} /><div className="grid gap-4 lg:grid-cols-2">
        <Card title={`Charges (classe 6) — ${fmtMoney(is.data.totalCharges)}`}><DataTable<R> rows={is.data.charges} columns={[{ key: "code", label: "Compte" }, { key: "label", label: "Intitulé" }, { key: "amount", label: "Montant", align: "right", render: (r) => fmtMoney(r.amount) }]} /></Card>
        <Card title={`Produits (classe 7) — ${fmtMoney(is.data.totalProduits)}`}><DataTable<R> rows={is.data.produits} columns={[{ key: "code", label: "Compte" }, { key: "label", label: "Intitulé" }, { key: "amount", label: "Montant", align: "right", render: (r) => fmtMoney(r.amount) }]} /></Card></div>
        <div className="mt-3"><Kpi label="Résultat de la période (produits − charges)" value={fmtMoney(is.data.result)} tone={is.data.result >= 0 ? "good" : "bad"} /></div></>}
      {tab === "bilan" && bs.data && <><Disc t={bs.data.disclaimer} /><div className="grid gap-4 lg:grid-cols-2">
        <Card title={`Actif — ${fmtMoney(bs.data.totalAssets)}`}><DataTable<R> rows={bs.data.assets} columns={[{ key: "code", label: "Compte" }, { key: "label", label: "Intitulé" }, { key: "amount", label: "Montant", align: "right", render: (r) => fmtMoney(r.amount) }]} /></Card>
        <Card title={`Passif et capitaux — ${fmtMoney(bs.data.totalLiabilities)}`}><DataTable<R> rows={[...bs.data.liabilities, { code: "13", label: "Résultat de l'exercice (non affecté)", amount: bs.data.result }]} columns={[{ key: "code", label: "Compte" }, { key: "label", label: "Intitulé" }, { key: "amount", label: "Montant", align: "right", render: (r) => fmtMoney(r.amount) }]} /></Card></div>
        <p className="mt-3 text-sm">{bs.data.balanced ? <Badge tone="green">Actif = Passif ✓</Badge> : <Badge tone="red">Bilan déséquilibré</Badge>}</p></>}
      {tab === "treasury" && tr.data && <><Disc t={tr.data.disclaimer} /><DataTable<R> rows={tr.data.rows} columns={[{ key: "code", label: "Compte" }, { key: "label", label: "Intitulé" }, { key: "opening", label: "Ouverture", align: "right", render: (r) => fmtMoney(r.opening) }, { key: "inflows", label: "Encaissements", align: "right", render: (r) => fmtMoney(r.inflows) }, { key: "outflows", label: "Décaissements", align: "right", render: (r) => fmtMoney(r.outflows) }, { key: "closing", label: "Clôture", align: "right", render: (r) => <b>{fmtMoney(r.closing)}</b> }]} /></>}
      {tab === "chart" && <DataTable<R> loading={chart.loading} rows={chart.data} searchKeys={["code", "label"]} columns={[{ key: "code", label: "Code" }, { key: "label", label: "Intitulé" }, { key: "accountClass", label: "Classe", align: "right" }, { key: "type", label: "Nature" }]} />}
      {tab === "validation" && <><Disc t="La production d'états financiers officiels exige la validation d'un professionnel comptable agréé. Enregistrez ici la validation d'une période : elle ne rend pas les états conformes sans cette validation réelle." />
        {manage && <div className="mb-3"><Button onClick={() => setModal("att")}><ShieldCheck className="h-4 w-4" />Enregistrer une validation</Button></div>}
        <DataTable<R> loading={att.loading} rows={att.data} empty="Aucune période validée par un professionnel comptable." columns={[{ key: "periodFrom", label: "Du", render: (r) => fmtDate(r.periodFrom) }, { key: "periodTo", label: "Au", render: (r) => fmtDate(r.periodTo) }, { key: "accountantName", label: "Professionnel comptable" }, { key: "licenseNumber", label: "N° d'agrément" }, { key: "notes", label: "Observations" }]} /></>}

      <Modal open={modal === "entry"} onClose={() => setModal(null)} wide title="Écriture manuelle (opérations diverses)" footer={<><Button variant="secondary" onClick={() => setModal(null)}>Annuler</Button><Button disabled={td !== tc || td === 0} onClick={submitEntry}>Enregistrer</Button></>}>
        <div className="grid gap-3 sm:grid-cols-3"><Field label="Date"><input type="date" className={inputCls} value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field><div className="sm:col-span-2"><Field label="Libellé"><input className={inputCls} value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} /></Field></div></div>
        <div className="mt-3 space-y-2">{lines.map((l, i) => (
          <div key={i} className="grid grid-cols-12 items-center gap-2"><select className={inputCls + " col-span-6"} value={l.account} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, account: e.target.value } : x)))}><option value="">— Compte —</option>{co.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}</select>
            <input type="number" min="0" step="any" placeholder="Débit" className={inputCls + " col-span-2"} value={l.debit} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, debit: e.target.value, credit: e.target.value ? "" : x.credit } : x)))} />
            <input type="number" min="0" step="any" placeholder="Crédit" className={inputCls + " col-span-2"} value={l.credit} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, credit: e.target.value, debit: e.target.value ? "" : x.debit } : x)))} />
            <Button variant="ghost" size="sm" className="col-span-2" onClick={() => setLines(lines.length > 2 ? lines.filter((_, j) => j !== i) : lines)}><Trash2 className="h-4 w-4" /></Button></div>))}
          <Button variant="secondary" size="sm" onClick={() => setLines([...lines, { account: "", debit: "", credit: "" }])}><Plus className="h-4 w-4" />Ligne</Button></div>
        <p className={`mt-3 text-sm font-semibold ${td === tc && td > 0 ? "text-emerald-600" : "text-red-600"}`}>Débit {fmtMoney(td)} — Crédit {fmtMoney(tc)} {td === tc && td > 0 ? "✓ équilibrée" : "✗ déséquilibrée"}</p>
        {err && <ErrorBox message={err} />}
      </Modal>
      <FormModal open={modal === "account"} onClose={() => setModal(null)} title="Nouveau compte comptable" fields={[{ name: "code", label: "Code (numérique)", required: true }, { name: "label", label: "Intitulé", required: true }]} onSubmit={async (v) => { await api("/accounting/chart", { body: v }); toast("Compte ajouté"); chart.reload(); }} />
      <FormModal open={modal === "att"} onClose={() => setModal(null)} title="Validation par un professionnel comptable" fields={[{ name: "periodFrom", label: "Début de période", type: "date", required: true }, { name: "periodTo", label: "Fin de période", type: "date", required: true }, { name: "accountantName", label: "Nom du professionnel", required: true }, { name: "licenseNumber", label: "N° d'agrément / d'ordre" }, { name: "notes", label: "Observations", type: "textarea" }]} onSubmit={async (v) => { await api("/accounting/attestations", { body: v }); toast("Validation enregistrée"); att.reload(); }} />
    </div>
  );
}
