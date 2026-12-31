"use client";
import { use, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Ban, CheckCircle2, FileText, HandCoins, Receipt, Undo2 } from "lucide-react";
import { api, newKey, useApi, useCan, useToast } from "@/lib/client";
import { Button, Card, ConfirmDialog, DataTable, Dl, ErrorBox, FormModal, Kpi, Modal, PageHeader, Spinner, StatusBadge, inputCls, Field } from "@/components/ui";
import { fmtDate, fmtMoney, fmtNum, PAYMENT_METHODS } from "@/lib/format";

type R = Record<string, any>;  
type D = { sale: R; customer: R | null; posName: string | null; items: R[]; payments: R[]; returns: R[] };
type Acc = { id: string; name: string; currency: string }[];

function ReturnModal({ d, accounts, open, onClose, done }: { d: D; accounts: Acc; open: boolean; onClose: () => void; done: () => void }) {
  const toast = useToast();
  const [qty, setQty] = useState<Record<string, string>>({});
  const [restock, setRestock] = useState<Record<string, boolean>>({});
  const [reason, setReason] = useState("");
  const [acc, setAcc] = useState("");
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const [key] = useState(newKey);
  const submit = async () => {
    setBusy(true); setErr("");
    try {
      const items = d.items.filter((i) => Number(qty[i.id]) > 0).map((i) => ({ saleItemId: i.id, qty: Number(qty[i.id]), restock: restock[i.id] !== false }));
      if (!items.length) throw new Error("Indiquez au moins une quantité retournée.");
      const r = await api<{ returnValue: number; refund: number }>(`/sales/${d.sale.id}/returns`, { body: { reason, items, refundAccountId: acc || undefined, idempotencyKey: key } });
      toast(`Retour enregistré (${fmtMoney(r.returnValue, d.sale.currency)}${r.refund ? `, remboursé ${fmtMoney(r.refund, d.sale.currency)}` : ""})`); onClose(); done();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <Modal open={open} onClose={onClose} title="Retour client" wide footer={<><Button variant="secondary" onClick={onClose}>Annuler</Button><Button loading={busy} onClick={submit}>Enregistrer le retour</Button></>}>
      <div className="space-y-3">
        {d.items.map((i) => (
          <div key={i.id} className="grid grid-cols-12 items-center gap-2 rounded-lg border border-slate-100 p-2 text-sm">
            <div className="col-span-12 sm:col-span-5 font-medium">{i.product_name}<div className="text-xs text-slate-500">Vendu {fmtNum(i.qty)} — déjà retourné {fmtNum(i.returned_qty)}</div></div>
            <div className="col-span-5 sm:col-span-3"><input type="number" min="0" max={Number(i.qty) - Number(i.returned_qty)} step="any" placeholder="Qté" className={inputCls} value={qty[i.id] ?? ""} onChange={(e) => setQty({ ...qty, [i.id]: e.target.value })} /></div>
            <label className="col-span-7 flex items-center gap-2 sm:col-span-4"><input type="checkbox" checked={restock[i.id] !== false} onChange={(e) => setRestock({ ...restock, [i.id]: e.target.checked })} />Remettre en stock</label>
          </div>))}
        <Field label="Motif du retour *"><textarea rows={2} className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <Field label="Compte de remboursement (si le client a déjà payé)"><select className={inputCls} value={acc} onChange={(e) => setAcc(e.target.value)}><option value="">—</option>{accounts.filter((a) => a.currency === d.sale.currency).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></Field>
        {err && <ErrorBox message={err} />}
      </div>
    </Modal>
  );
}

export default function SaleDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data, error, reload } = useApi<D>(`/sales/${id}`);
  const accounts = useApi<Acc>("/finance/accounts");
  const can = useCan(); const toast = useToast();
  const [modal, setModal] = useState<"pay" | "validate" | "cancel" | "return" | null>(null);
  const [key] = useState(newKey);
  if (error) return <ErrorBox message={error} />;
  if (!data) return <Spinner />;
  const s = data.sale, cur = s.currency as string;
  const accOpts = (accounts.data ?? []).filter((a) => a.currency === cur).map((a) => ({ value: a.id, label: a.name }));
  const payFields = [{ name: "accountId", label: "Compte encaissé", type: "select" as const, required: true, options: accOpts },
    { name: "amount", label: `Montant (${cur})`, type: "number" as const, required: true }, { name: "method", label: "Mode de paiement", type: "select" as const, options: Object.entries(PAYMENT_METHODS).filter(([k]) => k !== "credit").map(([value, label]) => ({ value, label })) }];
  return (
    <div>
      <Link href="/ventes" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-navy-900"><ArrowLeft className="h-4 w-4" />Ventes</Link>
      <PageHeader title={s.invoiceNumber ?? s.number} subtitle={`${s.number}${s.quoteNumber && s.quoteNumber !== s.number ? ` (devis ${s.quoteNumber})` : ""}${s.status === "quote" && s.validUntil ? ` · valable jusqu'au ${fmtDate(s.validUntil)}` : ""} · ${fmtDate(s.saleDate)} · ${data.customer?.name ?? "Client comptoir"} · ${data.posName ?? "Entrepôt"}`}
        actions={<>
          <StatusBadge status={s.status} />
          {can("sales.view") && <a href={`/api/sales/${id}/invoice.pdf`} target="_blank" rel="noreferrer"><Button variant="secondary"><FileText className="h-4 w-4" />{s.invoiceNumber ? "Facture PDF" : s.status === "quote" ? "Devis PDF" : "Commande PDF"}</Button></a>}
          {s.status === "validated" && can("sales.view") && <a href={`/api/sales/${id}/delivery-note.pdf`} target="_blank" rel="noreferrer"><Button variant="secondary"><FileText className="h-4 w-4" />Bon de livraison</Button></a>}
          {s.status === "quote" && can("sales.create") && <Button variant="success" onClick={async () => { try { await api(`/sales/${id}/accept`, { body: {} }); toast("Devis accepté : il est devenu une commande"); reload(); } catch (e) { toast((e as Error).message, "error"); } }}><CheckCircle2 className="h-4 w-4" />Devis accepté</Button>}
          {s.status === "order" && can("sales.create") && <Button variant="success" onClick={() => setModal("validate")}><CheckCircle2 className="h-4 w-4" />Valider la commande</Button>}
          {s.status === "validated" && Number(s.balance) > 0 && can("sales.create") && <Button onClick={() => setModal("pay")}><HandCoins className="h-4 w-4" />Encaisser</Button>}
          {s.status === "validated" && can("sales.cancel") && <Button variant="secondary" onClick={() => setModal("return")}><Undo2 className="h-4 w-4" />Retour</Button>}
          {s.status !== "cancelled" && can("sales.cancel") && Number(s.returnedTotal) === 0 && <Button variant="danger" onClick={() => setModal("cancel")}><Ban className="h-4 w-4" />Annuler</Button>}
        </>} />
      {s.status === "cancelled" && <div className="mb-4"><ErrorBox message={`Vente annulée — motif : ${s.cancelReason}`} /></div>}
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Kpi label="Total" value={fmtMoney(s.total, cur)} /><Kpi label="Payé" value={fmtMoney(s.paid, cur)} tone="good" />
        <Kpi label="Retours" value={fmtMoney(s.returnedTotal, cur)} /><Kpi label="Reste à payer" value={fmtMoney(s.balance, cur)} tone={Number(s.balance) > 0 ? "bad" : "good"} />
      </div>
      {s.taxLines?.length > 0 && <p className="mb-3 text-sm text-slate-600">Dont taxes : {(s.taxLines as R[]).map((t) => `${t.label} ${fmtNum(t.ratePct)} % = ${fmtMoney(t.amount, cur)}`).join(" · ")}. Montant hors taxes : {fmtMoney(Number(s.total) - Number(s.taxTotal), cur)}.</p>}
      <Card title="Lignes et lots concernés" className="mb-4" pad={false}><div className="p-3"><DataTable<R> rows={data.items} columns={[
        { key: "product_name", label: "Produit" }, { key: "qty", label: "Qté", align: "right", render: (i) => `${fmtNum(i.qty)} ${i.unit}` },
        { key: "unit_price", label: "Prix unit.", align: "right", render: (i) => fmtMoney(i.unit_price, cur) }, { key: "discount", label: "Remise", align: "right", render: (i) => fmtMoney(i.discount, cur) },
        { key: "line_total", label: "Total", align: "right", render: (i) => fmtMoney(i.line_total, cur) }, { key: "returned_qty", label: "Retourné", align: "right", render: (i) => fmtNum(i.returned_qty) },
        { key: "lots", label: "Lots", render: (i) => <div className="flex flex-wrap gap-1">{(i.lots as R[]).map((l, k) => <Link key={k} href={`/tracabilite?search=${l.lotNumber}`} className="rounded bg-navy-50 px-1.5 py-0.5 text-xs text-navy-800 hover:underline">{l.lotNumber}</Link>)}</div> }]} /></div></Card>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Paiements" pad={false}><div className="p-3"><DataTable<R> rows={data.payments} columns={[
          { key: "payment_date", label: "Date", render: (p) => fmtDate(p.payment_date) }, { key: "reference", label: "Référence" },
          { key: "amount", label: "Montant", align: "right", render: (p) => `${p.direction === "out" ? "−" : ""}${fmtMoney(p.amount, p.currency)}` }, { key: "account_name", label: "Compte" },
          { key: "st", label: "", render: (p) => p.status === "cancelled" ? <StatusBadge status="cancelled" /> : <a href={`/api/payments/${p.id}/receipt.pdf`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-navy-700 hover:underline"><Receipt className="h-3.5 w-3.5" />Reçu</a> }]} /></div></Card>
        <Card title="Retours et remboursements"><DataTable<R> rows={data.returns} empty="Aucun retour." columns={[{ key: "number", label: "Avoir", render: (r) => <a className="text-navy-700 hover:underline" href={`/api/sale-returns/${r.id}/credit-note.pdf`} target="_blank" rel="noreferrer">{r.number}</a> }, { key: "return_date", label: "Date", render: (r) => fmtDate(r.return_date) }, { key: "return_value", label: "Valeur", align: "right", render: (r) => fmtMoney(r.return_value, cur) }, { key: "refund_amount", label: "Remboursé", align: "right", render: (r) => fmtMoney(r.refund_amount, cur) }, { key: "reason", label: "Motif" }]} /></Card>
      </div>
      {s.notes && <Card title="Notes" className="mt-4"><Dl items={[["Notes", s.notes], ["Vendeur", s.sellerName]]} /></Card>}
      <FormModal open={modal === "pay"} onClose={() => setModal(null)} title="Encaisser un paiement" fields={payFields} initial={{ amount: Number(s.balance) }} submitLabel="Encaisser"
        onSubmit={async (v) => { await api(`/sales/${id}/payments`, { body: { ...v, idempotencyKey: key } }); toast("Paiement enregistré"); reload(); }} />
      <FormModal open={modal === "validate"} onClose={() => setModal(null)} title="Valider la commande" fields={[...payFields.map((f) => ({ ...f, required: false })), ]} initial={{ amount: Number(s.total) }} submitLabel="Valider"
        onSubmit={async (v) => { await api(`/sales/${id}/validate`, { body: { payment: v.accountId && Number(v.amount) > 0 ? v : undefined, idempotencyKey: key } }); toast("Commande validée : stock sorti, facture créée"); reload(); }} />
      <ConfirmDialog open={modal === "cancel"} onClose={() => setModal(null)} title={s.status === "quote" ? "Annuler le devis" : "Annuler la vente"} danger reasonLabel="Motif justifié de l'annulation" confirmLabel="Annuler la vente"
        message="Le stock est restitué et les paiements sont contre-passés. L'opération reste tracée dans l'historique."
        onConfirm={async (reason) => { await api(`/sales/${id}/cancel`, { body: { reason } }); toast("Vente annulée"); reload(); }} />
      <ReturnModal d={data} accounts={accounts.data ?? []} open={modal === "return"} onClose={() => setModal(null)} done={reload} />
    </div>
  );
}
