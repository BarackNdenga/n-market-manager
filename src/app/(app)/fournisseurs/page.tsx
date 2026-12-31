"use client";
import { useState } from "react";
import { Plus, Pencil } from "lucide-react";
import { api, useApi, useCan, useToast } from "@/lib/client";
import { Badge, Button, Card, DataTable, FormModal, Modal, PageHeader, Spinner, StatusBadge, type FieldDef } from "@/components/ui";
import { fmtDate, fmtMoney } from "@/lib/format";

type S = { id: string; code: string; name: string; contact: string | null; phone: string | null; email: string | null; paymentTermsDays: number; payableUsd: number; active: boolean } & Record<string, unknown>;
const fields: FieldDef[] = [
  { name: "name", label: "Nom du fournisseur", required: true }, { name: "contact", label: "Personne à contacter" },
  { name: "phone", label: "Téléphone", type: "tel" }, { name: "email", label: "E-mail", type: "email" }, { name: "address", label: "Adresse", span: 2 },
  { name: "paymentTermsDays", label: "Délai de paiement (jours)", type: "number" }, { name: "notes", label: "Notes", type: "textarea" },
];
function Detail({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { data } = useApi<{ supplier: S; prices: Record<string, string>[]; invoices: Record<string, string>[]; orders: Record<string, string>[] }>(id ? `/suppliers/${id}` : null);
  return (
    <Modal open={!!id} onClose={onClose} title={data ? `Fournisseur — ${data.supplier.name}` : "Fournisseur"} wide>
      {!data ? <Spinner /> : <div className="space-y-4">
        <Card title="Historique des prix d'achat" pad={false}><div className="p-3"><DataTable rows={data.prices} columns={[{ key: "price_date", label: "Date", render: (r) => fmtDate(r.price_date) }, { key: "product_name", label: "Produit" }, { key: "price", label: "Prix unitaire", align: "right", render: (r) => fmtMoney(r.price, r.currency) }]} /></div></Card>
        <Card title="Factures" pad={false}><div className="p-3"><DataTable rows={data.invoices} columns={[{ key: "number", label: "N°" }, { key: "invoice_date", label: "Date", render: (r) => fmtDate(r.invoice_date) }, { key: "total", label: "Total", align: "right", render: (r) => fmtMoney(r.total, r.currency) }, { key: "paid", label: "Payé", align: "right", render: (r) => fmtMoney(r.paid, r.currency) }, { key: "status", label: "Statut", render: (r) => <StatusBadge status={r.status} /> }]} /></div></Card>
      </div>}
    </Modal>
  );
}
export default function SuppliersPage() {
  const can = useCan(); const toast = useToast();
  const { data, loading, reload } = useApi<S[]>("/suppliers?all=1");
  const [edit, setEdit] = useState<S | "new" | null>(null);
  const [detail, setDetail] = useState<string | null>(null);
  const manage = can("suppliers.manage");
  return (
    <div>
      <PageHeader title="Fournisseurs" subtitle="Fiches, dettes et historique des prix" actions={manage && <Button onClick={() => setEdit("new")}><Plus className="h-4 w-4" />Nouveau fournisseur</Button>} />
      <DataTable<S> loading={loading} rows={data} searchKeys={["name", "code", "contact"]} onRowClick={(s) => setDetail(s.id)} columns={[
        { key: "name", label: "Fournisseur", render: (s) => <div><div className="font-medium text-navy-900">{s.name}</div><div className="text-xs text-slate-500">{s.code}</div></div> },
        { key: "contact", label: "Contact", hideOnMobile: true }, { key: "phone", label: "Téléphone", hideOnMobile: true },
        { key: "paymentTermsDays", label: "Délai (j)", align: "right", hideOnMobile: true },
        { key: "payableUsd", label: "Dette", align: "right", render: (s) => <span className={s.payableUsd > 0 ? "font-semibold text-amber-600" : "text-slate-500"}>{fmtMoney(s.payableUsd)}</span> },
        { key: "active", label: "Statut", render: (s) => <Badge tone={s.active ? "green" : "gray"}>{s.active ? "Actif" : "Inactif"}</Badge> },
        { key: "a", label: "", align: "right", render: (s) => manage && <Button size="sm" variant="ghost" onClick={(e) => { e.stopPropagation(); setEdit(s); }} aria-label="Modifier"><Pencil className="h-4 w-4" /></Button> },
      ]} />
      <FormModal clearable={edit !== "new"} open={!!edit} onClose={() => setEdit(null)} title={edit === "new" ? "Nouveau fournisseur" : "Modifier le fournisseur"} fields={edit && edit !== "new" ? [...fields, { name: "active", label: "Fournisseur actif", type: "checkbox" }] : fields}
        initial={edit && edit !== "new" ? edit : { paymentTermsDays: 0 }}
        onSubmit={async (v) => { if (edit === "new") await api("/suppliers", { body: v }); else await api(`/suppliers/${(edit as S).id}`, { method: "PATCH", body: v }); toast("Fournisseur enregistré"); reload(); }} />
      <Detail id={detail} onClose={() => setDetail(null)} />
    </div>
  );
}
