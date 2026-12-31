"use client";
import { useState } from "react";
import Link from "next/link";
import { Warehouse } from "lucide-react";
import { ArrowLeftRight, ClipboardCheck, MinusCircle, SlidersHorizontal } from "lucide-react";
import { api, qstr, useApi, useCan, useToast } from "@/lib/client";
import { Badge, Button, Card, ConfirmDialog, DataTable, FormModal, PageHeader, Select, StatusBadge, Tabs, Modal, ErrorBox, Field, inputCls } from "@/components/ui";
import { fmtDate, fmtMoney, fmtNum, KIND_LABELS, MOVEMENT_LABELS } from "@/lib/format";

type R = Record<string, any>;  

export default function StockPage() {
  const can = useCan(); const toast = useToast();
  const [tab, setTab] = useState("levels"); const [kind, setKind] = useState("");
  const levels = useApi<R[]>(`/stock/levels${qstr({ kind })}`);
  const lots = useApi<R[]>("/stock/lots?inStock=1");
  const moves = useApi<R[]>(tab === "moves" ? "/stock/movements" : null);
  const locs = useApi<R[]>("/stock/locations");
  const products = useApi<R[]>("/products");
  const allLots = useApi<R[]>("/stock/lots?inStock=1");
  const [modal, setModal] = useState<"adjust" | "loss" | "warehouse" | "transfer" | "inventory" | null>(null);
  const manage = can("stock.manage");
  const [transferKey, setTransferKey] = useState("");
  const [inventoryKey, setInventoryKey] = useState("");
  const po = (products.data ?? []).map((p) => ({ value: p.id, label: `${p.name} (${p.unit})` }));
  const lo = (locs.data ?? []).map((l) => ({ value: l.id, label: l.name }));
  const refresh = () => { levels.reload(); lots.reload(); moves.reload(); allLots.reload(); };
  const [inv, setInv] = useState<{ locationId: string; lines: { lotId: string; productId: string; counted: string }[] }>({ locationId: "", lines: [] });
  const [invErr, setInvErr] = useState("");
  return (
    <div>
      <PageHeader title="Stocks" subtitle="Stock disponible = entrées − sorties, calculé sur l'historique immuable des mouvements" actions={manage && <>
        <Button variant="secondary" onClick={() => setModal("warehouse")}><Warehouse className="h-4 w-4" />Entrepôt</Button>
        <Button variant="secondary" onClick={() => setModal("adjust")}><SlidersHorizontal className="h-4 w-4" />Ajustement</Button>
        <Button variant="secondary" onClick={() => setModal("loss")}><MinusCircle className="h-4 w-4" />Perte</Button>
        <Button variant="secondary" onClick={() => setModal("transfer")}><ArrowLeftRight className="h-4 w-4" />Transfert</Button>
        <Button onClick={() => { setInventoryKey(crypto.randomUUID()); setModal("inventory"); }}><ClipboardCheck className="h-4 w-4" />Inventaire</Button></>} />
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "levels", label: "Niveaux de stock" }, { id: "lots", label: "Lots et péremptions" }, { id: "packaging", label: "Emballages et consignes" }, { id: "moves", label: "Historique des mouvements" }]} />
      {tab === "packaging" && <PackagingTab manage={manage} onChange={refresh} />}
      {tab === "levels" && <DataTable<R> loading={levels.loading} rows={levels.data} searchKeys={["name", "sku"]} toolbar={<Select value={kind} onChange={setKind} placeholder="Tous les types" options={Object.entries(KIND_LABELS).map(([value, label]) => ({ value, label }))} />} columns={[
        { key: "name", label: "Produit", render: (r) => <div><div className="font-medium text-navy-900">{r.name}</div><div className="text-xs text-slate-500">{r.sku} · {KIND_LABELS[r.kind]}</div></div> },
        { key: "warehouseQty", label: "Entrepôt", align: "right", render: (r) => fmtNum(r.warehouseQty) }, { key: "posQty", label: "Points de vente", align: "right", render: (r) => fmtNum(r.posQty), hideOnMobile: true },
        { key: "totalQty", label: "Total", align: "right", render: (r) => <b>{fmtNum(r.totalQty)} {r.unit}</b> }, { key: "minStock", label: "Min / max", align: "right", render: (r) => `${fmtNum(r.minStock)} / ${r.maxStock > 0 ? fmtNum(r.maxStock) : "—"}`, hideOnMobile: true },
        { key: "value", label: "Valeur", align: "right", render: (r) => fmtMoney(r.value) }, { key: "alert", label: "État", render: (r) => r.alert ? <Badge tone="red">Stock bas</Badge> : r.over ? <Badge tone="amber">Au-dessus du maximum</Badge> : <Badge tone="green">OK</Badge> }]} />}
      {tab === "lots" && <DataTable<R> loading={lots.loading} rows={lots.data} searchKeys={["lotNumber", "productName", "supplierLotRef"]} columns={[
        { key: "lotNumber", label: "Lot", render: (r) => <Link className="font-medium text-navy-800 hover:underline" href={`/tracabilite/${r.id}`}>{r.lotNumber}</Link> }, { key: "productName", label: "Produit" },
        { key: "kind", label: "Origine", render: (r) => ({ supplier: "Fournisseur", production: "Production", adjustment: "Ajustement" } as R)[r.kind], hideOnMobile: true }, { key: "supplierLotRef", label: "Lot fournisseur", hideOnMobile: true },
        { key: "balance", label: "Disponible", align: "right", render: (r) => `${fmtNum(r.balance)} ${r.unit}` }, { key: "expiryDate", label: "Péremption", render: (r) => r.expiryDate ? <span className={new Date(r.expiryDate) < new Date() ? "font-semibold text-red-600" : ""}>{fmtDate(r.expiryDate)}</span> : "—" },
        { key: "qualityStatus", label: "Qualité", render: (r) => <StatusBadge status={r.qualityStatus} /> }]} />}
      {tab === "moves" && <DataTable<R> loading={moves.loading} rows={moves.data} searchKeys={["product_name", "lot_number", "reference", "reason"]} columns={[
        { key: "movement_date", label: "Date", render: (r) => fmtDate(r.movement_date) }, { key: "reference", label: "Référence", hideOnMobile: true }, { key: "type", label: "Type", render: (r) => MOVEMENT_LABELS[r.type] ?? r.type },
        { key: "product_name", label: "Produit" }, { key: "lot_number", label: "Lot" }, { key: "location_name", label: "Emplacement", hideOnMobile: true },
        { key: "qty", label: "Quantité", align: "right", render: (r) => <span className={Number(r.qty) < 0 ? "text-red-600" : "text-emerald-600"}>{Number(r.qty) > 0 ? "+" : ""}{fmtNum(r.qty)}</span> }, { key: "reason", label: "Motif", hideOnMobile: true }]} />}

      <FormModal open={modal === "adjust" || modal === "loss"} onClose={() => setModal(null)} title={modal === "loss" ? "Déclarer une perte" : "Ajustement de stock"}
        initial={{ type: "adjustment" }}
        fields={[...(modal === "adjust" ? [{ name: "type", label: "Nature", type: "select" as const, required: true, options: [{ value: "adjustment", label: "Correction d'écart" }, { value: "opening", label: "Stock initial (reprise)" }], help: "Le stock initial n'est ni un gain ni une perte" }] : []),
          { name: "productId", label: "Produit", type: "select", required: true, options: po }, { name: "locationId", label: "Emplacement", type: "select", options: lo, help: "Par défaut : entrepôt principal" },
          { name: "qty", label: modal === "loss" ? "Quantité perdue" : "Quantité (+ entrée, − sortie)", type: "number", required: true },
          ...(modal === "adjust" ? [{ name: "unitCost", label: "Coût unitaire (USD, si entrée)", type: "number" as const }, { name: "expiryDate", label: "Péremption (si entrée)", type: "date" as const }] : []),
          { name: "reason", label: "Motif (obligatoire)", type: "textarea", required: true }]}
        onSubmit={async (v, idempotencyKey) => { await api("/stock/adjust", { body: { ...v, type: modal === "loss" ? "loss" : v.type, idempotencyKey } }); toast("Mouvement enregistré"); refresh(); }} />
      <FormModal open={modal === "warehouse"} onClose={() => setModal(null)} title="Ajouter un entrepôt" fields={[{ name: "name", label: "Nom", required: true, span: 2, help: "Achats et production passent toujours par l'entrepôt principal ; utilisez ensuite un transfert." }]}
        onSubmit={async (v) => { await api("/stock/locations", { body: v }); toast("Entrepôt ajouté"); locs.reload(); }} />
      <FormModal open={modal === "transfer"} onClose={() => setModal(null)} title="Transfert entre emplacements"
        fields={[{ name: "productId", label: "Produit", type: "select", required: true, options: po }, { name: "fromLocationId", label: "De", type: "select", required: true, options: lo }, { name: "toLocationId", label: "Vers", type: "select", required: true, options: lo }, { name: "qty", label: "Quantité", type: "number", required: true }]}
        onSubmit={async (v) => { const key = transferKey || crypto.randomUUID(); setTransferKey(key); await api("/stock/transfer", { body: { ...v, idempotencyKey: key } }); setTransferKey(""); toast("Transfert enregistré"); refresh(); }} />
      <Modal open={modal === "inventory"} onClose={() => setModal(null)} wide title="Inventaire (comptage par lot)" footer={<><Button variant="secondary" onClick={() => setModal(null)}>Annuler</Button><Button onClick={async () => {
        setInvErr("");
        try {
          const lines = inv.lines.filter((l) => l.counted !== "").map((l) => ({ lotId: l.lotId, productId: l.productId, countedQty: Number(l.counted) }));
          if (!inv.locationId || !lines.length) throw new Error("Choisissez l'emplacement et saisissez au moins une quantité comptée.");
          const r = await api<{ number: string; netValue: number }>("/stock/inventory", { body: { locationId: inv.locationId, lines, idempotencyKey: inventoryKey } });
          toast(`Inventaire ${r.number} enregistré (écart de valeur : ${fmtMoney(r.netValue)})`); setInventoryKey(""); setModal(null); refresh();
        } catch (e) { setInvErr((e as Error).message); }
      }}>Valider l&apos;inventaire</Button></>}>
        <Field label="Emplacement inventorié"><select className={inputCls} value={inv.locationId} onChange={(e) => setInv({ locationId: e.target.value, lines: (allLots.data ?? []).map((l) => ({ lotId: l.id, productId: "", counted: "" })) })}><option value="">—</option>{lo.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}</select></Field>
        <p className="my-2 text-xs text-slate-500">Saisissez la quantité réellement comptée de chaque lot dans cet emplacement. Les écarts génèrent des mouvements d&apos;inventaire traçables ; laissez vide les lots non comptés.</p>
        <div className="space-y-2">{(allLots.data ?? []).map((l, idx) => (
          <div key={l.id} className="grid grid-cols-12 items-center gap-2 text-sm"><div className="col-span-7">{l.productName} — <span className="text-slate-500">{l.lotNumber}</span></div>
            <div className="col-span-5"><input type="number" min="0" step="any" placeholder="Quantité comptée" className={inputCls} value={inv.lines[idx]?.counted ?? ""} onChange={(e) => setInv((s) => { const lines = [...s.lines]; lines[idx] = { lotId: l.id, productId: l.productId, counted: e.target.value }; return { ...s, lines }; })} /></div></div>))}</div>
        {invErr && <div className="mt-3"><ErrorBox message={invErr} /></div>}
      </Modal>
    </div>
  );
}

