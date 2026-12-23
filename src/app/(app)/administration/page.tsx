"use client";
import { useState } from "react";
import { Copy, Link2, Pencil, Share2 } from "lucide-react";
import { api, useApi, useCan, useToast, useUser } from "@/lib/client";
import { Badge, Button, Card, DataTable, ErrorBox, Field, FormModal, PageHeader, Spinner, Tabs, inputCls } from "@/components/ui";
import { fmtDateTime } from "@/lib/format";
import { ROLES } from "@/lib/permissions";

type R = Record<string, any>;
const roleOpts = Object.entries(ROLES).filter(([k]) => k !== "super_admin").map(([value, label]) => ({ value, label }));

function RolesTab() {
  const toast = useToast();
  const { data, reload } = useApi<R>("/admin/roles");
  const [role, setRole] = useState("direction"); const [draft, setDraft] = useState<string[] | null>(null); const [err, setErr] = useState("");
  if (!data) return <Spinner />;
  const perms: string[] = draft ?? data.roles[role];
  const locked = role === "company_admin";
  const groups = (data.all as string[]).reduce<Record<string, string[]>>((a, p) => { (a[p.split(".")[0]] ??= []).push(p); return a; }, {});
  return (
    <div>
      <p className="mb-3 text-sm text-slate-500">Les permissions de chaque rôle sont configurables. L&apos;administrateur de l&apos;entreprise dispose toujours de tous les droits. Les modifications s&apos;appliquent immédiatement.</p>
      <div className="mb-4 flex flex-wrap items-end gap-3"><Field label="Rôle"><select className={inputCls} value={role} onChange={(e) => { setRole(e.target.value); setDraft(null); }}>{roleOpts.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}</select></Field>
        {!locked && <Button disabled={!draft} onClick={async () => { setErr(""); try { await api(`/admin/roles/${role}`, { method: "PUT", body: { permissions: draft } }); toast("Permissions enregistrées"); setDraft(null); reload(); } catch (e) { setErr((e as Error).message); } }}>Enregistrer</Button>}</div>
      {err && <ErrorBox message={err} />}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{Object.entries(groups).map(([g, ps]) => (
        <Card key={g} title={<span className="capitalize">{g}</span>}>{ps.map((p) => (
          <label key={p} className="flex items-center gap-2 py-1 text-sm"><input type="checkbox" disabled={locked} checked={perms.includes(p)} onChange={(e) => setDraft(e.target.checked ? [...perms, p] : perms.filter((x) => x !== p))} />{data.permissions[p]}</label>))}</Card>))}</div>
    </div>
  );
}

