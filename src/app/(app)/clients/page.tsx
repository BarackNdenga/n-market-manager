"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Plus, Pencil } from "lucide-react";
import { api, useApi, useCan, useToast } from "@/lib/client";
import { Badge, Button, DataTable, FormModal, PageHeader, type FieldDef } from "@/components/ui";
import { CUSTOMER_TYPE_LABELS, fmtMoney } from "@/lib/format";

type C = { id: string; code: string; name: string; type: string; typeLabel: string | null; whatsapp: string | null; phone: string | null; email: string | null; address: string | null; creditLimit: number; balanceUsd: number; purchasesUsd: number; salesCount: number; active: boolean } & Record<string, unknown>;
const fields: FieldDef[] = [
  { name: "name", label: "Nom / raison sociale", required: true },
  { name: "type", label: "Type", type: "select", options: Object.entries(CUSTOMER_TYPE_LABELS).map(([value, label]) => ({ value, label })) },
  { name: "typeLabel", label: "Précisez, si « Autre »" }, { name: "whatsapp", label: "WhatsApp", type: "tel" },
  { name: "phone", label: "Téléphone", type: "tel" }, { name: "email", label: "E-mail", type: "email" },
  { name: "address", label: "Adresse", span: 2 },
  { name: "creditLimit", label: "Plafond de crédit (USD)", type: "number", help: "0 = pas de plafond" },
  { name: "notes", label: "Notes", type: "textarea" },
];
export default function CustomersPage() {
  const router = useRouter(); const can = useCan(); const toast = useToast();
  const { data, loading, reload } = useApi<C[]>("/customers?all=1");
  const [edit, setEdit] = useState<C | "new" | null>(null);
  const manage = can("customers.manage");
  return (
    <div>
      <PageHeader title="Clients" subtitle="Fichier clients, crédits et historiques" actions={manage && <Button onClick={() => setEdit("new")}><Plus className="h-4 w-4" />Nouveau client</Button>} />
      <DataTable<C> loading={loading} rows={data} searchKeys={["name", "code", "phone", "whatsapp"]} onRowClick={(c) => router.push(`/clients/${c.id}`)}
        columns={[
          { key: "name", label: "Client", render: (c) => <div><div className="font-medium text-navy-900">{c.name}</div><div className="text-xs text-slate-500">{c.code}</div></div> },
          { key: "type", label: "Type", hideOnMobile: true, render: (c) => (c.type === "other" ? c.typeLabel : CUSTOMER_TYPE_LABELS[c.type]) ?? "—" },
          { key: "phone", label: "Téléphone / WhatsApp", hideOnMobile: true, render: (c) => [c.phone, c.whatsapp].filter(Boolean).join(" · ") || "—" },
          { key: "salesCount", label: "Achats", align: "right", hideOnMobile: true },
          { key: "purchasesUsd", label: "Total acheté", align: "right", render: (c) => fmtMoney(c.purchasesUsd) },
          { key: "balanceUsd", label: "Solde dû", align: "right", render: (c) => <span className={c.balanceUsd > 0 ? "font-semibold text-red-600" : "text-slate-500"}>{fmtMoney(c.balanceUsd)}</span> },
          { key: "active", label: "Statut", render: (c) => <Badge tone={c.active ? "green" : "gray"}>{c.active ? "Actif" : "Inactif"}</Badge> },
          { key: "a", label: "", align: "right", render: (c) => manage && <Button size="sm" variant="ghost" onClick={(e) => { e.stopPropagation(); setEdit(c); }} aria-label="Modifier"><Pencil className="h-4 w-4" /></Button> },
        ]} />
      <FormModal clearable={edit !== "new"} open={!!edit} onClose={() => setEdit(null)} title={edit === "new" ? "Nouveau client" : "Modifier le client"} fields={edit && edit !== "new" ? [...fields, { name: "active", label: "Client actif", type: "checkbox" }] : [...fields, { name: "allowDuplicate", label: "Créer quand même si un client semblable existe", type: "checkbox" }]}
        initial={edit && edit !== "new" ? edit : { type: "individual", creditLimit: 0 }}
        onSubmit={async (v) => { if (edit === "new") await api("/customers", { body: v }); else await api(`/customers/${(edit as C).id}`, { method: "PATCH", body: v }); toast("Client enregistré"); reload(); }} />
    </div>
  );
}
