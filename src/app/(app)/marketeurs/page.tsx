"use client";
import { useState } from "react";
import { Ban, HandCoins, Pencil, Plus, Send, Wallet } from "lucide-react";
import { api, useApi, useCan, useToast } from "@/lib/client";
import { Button, Card, ConfirmDialog, cx, DataTable, ErrorBox, FormModal, inputCls, Kpi, Modal, PageHeader, Spinner, StatusBadge, type FieldDef } from "@/components/ui";
import { fmtDate, fmtMoney, fmtNum } from "@/lib/format";

type R = Record<string, any>;  

const RULE_FIELDS: FieldDef[] = [
  { name: "commissionType", label: "Méthode de commission", type: "select", options: [{ value: "percentage", label: "% sur montants encaissés" }, { value: "fixed_unit", label: "Montant fixe par unité" }, { value: "base_price_gap", label: "Écart avec prix de base" }], help: "Vide = réglage par défaut de l'entreprise" },
  { name: "commissionValue", label: "Valeur de commission", type: "number", min: 0 }, { name: "basePrice", label: "Prix de base (si écart)", type: "number", min: 0 }, { name: "stockLimit", label: "Plafond de marchandise ($)", type: "number", min: 0 },
  { name: "monthlyTarget", label: "Objectif de vente du mois ($)", type: "number", min: 0, help: "0 = aucun objectif" },
];

