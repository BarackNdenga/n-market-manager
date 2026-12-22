"use client";
import { useState } from "react";
import { Plus, Trash2, PackageCheck, Ban } from "lucide-react";
import { api, newKey, useApi, useCan, useToast } from "@/lib/client";
import { Button, Card, ConfirmDialog, DataTable, ErrorBox, Field, FormModal, Modal, PageHeader, Spinner, StatusBadge, Tabs, inputCls } from "@/components/ui";
import { fmtDate, fmtMoney, fmtNum } from "@/lib/format";

type R = Record<string, any>;

function NewOrder({ open, onClose, done }: { open: boolean; onClose: () => void; done: () => void }) {
  const toast = useToast();
  const suppliers = useApi<R[]>("/suppliers"); const products = useApi<R[]>("/products");
  const [supplierId, setSupplierId] = useState(""); const [currency, setCurrency] = useState("USD"); const [expected, setExpected] = useState(""); const [ancillaryCosts, setAncillaryCosts] = useState("");
  const [lines, setLines] = useState([{ productId: "", qty: "", unitPrice: "" }]);
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const buyable = (products.data ?? []).filter((p) => p.kind !== "finished" || true);
  const set = (i: number, p: Record<string, string>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...p } : l)));
  const itemTotal = lines.reduce((s, l) => s + Number(l.qty) * Number(l.unitPrice), 0);
  const total = itemTotal + Number(ancillaryCosts || 0);
  const submit = async () => {
    setBusy(true); setErr("");
    try {
      await api("/purchase-orders", { body: { supplierId, currency, expectedDate: expected || undefined, ancillaryCosts: Number(ancillaryCosts || 0), items: lines.filter((l) => l.productId).map((l) => ({ productId: l.productId, qty: Number(l.qty), unitPrice: Number(l.unitPrice) })) } });
      toast("Bon de commande créé"); onClose(); done(); setLines([{ productId: "", qty: "", unitPrice: "" }]); setAncillaryCosts("");
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <Modal open={open} onClose={onClose} title="Nouveau bon de commande" wide footer={<><Button variant="secondary" onClick={onClose}>Annuler</Button><Button loading={busy} onClick={submit}>Créer</Button></>}>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Fournisseur *"><select className={inputCls} value={supplierId} onChange={(e) => setSupplierId(e.target.value)}><option value="">—</option>{suppliers.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
        <Field label="Devise"><select className={inputCls} value={currency} onChange={(e) => setCurrency(e.target.value)}><option>USD</option><option>CDF</option></select></Field>
        <Field label="Livraison prévue"><input type="date" className={inputCls} value={expected} onChange={(e) => setExpected(e.target.value)} /></Field>
      </div>
      <div className="mt-3 max-w-sm"><Field label={`Frais annexes inclus dans la facture (${currency})`}><input type="number" min="0" step="0.01" className={inputCls} value={ancillaryCosts} onChange={(e) => setAncillaryCosts(e.target.value)} /></Field><p className="mt-1 text-xs text-slate-500">Répartis au prorata de la valeur des articles, puis ajoutés au coût des lots et au montant dû au fournisseur.</p></div>
      <div className="mt-4 space-y-2">
        {lines.map((l, i) => (
          <div key={i} className="grid grid-cols-12 items-end gap-2">
            <div className="col-span-12 sm:col-span-6"><Field label="Produit"><select className={inputCls} value={l.productId} onChange={(e) => set(i, { productId: e.target.value })}><option value="">—</option>{buyable.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.unit})</option>)}</select></Field></div>
            <div className="col-span-5 sm:col-span-2"><Field label="Quantité"><input type="number" min="0" step="any" className={inputCls} value={l.qty} onChange={(e) => set(i, { qty: e.target.value })} /></Field></div>
            <div className="col-span-5 sm:col-span-3"><Field label={`Prix unitaire (${currency})`}><input type="number" min="0" step="any" className={inputCls} value={l.unitPrice} onChange={(e) => set(i, { unitPrice: e.target.value })} /></Field></div>
            <div className="col-span-2 sm:col-span-1"><Button variant="ghost" size="sm" onClick={() => setLines(lines.length > 1 ? lines.filter((_, j) => j !== i) : lines)} aria-label="Supprimer"><Trash2 className="h-4 w-4" /></Button></div>
          </div>))}
        <Button variant="secondary" size="sm" onClick={() => setLines([...lines, { productId: "", qty: "", unitPrice: "" }])}><Plus className="h-4 w-4" />Ajouter une ligne</Button>
        <div className="text-right text-sm"><p>Sous-total articles : {fmtMoney(itemTotal, currency)}</p><p>Frais annexes : {fmtMoney(Number(ancillaryCosts || 0), currency)}</p><p className="font-semibold">Total : {fmtMoney(total, currency)}</p></div>
      </div>
      {err && <ErrorBox message={err} />}
    </Modal>
  );
}

