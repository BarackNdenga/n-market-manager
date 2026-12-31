"use client";
import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import { ArrowLeftRight, Ban, Lock, Plus, TrendingDown, TrendingUp } from "lucide-react";
import { api, qstr, useApi, useCan, useToast } from "@/lib/client";
import { Badge, Button, ConfirmDialog, DataTable, DateRange, FormModal, Kpi, PageHeader, Select, Spinner, StatusBadge, Tabs } from "@/components/ui";
import { BudgetTab, ForecastTab } from "@/components/planning";
import { FIN_KIND_LABELS, ACCOUNT_TYPES, EXPENSE_CATEGORIES, fmtDate, fmtMoney, fmtNum } from "@/lib/format";

type R = Record<string, any>;  

export default function FinancePage() { return <Suspense fallback={<Spinner />}><Finance /></Suspense>; }

function Finance() {
  const can = useCan(); const toast = useToast();
  const [tab, setTab] = useState(useSearchParams().get("tab") ?? "accounts"); const [range, setRange] = useState({ from: "", to: "" }); const [acc, setAcc] = useState(""); const [cat, setCat] = useState("");
  const [expenseAccount, setExpenseAccount] = useState(""); const [expenseStatus, setExpenseStatus] = useState(""); const [expenseCreator, setExpenseCreator] = useState("");
  const accounts = useApi<R[]>("/finance/accounts");
  const team = useApi<R[]>("/team");
  const tx = useApi<R[]>(tab === "tx" ? `/finance/transactions${qstr({ ...range, accountId: acc })}` : null);
  const expenses = useApi<R[]>(tab === "expenses" ? `/finance/expenses${qstr({ ...range, category: cat, accountId: expenseAccount, status: expenseStatus, createdBy: expenseCreator })}` : null);
  const closures = useApi<R[]>(tab === "closures" ? "/finance/closures" : null);
  const recv = useApi<R[]>(tab === "debts" ? "/finance/receivables" : null); const pay = useApi<R[]>(tab === "debts" ? "/finance/payables" : null);
  const [modal, setModal] = useState<"expense" | "income" | "transfer" | "account" | "closure" | null>(null); const [cancel, setCancel] = useState<R | null>(null);
  const manage = can("finance.manage");
  const ao = (accounts.data ?? []).filter((a) => a.active).map((a) => ({ value: a.id, label: `${a.name} (${a.currency})` }));
  const refresh = () => { accounts.reload(); tx.reload(); expenses.reload(); closures.reload(); };
  const sum = (t: string) => (accounts.data ?? []).filter((a) => a.type === t).reduce((s, a) => s + a.balanceUsd, 0);
  return (
    <div>
      <PageHeader title="Finances et caisse" subtitle="Caisses, banques, Mobile Money, dépenses, recettes, transferts internes et clôtures" actions={<>
        {manage && <Button onClick={() => setModal("expense")}><TrendingDown className="h-4 w-4" />Dépense</Button>}
        {manage && <Button variant="secondary" onClick={() => setModal("income")}><TrendingUp className="h-4 w-4" />Recette</Button>}
        {manage && <Button variant="secondary" onClick={() => setModal("transfer")}><ArrowLeftRight className="h-4 w-4" />Transfert interne</Button>}
        {can("finance.close") && <Button variant="secondary" onClick={() => setModal("closure")}><Lock className="h-4 w-4" />Clôture</Button>}</>} />
      <div className="mb-4 grid grid-cols-3 gap-3"><Kpi label="Caisses (USD)" value={fmtMoney(sum("cash"))} /><Kpi label="Banques (USD)" value={fmtMoney(sum("bank"))} /><Kpi label="Mobile Money (USD)" value={fmtMoney(sum("mobile_money"))} /></div>
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "accounts", label: "Comptes" }, { id: "tx", label: "Transactions" }, { id: "expenses", label: "Dépenses" }, { id: "expense-categories", label: "Catégories" }, { id: "debts", label: "Créances et dettes" }, { id: "budget", label: "Budget" }, { id: "forecast", label: "Prévisions" }, { id: "closures", label: "Clôtures" }]} />
      {tab === "accounts" && <>{manage && <div className="mb-3"><Button variant="secondary" onClick={() => setModal("account")}><Plus className="h-4 w-4" />Nouveau compte</Button></div>}
        <DataTable<R> loading={accounts.loading} rows={accounts.data} columns={[{ key: "name", label: "Compte", render: (a) => <span className="font-medium text-navy-900">{a.name}</span> }, { key: "type", label: "Type", render: (a) => ACCOUNT_TYPES[a.type] }, { key: "currency", label: "Devise" },
          { key: "openingBalance", label: "Solde d'ouverture", align: "right", render: (a) => fmtMoney(a.openingBalance, a.currency), hideOnMobile: true }, { key: "balance", label: "Solde actuel", align: "right", render: (a) => <b>{fmtMoney(a.balance, a.currency)}</b> },
          { key: "balanceUsd", label: "Équivalent USD", align: "right", render: (a) => fmtMoney(a.balanceUsd), hideOnMobile: true }]} /></>}
      {tab === "tx" && <DataTable<R> loading={tx.loading} rows={tx.data} searchKeys={["reference", "description"]} toolbar={<><Select value={acc} onChange={setAcc} placeholder="Tous les comptes" options={ao} /><DateRange from={range.from} to={range.to} onChange={(from, to) => setRange({ from, to })} /></>} columns={[
        { key: "tx_date", label: "Date", render: (r) => fmtDate(r.tx_date) }, { key: "reference", label: "Référence" }, { key: "account_name", label: "Compte", hideOnMobile: true }, { key: "kind", label: "Nature", render: (r) => FIN_KIND_LABELS[r.kind] ?? r.kind },
        { key: "description", label: "Description", hideOnMobile: true }, { key: "amount", label: "Montant", align: "right", render: (r) => <span className={Number(r.amount) < 0 ? "text-red-600" : "text-emerald-600"}>{fmtMoney(r.amount, r.currency)}</span> }]} />}
      {tab === "expenses" && <DataTable<R> loading={expenses.loading} rows={expenses.data} searchKeys={["reference", "description"]} toolbar={<><Select value={cat} onChange={setCat} placeholder="Toutes les catégories" options={Object.entries(EXPENSE_CATEGORIES).map(([value, label]) => ({ value, label }))} /><Select value={expenseAccount} onChange={setExpenseAccount} placeholder="Tous les comptes" options={ao} /><Select value={expenseStatus} onChange={setExpenseStatus} placeholder="Tous les statuts" options={[{ value: "validated", label: "Validées" }, { value: "cancelled", label: "Annulées" }]} /><Select value={expenseCreator} onChange={setExpenseCreator} placeholder="Tous les créateurs" options={(team.data ?? []).map((u) => ({ value: u.id, label: u.name }))} /><DateRange from={range.from} to={range.to} onChange={(from, to) => setRange({ from, to })} /></>} columns={[
        { key: "expense_date", label: "Date", render: (r) => fmtDate(r.expense_date) }, { key: "reference", label: "Référence" }, { key: "category", label: "Catégorie", render: (r) => EXPENSE_CATEGORIES[r.category] }, { key: "description", label: "Description", hideOnMobile: true },
        { key: "production_related", label: "Imputée prod.", render: (r) => (r.production_related ? <Badge tone="blue">Oui</Badge> : "—"), hideOnMobile: true }, { key: "amount", label: "Montant", align: "right", render: (r) => fmtMoney(r.amount, r.currency) },
        { key: "status", label: "Statut", render: (r) => <StatusBadge status={r.status} /> }, { key: "a", label: "", render: (r) => can("finance.cancel") && r.status === "validated" && <Button size="sm" variant="ghost" onClick={() => setCancel(r)} aria-label="Annuler"><Ban className="h-4 w-4" /></Button> }]} />}
      {tab === "expense-categories" && <DataTable<{ id: string; category: string; label: string }> rows={Object.entries(EXPENSE_CATEGORIES).map(([category, label]) => ({ id: category, category, label }))} searchKeys={["category", "label"]} columns={[{ key: "category", label: "Code" }, { key: "label", label: "Catégorie" }]} />}
      {tab === "debts" && <div className="grid gap-4 lg:grid-cols-2">
        <div><h3 className="mb-2 text-sm font-semibold text-navy-900">Créances clients</h3><DataTable<R> loading={recv.loading} rows={recv.data} columns={[{ key: "name", label: "Client" }, { key: "phone", label: "Téléphone", render: (r) => r.phone ?? "—" }, { key: "invoices", label: "Factures", align: "right" }, { key: "oldest", label: "Plus ancienne", render: (r) => fmtDate(String(r.oldest).slice(0, 10)) }, { key: "balance", label: "Solde dû", align: "right", render: (r) => <b className="text-red-600">{fmtMoney(r.balance, r.currency)}</b> }]} /></div>
        <div><h3 className="mb-2 text-sm font-semibold text-navy-900">Dettes fournisseurs</h3><DataTable<R> loading={pay.loading} rows={pay.data} columns={[{ key: "supplier_name", label: "Fournisseur" }, { key: "number", label: "Facture" }, { key: "due_date", label: "Échéance", render: (r) => <span className={r.due_date && new Date(r.due_date) < new Date() ? "font-semibold text-red-600" : ""}>{fmtDate(String(r.due_date).slice(0, 10))}</span> }, { key: "balance", label: "Reste à payer", align: "right", render: (r) => <b className="text-amber-600">{fmtMoney(r.balance, r.currency)}</b> }]} /></div></div>}
      {tab === "budget" && <BudgetTab />}
      {tab === "forecast" && <ForecastTab />}
      {tab === "closures" && <DataTable<R> loading={closures.loading} rows={closures.data} columns={[{ key: "closure_date", label: "Date", render: (r) => fmtDate(r.closure_date) }, { key: "account_name", label: "Compte" }, ...([["opening", "Ouverture"], ["inflows", "Encaissements"], ["outflows", "Décaissements"], ["transfersIn", "Transferts reçus"], ["transfersOut", "Transferts envoyés"]] as const).map(([key, label]) => ({ key, label, align: "right" as const, hideOnMobile: true, render: (r: R) => fmtMoney(r[key], r.currency) })), { key: "expected_balance", label: "Théorique", align: "right", render: (r) => fmtMoney(r.expected_balance, r.currency) }, { key: "counted_balance", label: "Compté", align: "right", render: (r) => fmtMoney(r.counted_balance, r.currency) },
        { key: "difference", label: "Écart", align: "right", render: (r) => <span className={Number(r.difference) !== 0 ? "font-semibold text-red-600" : ""}>{fmtMoney(r.difference, r.currency)}</span> }, { key: "notes", label: "Observations" }]} />}

      <FormModal open={modal === "expense"} onClose={() => setModal(null)} title="Enregistrer une dépense" submitLabel="Valider la dépense"
        fields={[{ name: "category", label: "Catégorie", type: "select", required: true, options: Object.entries(EXPENSE_CATEGORIES).map(([value, label]) => ({ value, label })) }, { name: "accountId", label: "Payée depuis", type: "select", required: true, options: ao }, { name: "amount", label: "Montant (devise du compte)", type: "number", required: true }, { name: "date", label: "Date", type: "date" },
          { name: "description", label: "Description", required: true, span: 2 }, { name: "productionRelated", label: "Charge imputable à la production (déjà incluse dans le coût de revient des lots)", type: "checkbox" }, { name: "receiptRef", label: "Référence du justificatif", help: "Reçu ou facture ; obligatoire au-dessus du seuil fixé dans les paramètres" }]}
        onSubmit={async (v, idempotencyKey) => { await api("/finance/expenses", { body: { ...v, idempotencyKey } }); toast("Dépense validée : trésorerie diminuée"); refresh(); }} />
      <FormModal open={modal === "income"} onClose={() => setModal(null)} title="Enregistrer une recette (hors vente)" fields={[{ name: "accountId", label: "Compte crédité", type: "select", required: true, options: ao }, { name: "amount", label: "Montant", type: "number", required: true }, { name: "date", label: "Date", type: "date" }, { name: "category", label: "Catégorie" }, { name: "description", label: "Description", required: true, span: 2 }]}
        onSubmit={async (v, idempotencyKey) => { await api("/finance/income", { body: { ...v, idempotencyKey } }); toast("Recette enregistrée"); refresh(); }} />
      <FormModal open={modal === "transfer"} onClose={() => setModal(null)} title="Transfert interne ou change" fields={[{ name: "fromAccountId", label: "Compte source", type: "select", required: true, options: ao }, { name: "toAccountId", label: "Compte destination", type: "select", required: true, options: ao }, { name: "amount", label: "Montant sorti (devise du compte source)", type: "number", required: true }, { name: "receivedAmount", label: "Montant reçu, si la devise change", type: "number", help: "Le montant réellement reçu fixe le taux du change" }, { name: "date", label: "Date", type: "date" }, { name: "description", label: "Libellé" }, { name: "confirmRate", label: "J'ai vérifié : le taux est inhabituel mais exact", type: "checkbox" }]}
        onSubmit={async (v, idempotencyKey) => { await api("/finance/transfers", { body: { ...v, idempotencyKey } }); toast("Transfert enregistré (ni recette ni dépense)"); refresh(); }} />
      <FormModal open={modal === "account"} onClose={() => setModal(null)} title="Nouveau compte de trésorerie" initial={{ type: "cash", currency: "USD", openingBalance: 0 }} fields={[{ name: "name", label: "Nom", required: true }, { name: "type", label: "Type", type: "select", required: true, options: Object.entries(ACCOUNT_TYPES).map(([value, label]) => ({ value, label })) }, { name: "currency", label: "Devise", type: "select", required: true, options: [{ value: "USD", label: "USD" }, { value: "CDF", label: "CDF" }] }, { name: "openingBalance", label: "Solde d'ouverture", type: "number" }]}
        onSubmit={async (v) => { await api("/finance/accounts", { body: v }); toast("Compte créé"); refresh(); }} />
      <FormModal open={modal === "closure"} onClose={() => setModal(null)} title="Clôture d'un compte (jour, semaine ou mois)" submitLabel="Clôturer" fields={[{ name: "accountId", label: "Compte", type: "select", required: true, options: ao }, { name: "countedBalance", label: "Solde réellement compté", type: "number", required: true, help: "La clôture couvre tout depuis la précédente. Aucune opération ne pourra plus être saisie à cette date ou avant." }, { name: "date", label: "Date de clôture (défaut : aujourd'hui)", type: "date" }, { name: "notes", label: "Explication de l'écart éventuel", type: "textarea" }]}
        onSubmit={async (v) => { await api("/finance/closures", { body: v }); toast(`Caisse clôturée`); refresh(); }} />
      <ConfirmDialog open={!!cancel} onClose={() => setCancel(null)} danger title={`Annuler la dépense ${cancel?.reference ?? ""}`} reasonLabel="Motif de l'annulation" message="Une contre-passation est enregistrée ; la dépense d'origine reste dans l'historique." onConfirm={async (reason) => { await api(`/finance/expenses/${cancel!.id}/cancel`, { body: { reason } }); toast("Dépense annulée"); refresh(); }} />
      <span className="hidden">{fmtNum(0)}</span>
    </div>
  );
}
