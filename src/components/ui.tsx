"use client";
import { useEffect, useMemo, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { useForm } from "react-hook-form";
import { AlertTriangle, Loader2, Search, X } from "lucide-react";
import { STATUS_LABELS } from "@/lib/format";

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");
export const inputCls = "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-navy-700 focus:outline-none focus:ring-2 focus:ring-navy-700/20 disabled:bg-slate-100";

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary" | "danger" | "ghost" | "success"; size?: "sm" | "md"; loading?: boolean };
export function Button({ variant = "primary", size = "md", loading, className, children, disabled, ...p }: BtnProps) {
  const v = {
    primary: "bg-navy-900 text-white hover:bg-navy-800", secondary: "border border-slate-300 bg-white text-slate-800 hover:bg-slate-50",
    danger: "bg-red-600 text-white hover:bg-red-700", ghost: "text-slate-700 hover:bg-slate-100", success: "bg-emerald-600 text-white hover:bg-emerald-700",
  }[variant];
  return (
    <button {...p} disabled={disabled || loading} className={cx("inline-flex items-center justify-center gap-2 rounded-lg font-medium transition disabled:cursor-not-allowed disabled:opacity-50", size === "sm" ? "px-2.5 py-1.5 text-xs" : "px-4 py-2 text-sm", v, className)}>
      {loading && <Loader2 className="h-4 w-4 animate-spin" />}
      {children}
    </button>
  );
}

export function Card({ title, actions, children, className, pad = true }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; pad?: boolean }) {
  return (
    <section className={cx("rounded-xl border border-slate-200 bg-white shadow-sm", className)}>
      {(title || actions) && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
          <h2 className="text-sm font-semibold text-navy-900">{title}</h2>
          <div className="flex flex-wrap gap-2">{actions}</div>
        </div>
      )}
      <div className={pad ? "p-4" : ""}>{children}</div>
    </section>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-xl font-bold text-navy-900 sm:text-2xl">{title}</h1>
        {subtitle && <p className="mt-0.5 text-sm text-slate-500">{subtitle}</p>}
      </div>
      <div className="flex flex-wrap gap-2">{actions}</div>
    </div>
  );
}

export function Kpi({ label, value, hint, tone = "default", icon }: { label: string; value: ReactNode; hint?: ReactNode; tone?: "default" | "good" | "bad" | "warn"; icon?: ReactNode }) {
  const t = { default: "text-navy-900", good: "text-emerald-600", bad: "text-red-600", warn: "text-amber-600" }[tone];
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex items-center justify-between gap-2 text-xs font-medium uppercase tracking-wide text-slate-500"><span className="min-w-0 wrap-anywhere">{label}</span>{icon}</div>
      <div className={cx("mt-1.5 text-xl font-bold sm:text-2xl", t)}>{value}</div>
      {hint && <div className="mt-1 text-xs text-slate-500">{hint}</div>}
    </div>
  );
}

const tones: Record<string, string> = {
  green: "bg-emerald-50 text-emerald-700 ring-emerald-600/20", red: "bg-red-50 text-red-700 ring-red-600/20", amber: "bg-amber-50 text-amber-700 ring-amber-600/20",
  blue: "bg-navy-50 text-navy-800 ring-navy-700/20", gray: "bg-slate-100 text-slate-600 ring-slate-500/20",
};
export function Badge({ tone = "gray", children }: { tone?: keyof typeof tones; children: ReactNode }) {
  return <span className={cx("inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset", tones[tone])}>{children}</span>;
}
export function StatusBadge({ status }: { status: string }) {
  const tone = ({ validated: "green", controlled: "green", approved: "green", paid: "green", received: "green", active: "green", done: "green", pass: "green", matched: "green", quality_control: "amber", waiting_materials: "amber", to_approve: "amber", disputed: "red", completed: "blue", in_progress: "blue", ordered: "blue", planned: "gray", order: "amber", pending: "amber", partial: "amber", partially_received: "amber", unpaid: "red", cancelled: "red", rejected: "red", quarantine: "amber", suspended: "amber", fail: "red" } as Record<string, string>)[status] ?? "gray";
  return <Badge tone={tone}>{STATUS_LABELS[status] ?? status}</Badge>;
}