export default function MarketeursPage() {
  const can = useCan(); const toast = useToast();
  const data = useApi<R[]>("/marketers"); const team = useApi<R[]>("/team"); const products = useApi<R[]>("/products?kind=finished"); const accounts = useApi<R[]>("/finance/accounts");
  const settlements = useApi<R[]>("/marketers/settlements"); const [edit, setEdit] = useState<R | null>(null); const [cancel, setCancel] = useState<R | null>(null);
  const [statement, setStatement] = useState<string | null>(null); const [modal, setModal] = useState<"config" | "delivery" | "settlement" | null>(null);
  const rows = data.data ?? []; const manage = can("marketers.manage");
  const reload = () => { data.reload(); settlements.reload(); };
  const active = rows.filter((r) => r.active);
  const stock = active.reduce((s, r) => s + Number(r.stock_value ?? 0), 0);
  const marketerOptions = active.map((r) => ({ value: r.id, label: r.name }));
  const productOptions = (products.data ?? []).map((p) => ({ value: p.id, label: `${p.name} (${p.unit})` }));
  const accountOptions = (accounts.data ?? []).filter((a) => a.active).map((a) => ({ value: a.id, label: `${a.name} (${a.currency})` }));
  const teamOptions = (team.data ?? []).filter((u) => u.role === "marketer").map((u) => ({ value: u.id, label: u.name }));
  return <div>
    <PageHeader title="Marketeurs" subtitle="Stock confié, ventes encaissées et commissions calculées sans ressaisie" actions={manage && <><Button onClick={() => setModal("config")}><Plus className="h-4 w-4" />Configurer</Button><Button variant="secondary" onClick={() => setModal("delivery")}><Send className="h-4 w-4" />Remettre du stock</Button><Button variant="secondary" onClick={() => setModal("settlement")}><HandCoins className="h-4 w-4" />Payer une commission</Button></>} />
    <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-3"><Kpi label="Marketeurs actifs" value={active.length} /><Kpi label="Stock confié (coût)" value={fmtMoney(stock)} icon={<Wallet className="h-4 w-4" />} /><Kpi label="CA encaissé (USD)" value={fmtMoney(active.reduce((s, r) => s + Number(r.collected_usd ?? 0), 0))} /></div>
    <DataTable<R> rows={rows} loading={data.loading} searchKeys={["name"]} columns={[
      { key: "name", label: "Marketeur", render: (r) => <span className="font-medium text-navy-900">{r.name}</span> },
      { key: "stock_value", label: "Stock confié", align: "right", render: (r) => fmtMoney(r.stock_value) },
      { key: "revenue_usd", label: "CA", align: "right", render: (r) => fmtMoney(r.revenue_usd) },
      { key: "collected_usd", label: "Encaissé", align: "right", render: (r) => fmtMoney(r.collected_usd) },
      { key: "target_pct", label: "Objectif du mois", render: (r) => r.target_pct == null ? "—" : <div className="min-w-28"><div className="text-xs">{fmtMoney(r.month_revenue)} sur {fmtMoney(r.monthly_target)} ({r.target_pct} %)</div><div className="mt-1 h-1.5 rounded bg-slate-200"><div className={cx("h-1.5 rounded", r.target_pct >= 100 ? "bg-emerald-600" : "bg-navy-700")} style={{ width: `${Math.max(0, Math.min(100, r.target_pct))}%` }} /></div></div> },
      { key: "commission_type", label: "Commission", render: (r) => r.commission_type === "percentage" ? `${r.commission_value}% encaissé` : r.commission_type === "fixed_unit" ? `${fmtMoney(r.commission_value)} / unité` : `Écart prix de base (${fmtMoney(r.base_price)})` },
      { key: "commission_due", label: "Commission acquise", align: "right", render: (r) => fmtMoney(r.commission_due), hideOnMobile: true },
      { key: "settled", label: "Déjà payé", align: "right", render: (r) => fmtMoney(r.settled), hideOnMobile: true },
      { key: "commission_remaining", label: "Reste à payer", align: "right", render: (r) => <b className={r.commission_remaining < 0 ? "text-red-600" : "text-amber-600"}>{fmtMoney(r.commission_remaining)}</b> },
      { key: "a", label: "", render: (r) => <div className="flex justify-end gap-1"><Button size="sm" variant="secondary" onClick={() => setStatement(r.id)}>Relevé</Button>{manage && <Button size="sm" variant="ghost" aria-label={`Modifier la règle de ${r.name}`} onClick={() => setEdit(r)}><Pencil className="h-4 w-4" /></Button>}</div> },
    ]} />
    <h2 className="mb-2 mt-6 text-sm font-semibold text-navy-900">Commissions versées</h2>
    <DataTable<R> rows={settlements.data} loading={settlements.loading} empty="Aucun versement." columns={[
      { key: "settlement_date", label: "Date", render: (r) => fmtDate(String(r.settlement_date).slice(0, 10)) }, { key: "marketer_name", label: "Marketeur" }, { key: "account_name", label: "Compte", hideOnMobile: true },
      { key: "amount", label: "Montant", align: "right", render: (r) => fmtMoney(r.amount, r.currency) }, { key: "status", label: "Statut", render: (r) => <StatusBadge status={r.status} /> },
      { key: "a", label: "", render: (r) => manage && r.status === "validated" && <Button size="sm" variant="ghost" aria-label="Annuler le versement" onClick={() => setCancel(r)}><Ban className="h-4 w-4" /></Button> },
    ]} />
    <FormModal open={!!edit} onClose={() => setEdit(null)} title={`Règle de ${edit?.name ?? ""} (ventes à venir)`} initial={edit ? { commissionType: edit.commission_type, commissionValue: Number(edit.commission_value), basePrice: Number(edit.base_price), stockLimit: Number(edit.stock_limit), monthlyTarget: Number(edit.monthly_target) } : {}} fields={RULE_FIELDS} onSubmit={async (v) => { await api(`/marketers/${edit!.id}`, { method: "PATCH", body: v }); toast("Règle modifiée : les ventes passées gardent l'ancienne"); reload(); }} />
    <ConfirmDialog open={!!cancel} onClose={() => setCancel(null)} danger title="Annuler ce versement" reasonLabel="Motif de l'annulation" message="La somme revient sur le compte et la commission redevient due. Le versement d'origine reste visible." onConfirm={async (reason) => { await api(`/marketers/settlements/${cancel!.id}/cancel`, { body: { reason } }); toast("Versement annulé"); reload(); }} />
    <FormModal open={modal === "config"} onClose={() => setModal(null)} title="Configurer un marketeur" fields={[{ name: "userId", label: "Utilisateur marketeur", type: "select", required: true, options: teamOptions }, ...RULE_FIELDS]} onSubmit={async (v) => { await api("/marketers", { body: v }); toast("Marketeur configuré"); reload(); }} />
    <FormModal open={modal === "delivery"} onClose={() => setModal(null)} title="Remettre du stock" fields={[{ name: "marketerId", label: "Marketeur", type: "select", required: true, options: marketerOptions }, { name: "productId", label: "Produit", type: "select", required: true, options: productOptions }, { name: "qty", label: "Quantité", type: "number", required: true, min: 0.001 }, { name: "date", label: "Date", type: "date" }, { name: "notes", label: "Observations", type: "textarea" }]} onSubmit={async (v, idempotencyKey) => { await api("/marketers/deliveries", { body: { ...v, items: [{ productId: v.productId, qty: v.qty }], idempotencyKey } }); toast("Remise enregistrée : le stock du marketeur est disponible"); reload(); }} />
    <FormModal open={modal === "settlement"} onClose={() => setModal(null)} title="Payer une commission" fields={[{ name: "marketerId", label: "Marketeur", type: "select", required: true, options: marketerOptions }, { name: "accountId", label: "Compte débité", type: "select", required: true, options: accountOptions }, { name: "amount", label: "Montant", type: "number", required: true, min: 0.01 }, { name: "date", label: "Date", type: "date" }, { name: "notes", label: "Référence / note", type: "textarea" }]} onSubmit={async (v, idempotencyKey) => { await api("/marketers/settlements", { body: { ...v, idempotencyKey } }); toast("Commission payée et enregistrée dans la trésorerie"); reload(); }} />
    {statement && <Statement id={statement} manage={manage} products={productOptions} onClose={() => { setStatement(null); reload(); }} />}
  </div>;
}

