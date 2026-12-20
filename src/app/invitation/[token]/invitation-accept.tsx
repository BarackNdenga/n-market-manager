"use client";
import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { api } from "@/lib/client";
import { Button, Card, ErrorBox, Field, inputCls } from "@/components/ui";
import { ROLES } from "@/lib/permissions";

type Invitation = { email: string; name: string; role: keyof typeof ROLES; company: string; expiresAt: string };
export default function InvitationAccept({ token }: { token: string }) {
  const [invitation, setInvitation] = useState<Invitation | null>(null);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    api<Invitation>(`/auth/admin-invitations/${encodeURIComponent(token)}`).then((data) => { if (alive) setInvitation(data); })
      .catch((e: unknown) => { if (alive) setError(e instanceof Error ? e.message : "Lien invalide."); });
    return () => { alive = false; };
  }, [token]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError("");
    const form = new FormData(event.currentTarget);
    const password = String(form.get("password") ?? "");
    const confirmation = String(form.get("confirmation") ?? "");
    if (password !== confirmation) { setError("Les deux mots de passe ne correspondent pas."); return; }
    setBusy(true);
    try { await api("/auth/admin-invitations/accept", { body: { token, password } }); setDone(true); }
    catch (e) { setError(e instanceof Error ? e.message : "Impossible d'accepter cette invitation."); }
    finally { setBusy(false); }
  }

  return <main className="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-8">
    <Card className="w-full max-w-lg" title="Invitation à rejoindre N-Market Manager">
      {done ? <div className="space-y-3"><p className="text-sm text-emerald-700">Votre compte au poste « {invitation ? ROLES[invitation.role] : "membre"} » est prêt. Vous pouvez maintenant vous connecter à {invitation?.company}.</p><Link className="inline-flex rounded-lg bg-navy-900 px-4 py-2 text-sm font-medium text-white" href="/login">Aller à la connexion</Link></div>
        : error && !invitation ? <div className="space-y-4"><ErrorBox message={error} /><Link className="text-sm font-medium text-navy-900 underline" href="/login">Retour à la connexion</Link></div>
        : invitation ? <>
          <p className="mb-4 text-sm text-slate-600"><strong>{invitation.name}</strong>, vous êtes invité(e) à rejoindre <strong>{invitation.company}</strong> au poste de <strong>{ROLES[invitation.role]}</strong>. Ce poste et ses autorisations sont fixés par l’administrateur.</p>
          {invitation.role === "company_admin" && <p className="mb-4 rounded-lg bg-blue-50 p-3 text-sm text-blue-800">Vous aurez un espace et un tableau de bord séparés. Les anciennes opérations ambiguës ne sont pas transférées à votre espace.</p>}
          {invitation.role === "marketer" && <p className="mb-4 rounded-lg bg-blue-50 p-3 text-sm text-blue-800">Par défaut, ce rôle ne donne pas accès aux détails clients/ventes ni aux finances.</p>}
          <p className="mb-4 rounded-lg bg-slate-50 p-3 text-sm text-slate-700">Compte : <strong>{invitation.email}</strong></p>
          <form onSubmit={submit} className="space-y-4">
            <Field label="Créer un mot de passe" help="10 caractères minimum, avec au moins une lettre et un chiffre."><input className={inputCls} name="password" type="password" autoComplete="new-password" minLength={10} required /></Field>
            <Field label="Confirmer le mot de passe"><input className={inputCls} name="confirmation" type="password" autoComplete="new-password" minLength={10} required /></Field>
            {error && <ErrorBox message={error} />}
            <Button type="submit" loading={busy} className="w-full">Accepter et rejoindre l’entreprise</Button>
          </form>
        </> : <p className="text-sm text-slate-500">Vérification du lien d’invitation…</p>}
    </Card>
  </main>;
}