export function Spinner({ label = "Chargement…" }: { label?: string }) {
  return <div className="flex items-center justify-center gap-2 py-10 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" />{label}</div>;
}
export function ErrorBox({ message }: { message: string }) {
  return <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{message}</div>;
}
export function Empty({ children }: { children: ReactNode }) {
  return <div className="py-8 text-center text-sm text-slate-500">{children}</div>;
}

export function Modal({ open, onClose, title, children, wide, footer }: { open: boolean; onClose: () => void; title: string; children: ReactNode; wide?: boolean; footer?: ReactNode }) {
  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/50 p-0 sm:items-center sm:p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()} role="dialog" aria-modal="true" aria-label={title}>
      <div className={cx("flex max-h-[92vh] w-full flex-col rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl", wide ? "sm:max-w-3xl" : "sm:max-w-lg")}>
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5">
          <h3 className="font-semibold text-navy-900">{title}</h3>
          <button onClick={onClose} className="rounded p-1 text-slate-500 hover:bg-slate-100" aria-label="Fermer"><X className="h-5 w-5" /></button>
        </div>
        <div className="overflow-y-auto px-5 py-4">{children}</div>
        {footer && <div className="flex justify-end gap-2 border-t border-slate-100 px-5 py-3">{footer}</div>}
      </div>
    </div>
  );
}

/** Modale de confirmation avec saisie optionnelle ou obligatoire d'un motif. */
type ConfirmDialogProps = {
  open: boolean; title: string; message?: ReactNode; reasonLabel?: string; confirmLabel?: string; danger?: boolean; onConfirm: (reason: string) => Promise<void>; onClose: () => void;
};
export function ConfirmDialog(props: ConfirmDialogProps) {
  if (!props.open) return null;
  return <ConfirmDialogContent {...props} />;
}