export default function AdminPage() {
  const can = useCan(); const toast = useToast(); const me = useUser();
  const tabs = [...(can("users.manage") ? [{ id: "users", label: "Utilisateurs" }] : []), ...(can("roles.manage") ? [{ id: "roles", label: "Rôles et permissions" }] : []), ...(can("settings.manage") ? [{ id: "settings", label: "Paramètres de l'entreprise" }] : []), ...(can("audit.view") ? [{ id: "audit", label: "Journal d'audit" }] : [])];
  const [tab, setTab] = useState(tabs[0]?.id ?? "users");
  const users = useApi<R[]>(tab === "users" ? "/admin/users" : null); const settings = useApi<R>(tab === "settings" ? "/admin/settings" : null); const audit = useApi<R[]>(tab === "audit" ? "/admin/audit" : null);
  const [modal, setModal] = useState<R | null>(null); const [pw, setPw] = useState<R | null>(null);
  const [inviteOpen, setInviteOpen] = useState(false); const [invite, setInvite] = useState<{ link: string; email: string; role: string; expiresAt: string } | null>(null); const [copied, setCopied] = useState(false);
  return (
    <div>
      <PageHeader title="Administration" subtitle="Utilisateurs, permissions, paramètres de l'entreprise et journal d'audit" actions={tab === "users" && me.role === "company_admin" && <Button variant="secondary" onClick={() => { setInvite(null); setInviteOpen(true); }}><Link2 className="h-4 w-4" />Inviter un membre</Button>} />
      <Tabs value={tab} onChange={setTab} tabs={tabs} />
      {tab === "users" && <DataTable<R> loading={users.loading} rows={users.data} searchKeys={["name", "email"]} columns={[
        { key: "name", label: "Utilisateur", render: (u) => <div><div className="font-medium text-navy-900">{u.name}</div><div className="text-xs text-slate-500">{u.email}</div></div> }, { key: "role", label: "Rôle", render: (u) => <Badge tone="blue">{(ROLES as R)[u.role]}</Badge> },
        { key: "lastLoginAt", label: "Dernière connexion", render: (u) => (u.lastLoginAt ? fmtDateTime(u.lastLoginAt) : "—"), hideOnMobile: true }, { key: "active", label: "Statut", render: (u) => <Badge tone={u.active ? "green" : "gray"}>{u.active ? "Actif" : "Désactivé"}</Badge> },
        { key: "a", label: "", align: "right", render: (u) => <div className="flex justify-end gap-1"><Button size="sm" variant="ghost" onClick={() => setModal(u)} aria-label="Modifier"><Pencil className="h-4 w-4" /></Button><Button size="sm" variant="ghost" onClick={() => setPw(u)}>Mot de passe</Button>
          {u.id !== me.id && <Button size="sm" variant="ghost" onClick={async () => { try { await api(`/admin/users/${u.id}`, { method: "PATCH", body: { active: !u.active } }); toast("Statut modifié"); users.reload(); } catch (e) { toast((e as Error).message, "error"); } }}>{u.active ? "Désactiver" : "Réactiver"}</Button>}</div> }]} />}
      {tab === "roles" && <RolesTab />}
      {tab === "settings" && (settings.data ? <SettingsForm s={settings.data} done={settings.reload} /> : <Spinner />)}
      {tab === "audit" && <DataTable<R> loading={audit.loading} rows={audit.data} searchKeys={["userName", "action", "entity"]} columns={[{ key: "createdAt", label: "Date", render: (a) => fmtDateTime(a.createdAt) }, { key: "userName", label: "Utilisateur" }, { key: "action", label: "Action" }, { key: "entity", label: "Objet" }, { key: "details", label: "Détails", hideOnMobile: true, render: (a) => <span className="text-xs text-slate-500">{a.details ? JSON.stringify(a.details).slice(0, 90) : ""}</span> }]} />}
      <FormModal open={!!modal} onClose={() => setModal(null)} title="Modifier l'utilisateur" initial={modal ?? {}}
        fields={[{ name: "name", label: "Nom complet", required: true }, { name: "role", label: "Rôle", type: "select", required: true, options: roleOpts }]}
        onSubmit={async (v) => { await api(`/admin/users/${modal!.id}`, { method: "PATCH", body: { name: v.name, role: v.role } }); toast("Utilisateur enregistré"); users.reload(); }} />
      <FormModal open={inviteOpen} onClose={() => setInviteOpen(false)} title="Inviter un membre" submitLabel="Créer le lien d'invitation"
        initial={{ role: "marketer" }}
        fields={[{ name: "role", label: "Poste", type: "select", required: true, options: roleOpts }, { name: "name", label: "Nom complet", required: true }, { name: "email", label: "Adresse e-mail", type: "email", required: true, help: "Le lien sera à transmettre à cette personne." }]}
        onSubmit={async (v) => { const r = await api<{ token: string; email: string; role: string; expiresAt: string }>("/admin/admin-invitations", { body: v }); setInvite({ link: `${window.location.origin}/invitation/${r.token}`, email: r.email, role: r.role, expiresAt: r.expiresAt }); setCopied(false); }} />
      {invite && <div className="fixed inset-0 z-[60] flex items-end justify-center bg-slate-900/50 p-0 sm:items-center sm:p-4"><Card className="w-full max-w-lg rounded-t-2xl sm:rounded-xl" title="Lien prêt à partager" actions={<button aria-label="Fermer" className="text-slate-500" onClick={() => setInvite(null)}>×</button>}>
        <p className="mb-3 text-sm text-slate-600">Envoyez ce lien à <strong>{invite.email}</strong>. La personne rejoindra l’entreprise au poste <strong>{(ROLES as R)[invite.role] ?? invite.role}</strong> et choisira son mot de passe. Le rôle est fixé par le serveur. Le lien expire dans 7 jours et ne peut être utilisé qu’une fois.</p>
        <div className="break-all rounded-lg bg-slate-50 p-3 text-xs text-slate-700">{invite.link}</div>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button onClick={async () => { await navigator.clipboard.writeText(invite.link); setCopied(true); }}><Copy className="h-4 w-4" />{copied ? "Lien copié" : "Copier le lien"}</Button>
          <Button variant="secondary" onClick={async () => { const text = `Vous êtes invité(e) à rejoindre ${me.tenantName ?? "notre entreprise"} au poste ${((ROLES as R)[invite.role] ?? invite.role)} : ${invite.link}`; if (navigator.share) await navigator.share({ title: "Invitation N-Market Manager", text, url: invite.link }); else window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, "_blank", "noopener,noreferrer"); }}><Share2 className="h-4 w-4" />Partager</Button>
        </div>
        <p className="mt-3 text-xs text-slate-500">Expiration : {fmtDateTime(invite.expiresAt)}</p>
        <p className="mt-2 text-xs text-amber-700">Les droits correspondent uniquement au poste choisi. Un coadministrateur reçoit un espace et un tableau de bord séparés.</p>
      </Card></div>}
      <FormModal open={!!pw} onClose={() => setPw(null)} title={`Réinitialiser le mot de passe — ${pw?.name ?? ""}`} fields={[{ name: "password", label: "Nouveau mot de passe", type: "password", required: true, help: "10 caractères minimum, lettres et chiffres" }]} onSubmit={async (v) => { await api(`/admin/users/${pw!.id}`, { method: "PATCH", body: v }); toast("Mot de passe modifié"); }} />
    </div>
  );
}

