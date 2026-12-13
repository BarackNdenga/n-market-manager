"use client";
import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useApi, qstr } from "@/lib/client";
import { DataTable, PageHeader, Select, Spinner, StatusBadge } from "@/components/ui";
import { fmtDate, fmtNum } from "@/lib/format";

type R = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
function Inner() {
  const router = useRouter(); const sp = useSearchParams();
  const [status, setStatus] = useState("");
  const { data, loading } = useApi<R[]>(`/traceability/lots${qstr({ search: sp.get("search"), status })}`);
  return (
    <div>
      <PageHeader title="Traçabilité" subtitle="Fournisseur → matières premières → production → lot fini → stock → livraison → client" />
      <DataTable<R> loading={loading} rows={data} searchKeys={["lotNumber", "productName", "supplierLotRef", "supplierName"]} onRowClick={(r) => router.push(`/tracabilite/${r.id}`)}
        toolbar={<Select value={status} onChange={setStatus} placeholder="Toutes les qualités" options={["approved", "pending", "quarantine", "rejected"].map((v) => ({ value: v, label: ({ approved: "Approuvé", pending: "En attente de contrôle", quarantine: "Quarantaine", rejected: "Rejeté" } as R)[v] }))} />}
        columns={[{ key: "lotNumber", label: "Lot", render: (r) => <span className="font-medium text-navy-900">{r.lotNumber}</span> }, { key: "productName", label: "Produit" },
          { key: "kind", label: "Origine", render: (r) => ({ supplier: "Fournisseur", production: "Production", adjustment: "Ajustement" } as R)[r.kind], hideOnMobile: true }, { key: "supplierLotRef", label: "Lot fournisseur", hideOnMobile: true },
          { key: "receivedAt", label: "Date", render: (r) => fmtDate(r.receivedAt) }, { key: "expiryDate", label: "Péremption", render: (r) => fmtDate(r.expiryDate), hideOnMobile: true },
          { key: "balance", label: "Restant", align: "right", render: (r) => `${fmtNum(r.balance)} ${r.unit}` }, { key: "qualityStatus", label: "Qualité", render: (r) => <StatusBadge status={r.qualityStatus} /> }]} />
    </div>
  );
}
export default function TraceabilityPage() { return <Suspense fallback={<Spinner />}><Inner /></Suspense>; }
