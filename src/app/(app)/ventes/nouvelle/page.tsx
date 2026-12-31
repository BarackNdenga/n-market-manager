"use client";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Plus, Trash2 } from "lucide-react";
import { api, newKey, useApi, useToast } from "@/lib/client";
import { Button, Card, ErrorBox, Field, PageHeader, inputCls } from "@/components/ui";
import { fmtMoney, fmtNum, PAYMENT_METHODS, todayKinshasa } from "@/lib/format";

import { computeTaxes, type TaxRate } from "@/lib/taxes";
import { UnitSelect, unitFactor, type UnitDef } from "@/components/units";

type Prod = { id: string; name: string; sku: string; unit: string; units?: UnitDef[]; kind: string; salePrice: number; stockQty: number; taxExempt: boolean };
type Line = { productId: string; unit: string; qty: string; unitPrice: string; discount: string };
const empty = (): Line => ({ productId: "", unit: "", qty: "1", unitPrice: "", discount: "0" });

export default function NewSalePage() {
  const router = useRouter(); const toast = useToast();
  const products = useApi<Prod[]>("/products");
  const customers = useApi<{ id: string; name: string; balanceUsd: number }[]>("/customers");
  const accounts = useApi<{ id: string; name: string; currency: string }[]>("/finance/accounts");
  const posList = useApi<{ id: string; name: string }[]>("/pos");
  const settings = useApi<{ fxRate: string; operationalConfig?: { taxes?: TaxRate[]; invoiceTaxes?: { enabled: boolean } } }>("/admin/settings");
  const [currency, setCurrency] = useState("USD");
  const [customerId, setCustomerId] = useState("");
  const [posId, setPosId] = useState("");
  const [date, setDate] = useState(todayKinshasa());
  const [lines, setLines] = useState<Line[]>([empty()]);
  const [discount, setDiscount] = useState("0");
  const [accountId, setAccountId] = useState("");
  const [paid, setPaid] = useState<string>("");
  const [method, setMethod] = useState("cash");
  const [notes, setNotes] = useState(""); const [validUntil, setValidUntil] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [key] = useState(newKey);
  const fx = currency === "CDF" ? Number(settings.data?.fxRate ?? 1) : 1;
  const sellable = (products.data ?? []).filter((p) => ["finished", "semi_finished"].includes(p.kind));
  const lineTotal = (l: Line) => Math.max(0, Number(l.qty) * Number(l.unitPrice) - Number(l.discount || 0));
  const subtotal = lines.reduce((s, l) => s + lineTotal(l), 0);
  const rules = settings.data?.operationalConfig; const taxed = computeTaxes(lines.map((l) => ({ amount: lineTotal(l), exempt: sellable.find((p) => p.id === l.productId)?.taxExempt })), Math.min(subtotal, Number(discount || 0)), rules?.invoiceTaxes?.enabled ? rules.taxes ?? [] : []);
  const total = taxed.total;
  const accs = useMemo(() => (accounts.data ?? []).filter((a) => a.currency === currency), [accounts.data, currency]);
  const paidNum = paid === "" ? total : Number(paid);
  const setLine = (i: number, patch: Partial<Line>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const pick = (i: number, id: string) => { const p = sellable.find((x) => x.id === id); setLine(i, { productId: id, unit: "", unitPrice: p ? priceFor(p, "") : "" }); };
  const priceFor = (p: Prod, unit: string) => String(Math.round(p.salePrice * unitFactor(p, unit) * fx * 100) / 100);

  const submit = async (mode: "sale" | "order" | "quote") => {
    setBusy(true); setErr("");
    try {
      const body = {
        mode, validUntil: mode === "quote" ? validUntil || undefined : undefined, currency, customerId: customerId || undefined, posId: posId || undefined, saleDate: date, notes: notes || undefined, discount: Number(discount || 0), idempotencyKey: key,
        items: lines.filter((l) => l.productId).map((l) => ({ productId: l.productId, qty: Number(l.qty), unit: l.unit || undefined, unitPrice: Number(l.unitPrice), discount: Number(l.discount || 0) })),
        payment: mode === "sale" && paidNum > 0 ? { accountId, amount: paidNum, method } : undefined,
      };
      if (!body.items.length) throw new Error("Ajoutez au moins un produit.");
      if (body.payment && !accountId) throw new Error("Choisissez le compte qui reçoit le paiement.");
      const r = await api<{ id: string }>("/sales", { body });
      toast({ sale: "Vente validée", order: "Commande enregistrée", quote: "Devis enregistré" }[mode]);
      router.replace(`/ventes/${r.id}`);
    } catch (e) { setErr((e as Error).message); setBusy(false); }
  };
  return (
    <div>
      <PageHeader title="Nouvelle vente" subtitle="La validation sort le stock (FEFO), crée la facture et enregistre l'encaissement" />
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Card title="Informations">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Client (obligatoire pour une vente à crédit)"><select className={inputCls} value={customerId} onChange={(e) => setCustomerId(e.target.value)}><option value="">Client comptoir</option>{customers.data?.map((c) => <option key={c.id} value={c.id}>{c.name}{c.balanceUsd > 0 ? ` (dû ${fmtMoney(c.balanceUsd)})` : ""}</option>)}</select></Field>
              <Field label="Point de vente (stock débité)"><select className={inputCls} value={posId} onChange={(e) => setPosId(e.target.value)}><option value="">Entrepôt principal</option>{posList.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
              <Field label="Devise"><select className={inputCls} value={currency} onChange={(e) => { setCurrency(e.target.value); setLines((ls) => ls.map((l) => ({ ...l, productId: "", unitPrice: "" }))); setAccountId(""); }}><option value="USD">USD</option><option value="CDF">CDF (1 USD = {fmtNum(settings.data?.fxRate ?? 0, 2)} CDF)</option></select></Field>
              <Field label="Date"><input type="date" className={inputCls} value={date} onChange={(e) => setDate(e.target.value)} /></Field>
            </div>
          </Card>
          <Card title="Produits" actions={<Button size="sm" variant="secondary" onClick={() => setLines([...lines, empty()])}><Plus className="h-4 w-4" />Ligne</Button>}>
            <div className="space-y-3">
              {lines.map((l, i) => {
                const p = sellable.find((x) => x.id === l.productId);
                return (
                  <div key={i} className="grid grid-cols-12 items-end gap-2 rounded-lg border border-slate-100 p-2">
                    <div className="col-span-12 sm:col-span-4"><Field label="Produit"><select className={inputCls} value={l.productId} onChange={(e) => pick(i, e.target.value)}><option value="">— Choisir —</option>{sellable.map((x) => <option key={x.id} value={x.id}>{x.name} ({fmtNum(x.stockQty)} {x.unit})</option>)}</select></Field></div>
                    <div className="col-span-4 sm:col-span-2"><Field label={`Qté${p ? ` (${l.unit || p.unit})` : ""}`}><input type="number" min="0" step="any" className={inputCls} value={l.qty} onChange={(e) => setLine(i, { qty: e.target.value })} />{!!p?.units?.length && <UnitSelect className="mt-1" product={p} value={l.unit} onChange={(unit) => setLine(i, { unit, unitPrice: priceFor(p, unit) })} />}</Field></div>
                    <div className="col-span-4 sm:col-span-2"><Field label="Prix unit."><input type="number" min="0" step="any" className={inputCls} value={l.unitPrice} onChange={(e) => setLine(i, { unitPrice: e.target.value })} /></Field></div>
                    <div className="col-span-4 sm:col-span-2"><Field label="Remise"><input type="number" min="0" step="any" className={inputCls} value={l.discount} onChange={(e) => setLine(i, { discount: e.target.value })} /></Field></div>
                    <div className="col-span-10 text-right text-sm font-semibold sm:col-span-1">{fmtMoney(lineTotal(l), currency)}</div>
                    <div className="col-span-2 sm:col-span-1"><Button variant="ghost" size="sm" onClick={() => setLines(lines.length > 1 ? lines.filter((_, j) => j !== i) : lines)} aria-label="Supprimer la ligne"><Trash2 className="h-4 w-4" /></Button></div>
                  </div>
                );
              })}
            </div>
          </Card>
        </div>
        <div className="space-y-4">
          <Card title="Règlement">
            <div className="space-y-3">
              <Field label="Remise globale"><input type="number" min="0" step="any" className={inputCls} value={discount} onChange={(e) => setDiscount(e.target.value)} /></Field>
              <div className="rounded-lg bg-navy-50 p-3 text-sm"><div className="flex justify-between"><span>Sous-total</span><span>{fmtMoney(subtotal, currency)}</span></div>{taxed.lines.map((t) => <div key={t.code} className="flex justify-between text-slate-600"><span>{t.label} ({fmtNum(t.ratePct, 2)} %){rules?.taxes?.find((x) => x.code === t.code)?.includedInPrice ? ", comprise" : ""}</span><span>{fmtMoney(t.amount, currency)}</span></div>)}<div className="mt-1 flex justify-between text-base font-bold text-navy-900"><span>TOTAL</span><span>{fmtMoney(total, currency)}</span></div></div>
              <Field label="Compte encaissé"><select className={inputCls} value={accountId} onChange={(e) => setAccountId(e.target.value)}><option value="">—</option>{accs.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></Field>
              <Field label="Montant payé maintenant" help="Laisser vide = payé en totalité ; 0 = vente à crédit"><input type="number" min="0" step="any" className={inputCls} placeholder={String(total)} value={paid} onChange={(e) => setPaid(e.target.value)} /></Field>
              <Field label="Mode de paiement"><select className={inputCls} value={method} onChange={(e) => setMethod(e.target.value)}>{Object.entries(PAYMENT_METHODS).filter(([k]) => k !== "credit").map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
              <p className="text-sm text-slate-600">Reste à payer : <b className={total - paidNum > 0 ? "text-red-600" : ""}>{fmtMoney(Math.max(0, total - paidNum), currency)}</b></p>
              <Field label="Notes"><textarea rows={2} className={inputCls} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
              {err && <ErrorBox message={err} />}
              <Button className="w-full" loading={busy} onClick={() => submit("sale")}>Valider la vente</Button>
              <Button className="w-full" variant="secondary" disabled={busy} onClick={() => submit("order")}>Enregistrer comme commande en attente</Button>
              <div className="border-t border-slate-100 pt-3"><Field label="Devis valable jusqu'au" help="Un devis exige un client. Il ne touche ni le stock ni la caisse."><input type="date" className={inputCls} value={validUntil} onChange={(e) => setValidUntil(e.target.value)} /></Field></div>
              <Button className="w-full" variant="secondary" disabled={busy || !customerId} onClick={() => submit("quote")}>Enregistrer comme devis</Button>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
