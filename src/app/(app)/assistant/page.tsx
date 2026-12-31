"use client";
import { useState } from "react";
import Link from "next/link";
import { Send } from "lucide-react";
import { api, useApi } from "@/lib/client";
import { Button, Card, ErrorBox, PageHeader, Spinner, inputCls } from "@/components/ui";

type Answer = { key: string; title: string; text: string; facts: { label: string; value: string }[]; columns?: string[]; rows?: string[][]; links?: { label: string; href: string }[]; source?: string };

export default function AssistantPage() {
  const { data } = useApi<{ key: string; question: string }[]>("/assistant");
  const [q, setQ] = useState(""); const [asked, setAsked] = useState(""); const [a, setA] = useState<Answer | null>(null); const [busy, setBusy] = useState(false); const [err, setErr] = useState("");
  const send = async (question: string) => {
    if (question.trim().length < 2 || busy) return; setBusy(true); setErr(""); setAsked(question);
    try { setA(await api<Answer>("/assistant", { body: { question } })); } catch (e) { setErr((e as Error).message); setA(null); } finally { setBusy(false); }
  };
  return <div className="max-w-4xl">
    <PageHeader title="Assistant" subtitle="Il lit les données auxquelles vous avez accès. Il ne modifie rien et n'invente aucun chiffre." />
    <form className="mb-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); send(q); }}><input aria-label="Votre question" className={inputCls} value={q} maxLength={300} onChange={(e) => setQ(e.target.value)} placeholder="Ex. : Quels clients me doivent de l'argent ?" /><Button type="submit" loading={busy}><Send className="h-4 w-4" />Demander</Button></form>
    <div className="mb-4 flex flex-wrap gap-2">{(data ?? []).map((s) => <Button key={s.key} size="sm" variant="secondary" onClick={() => { setQ(s.question); send(s.question); }}>{s.question}</Button>)}</div>
    <div aria-live="polite">{err ? <ErrorBox message={err} /> : busy && !a ? <Spinner /> : a && <Card title={a.title}>
      <p className="mb-1 text-xs text-slate-500">Question : {asked}</p><p className="text-sm text-slate-700">{a.text}</p>
      {a.facts.length > 0 && <dl className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{a.facts.map((f) => <div key={f.label} className="rounded-lg bg-slate-50 p-3"><dt className="text-xs text-slate-500">{f.label}</dt><dd className="text-lg font-bold text-navy-900">{f.value}</dd></div>)}</dl>}
      {!!a.rows?.length && <div className="mt-4 overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b border-slate-200 text-left text-xs text-slate-500">{a.columns!.map((c) => <th key={c} className="py-2 pr-4 font-medium">{c}</th>)}</tr></thead><tbody>{a.rows.map((r, i) => <tr key={i} className="border-b border-slate-100">{r.map((c, j) => <td key={j} className="py-2 pr-4">{c}</td>)}</tr>)}</tbody></table></div>}
      {!!a.links?.length && <ul className="mt-4 space-y-1 text-sm">{a.links.map((l) => <li key={l.label}><Link className="text-navy-700 underline" href={l.href}>{l.label}</Link></li>)}</ul>}
      {a.source && <p className="mt-4 text-xs text-slate-500">{a.source}</p>}
    </Card>}</div>
  </div>;
}
