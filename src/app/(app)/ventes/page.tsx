"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import { useApi, qstr } from "@/lib/client";
import { useCan } from "@/lib/client";
import { Button, DataTable, DateRange, PageHeader, Select, StatusBadge } from "@/components/ui";
import { fmtDate, fmtMoney, STATUS_LABELS } from "@/lib/format";

type S = Record<string, string>;
export default function SalesPage() {
  const router = useRouter(); const can = useCan();
  const [status, setStatus] = useState("");
  const [r, setR] = useState({ from: "", to: "" });
  const { data, loading } = useApi<S[]>(`/sales${qstr({ status, ...r })}`);
  return (
    <div>
      <PageHeader title="Ventes" subtitle="Factures, commandes, encaissements, retours" actions={can("sales.create") && <Link href="/ventes/nouvelle"><Button><Plus className="h-4 w-4" />Nouvelle vente</Button></Link>} />
      <DataTable<S> loading={loading} rows={data} searchKeys={["number", "invoice_number", "customer_name"]} onRowClick={(s) => router.push(`/ventes/${s.id}`)}
        toolbar={<><Select value={status} onChange={setStatus} placeholder="Tous les statuts" options={["quote", "order", "validated", "cancelled"].map((v) => ({ value: v, label: STATUS_LABELS[v] }))} /><DateRange from={r.from} to={r.to} onChange={(from, to) => setR({ from, to })} /></>}
        columns={[
          { key: "sale_date", label: "Date", render: (s) => fmtDate(s.sale_date) },
          { key: "number", label: "N°", render: (s) => <div><div className="font-medium text-navy-900">{s.invoice_number ?? s.number}</div>{s.invoice_number && <div className="text-xs text-slate-500">{s.number}</div>}</div> },
          { key: "customer_name", label: "Client", render: (s) => s.customer_name ?? "Comptoir", hideOnMobile: true },
          { key: "pos_name", label: "Point de vente", render: (s) => s.pos_name ?? "Entrepôt", hideOnMobile: true },
          { key: "total", label: "Total", align: "right", render: (s) => fmtMoney(s.total, s.currency) },
          { key: "paid", label: "Payé", align: "right", render: (s) => fmtMoney(s.paid, s.currency), hideOnMobile: true },
          { key: "balance", label: "Reste", align: "right", render: (s) => <span className={Number(s.balance) > 0 ? "font-semibold text-red-600" : ""}>{fmtMoney(s.balance, s.currency)}</span> },
          { key: "status", label: "Statut", render: (s) => <StatusBadge status={s.status} /> },
        ]} />
    </div>
  );
}
