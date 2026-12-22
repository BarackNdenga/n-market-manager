"use client";
import { useState } from "react";
import { HandCoins, Plus, Send, Wallet } from "lucide-react";
import { api, useApi, useCan, useToast } from "@/lib/client";
import { Button, DataTable, FormModal, Kpi, PageHeader } from "@/components/ui";
import { fmtMoney, fmtNum } from "@/lib/format";

type R = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export default function MarketeursPage() {
  const can = useCan(); const toast = useToast();
  const data = useApi<R[]>("/marketers"); const team = useApi<R[]>("/team"); const products = useApi<R[]>("/products?kind=finished"); const accounts = useApi<R[]>("/finance/accounts");
  const [modal, setModal] = useState<"config" | "delivery" | "settlement" | null>(null);
  const rows = data.data ?? []; const manage = can("marketers.manage");
  const reload = () => data.reload();
  const active = rows.filter((r) => r.active);
  const revenue = active.reduce((s, r) => s + Number(r.revenue_usd ?? 0), 0);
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
      { key: "commission_type", label: "Commission", render: (r) => r.commission_type === "percentage" ? `${r.commission_value}% encaissé` : r.commission_type === "fixed_unit" ? `${fmtMoney(r.commission_value)} / unité` : `Écart prix de base (${fmtMoney(r.base_price)})` },
      { key: "commission_due", label: "Commission due", align: "right", render: (r) => <b className="text-amber-600">{fmtMoney(r.commission_due)}</b> },
      { key: "settled", label: "Déjà payé", align: "right", render: (r) => fmtMoney(r.settled) },
    ]} />
    <FormModal open={modal === "config"} onClose={() => setModal(null)} title="Configurer un marketeur" fields={[{ name: "userId", label: "Utilisateur marketeur", type: "select", required: true, options: teamOptions }, { name: "commissionType", label: "Méthode de commission", type: "select", required: true, options: [{ value: "percentage", label: "% sur montants encaissés" }, { value: "fixed_unit", label: "Montant fixe par unité" }, { value: "base_price_gap", label: "Écart avec prix de base" }] }, { name: "commissionValue", label: "Valeur de commission", type: "number", required: true }, { name: "basePrice", label: "Prix de base (si écart)", type: "number" }, { name: "stockLimit", label: "Plafond de marchandise ($)", type: "number" }]} onSubmit={async (v) => { await api("/marketers", { body: v }); toast("Marketeur configuré"); reload(); }} />
    <FormModal open={modal === "delivery"} onClose={() => setModal(null)} title="Remettre du stock" fields={[{ name: "marketerId", label: "Marketeur", type: "select", required: true, options: marketerOptions }, { name: "productId", label: "Produit", type: "select", required: true, options: productOptions }, { name: "qty", label: "Quantité", type: "number", required: true, min: 0.001 }, { name: "date", label: "Date", type: "date" }, { name: "notes", label: "Observations", type: "textarea" }]} onSubmit={async (v) => { await api("/marketers/deliveries", { body: { ...v, items: [{ productId: v.productId, qty: v.qty }], idempotencyKey: crypto.randomUUID() } }); toast("Remise enregistrée : le stock du marketeur est disponible"); reload(); }} />
    <FormModal open={modal === "settlement"} onClose={() => setModal(null)} title="Payer une commission" fields={[{ name: "marketerId", label: "Marketeur", type: "select", required: true, options: marketerOptions }, { name: "accountId", label: "Compte débité", type: "select", required: true, options: accountOptions }, { name: "amount", label: "Montant", type: "number", required: true, min: 0.01 }, { name: "date", label: "Date", type: "date" }, { name: "notes", label: "Référence / note", type: "textarea" }]} onSubmit={async (v) => { await api("/marketers/settlements", { body: v }); toast("Commission payée et enregistrée dans la trésorerie"); reload(); }} />
    <span className="hidden">{fmtNum(revenue)}</span>
  </div>;
}
