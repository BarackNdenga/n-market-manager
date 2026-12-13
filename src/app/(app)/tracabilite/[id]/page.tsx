"use client";
import { use, useState } from "react";
import Link from "next/link";
import { AlertOctagon, ArrowLeft, FileText, QrCode } from "lucide-react";
import { api, useApi, useCan, useToast } from "@/lib/client";
import { Badge, Button, Card, DataTable, Dl, ErrorBox, FormModal, Kpi, Modal, PageHeader, Spinner, StatusBadge } from "@/components/ui";
import { fmtDate, fmtNum } from "@/lib/format";

type R = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
export default function LotTrace({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data, error, reload } = useApi<R>(`/traceability/lots/${id}`);
  const [recallOpen, setRecallOpen] = useState(false); const [q, setQ] = useState(false);
  const recall = useApi<R>(recallOpen ? `/traceability/lots/${id}/recall` : null);
  const can = useCan(); const toast = useToast();
  if (error) return <ErrorBox message={error} />;
  if (!data) return <Spinner />;
  const l = data.lot as R, qty = data.quantities as R;
  return (
    <div>
      <Link href="/tracabilite" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-navy-900"><ArrowLeft className="h-4 w-4" />Traçabilité</Link>
      <PageHeader title={`Lot ${l.lotNumber}`} subtitle={`${l.productName} (${l.sku})`} actions={<>
        <StatusBadge status={l.qualityStatus} />
        <a href={`/api/traceability/lots/${id}/sheet.pdf`} target="_blank" rel="noreferrer"><Button variant="secondary"><FileText className="h-4 w-4" />Fiche PDF</Button></a>
        <a href={`/api/traceability/lots/${id}/qr.png`} target="_blank" rel="noreferrer"><Button variant="secondary"><QrCode className="h-4 w-4" />QR code</Button></a>
        <Button variant="danger" onClick={() => setRecallOpen(true)}><AlertOctagon className="h-4 w-4" />Problème qualité : retrouver les clients</Button>
        {can("quality.control") && !(l.kind === "production" && l.qualityStatus === "pending") && <Button variant="secondary" onClick={() => setQ(true)}>Statut qualité</Button>}</>} />
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Kpi label="Quantité initiale" value={`${fmtNum(qty.produced)} ${l.unit}`} /><Kpi label="Vendue (nette des retours)" value={fmtNum(qty.sold)} /><Kpi label="Restante" value={fmtNum(qty.remaining)} tone="good" /><Kpi label="Péremption" value={l.expiryDate ? fmtDate(l.expiryDate) : "Non renseignée"} />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Origine du lot">
          <Dl items={[["Origine", { supplier: "Réception fournisseur", production: "Production interne", adjustment: "Ajustement de stock" }[l.kind as string] ?? l.kind], ["Date", fmtDate(l.receivedAt)], ["Fournisseur", l.supplierName], ["N° de lot fournisseur", l.supplierLotRef], ...(data.receipt ? [["Réception", `${data.receipt.number} (BL ${data.receipt.delivery_ref ?? "—"})`], ["Bon de commande", data.receipt.order_number]] as [string, string][] : [])]} />
          {data.production && <div className="mt-3 border-t border-slate-100 pt-3"><Dl items={[["Production", <Link key="p" className="text-navy-700 hover:underline" href={`/production/${data.production.id}`}>{data.production.number}</Link>], ["Recette", data.production.recipe_name], ["Responsable", data.production.responsible_name], ["Fabriqué le", fmtDate(data.production.completed_at)], ["Rendement", `${fmtNum(data.production.yield_pct, 1)} %`],
            ...Object.entries(data.production.params ?? {}).map(([k, v]) => [k, String(v)] as [string, string])]} /></div>}
        </Card>
        <Card title="Stock actuel par emplacement"><DataTable<R> rows={qty.byLocation} empty="Aucun stock restant." columns={[{ key: "location", label: "Emplacement" }, { key: "qty", label: "Quantité", align: "right", render: (r) => fmtNum(r.qty) }]} />
          {(data.derivedLots as R[]).length > 0 && <div className="mt-3 text-sm"><b>Lots dérivés : </b>{(data.derivedLots as R[]).map((x) => <Link key={x.id} className="mr-2 text-navy-700 hover:underline" href={`/tracabilite/${x.id}`}>{x.lot_number}</Link>)}</div>}</Card>
        {(data.consumptions as R[]).length > 0 && <Card title="Matières premières et emballages utilisés (amont)" className="lg:col-span-2" pad={false}><div className="p-3"><DataTable<R> rows={data.consumptions} columns={[
          { key: "product_name", label: "Matière" }, { key: "qty", label: "Qté", align: "right", render: (r) => `${fmtNum(r.qty)} ${r.unit}` }, { key: "lot_number", label: "Lot", render: (r) => <Link className="text-navy-700 hover:underline" href={`/tracabilite/${r.lot_id}`}>{r.lot_number}</Link> },
          { key: "supplier_name", label: "Fournisseur", render: (r) => r.supplier_name ?? "—" }, { key: "supplier_lot_ref", label: "Lot fournisseur", render: (r) => r.supplier_lot_ref ?? "—" }, { key: "received_at", label: "Reçu le", render: (r) => fmtDate(r.received_at) }, { key: "receipt_number", label: "Réception", render: (r) => r.receipt_number ?? "—" }]} /></div></Card>}
        {(data.checks as R[]).length > 0 && <Card title="Contrôles qualité" className="lg:col-span-2" pad={false}><div className="p-3"><DataTable<R> rows={data.checks} columns={[{ key: "parameter", label: "Paramètre" }, { key: "v", label: "Valeur", render: (c) => (c.value_num != null ? `${fmtNum(c.value_num)} ${c.unit ?? ""}` : c.value_text ?? "—") }, { key: "l", label: "Limites", render: (c) => `${c.min_value ?? "—"} / ${c.max_value ?? "—"}` }, { key: "r", label: "Résultat", render: (c) => <Badge tone={c.result === "pass" ? "green" : "red"}>{c.result === "pass" ? "Conforme" : "Non conforme"}</Badge> }, { key: "checked_by", label: "Contrôleur" }]} /></div></Card>}
        <Card title="Clients destinataires (aval)" className="lg:col-span-2" pad={false}><div className="p-3"><DataTable<R> rows={data.recipients} empty="Aucune vente enregistrée pour ce lot." columns={[
          { key: "customer_name", label: "Client", render: (r) => r.customer_name ?? "Comptoir" }, { key: "customer_phone", label: "Téléphone", render: (r) => r.customer_phone ?? "—" }, { key: "invoice_number", label: "Facture", render: (r) => <Link className="text-navy-700 hover:underline" href={`/ventes/${r.sale_id}`}>{r.invoice_number ?? r.number}</Link> },
          { key: "sale_date", label: "Date", render: (r) => fmtDate(r.sale_date) }, { key: "pos_name", label: "Point de vente", render: (r) => r.pos_name ?? "—" }, { key: "qty", label: "Qté", align: "right", render: (r) => fmtNum(r.qty) }]} /></div></Card>
        <Card title="Livraisons aux points de vente" className="lg:col-span-2" pad={false}><div className="p-3"><DataTable<R> rows={data.deliveries} empty="Aucune livraison." columns={[{ key: "number", label: "N°" }, { key: "delivery_date", label: "Date", render: (r) => fmtDate(r.delivery_date) }, { key: "pos_name", label: "Point de vente" }, { key: "direction", label: "Sens", render: (r) => (r.direction === "out" ? "Livraison" : "Retour") }, { key: "qty", label: "Qté", align: "right", render: (r) => fmtNum(r.qty) }]} /></div></Card>
      </div>
      <Modal open={recallOpen} onClose={() => setRecallOpen(false)} wide title="Rappel de lot — clients et points de vente concernés">
        {!recall.data ? <Spinner /> : <div className="space-y-4">
          <div className="grid grid-cols-3 gap-3"><Kpi label="Clients concernés" value={String(recall.data.totals.customers)} tone="bad" /><Kpi label="Quantité vendue" value={fmtNum(recall.data.totals.qtySold)} /><Kpi label="Encore en stock" value={fmtNum(recall.data.totals.qtyRemaining)} /></div>
          <p className="text-xs text-slate-500">Inclut le lot et tous les lots fabriqués à partir de celui-ci. Lots : {(recall.data.lots as R[]).map((x) => x.lotNumber).join(", ")}</p>
          <DataTable<R> rows={recall.data.customers} empty="Aucun client n'a reçu ce lot." columns={[{ key: "customer_name", label: "Client" }, { key: "phone", label: "Téléphone", render: (r) => r.phone ?? "—" }, { key: "invoice_number", label: "Facture", render: (r) => r.invoice_number ?? r.sale_number }, { key: "lot_number", label: "Lot" }, { key: "qty", label: "Qté", align: "right", render: (r) => fmtNum(r.qty) }]} />
          <DataTable<R> rows={recall.data.pointsOfSale} empty="Aucun point de vente concerné." columns={[{ key: "name", label: "Point de vente" }, { key: "manager_name", label: "Responsable", render: (r) => r.manager_name ?? "—" }, { key: "phone", label: "Contact", render: (r) => r.phone ?? "—" }, { key: "lot_number", label: "Lot" }, { key: "remaining", label: "Stock restant à retirer", align: "right", render: (r) => fmtNum(r.remaining) }]} />
        </div>}
      </Modal>
      <FormModal open={q} onClose={() => setQ(false)} title="Statut qualité du lot" fields={[{ name: "status", label: "Nouveau statut", type: "select", required: true, options: [{ value: "approved", label: "Approuvé" }, { value: "quarantine", label: "Quarantaine" }, { value: "rejected", label: "Rejeté" }] }, { name: "reason", label: "Motif", type: "textarea", required: true }]}
        onSubmit={async (v) => { await api(`/stock/lots/${id}/quality`, { body: v }); toast("Statut mis à jour"); reload(); }} />
    </div>
  );
}
