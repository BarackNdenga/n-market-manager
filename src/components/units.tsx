"use client";
import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { api, useToast } from "@/lib/client";
import { Button, ErrorBox, Field, Modal, inputCls } from "@/components/ui";

export type UnitDef = { unit: string; factor: number };
export type WithUnits = { unit: string; units?: UnitDef[] | null };
/** Nombre d'unités de base contenues dans l'unité choisie (1 pour l'unité de base). */
export const unitFactor = (p: WithUnits | undefined, unit: string | undefined) => (p?.units ?? []).find((u) => u.unit === unit)?.factor ?? 1;

/** Choix de l'unité de saisie ; un produit sans conversion affiche simplement son unité. */
export function UnitSelect({ product, value, onChange, className }: { product?: WithUnits; value?: string; onChange: (unit: string) => void; className?: string }) {
  if (!product?.units?.length) return <input className={`${inputCls} ${className ?? ""}`} disabled value={product?.unit ?? ""} aria-label="Unité" />;
  return <select className={`${inputCls} ${className ?? ""}`} aria-label="Unité" value={value || product.unit} onChange={(e) => onChange(e.target.value === product.unit ? "" : e.target.value)}>
    <option value={product.unit}>{product.unit}</option>{product.units.map((u) => <option key={u.unit} value={u.unit}>{u.unit} ({u.factor} {product.unit})</option>)}
  </select>;
}

export function UnitsModal({ product, onClose, done }: { product: (WithUnits & { id: string; name: string }) | null; onClose: () => void; done: () => void }) {
  if (!product) return null;
  return <UnitsForm key={product.id} product={product} onClose={onClose} done={done} />;
}
function UnitsForm({ product, onClose, done }: { product: WithUnits & { id: string; name: string }; onClose: () => void; done: () => void }) {
  const toast = useToast();
  const [rows, setRows] = useState(() => { const r = (product.units ?? []).map((u) => ({ unit: u.unit, factor: String(u.factor) })); return r.length ? r : [{ unit: "", factor: "" }]; });
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const set = (i: number, p: Partial<{ unit: string; factor: string }>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...p } : r)));
  const save = async () => {
    setBusy(true); setErr("");
    try {
      await api(`/products/${product.id}/units`, { method: "PUT", body: { units: rows.filter((r) => r.unit.trim() || r.factor).map((r) => ({ unit: r.unit, factor: Number(r.factor) })) } });
      toast("Conversions enregistrées"); onClose(); done();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={`Unités de ${product.name}`} footer={<><Button variant="secondary" onClick={onClose}>Annuler</Button><Button loading={busy} onClick={save}>Enregistrer</Button></>}>
      <p className="mb-3 text-sm text-slate-500">Le stock est tenu en {product.unit}. Ajoutez les autres unités que vous utilisez pour acheter, produire ou vendre, avec le contenu réellement pesé ou compté.</p>
      <div className="space-y-2">{rows.map((r, i) => (
        <div key={i} className="grid grid-cols-12 items-end gap-2">
          <div className="col-span-5"><Field label="1 (nom de l'unité)"><input className={inputCls} placeholder="sac, kopo, carton…" value={r.unit} onChange={(e) => set(i, { unit: e.target.value })} /></Field></div>
          <div className="col-span-5"><Field label={`contient (${product.unit})`}><input type="number" min="0" step="any" className={inputCls} value={r.factor} onChange={(e) => set(i, { factor: e.target.value })} /></Field></div>
          <div className="col-span-2"><Button variant="ghost" size="sm" aria-label="Supprimer l'unité" onClick={() => setRows(rows.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></Button></div>
        </div>))}
        <Button variant="secondary" size="sm" onClick={() => setRows([...rows, { unit: "", factor: "" }])}><Plus className="h-4 w-4" />Unité</Button></div>
      <p className="mt-3 text-xs text-slate-500">Une modification ne change pas les achats, recettes et ventes déjà enregistrés.</p>
      {err && <div className="mt-3"><ErrorBox message={err} /></div>}
    </Modal>
  );
}
