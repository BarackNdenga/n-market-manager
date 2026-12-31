"use client";
import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { api, useToast } from "@/lib/client";
import { Badge, Button, Card, ErrorBox, Field, inputCls } from "@/components/ui";
import { computeTaxes, type TaxRate } from "@/lib/taxes";
import { fmtMoney } from "@/lib/format";

export type InvoiceTaxes = { enabled: boolean; taxes: TaxRate[]; validatedBy?: string; reference?: string; month: Record<"USD" | "CDF", number>; year: Record<"USD" | "CDF", number> };
type Row = { code: string; label: string; ratePct: string; includedInPrice: boolean };

export function InvoiceTaxesCard({ data, canManage, onSaved }: { data: InvoiceTaxes; canManage: boolean; onSaved: () => void }) {
  const toast = useToast(); const [rows, setRows] = useState<Row[]>(data.taxes.map((t) => ({ ...t, ratePct: String(t.ratePct) })));
  const [enabled, setEnabled] = useState(data.enabled); const [by, setBy] = useState(data.validatedBy ?? ""); const [ref, setRef] = useState(data.reference ?? ""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const set = (i: number, p: Partial<Row>) => setRows(rows.map((r, k) => (k === i ? { ...r, ...p } : r)));
  const taxes = rows.map((r) => ({ ...r, ratePct: Number(r.ratePct) })); const sample = computeTaxes([{ amount: 100 }], 0, taxes.filter((t) => t.ratePct > 0));
  const save = async () => { setBusy(true); setErr(""); try { await api("/tax/invoice-taxes", { method: "PUT", body: { enabled, taxes, validatedBy: by || undefined, reference: ref || undefined } }); toast("Taxes sur facture enregistrées"); onSaved(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); } };
  return (
    <Card title="Taxes sur les factures" actions={<Badge tone={data.enabled ? "green" : "gray"}>{data.enabled ? "Appliquées aux nouvelles ventes" : "Non appliquées"}</Badge>}>
      <p className="mb-3 text-sm text-slate-600">Le logiciel ne propose aucun taux. Saisissez ceux que votre comptable a validés. Les ventes et devis déjà enregistrés gardent leurs taxes d&apos;origine. La taxe payée à vos fournisseurs n&apos;est pas suivie séparément : elle reste comprise dans le prix d&apos;achat.</p>
      <p className="mb-3 text-sm">Taxes facturées, retours déduits : <b>{fmtMoney(data.month.USD)} et {fmtMoney(data.month.CDF, "CDF")}</b> ce mois, <b>{fmtMoney(data.year.USD)} et {fmtMoney(data.year.CDF, "CDF")}</b> cette année. Ce n&apos;est pas une déclaration officielle.</p>
      <div className="space-y-2">{rows.map((r, i) => <div key={i} className="grid grid-cols-2 items-end gap-2 rounded-lg border border-slate-200 p-2 sm:grid-cols-[6rem_1fr_7rem_12rem_auto]">
        <Field label="Code"><input disabled={!canManage} className={inputCls} value={r.code} onChange={(e) => set(i, { code: e.target.value })} /></Field><Field label="Libellé"><input disabled={!canManage} className={inputCls} value={r.label} onChange={(e) => set(i, { label: e.target.value })} /></Field>
        <Field label="Taux (%)"><input disabled={!canManage} type="number" min="0" step="any" className={inputCls} value={r.ratePct} onChange={(e) => set(i, { ratePct: e.target.value })} /></Field>
        <Field label="Application"><select disabled={!canManage} className={inputCls} value={r.includedInPrice ? "in" : "out"} onChange={(e) => set(i, { includedInPrice: e.target.value === "in" })}><option value="out">Ajoutée au prix</option><option value="in">Déjà dans le prix</option></select></Field>
        {canManage && <Button variant="ghost" aria-label="Retirer la taxe" onClick={() => setRows(rows.filter((_, k) => k !== i))}><Trash2 className="h-4 w-4" /></Button>}</div>)}
        {!rows.length && <p className="text-sm text-slate-500">Aucune taxe enregistrée.</p>}</div>
      {canManage && <><Button className="mt-2" size="sm" variant="secondary" onClick={() => setRows([...rows, { code: "", label: "", ratePct: "", includedInPrice: false }])}><Plus className="h-4 w-4" />Taxe</Button>
        <div className="mt-3 grid gap-3 sm:grid-cols-2"><Field label="Taux validés par (professionnel)"><input className={inputCls} value={by} onChange={(e) => setBy(e.target.value)} /></Field><Field label="Référence du texte ou du document"><input className={inputCls} value={ref} onChange={(e) => setRef(e.target.value)} /></Field></div>
        <label className="mt-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />Appliquer ces taxes aux nouvelles ventes</label>
        {sample.lines.length > 0 && <p className="mt-2 text-xs text-slate-500">Exemple : un article vendu {fmtMoney(100)} donnera {fmtMoney(sample.base)} hors taxes, {fmtMoney(sample.taxTotal)} de taxes, {fmtMoney(sample.total)} à payer.</p>}
        {err && <div className="mt-3"><ErrorBox message={err} /></div>}<Button className="mt-3" loading={busy} onClick={save}>Enregistrer les taxes</Button></>}
    </Card>
  );
}
