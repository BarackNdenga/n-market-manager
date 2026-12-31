"use client";
/** Assistant de paramétrage guidé et diagnostic de configuration. Aucune réinitialisation générale n'est proposée. */
import { useState } from "react";
import Link from "next/link";
import { ArrowRight, CheckCircle2, Search, Settings2 } from "lucide-react";
import { api, useApi, useToast } from "@/lib/client";
import { Badge, Button, Card, DataTable, ErrorBox, Field, Modal, Spinner, cx, inputCls } from "@/components/ui";
import { fmtDate, fmtNum } from "@/lib/format";
import { GUIDES, SETTINGS, searchHelp, type Setting, type Settings, type SettingValue } from "@/lib/settings-catalog";

const display = (s: Setting, v: SettingValue) => {
  if (s.zero && !v) return s.zero;
  if (s.type === "image") return v ? "Image enregistrée" : "Aucune image";
  if (v === undefined || v === "" || (Array.isArray(v) && !v.length)) return "Non renseigné";
  const label = (x: string) => s.options?.find((o) => o.value === x)?.label ?? x;
  return Array.isArray(v) ? v.map(label).join(", ") : typeof v === "number" ? `${fmtNum(v)}${s.unit ? ` ${s.unit}` : ""}` : label(v);
};

/** Réduit une image à 400 pixels au plus, sans rien envoyer avant l'enregistrement. */
async function shrinkImage(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error("Cette image est illisible. Choisissez un fichier PNG ou JPEG."); });
  const k = Math.min(1, 400 / Math.max(bitmap.width, bitmap.height)), canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * k)); canvas.height = Math.max(1, Math.round(bitmap.height * k));
  const g = canvas.getContext("2d")!; g.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const png = canvas.toDataURL("image/png"); if (png.length <= 200_000) return png;
  g.globalCompositeOperation = "destination-over"; g.fillStyle = "#fff"; g.fillRect(0, 0, canvas.width, canvas.height);
  const jpeg = canvas.toDataURL("image/jpeg", 0.8); if (jpeg.length > 200_000) throw new Error("Image trop lourde : choisissez un logo plus simple.");
  return jpeg;
}