function OrderDetail({ id, onClose, done }: { id: string | null; onClose: () => void; done: () => void }) {
  const toast = useToast(); const can = useCan();
  const { data, reload } = useApi<R>(id ? `/purchase-orders/${id}` : null);
  const accounts = useApi<R[]>("/finance/accounts");
  const [qty, setQty] = useState<Record<string, string>>({}); const [lot, setLot] = useState<Record<string, string>>({}); const [exp, setExp] = useState<Record<string, string>>({});
  const [delivery, setDelivery] = useState(""); const [payNow, setPayNow] = useState(""); const [payAcc, setPayAcc] = useState("");
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false); const [cancel, setCancel] = useState(false);
  const [key] = useState(newKey);
  const o = data?.order;
  const receive = async () => {
    setBusy(true); setErr("");
    try {
      const items = (data!.items as R[]).filter((i) => Number(qty[i.id]) > 0).map((i) => ({ orderItemId: i.id, qty: Number(qty[i.id]), supplierLotRef: lot[i.id] || undefined, expiryDate: exp[i.id] || undefined }));
      if (!items.length) throw new Error("Indiquez au moins une quantité reçue.");
      const r = await api<R>(`/purchase-orders/${id}/receive`, { body: { items, deliveryRef: delivery || undefined, idempotencyKey: key, paidNow: Number(payNow) > 0 ? { accountId: payAcc, amount: Number(payNow) } : undefined } });
      toast(`Réception validée : stock augmenté, facture ${r.invoiceNumber} créée`); setQty({}); reload(); done();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <Modal open={!!id} onClose={onClose} wide title={o ? `Bon de commande ${o.number}` : "Bon de commande"}>
      {!data ? <Spinner /> : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm"><span>Fournisseur : <b>{data.supplier.name}</b> · {fmtDate(o.orderDate)} · Total <b>{fmtMoney(o.total, o.currency)}</b> (frais annexes : {fmtMoney(o.ancillaryCosts, o.currency)})</span><StatusBadge status={o.status} /></div>
          <DataTable<R> rows={data.items} columns={[
            { key: "product_name", label: "Produit" }, { key: "qty", label: "Commandé", align: "right", render: (i) => `${fmtNum(i.qty)} ${i.unit}` }, { key: "received_qty", label: "Reçu", align: "right", render: (i) => fmtNum(i.received_qty) },
            { key: "unit_price", label: "Prix unit.", align: "right", render: (i) => fmtMoney(i.unit_price, o.currency) },
            ...(can("purchases.manage") && ["ordered", "partially_received"].includes(o.status) ? [
              { key: "r1", label: "Qté reçue", render: (i: R) => <input type="number" min="0" step="any" className={inputCls + " w-24"} value={qty[i.id] ?? ""} onChange={(e) => setQty({ ...qty, [i.id]: e.target.value })} /> },
              { key: "r2", label: "N° lot fournisseur", render: (i: R) => <input className={inputCls + " w-32"} value={lot[i.id] ?? ""} onChange={(e) => setLot({ ...lot, [i.id]: e.target.value })} /> },
              { key: "r3", label: "Péremption", render: (i: R) => <input type="date" className={inputCls + " w-36"} value={exp[i.id] ?? ""} onChange={(e) => setExp({ ...exp, [i.id]: e.target.value })} /> }] : [])]} />
          {can("purchases.manage") && ["ordered", "partially_received"].includes(o.status) && (
            <div className="rounded-lg border border-navy-100 bg-navy-50/50 p-3">
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label="N° bon de livraison"><input className={inputCls} value={delivery} onChange={(e) => setDelivery(e.target.value)} /></Field>
                <Field label={`Payer maintenant (${o.currency})`}><input type="number" min="0" step="any" className={inputCls} value={payNow} onChange={(e) => setPayNow(e.target.value)} /></Field>
                <Field label="Compte de paiement"><select className={inputCls} value={payAcc} onChange={(e) => setPayAcc(e.target.value)}><option value="">—</option>{accounts.data?.filter((a) => a.currency === o.currency).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></Field>
              </div>
              <p className="mt-2 text-xs text-slate-600">La validation de la réception augmente le stock, crée les lots fournisseurs et génère la dette fournisseur (facture).</p>
              <div className="mt-3 flex flex-wrap gap-2"><Button loading={busy} onClick={receive}><PackageCheck className="h-4 w-4" />Valider la réception</Button>
                {o.status === "ordered" && <Button variant="danger" onClick={() => setCancel(true)}><Ban className="h-4 w-4" />Annuler la commande</Button>}</div>
            </div>)}
          {err && <ErrorBox message={err} />}
          {(data.receipts as R[]).length > 0 && <Card title="Réceptions et factures"><ul className="space-y-1 text-sm">{(data.receipts as R[]).map((r) => <li key={r.id}>Réception {r.number} du {fmtDate(r.receipt_date)} · frais affectés {fmtMoney(r.ancillary_costs, o.currency)} {r.delivery_ref ? `(BL ${r.delivery_ref})` : ""}</li>)}{(data.invoices as R[]).map((r) => <li key={r.id}>Facture {r.number} — {fmtMoney(r.total, r.currency)} <StatusBadge status={r.status} /></li>)}</ul></Card>}
          <ConfirmDialog open={cancel} onClose={() => setCancel(false)} danger title="Annuler le bon de commande" reasonLabel="Motif" onConfirm={async (reason) => { await api(`/purchase-orders/${id}/cancel`, { body: { reason } }); toast("Commande annulée"); reload(); done(); }} />
        </div>)}
    </Modal>
  );
}

