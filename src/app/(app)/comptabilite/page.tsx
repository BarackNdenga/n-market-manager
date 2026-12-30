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
  const rules = useApi<R[]>(tab === "rules" ? "/accounting/posting-rules" : null); const [rule, setRule] = useState<R | null>(null);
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
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "journal", label: "Journal" }, { id: "ledger", label: "Grand livre" }, { id: "balance", label: "Balance" }, { id: "result", label: "Compte de résultat" }, { id: "bilan", label: "Bilan" }, { id: "treasury", label: "Tableau de trésorerie" }, { id: "chart", label: "Plan comptable" }, { id: "assets", label: "Immobilisations" }, { id: "closing", label: "Clôtures" }, { id: "rules", label: "Règles d'imputation" }, { id: "validation", label: "Validation comptable" }]} />
      {!["chart", "assets", "closing", "rules", "validation"].includes(tab) && <div className="mb-3 flex flex-wrap items-center gap-2"><DateRange from={range.from} to={range.to} onChange={(from, to) => setRange({ from, to })} />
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
      {tab === "closing" && <ClosingTab manage={manage} />}
      {tab === "assets" && <AssetsTab manage={manage} />}
      {tab === "rules" && <><Disc t="Ces règles choisissent le compte utilisé par chaque opération automatique. Faites-les contrôler par un professionnel comptable. Une modification ne vaut que pour les nouvelles écritures." />
        {manage && <div className="mb-3"><Button variant="secondary" onClick={async () => { try { const r = await api<{ count: number }>("/accounting/openings", { body: {} }); toast(r.count ? `${r.count} solde(s) d'ouverture repris en comptabilité` : "Tous les soldes d'ouverture ont déjà leur écriture"); } catch (e) { toast((e as Error).message, "error"); } }}>Reprendre les soldes d&apos;ouverture</Button></div>}
        <DataTable<R> loading={rules.loading} rows={rules.data} searchKeys={["label", "code"]} pageSize={100} columns={[{ key: "label", label: "Opération" }, { key: "code", label: "Compte utilisé", render: (r) => co.find((c) => c.value === r.code)?.label ?? r.code }, { key: "customized", label: "", render: (r) => (r.customized ? <Badge tone="blue">Modifiée (défaut {r.defaultCode})</Badge> : null) },
          { key: "a", label: "", align: "right", render: (r) => manage && <Button size="sm" variant="ghost" onClick={() => setRule(r)}>Modifier</Button> }]} /></>}
      <FormModal open={!!rule} onClose={() => setRule(null)} title={rule?.label ?? ""} initial={{ code: rule?.code }} fields={[{ name: "code", label: "Compte comptable", type: "select", required: true, options: co, span: 2, help: "Les écritures déjà enregistrées ne changent pas." }]} onSubmit={async (v) => { await api(`/accounting/posting-rules/${rule!.key}`, { method: "PUT", body: v }); toast("Règle modifiée pour les nouvelles écritures"); rules.reload(); }} />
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

function AssetsTab({ manage }: { manage: boolean }) {
  const toast = useToast(); const list = useApi<R[]>("/assets"); const accounts = useApi<R[]>("/finance/accounts");
  const [modal, setModal] = useState<"new" | "dep" | null>(null); const [cancel, setCancel] = useState<R | null>(null);
  const active = (list.data ?? []).filter((a) => a.status === "active"); const sum = (k: string) => active.reduce((s, a) => s + Number(a[k]), 0);
  const [y, m] = todayKinshasa().split("-").map(Number); const lastMonth = new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7);
  return <>
    <p className="mb-3 text-sm text-slate-600">Les biens durables (machines, frigos, mobilier). Leur coût n&apos;est pas une dépense du mois : il est réparti sur leur durée d&apos;utilisation. La durée doit être confirmée par votre comptable.</p>
    <div className="mb-3 grid gap-3 sm:grid-cols-3"><Kpi label="Valeur d'achat" value={fmtMoney(sum("cost"))} /><Kpi label="Amortissements cumulés" value={fmtMoney(sum("depreciated"))} /><Kpi label="Valeur nette" value={fmtMoney(sum("netValue"))} /></div>
    {manage && <div className="mb-3 flex flex-wrap gap-2"><Button onClick={() => setModal("new")}><Plus className="h-4 w-4" />Nouvelle immobilisation</Button><Button variant="secondary" onClick={() => setModal("dep")}>Enregistrer les amortissements</Button></div>}
    <DataTable<R> loading={list.loading} rows={list.data} searchKeys={["name", "reference"]} empty="Aucune immobilisation enregistrée." columns={[{ key: "reference", label: "N°" }, { key: "name", label: "Bien" }, { key: "serviceDate", label: "Mise en service", render: (r) => fmtDate(r.serviceDate) }, { key: "months", label: "Durée", render: (r) => `${r.months} mois` },
      { key: "cost", label: "Coût", align: "right", render: (r) => fmtMoney(r.cost) }, { key: "depreciated", label: "Amorti", align: "right", render: (r) => fmtMoney(r.depreciated) }, { key: "netValue", label: "Valeur nette", align: "right", render: (r) => fmtMoney(r.netValue) },
      { key: "status", label: "", align: "right", render: (r) => r.status === "cancelled" ? <Badge tone="red">Annulée</Badge> : manage && !r.lastPeriod && <Button size="sm" variant="ghost" onClick={() => setCancel(r)}>Annuler</Button> }]} />
    <FormModal open={modal === "new"} onClose={() => setModal(null)} title="Nouvelle immobilisation" initial={{ acquisitionDate: todayKinshasa(), residualValue: 0 }} fields={[
      { name: "name", label: "Désignation du bien", required: true, span: 2 },
      { name: "accountId", label: "Payé depuis", type: "select", span: 2, options: (accounts.data ?? []).map((a) => ({ value: a.id, label: `${a.name} (${a.currency})` })), help: "Laissez vide pour un bien que vous possédiez déjà : aucune caisse n'est touchée et les montants sont en dollars." },
      { name: "cost", label: "Coût d'achat", type: "number", required: true, help: "Dans la devise du compte choisi." }, { name: "residualValue", label: "Valeur en fin d'utilisation", type: "number", help: "0 si le bien ne vaudra plus rien." },
      { name: "acquisitionDate", label: "Date d'achat", type: "date", required: true }, { name: "serviceDate", label: "Date de mise en service", type: "date", help: "Vide = date d'achat." },
      { name: "months", label: "Durée d'utilisation (mois)", type: "number", required: true, help: "Par exemple 60 pour 5 ans." }, { name: "receiptRef", label: "Référence du justificatif" },
      { name: "priorDepreciation", label: "Déjà amorti (USD)", type: "number", span: 2, help: "Bien déjà possédé seulement : montant amorti avant sa reprise ici." },
    ]} onSubmit={async (v, idempotencyKey) => { await api("/assets", { body: { ...v, idempotencyKey } }); toast("Immobilisation enregistrée"); list.reload(); }} />
    <FormModal open={modal === "dep"} onClose={() => setModal(null)} title="Enregistrer les amortissements" initial={{ period: lastMonth }} fields={[{ name: "period", label: "Jusqu'à la fin du mois (AAAA-MM)", required: true, span: 2, help: "Un mois déjà enregistré n'est jamais compté deux fois. Les mois oubliés sont ajoutés à ce mois." }]}
      onSubmit={async (v) => { const r = await api<{ count: number; total: number }>("/assets/depreciation", { body: v }); toast(r.count ? `${r.count} bien(s) amorti(s) pour ${fmtMoney(r.total)}` : "Tout est déjà amorti jusqu'à ce mois"); list.reload(); }} />
    <FormModal open={!!cancel} onClose={() => setCancel(null)} title={`Annuler ${cancel?.reference ?? ""}`} submitLabel="Annuler cette immobilisation" fields={[{ name: "reason", label: "Motif", required: true, span: 2, help: "Le paiement et l'écriture sont contre-passés à la date du jour." }]} onSubmit={async (v) => { await api(`/assets/${cancel!.id}/cancel`, { body: v }); toast("Immobilisation annulée"); list.reload(); }} />
  </>;
}