function SettingWizard({ setting: s, settings, onClose, done }: { setting: Setting; settings: Settings; onClose: () => void; done: () => void }) {
  const toast = useToast();
  const current = s.read(settings);
  const [value, setValue] = useState<SettingValue>(current ?? (s.type === "multi" ? [] : ""));
  const [step, setStep] = useState<"edit" | "confirm">("edit"); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const parsed: SettingValue = s.type === "number" ? (value === "" ? undefined : Number(value)) : value === "" ? undefined : value;
  const problem = s.type === "number" && (parsed === undefined || Number.isNaN(parsed)) ? "Saisissez un nombre."
    : s.type === "number" && s.min !== undefined && Number(parsed) < s.min ? `Valeur minimale : ${s.min}.`
    : s.type === "number" && s.max !== undefined && Number(parsed) > s.max ? `Valeur maximale : ${s.max}.`
    : s.pattern && !s.pattern.re.test(String(parsed ?? "")) ? s.pattern.message
    : s.integer && !Number.isInteger(parsed) ? "Saisissez un nombre entier."
    : s.type === "multi" && !(parsed as string[]).length ? "Gardez au moins un choix."
    : (s.type === "select" || s.key === "name") && !parsed ? "Ce paramètre est obligatoire." : "";
  const same = JSON.stringify(parsed) === JSON.stringify(current);
  const save = async () => {
    setBusy(true); setErr("");
    try { await api("/admin/settings", { method: "PATCH", body: s.toPatch(parsed, settings) }); toast(`« ${s.label} » enregistré`); done(); onClose(); }
    catch (e) { setErr((e as Error).message); setBusy(false); }
  };
  const previewText = s.type === "select" || s.type === "multi" ? `« ${display(s, current)} » deviendra « ${display(s, parsed)} ».` : s.preview(parsed, settings);
  return (
    <Modal open onClose={onClose} wide title={s.label} footer={step === "edit"
      ? <><Button variant="secondary" onClick={onClose}>Fermer</Button><Button disabled={!!problem || same} onClick={() => setStep("confirm")}>Continuer<ArrowRight className="h-4 w-4" /></Button></>
      : <><Button variant="secondary" onClick={() => setStep("edit")}>Revenir</Button><Button loading={busy} onClick={save}>Confirmer et enregistrer</Button></>}>
      {step === "edit" ? <div className="space-y-4">
        <p className="text-sm text-slate-700">{s.purpose} {s.how}</p>
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
          <div className="mb-2 text-sm text-slate-600">Valeur actuelle : <b className="text-navy-900">{display(s, current)}</b></div>
          {s.type === "multi" ? <fieldset className="space-y-1"><legend className="mb-1 text-sm font-medium text-slate-700">Nouvelle valeur</legend>{s.options!.map((o) => <label key={o.value} className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4" checked={(value as string[]).includes(o.value)} onChange={(e) => setValue(e.target.checked ? [...(value as string[]), o.value] : (value as string[]).filter((x) => x !== o.value))} />{o.label}</label>)}</fieldset>
            : <Field label={`Nouvelle valeur${s.unit ? ` (${s.unit})` : ""}`} help={s.values}>{s.type === "select"
              ? <select className={inputCls} value={String(value)} onChange={(e) => setValue(e.target.value)}><option value="">— Choisir —</option>{s.options!.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
              : s.type === "longtext" ? <textarea className={inputCls} rows={5} maxLength={1000} value={String(value ?? "")} onChange={(e) => setValue(e.target.value)} />
              : s.type === "image" ? <div className="space-y-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {value ? <img src={String(value)} alt="Aperçu du logo" className="h-20 rounded border border-slate-200 bg-white object-contain p-1" /> : null}
                <input className={inputCls} type="file" accept="image/png,image/jpeg" onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return; setErr(""); try { setValue(await shrinkImage(f)); } catch (x) { setErr((x as Error).message); } }} />
                {value ? <Button size="sm" variant="ghost" onClick={() => setValue("")}>Retirer l&apos;image</Button> : null}</div>
              : <input className={inputCls} type={s.type} step="any" min={s.min} max={s.max} value={String(value ?? "")} onChange={(e) => setValue(e.target.value)} />}</Field>}
          {err && <p className="mt-2 text-sm text-red-600">{err}</p>}
          {!same && problem && <p className="mt-2 text-sm text-red-600">{problem}</p>}
          {!same && !problem && <p className="mt-2 text-sm font-medium text-navy-900" aria-live="polite">{previewText}</p>}
        </div>
        <dl className="space-y-3 text-sm">{[["Ce qu'il vous faut avant de commencer", s.needs], ["Modules concernés", s.modules.join(", ")], ["Conséquences d'un changement", s.impact], ["À contrôler ensuite", s.checks]].map(([k, v]) => <div key={k}><dt className="font-medium text-navy-900">{k}</dt><dd className="text-slate-600">{v}</dd></div>)}</dl>
      </div> : <div className="space-y-3 text-sm">
        <p className="text-base font-medium text-navy-900">{previewText}</p>
        <p className="text-slate-600">{s.impact}</p>
        <p className="text-slate-600">Modules concernés : {s.modules.join(", ")}. L&apos;ancienne valeur reste consultable dans le journal d&apos;audit.</p>
        {err && <ErrorBox message={err} />}
      </div>}
    </Modal>
  );
}

export function GuidedSettings({ question = "" }: { question?: string }) {
  const { data, reload } = useApi<Settings>("/admin/settings"); const rates = useApi<Record<string, unknown>[]>("/admin/exchange-rates");
  const [q, setQ] = useState(question); const [open, setOpen] = useState<string | null>(null); const [guide, setGuide] = useState<string | null>(null);
  if (!data) return <Spinner />;
  const setting = SETTINGS.find((s) => s.key === open); const help = GUIDES.find((g) => g.key === guide); const hits = q.trim() ? searchHelp(q) : [];
  const groups = [...new Set(SETTINGS.map((s) => s.group))];
  return (
    <div className="space-y-4">
      <div className="relative max-w-xl"><Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
        <input aria-label="Rechercher un paramètre ou une aide" className={cx(inputCls, "pl-9")} placeholder="Ex. : Comment modifier le taux de change ?" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      {q.trim() && <Card title="Résultats">{hits.length ? <ul className="divide-y divide-slate-100">{hits.map((h) => <li key={h.key}><button className="flex w-full items-center justify-between gap-3 py-2.5 text-left text-sm hover:text-navy-700" onClick={() => (h.kind === "setting" ? setOpen(h.key) : setGuide(h.key))}><span className="font-medium">{h.title}</span><Badge tone={h.kind === "setting" ? "blue" : "gray"}>{h.kind === "setting" ? "Paramètre" : "Aide"}</Badge></button></li>)}</ul>
        : <p className="text-sm text-slate-500">Aucun résultat. Essayez un mot simple : taux, commission, recette, seuil…</p>}</Card>}
      <div className="gap-4 lg:columns-2 [&>*]:mb-4 [&>*]:break-inside-avoid">{groups.map((g) => <Card key={g} title={g}><ul className="divide-y divide-slate-100">{SETTINGS.filter((s) => s.group === g).map((s) => (
        <li key={s.key}><button className="flex w-full items-center justify-between gap-3 py-2.5 text-left text-sm hover:bg-slate-50" onClick={() => setOpen(s.key)}>
          <span className="text-slate-600">{s.label}</span><span className="flex shrink-0 items-center gap-2 font-medium text-navy-900"><span className="max-w-[11rem] truncate sm:max-w-xs">{display(s, s.read(data))}</span><Settings2 className="h-4 w-4 text-slate-400" /></span></button></li>))}</ul></Card>)}
        <Card title="Historique des taux de change"><DataTable rows={rates.data} empty="Aucun changement de taux enregistré." columns={[{ key: "rateDate", label: "À partir du", render: (r) => (r.rateDate === "1970-01-01" ? "Taux initial" : fmtDate(String(r.rateDate))) }, { key: "rate", label: "CDF pour 1 $", align: "right", render: (r) => fmtNum(r.rate as string) }]} /></Card>
      </div>
      {setting && <SettingWizard key={setting.key} setting={setting} settings={data} onClose={() => setOpen(null)} done={() => { reload(); rates.reload(); }} />}
      {help && <Modal open onClose={() => setGuide(null)} title={help.title} footer={<><Button variant="secondary" onClick={() => setGuide(null)}>Fermer</Button><Link href={help.href}><Button>Ouvrir la page</Button></Link></>}><ol className="list-decimal space-y-2 pl-5 text-sm text-slate-700">{help.steps.map((x) => <li key={x}>{x}</li>)}</ol></Modal>}
    </div>
  );
}

type Issue = { key: string; level: "error" | "warning" | "info"; area: string; title: string; why: string; fix: string; href: string };
const LEVEL = { error: { label: "À corriger", tone: "red" }, warning: { label: "À vérifier", tone: "amber" }, info: { label: "Conseil", tone: "gray" } } as const;
export function ConfigDiagnostic({ onOpenSettings }: { onOpenSettings: () => void }) {
  const { data, error } = useApi<{ issues: Issue[]; counts: Record<Issue["level"], number> }>("/admin/diagnostic");
  if (error) return <ErrorBox message={error} />;
  if (!data) return <Spinner />;
  if (!data.issues.length) return <Card><p className="flex items-center gap-2 text-sm text-emerald-700"><CheckCircle2 className="h-5 w-5" />Aucune anomalie de configuration détectée.</p></Card>;
  return (
    <div>
      <p className="mb-3 text-sm text-slate-600">{data.counts.error} à corriger, {data.counts.warning} à vérifier, {data.counts.info} conseil(s). Les contrôles lisent vos données réelles ; rien n&apos;est modifié automatiquement.</p>
      <ul className="space-y-3">{data.issues.map((i) => <li key={i.key} className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex flex-wrap items-center gap-2"><Badge tone={LEVEL[i.level].tone}>{LEVEL[i.level].label}</Badge><span className="text-xs text-slate-500">{i.area}</span></div>
        <h3 className="mt-2 font-semibold text-navy-900">{i.title}</h3><p className="mt-1 text-sm text-slate-600">{i.why}</p>
        <p className="mt-1 text-sm text-slate-700"><b>Correction :</b> {i.fix}</p>
        <div className="mt-2">{i.href.includes("tab=settings") ? <Button size="sm" variant="secondary" onClick={onOpenSettings}>Ouvrir les paramètres</Button> : <Link href={i.href}><Button size="sm" variant="secondary">Ouvrir la page</Button></Link>}</div></li>)}</ul>
    </div>
  );
}