export default function PurchasesPage() {
  const can = useCan(); const toast = useToast();
  const [tab, setTab] = useState("orders");
  const orders = useApi<R[]>("/purchase-orders"); const invoices = useApi<R[]>("/supplier-invoices"); const accounts = useApi<R[]>("/finance/accounts");
  const [open, setOpen] = useState(false); const [detail, setDetail] = useState<string | null>(null); const [pay, setPay] = useState<R | null>(null);
  return (
    <div>
      <PageHeader title="Achats" subtitle="Bons de commande, réceptions, factures et dettes fournisseurs" actions={can("purchases.manage") && <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />Nouveau bon de commande</Button>} />
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "orders", label: "Bons de commande" }, { id: "invoices", label: "Factures fournisseurs" }]} />
      {tab === "orders" ? (
        <DataTable<R> loading={orders.loading} rows={orders.data} searchKeys={["number", "supplier_name"]} onRowClick={(r) => setDetail(r.id)} columns={[
          { key: "number", label: "N°", render: (r) => <span className="font-medium text-navy-900">{r.number}</span> }, { key: "order_date", label: "Date", render: (r) => fmtDate(r.order_date) }, { key: "supplier_name", label: "Fournisseur" },
          { key: "total", label: "Total", align: "right", render: (r) => fmtMoney(r.total, r.currency) }, { key: "status", label: "Statut", render: (r) => <StatusBadge status={r.status} /> }]} />
      ) : (
        <DataTable<R> loading={invoices.loading} rows={invoices.data} searchKeys={["number", "supplier_name"]} columns={[
          { key: "number", label: "N°" }, { key: "invoice_date", label: "Date", render: (r) => fmtDate(r.invoice_date) }, { key: "due_date", label: "Échéance", render: (r) => fmtDate(r.due_date) }, { key: "supplier_name", label: "Fournisseur" },
          { key: "total", label: "Total", align: "right", render: (r) => fmtMoney(r.total, r.currency) }, { key: "paid", label: "Payé", align: "right", render: (r) => fmtMoney(r.paid, r.currency) },
          { key: "status", label: "Statut", render: (r) => <StatusBadge status={r.status} /> },
          { key: "a", label: "", render: (r) => r.status !== "paid" && (can("purchases.manage") || can("finance.manage")) && <Button size="sm" onClick={() => setPay(r)}>Payer</Button> }]} />)}
      <NewOrder open={open} onClose={() => setOpen(false)} done={orders.reload} />
      <OrderDetail id={detail} onClose={() => setDetail(null)} done={() => { orders.reload(); invoices.reload(); }} />
      <FormModal open={!!pay} onClose={() => setPay(null)} title={`Payer la facture ${pay?.number ?? ""}`} submitLabel="Payer"
        initial={pay ? { amount: Math.round((Number(pay.total) - Number(pay.paid)) * 100) / 100 } : {}}
        fields={[{ name: "accountId", label: "Compte de paiement", type: "select", required: true, options: (accounts.data ?? []).filter((a) => a.currency === pay?.currency).map((a) => ({ value: a.id, label: `${a.name} (${a.currency})` })) }, { name: "amount", label: `Montant (${pay?.currency ?? ""})`, type: "number", required: true }]}
        onSubmit={async (v) => { await api(`/supplier-invoices/${pay!.id}/payments`, { body: { ...v, idempotencyKey: newKey() } }); toast("Paiement fournisseur enregistré"); invoices.reload(); }} />
    </div>
  );
}
