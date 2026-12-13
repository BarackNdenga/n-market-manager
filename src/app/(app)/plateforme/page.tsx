"use client";
import { useState } from "react";
import { redirect } from "next/navigation";
import { Plus } from "lucide-react";
import { api, useApi, useToast, useUser } from "@/lib/client";
import { Badge, Button, DataTable, FormModal, PageHeader } from "@/components/ui";
import { fmtDate } from "@/lib/format";

type R = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
export default function PlatformPage() {
  const me = useUser(); const toast = useToast();
  const { data, loading, reload } = useApi<R[]>(me.role === "super_admin" ? "/platform/tenants" : null);
  const [open, setOpen] = useState(false);
  if (me.role !== "super_admin") redirect("/dashboard");
  return (
    <div>
      <PageHeader title="Plateforme N-MARKET MANAGER" subtitle="Gestion des entreprises clientes (SaaS multi-entreprises). Les données métier de chaque entreprise restent inaccessibles depuis cet espace." actions={<Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />Nouvelle entreprise</Button>} />
      <DataTable<R> loading={loading} rows={data} searchKeys={["name", "slug"]} columns={[
        { key: "name", label: "Entreprise", render: (t) => <div><div className="font-medium text-navy-900">{t.name}</div><div className="text-xs text-slate-500">{t.slug}</div></div> }, { key: "country", label: "Pays" }, { key: "users", label: "Utilisateurs", align: "right" },
        { key: "created_at", label: "Créée le", render: (t) => fmtDate(t.created_at) },
        { key: "active", label: "Statut", render: (t) => <Badge tone={t.active ? "green" : "red"}>{t.active ? "Active" : "Suspendue"}</Badge> },
        { key: "a", label: "", render: (t) => <Button size="sm" variant="secondary" onClick={async () => { await api(`/platform/tenants/${t.id}`, { method: "PATCH", body: { active: !t.active } }); toast(t.active ? "Entreprise suspendue" : "Entreprise réactivée"); reload(); }}>{t.active ? "Suspendre" : "Réactiver"}</Button> }]} />
      <FormModal open={open} onClose={() => setOpen(false)} wide title="Nouvelle entreprise" initial={{ country: "CD", fxRate: 2800 }} fields={[{ name: "name", label: "Nom de l'entreprise", required: true }, { name: "country", label: "Pays (code ISO)" }, { name: "fxRate", label: "Taux de change (CDF pour 1 USD)", type: "number" }, { name: "adminName", label: "Administrateur — nom", required: true }, { name: "adminEmail", label: "Administrateur — e-mail", type: "email", required: true }, { name: "adminPassword", label: "Mot de passe initial", type: "password", required: true, help: "10 caractères minimum, lettres et chiffres" }]}
        onSubmit={async (v) => { await api("/platform/tenants", { body: v }); toast("Entreprise créée avec son administrateur"); reload(); }} />
    </div>
  );
}