/** Stock confié expliqué produit par produit, et commissions propres à certains produits. */
function Statement({ id, manage, products, onClose }: { id: string; manage: boolean; products: { value: string; label: string }[]; onClose: () => void }) {
  const toast = useToast(); const { data, reload } = useApi<{ summary: R; rates: R[]; products: R[] }>(`/marketers/${id}/statement`); const [rates, setRates] = useState<R[] | null>(null); const [err, setErr] = useState("");
  const list = rates ?? data?.rates ?? []; const set = (i: number, patch: R) => setRates(list.map((r, k) => (k === i ? { ...r, ...patch } : r))); const n = (key: string, label: string) => ({ key, label, align: "right" as const, render: (r: R) => fmtNum(r[key]) });
  const save = async () => { setErr(""); try { await api(`/marketers/${id}/product-rates`, { method: "PUT", body: { rates: list.map((r) => ({ productId: r.productId, commissionType: r.commissionType, commissionValue: Number(r.commissionValue) })) } }); toast("Commissions par produit enregistrées"); setRates(null); reload(); } catch (e) { setErr((e as Error).message); } };
  return <Modal open onClose={onClose} wide title={`Relevé de ${data?.summary.name ?? ""}`}>{!data ? <Spinner /> : <div className="space-y-4">
    <Card title="Stock confié"><DataTable<R> rows={data.products} empty="Aucun stock confié." columns={[{ key: "name", label: "Produit" }, n("delivered", "Remis"), n("sold", "Vendu"), n("returnedByCustomers", "Rendu par les clients"), n("other", "Autres mouvements"), { key: "remaining", label: "Reste attendu", align: "right", render: (r) => <b>{fmtNum(r.remaining)} {r.unit}</b> }, { key: "value", label: "Valeur (coût)", align: "right", render: (r) => fmtMoney(r.value) }]} />
      <p className="mt-2 text-xs text-slate-500">Comptez le stock avec cette personne. En cas d&apos;écart, corrigez-le par un inventaire de son emplacement dans Stocks.</p></Card>
    <Card title="Commission propre à un produit" actions={manage && <Button size="sm" variant="secondary" onClick={() => setRates([...list, { productId: "", commissionType: "percentage", commissionValue: "" }])}><Plus className="h-4 w-4" />Produit</Button>}>
      <p className="mb-2 text-sm text-slate-600">Elle remplace la règle générale pour ce produit, sur les ventes à venir. Les ventes déjà faites gardent leur règle.</p>
      {!list.length && <p className="text-sm text-slate-500">Aucune : la règle générale s&apos;applique à tous les produits.</p>}
      <div className="space-y-2">{list.map((r, i) => <div key={i} className="grid grid-cols-2 gap-2 sm:grid-cols-[1fr_11rem_7rem_auto]"><select aria-label="Produit" disabled={!manage} className={inputCls} value={r.productId} onChange={(e) => set(i, { productId: e.target.value })}><option value="">Choisir…</option>{products.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}</select>
        <select aria-label="Méthode" disabled={!manage} className={inputCls} value={r.commissionType} onChange={(e) => set(i, { commissionType: e.target.value })}><option value="percentage">% encaissé</option><option value="fixed_unit">$ par unité</option></select><input aria-label="Valeur" disabled={!manage} type="number" min="0" step="any" className={inputCls} value={r.commissionValue} onChange={(e) => set(i, { commissionValue: e.target.value })} />
        {manage && <Button size="sm" variant="ghost" onClick={() => setRates(list.filter((_, k) => k !== i))}>Retirer</Button>}</div>)}</div>
      {err && <div className="mt-2"><ErrorBox message={err} /></div>}{manage && rates && <Button className="mt-3" onClick={save}>Enregistrer</Button>}</Card></div>}</Modal>;
}