function ClosingTab({ manage }: { manage: boolean }) {
  const toast = useToast(); const can = useCan(); const [y, m] = todayKinshasa().split("-").map(Number); const [period, setPeriod] = useState(new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7));
  const list = useApi<{ lockedUntil: string | null; closures: R[] }>("/accounting/closures"); const checks = useApi<R[]>(/^\d{4}-(0[1-9]|1[0-2])$/.test(period) ? `/accounting/closures/checks${qstr({ period })}` : null);
  const [confirm, setConfirm] = useState(false); const [reopen, setReopen] = useState<R | null>(null); const locked = list.data?.lockedUntil;
  return <div className="space-y-4">
    <p className="text-sm text-slate-600">Une période clôturée n&apos;accepte plus aucune vente, dépense, réception ni écriture à ces dates. Une erreur ancienne se corrige par une annulation datée d&apos;aujourd&apos;hui. {locked ? <b>Clôturé jusqu&apos;au {fmtDate(locked)}.</b> : <b>Aucune période n&apos;est clôturée.</b>}</p>
    {manage && <Card title="Clôturer un mois"><div className="flex flex-wrap items-end gap-3"><Field label="Mois"><input type="month" className={inputCls} value={period} onChange={(e) => setPeriod(e.target.value)} /></Field><Button onClick={() => setConfirm(true)} disabled={!checks.data}>Clôturer jusqu&apos;à la fin de ce mois</Button></div>
      <div className="mt-3 space-y-2 text-sm">{checks.data?.length === 0 && <Badge tone="green">Contrôles terminés : rien à compléter</Badge>}{checks.data?.map((c) => <div key={c.key}><Badge tone="amber">À compléter avant</Badge> <b>{c.title}</b><div className="text-slate-600">{c.fix}</div></div>)}</div></Card>}
    <DataTable<R> loading={list.loading} rows={list.data?.closures} empty="Aucune clôture comptable." columns={[{ key: "periodEnd", label: "Clôturé jusqu'au", render: (r) => fmtDate(r.periodEnd) }, { key: "closedByName", label: "Par" }, { key: "notes", label: "Notes" },
      { key: "active", label: "État", render: (r) => r.active ? <Badge tone="green">Clôturée</Badge> : <span><Badge tone="amber">Rouverte</Badge> <span className="text-xs text-slate-500">{r.reopenedByName} : {r.reopenReason}</span></span> },
      { key: "a", label: "", align: "right", render: (r) => r.active && r.periodEnd === locked && can("approvals.manage") && can("accounting.view") && <Button size="sm" variant="ghost" onClick={() => setReopen(r)}>Rouvrir</Button> }]} />
    <FormModal open={confirm} onClose={() => setConfirm(false)} title={`Clôturer jusqu'à fin ${period.split("-").reverse().join("/")}`} submitLabel="Clôturer" fields={[{ name: "notes", label: "Notes", type: "textarea", span: 2, help: checks.data?.length ? `${checks.data.length} point(s) restent à compléter : ils seront notés dans le journal d'audit.` : "Tous les contrôles sont faits." }]} onSubmit={async (v) => { await api("/accounting/closures", { body: { ...v, period } }); toast("Période clôturée"); list.reload(); }} />
    <FormModal open={!!reopen} onClose={() => setReopen(null)} title="Rouvrir la période" submitLabel="Rouvrir" fields={[{ name: "reason", label: "Motif", required: true, span: 2, help: "Le motif et votre nom restent dans l'historique. Pensez à clôturer de nouveau." }]} onSubmit={async (v) => { await api(`/accounting/closures/${reopen!.id}/reopen`, { body: v }); toast("Période rouverte"); list.reload(); }} />
  </div>;
}