function ConfirmDialogContent({ open, title, message, reasonLabel, confirmLabel = "Confirmer", danger, onConfirm, onClose }: ConfirmDialogProps) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const submit = async () => {
    if (reasonLabel && reason.trim().length < 5) return setErr("Un motif d'au moins 5 caractères est obligatoire.");
    setBusy(true); setErr("");
    try { await onConfirm(reason.trim()); onClose(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <Modal open={open} onClose={onClose} title={title} footer={<><Button variant="secondary" onClick={onClose}>Annuler</Button><Button variant={danger ? "danger" : "primary"} loading={busy} onClick={submit}>{confirmLabel}</Button></>}>
      {message && <p className="mb-3 text-sm text-slate-600">{message}</p>}
      {reasonLabel && <Field label={reasonLabel}><textarea className={inputCls} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>}
      {err && <ErrorBox message={err} />}
    </Modal>
  );
}

export function Field({ label, children, help, error }: { label: string; children: ReactNode; help?: string; error?: string }) {
  return (
    <label className="block text-sm">
      <span className="mb-1 block font-medium text-slate-700">{label}</span>
      {children}
      {help && <span className="mt-1 block text-xs text-slate-500">{help}</span>}
      {error && <span className="mt-1 block text-xs text-red-600">{error}</span>}
    </label>
  );
}

export type FieldDef = {
  name: string; label: string; type?: "text" | "number" | "select" | "textarea" | "date" | "checkbox" | "email" | "password" | "tel";
  options?: { value: string; label: string }[]; required?: boolean; placeholder?: string; step?: string; help?: string; span?: 1 | 2; min?: number;
};

/** Formulaire générique (React Hook Form) en modale. onSubmit reçoit des valeurs typées (nombres convertis, vides → undefined). */
type FormModalProps = {
  open: boolean; onClose: () => void; title: string; fields: FieldDef[]; initial?: Record<string, unknown>;
  /** `key` reste identique tant que le formulaire est ouvert : un renvoi après coupure n'enregistre pas deux fois. */
  onSubmit: (values: Record<string, unknown>, key: string) => Promise<unknown>; submitLabel?: string; wide?: boolean; /** Modification d'une fiche : un champ vidé est envoyé à null pour être effacé. */ clearable?: boolean;
};
export function FormModal(props: FormModalProps) {
  if (!props.open) return null;
  return <FormModalContent {...props} />;
}

function FormModalContent({ open, onClose, title, fields, initial, onSubmit, submitLabel = "Enregistrer", wide, clearable }: FormModalProps) {
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<Record<string, unknown>>({ defaultValues: initial });
  const [err, setErr] = useState("");
  const [key] = useState(() => crypto.randomUUID());
  const submit = handleSubmit(async (raw) => {
    setErr("");
    const v: Record<string, unknown> = {};
    for (const f of fields) {
      const x = raw[f.name];
      if (f.type === "number") v[f.name] = x === "" || x == null || Number.isNaN(Number(x)) ? undefined : Number(x);
      else if (f.type === "checkbox") v[f.name] = !!x;
      else if (f.type === "select") v[f.name] = x === "" ? undefined : x;
      else v[f.name] = x === "" ? (f.required ? "" : undefined) : x;
    }
    if (clearable) for (const f of fields) if (v[f.name] === undefined && initial?.[f.name] != null && initial[f.name] !== "") v[f.name] = null;
    try { await onSubmit(v, key); onClose(); } catch (e) { setErr((e as Error).message); }
  });
  return (
    <Modal open={open} onClose={onClose} title={title} wide={wide}
      footer={<><Button variant="secondary" onClick={onClose} type="button">Annuler</Button><Button loading={isSubmitting} onClick={submit}>{submitLabel}</Button></>}>
      <form onSubmit={submit} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {fields.map((f) => {
          const err = errors[f.name]?.message as string | undefined;
          const common = { ...register(f.name, { required: f.required ? "Champ obligatoire" : false }) };
          return (
            <div key={f.name} className={f.span === 2 || f.type === "textarea" ? "sm:col-span-2" : ""}>
              {f.type === "checkbox" ? (
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4 rounded border-slate-300" {...common} />{f.label}</label>
              ) : (
                <Field label={f.label + (f.required ? " *" : "")} help={f.help} error={err}>
                  {f.type === "select" ? (
                    <select className={inputCls} {...common}><option value="">— Choisir —</option>{f.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
                  ) : f.type === "textarea" ? (
                    <textarea className={inputCls} rows={3} placeholder={f.placeholder} {...common} />
                  ) : (
                    <input className={inputCls} type={f.type ?? "text"} step={f.type === "number" ? f.step ?? "any" : undefined} min={f.min} placeholder={f.placeholder} autoComplete="off" {...common} />
                  )}
                </Field>
              )}
            </div>
          );
        })}
        <button type="submit" className="hidden" />
      </form>
      {err && <div className="mt-3"><ErrorBox message={err} /></div>}
    </Modal>
  );
}

export type Column<T> = { key: string; label: string; render?: (row: T) => ReactNode; align?: "left" | "right" | "center"; sortValue?: (row: T) => string | number; hideOnMobile?: boolean };

export function DataTable<T extends Record<string, unknown>>({ columns, rows, searchKeys, onRowClick, empty = "Aucun enregistrement.", loading, toolbar, pageSize = 50 }: {
  columns: Column<T>[]; rows: T[] | undefined; searchKeys?: string[]; onRowClick?: (r: T) => void; empty?: string; loading?: boolean; toolbar?: ReactNode; pageSize?: number;
}) {
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 } | null>(null);
  const [page, setPage] = useState(0);
  const filtered = useMemo(() => {
    let r = rows ?? [];
    if (q && searchKeys) { const s = q.toLowerCase(); r = r.filter((x) => searchKeys.some((k) => String(x[k] ?? "").toLowerCase().includes(s))); }
    if (sort) {
      const c = columns.find((x) => x.key === sort.key);
      const val = (x: T) => (c?.sortValue ? c.sortValue(x) : (x[sort.key] as string | number));
      r = [...r].sort((a, b) => (val(a) > val(b) ? 1 : val(a) < val(b) ? -1 : 0) * sort.dir);
    }
    return r;
  }, [rows, q, sort, searchKeys, columns]);
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const pageIndex = Math.min(page, pages - 1);
  const view = filtered.slice(pageIndex * pageSize, (pageIndex + 1) * pageSize);
  return (
    <div>
      {(searchKeys || toolbar) && (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          {searchKeys && (
            <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" />
              <input value={q} onChange={(e) => { setQ(e.target.value); setPage(0); }} placeholder="Rechercher…" className={cx(inputCls, "pl-8")} aria-label="Rechercher dans le tableau" />
            </div>
          )}
          {toolbar}
        </div>
      )}
      <div className="overflow-x-auto rounded-lg border border-slate-200">
        <table className="min-w-full divide-y divide-slate-200 text-sm">
          <thead className="bg-slate-50">
            <tr>
              {columns.map((c) => (
                <th key={c.key} onClick={() => setSort((s) => (s?.key === c.key ? { key: c.key, dir: (s.dir * -1) as 1 | -1 } : { key: c.key, dir: 1 }))}
                  className={cx("cursor-pointer select-none whitespace-nowrap px-3 py-2 text-xs font-semibold uppercase tracking-wide text-slate-500", c.align === "right" ? "text-right" : c.align === "center" ? "text-center" : "text-left", c.hideOnMobile && "hidden md:table-cell")}>
                  {c.label}{sort?.key === c.key ? (sort.dir === 1 ? " ▲" : " ▼") : ""}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 bg-white">
            {loading ? <tr><td colSpan={columns.length}><Spinner /></td></tr>
              : view.length === 0 ? <tr><td colSpan={columns.length}><Empty>{empty}</Empty></td></tr>
              : view.map((r, i) => (
                <tr key={String(r.id ?? i)} onClick={onRowClick ? () => onRowClick(r) : undefined} className={cx(onRowClick && "cursor-pointer hover:bg-navy-50/60")}>
                  {columns.map((c) => (
                    <td key={c.key} className={cx("px-3 py-2 align-middle", c.align === "right" ? "text-right tabular-nums" : c.align === "center" ? "text-center" : "", c.hideOnMobile && "hidden md:table-cell")}>
                      {c.render ? c.render(r) : (r[c.key] as ReactNode) ?? "—"}
                    </td>
                  ))}
                </tr>
              ))}
          </tbody>
        </table>
      </div>
      {pages > 1 && (
        <div className="mt-2 flex items-center justify-between text-xs text-slate-500">
          <span>{filtered.length} enregistrements</span>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="secondary" disabled={pageIndex === 0} onClick={() => setPage(pageIndex - 1)}>Précédent</Button>
            <span>{pageIndex + 1} / {pages}</span>
            <Button size="sm" variant="secondary" disabled={pageIndex >= pages - 1} onClick={() => setPage(pageIndex + 1)}>Suivant</Button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Fait défiler la barre d'onglets, jamais la page, jusqu'à l'onglet ouvert. */
const reveal = (el: HTMLElement | null) => { const bar = el?.parentElement; if (el && bar) { const left = el.offsetLeft - bar.offsetLeft; if (left < bar.scrollLeft || left + el.offsetWidth > bar.scrollLeft + bar.clientWidth) bar.scrollLeft = left - 24; } };
export function Tabs({ tabs, value, onChange }: { tabs: { id: string; label: string }[]; value: string; onChange: (id: string) => void }) {
  return (
    <div className="mb-4 flex gap-1 overflow-x-auto border-b border-slate-200" role="tablist">
      {tabs.map((t) => (
        <button key={t.id} role="tab" aria-selected={value === t.id} ref={value === t.id ? reveal : undefined} onClick={() => onChange(t.id)}
          className={cx("whitespace-nowrap border-b-2 px-3.5 py-2 text-sm font-medium transition", value === t.id ? "border-navy-900 text-navy-900" : "border-transparent text-slate-500 hover:text-slate-800")}>{t.label}</button>
      ))}
    </div>
  );
}

export function Dl({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
      {items.map(([k, v]) => (<div key={k} className="flex justify-between gap-3 border-b border-slate-100 py-1"><dt className="text-slate-500">{k}</dt><dd className="text-right font-medium text-slate-900">{v ?? "—"}</dd></div>))}
    </dl>
  );
}

export function DateRange({ from, to, onChange }: { from: string; to: string; onChange: (from: string, to: string) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <input type="date" value={from} onChange={(e) => onChange(e.target.value, to)} className={cx(inputCls, "w-auto!")} aria-label="Du" />
      <span className="text-slate-400">au</span>
      <input type="date" value={to} onChange={(e) => onChange(from, e.target.value)} className={cx(inputCls, "w-auto!")} aria-label="Au" />
    </div>
  );
}
export function Select({ value, onChange, options, placeholder, className }: { value: string; onChange: (v: string) => void; options: { value: string; label: string }[]; placeholder?: string; className?: string }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} className={cx(inputCls, "w-auto! max-w-full", className)}>
      {placeholder !== undefined && <option value="">{placeholder}</option>}
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
}
