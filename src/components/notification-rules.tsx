"use client";
import { useState } from "react";
import { api, useApi, useToast } from "@/lib/client";
import { Button, Card, ErrorBox, Spinner } from "@/components/ui";

type Rule = { type: string; label: string; when: string; enabled: boolean; userIds: string[] };
type Person = { id: string; name: string; active?: boolean };

export function NotificationRules() {
  const toast = useToast(); const { data, reload } = useApi<Rule[]>("/admin/notification-rules"); const team = useApi<Person[]>("/team");
  const [draft, setDraft] = useState<Rule[] | null>(null); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false); const rules = draft ?? data; if (!rules) return <Spinner />;
  const set = (type: string, patch: Partial<Rule>) => setDraft(rules.map((r) => (r.type === type ? { ...r, ...patch } : r)));
  const save = async () => { setBusy(true); setErr(""); try { await api("/admin/notification-rules", { method: "PUT", body: { rules: rules.map(({ type, enabled, userIds }) => ({ type, enabled, userIds })) } }); toast("Alertes enregistrées"); setDraft(null); reload(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); } };
  return <Card title="Alertes de la cloche"><p className="mb-3 text-sm text-slate-600">Une alerte n&apos;est visible que par les personnes qui ont accès au module concerné. Vous pouvez aussi la réserver à certaines. Les alertes s&apos;affichent dans l&apos;application : aucun e-mail ni SMS n&apos;est envoyé.</p>
    <ul className="divide-y divide-slate-100">{rules.map((r) => <li key={r.type} className="py-3"><label className="flex items-start gap-3"><input type="checkbox" className="mt-1 h-4 w-4" checked={r.enabled} onChange={(e) => set(r.type, { enabled: e.target.checked })} /><span><span className="text-sm font-medium text-navy-900">{r.label}</span><span className="block text-xs text-slate-500">{r.when}</span></span></label>
      {r.enabled && <details className="ml-7 mt-1 text-sm"><summary className="cursor-pointer text-navy-700">{r.userIds.length ? `Réservée à : ${r.userIds.map((id) => team.data?.find((u) => u.id === id)?.name ?? "…").join(", ")}` : "Toutes les personnes autorisées"}</summary><div className="mt-2 flex flex-wrap gap-3">{(team.data ?? []).map((u) => <label key={u.id} className="flex items-center gap-1.5"><input type="checkbox" checked={r.userIds.includes(u.id)} onChange={(e) => set(r.type, { userIds: e.target.checked ? [...r.userIds, u.id] : r.userIds.filter((x) => x !== u.id) })} />{u.name}</label>)}</div></details>}</li>)}</ul>
    {err && <ErrorBox message={err} />}<Button className="mt-3" disabled={!draft} loading={busy} onClick={save}>Enregistrer</Button></Card>;
}