function SettingsForm({ s, done }: { s: R; done: () => void }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const init = { name: s.name, legalName: s.legalName, address: s.address, phone: s.phone, email: s.email, rccm: s.taxInfo?.rccm, idnat: s.taxInfo?.idnat, nif: s.taxInfo?.nif, fxRate: Number(s.fxRate), profitTarget: Number(s.profitTarget), expiryAlertDays: s.expiryAlertDays, operationalConfig: JSON.stringify(s.operationalConfig ?? {}, null, 2) };
  return (
    <Card title="Entreprise" actions={<Button onClick={() => setOpen(true)}>Modifier</Button>}>
      <dl className="grid gap-2 text-sm sm:grid-cols-2">{[["Nom commercial", s.name], ["Raison sociale", s.legalName], ["Adresse", s.address], ["Téléphone", s.phone], ["E-mail", s.email], ["RCCM", s.taxInfo?.rccm], ["ID NAT", s.taxInfo?.idnat], ["NIF", s.taxInfo?.nif], ["Taux de change (CDF / 1 USD)", Number(s.fxRate)], ["Objectif de bénéfice mensuel (USD)", Number(s.profitTarget)], ["Alerte de péremption (jours)", s.expiryAlertDays], ["Méthode de coût", s.operationalConfig?.costMethod === "weighted_average" ? "Coût moyen pondéré" : "Coût réel par lot"], ["Tolérance rapprochement (%)", s.operationalConfig?.threeWayMatchTolerancePct], ["Arrondi des prix", s.operationalConfig?.priceRounding], ["Emplacements initiaux", `${s.operationalConfig?.initialLocations?.warehouses ?? "—"} entrepôt(s), ${s.operationalConfig?.initialLocations?.pointsOfSale ?? "—"} point(s) de vente`], ["Devise de base", `${s.baseCurrency} · fuseau Africa/Kinshasa`]].map(([k, v]) => <div key={String(k)} className="flex justify-between border-b border-slate-100 py-1"><dt className="text-slate-500">{k}</dt><dd className="font-medium">{v ?? "—"}</dd></div>)}</dl>
      <FormModal open={open} onClose={() => setOpen(false)} wide title="Paramètres de l'entreprise" initial={init} fields={[{ name: "name", label: "Nom commercial", required: true }, { name: "legalName", label: "Raison sociale" }, { name: "address", label: "Adresse" }, { name: "phone", label: "Téléphone" }, { name: "email", label: "E-mail" }, { name: "rccm", label: "RCCM" }, { name: "idnat", label: "ID NAT" }, { name: "nif", label: "NIF" },
        { name: "fxRate", label: "Taux de change (CDF pour 1 USD)", type: "number", help: "Appliqué aux nouvelles opérations en CDF" }, { name: "profitTarget", label: "Objectif de bénéfice mensuel (USD)", type: "number" }, { name: "expiryAlertDays", label: "Alerte de péremption (jours avant)", type: "number" }, { name: "operationalConfig", label: "Décisions section 17 (JSON)", type: "textarea", help: "Validez d'abord les seuils, unités, taxes, comptes, lieux, commissions et arrondis. Aucun paramètre métier n'est inventé automatiquement." }]}
        onSubmit={async (v) => { try { const operationalConfig = JSON.parse(String(v.operationalConfig)); await api("/admin/settings", { method: "PATCH", body: { name: v.name, legalName: v.legalName ?? null, address: v.address ?? null, phone: v.phone ?? null, email: v.email ?? null, taxInfo: { rccm: v.rccm, idnat: v.idnat, nif: v.nif }, fxRate: v.fxRate, profitTarget: v.profitTarget, expiryAlertDays: v.expiryAlertDays, operationalConfig } }); toast("Paramètres enregistrés"); done(); } catch (e) { toast(e instanceof SyntaxError ? "JSON des décisions section 17 invalide." : (e as Error).message, "error"); } }} />
    </Card>
  );
}
