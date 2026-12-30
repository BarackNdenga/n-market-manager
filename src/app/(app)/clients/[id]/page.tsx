"use client";
import { use, useState } from "react";
import Link from "next/link";
import { ArrowLeft, HandCoins } from "lucide-react";
import { api, newKey, useApi, useCan, useToast } from "@/lib/client";
import { Button, Card, DataTable, Dl, ErrorBox, FormModal, Kpi, PageHeader, Spinner, StatusBadge } from "@/components/ui";
import { CUSTOMER_TYPE_LABELS, fmtDate, fmtMoney, PAYMENT_METHODS } from "@/lib/format";

type D = { customer: Record<string, string>; sales: Record<string, string>[]; payments: Record<string, string>[]; balanceUsd: number };
type Acc = { id: string; name: string; currency: string; type: string }[];

export default function CustomerDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data, error, reload } = useApi<D>(`/customers/${id}`);
  const accounts = useApi<Acc>("/finance/accounts");
  const can = useCan(); const toast = useToast();
  const [pay, setPay] = useState(false);
  const [key] = useState(newKey);
  if (error) return <ErrorBox message={error} />;
  if (!data) return <Spinner />;
  const c = data.customer;
  return (
    <div>
      <Link href="/clients" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-navy-900"><ArrowLeft className="h-4 w-4" />Clients</Link>
      <PageHeader title={c.name} subtitle={`${c.code} · ${c.phone ?? "pas de téléphone"}`} actions={can("sales.create") && data.balanceUsd > 0 && <Button onClick={() => setPay(true)}><HandCoins className="h-4 w-4" />Encaisser un règlement</Button>} />
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Kpi label="Solde dû" value={fmtMoney(data.balanceUsd)} tone={data.balanceUsd > 0 ? "bad" : "good"} />
        <Kpi label="Plafond de crédit" value={Number(c.creditLimit) > 0 ? fmtMoney(c.creditLimit) : "Illimité"} />
        <Kpi label="Achats" value={String(data.sales.filter((s) => s.status === "validated").length)} />
        <Kpi label="Paiements" value={String(data.payments.filter((p) => p.status === "validated").length)} />
      </div>
      <Card title="Coordonnées" className="mb-4"><Dl items={[["E-mail", c.email], ["Adresse", c.address], ["WhatsApp", c.whatsapp], ["Type", c.type === "other" ? c.typeLabel : CUSTOMER_TYPE_LABELS[c.type]], ["Notes", c.notes]]} /></Card>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Historique des achats" pad={false}><div className="p-3"><DataTable rows={data.sales} onRowClick={(s) => (window.location.href = `/ventes/${s.id}`)} columns={[
          { key: "sale_date", label: "Date", render: (s) => fmtDate(s.sale_date) }, { key: "n", label: "Facture", render: (s) => s.invoice_number ?? s.number },
          { key: "total", label: "Total", align: "right", render: (s) => fmtMoney(s.total, s.currency) }, { key: "balance", label: "Reste", align: "right", render: (s) => fmtMoney(s.balance, s.currency) },
          { key: "status", label: "Statut", render: (s) => <StatusBadge status={s.status} /> }]} /></div></Card>
        <Card title="Historique des paiements" pad={false}><div className="p-3"><DataTable rows={data.payments} columns={[
          { key: "payment_date", label: "Date", render: (p) => fmtDate(p.payment_date) }, { key: "reference", label: "Reçu" },
          { key: "amount", label: "Montant", align: "right", render: (p) => fmtMoney(p.amount, p.currency) }, { key: "method", label: "Mode", render: (p) => PAYMENT_METHODS[p.method] ?? p.method },
          { key: "status", label: "Statut", render: (p) => <StatusBadge status={p.status === "validated" ? "validated" : "cancelled"} /> }]} /></div></Card>
      </div>
      <FormModal open={pay} onClose={() => setPay(false)} title="Règlement client" submitLabel="Encaisser"
        fields={[{ name: "accountId", label: "Compte encaissé", type: "select", required: true, options: (accounts.data ?? []).map((a) => ({ value: a.id, label: `${a.name} (${a.currency})` })) },
          { name: "amount", label: "Montant reçu (devise du compte)", type: "number", required: true, help: "Imputé aux factures les plus anciennes" },
          { name: "method", label: "Mode de paiement", type: "select", options: Object.entries(PAYMENT_METHODS).filter(([k]) => k !== "credit").map(([value, label]) => ({ value, label })) }]}
        onSubmit={async (v) => { await api(`/customers/${id}/payments`, { body: { ...v, idempotencyKey: key } }); toast("Règlement enregistré"); reload(); }} />
    </div>
  );
}