const PACKAGING_TYPES: Record<string, string> = { returned: "Retour", broken: "Casse ou perte", opening: "Déjà chez le client" };
function PackagingTab({ manage, onChange }: { manage: boolean; onChange: () => void }) {
  const toast = useToast(); const { data, loading, reload } = useApi<{ items: R[]; holders: R[]; movements: R[] }>("/packaging"); const customers = useApi<R[]>(manage ? "/customers" : null);
  const [type, setType] = useState<string | null>(null); const [cancel, setCancel] = useState<R | null>(null);
  const tracked = (data?.items ?? []).filter((i) => i.returnableSince); const n = (key: string, label: string) => ({ key, label, align: "right" as const, render: (r: R) => fmtNum(r[key]) });
  const customerCol = (k: string) => (r: R) => r.returnableSince ? fmtNum(r[k]) : "—";
  return <div className="space-y-4">
    <p className="text-sm text-slate-600">Achats, stock et consommations viennent des mouvements ; les bouteilles livrées viennent des ventes. Un retour de bouteilles vides revient en stock : ce n&apos;est ni une vente ni une entrée d&apos;argent.</p>
    {manage && (tracked.length ? <div className="flex flex-wrap gap-2"><Button onClick={() => setType("returned")}>Enregistrer un retour</Button><Button variant="secondary" onClick={() => setType("broken")}>Casse ou perte chez un client</Button><Button variant="secondary" onClick={() => setType("opening")}>Bouteilles déjà chez un client</Button></div>
      : !loading && <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">Aucun emballage consigné. Dans <Link href="/produits" className="underline">Produits</Link>, ouvrez l&apos;emballage et indiquez la date de début du suivi.</p>)}
    <DataTable<R> loading={loading} rows={data?.items} searchKeys={["name"]} empty="Aucun emballage dans le catalogue." columns={[{ key: "name", label: "Emballage" }, n("purchased", "Achetés"), n("available", "Disponibles"), n("assigned", "Affectés"), n("consumed", "Consommés"),
      { key: "delivered", label: "Livrés", align: "right", render: customerCol("delivered") }, { key: "returned", label: "Retournés", align: "right", render: customerCol("returned") }, n("broken", "Cassés, perdus"), { key: "atCustomers", label: "Chez les clients", align: "right", render: (r) => <b>{customerCol("atCustomers")(r)}</b> }]} />
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <Card title="À récupérer, par client"><DataTable<R> rows={data?.holders ?? []} empty="Aucun emballage à récupérer." columns={[{ key: "customerName", label: "Client" }, { key: "productName", label: "Emballage" }, n("remaining", "Reste")]} /></Card>
      <Card title="Derniers retours et pertes"><DataTable<R> rows={data?.movements ?? []} empty="Aucun mouvement." columns={[{ key: "movementDate", label: "Date", render: (r) => fmtDate(r.movementDate) }, { key: "customerName", label: "Client" }, { key: "type", label: "Nature", render: (r) => PACKAGING_TYPES[r.type] }, n("qty", "Quantité"),
        { key: "a", label: "", align: "right", render: (r) => r.reversesId || r.cancelled ? <Badge tone="amber">{r.reversesId ? "Annulation" : "Annulé"}</Badge> : manage && <Button size="sm" variant="ghost" onClick={() => setCancel(r)}>Annuler</Button> }]} /></Card></div>
    <DepositsCard packages={tracked} customers={customers.data ?? []} />
    <FormModal open={!!type} onClose={() => setType(null)} title={PACKAGING_TYPES[type ?? "returned"]} initial={{ productId: tracked.length === 1 ? tracked[0].id : "" }} fields={[{ name: "productId", label: "Emballage", type: "select", required: true, options: tracked.map((i) => ({ value: i.id, label: i.name })) },
      { name: "customerId", label: "Client", type: "select", options: (customers.data ?? []).map((c) => ({ value: c.id, label: c.name })), help: "Vide = ventes sans client identifié." }, { name: "qty", label: "Quantité", type: "number", required: true, help: type === "returned" ? "Seulement les emballages réutilisables : la casse se saisit à part." : undefined }, { name: "date", label: "Date (défaut : aujourd'hui)", type: "date" }, { name: "notes", label: "Notes", span: 2 }]}
      onSubmit={async (v, idempotencyKey) => { await api("/packaging/movements", { body: { ...v, type, idempotencyKey } }); toast("Mouvement d'emballages enregistré"); reload(); onChange(); }} />
    <FormModal open={!!cancel} onClose={() => setCancel(null)} title={`Annuler ${cancel?.reference ?? ""}`} submitLabel="Annuler ce mouvement" fields={[{ name: "reason", label: "Motif", required: true, span: 2 }]} onSubmit={async (v) => { await api(`/packaging/movements/${cancel!.id}/cancel`, { body: v }); toast("Mouvement annulé"); reload(); onChange(); }} />
  </div>;
}

/** Argent des consignes : reçu et rendu, sans passer par les ventes. */
function DepositsCard({ packages, customers }: { packages: R[]; customers: R[] }) {
  const can = useCan(); const toast = useToast(); const { data, reload } = useApi<{ balances: R[]; operations: R[] }>("/packaging/deposits"); const manage = can("finance.manage");
  const accounts = useApi<R[]>(manage ? "/finance/accounts" : null); const [modal, setModal] = useState<{ direction: "received" | "refunded"; row?: R } | null>(null); const [cancel, setCancel] = useState<R | null>(null);
  const priced = packages.filter((p) => Number(p.depositAmount) > 0); if (!priced.length && !data?.operations.length) return null;
  const refund = modal?.direction === "refunded";
  return <Card title="Argent des consignes" actions={manage && priced.length > 0 && <Button size="sm" onClick={() => setModal({ direction: "received" })}>Encaisser une consigne</Button>}>
    <p className="mb-3 text-sm text-slate-600">Une consigne reçue est due au client : elle n&apos;entre pas dans le chiffre d&apos;affaires. {priced.map((p) => `${p.name} : ${fmtMoney(p.depositAmount)}`).join(" · ")}</p>
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <DataTable<R> rows={data?.balances ?? []} empty="Aucune consigne en cours." columns={[{ key: "customerName", label: "Client" }, { key: "productName", label: "Emballage" }, { key: "qty", label: "Quantité", align: "right", render: (r) => fmtNum(r.qty) }, { key: "amountUsd", label: "À rendre", align: "right", render: (r) => fmtMoney(r.amountUsd) },
        { key: "a", label: "", align: "right", render: (r) => manage && <Button size="sm" variant="secondary" onClick={() => setModal({ direction: "refunded", row: r })}>Rembourser</Button> }]} />
      <DataTable<R> rows={data?.operations ?? []} empty="Aucune opération." columns={[{ key: "depositDate", label: "Date", render: (r) => fmtDate(r.depositDate) }, { key: "reference", label: "Référence" }, { key: "customerName", label: "Client" }, { key: "amountUsd", label: "Montant", align: "right", render: (r) => `${r.direction === "refunded" ? "−" : ""}${fmtMoney(r.amountUsd)}` },
        { key: "a", label: "", align: "right", render: (r) => r.cancelledAt ? <Badge tone="amber">Annulée</Badge> : can("finance.cancel") && <Button size="sm" variant="ghost" onClick={() => setCancel(r)}>Annuler</Button> }]} /></div>
    <FormModal open={!!modal} onClose={() => setModal(null)} title={refund ? `Rembourser ${modal?.row?.customerName}` : "Encaisser une consigne"} submitLabel={refund ? "Rembourser" : "Encaisser"} initial={{ qty: modal?.row?.qty ?? "", productId: priced.length === 1 ? priced[0].id : "" }}
      fields={[...(refund ? [] : [{ name: "customerId", label: "Client", type: "select" as const, required: true, options: customers.map((c) => ({ value: c.id, label: c.name })) }, { name: "productId", label: "Emballage", type: "select" as const, required: true, options: priced.map((p) => ({ value: p.id, label: `${p.name} (${fmtMoney(p.depositAmount)})` })) }]),
        { name: "qty", label: "Quantité", type: "number", required: true, min: 0.001 }, { name: "accountId", label: "Compte", type: "select", required: true, options: (accounts.data ?? []).filter((a) => a.active).map((a) => ({ value: a.id, label: `${a.name} (${a.currency})` })) }, { name: "date", label: "Date (défaut : aujourd'hui)", type: "date" }]}
      onSubmit={async (v, idempotencyKey) => { await api("/packaging/deposits", { body: { ...v, ...(refund ? { customerId: modal!.row!.customerId, productId: modal!.row!.productId } : {}), direction: modal!.direction, idempotencyKey } }); toast(refund ? "Consigne remboursée" : "Consigne encaissée"); reload(); }} />
    <ConfirmDialog open={!!cancel} onClose={() => setCancel(null)} danger title={`Annuler la consigne ${cancel?.reference ?? ""}`} reasonLabel="Motif de l'annulation" message="Le compte et la comptabilité reviennent à leur état précédent. L'opération reste visible." onConfirm={async (reason) => { await api(`/packaging/deposits/${cancel!.id}/cancel`, { body: { reason } }); toast("Consigne annulée"); reload(); }} />
  </Card>;
}
