"use client";
import { useState } from "react";
import Link from "next/link";
import { ArrowLeftRight, ClipboardCheck, MinusCircle, SlidersHorizontal } from "lucide-react";
import { api, qstr, useApi, useCan, useToast } from "@/lib/client";
import { Badge, Button, DataTable, FormModal, PageHeader, Select, StatusBadge, Tabs, Modal, ErrorBox, Field, inputCls } from "@/components/ui";
import { fmtDate, fmtMoney, fmtNum, KIND_LABELS, MOVEMENT_LABELS } from "@/lib/format";

type R = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export default function StockPage() {
  const can = useCan(); const toast = useToast();
  const [tab, setTab] = useState("levels"); const [kind, setKind] = useState("");
  const levels = useApi<R[]>(`/stock/levels${qstr({ kind })}`);
  const lots = useApi<R[]>("/stock/lots?inStock=1");
  const moves = useApi<R[]>(tab === "moves" ? "/stock/movements" : null);
  const locs = useApi<R[]>("/stock/locations");
  const products = useApi<R[]>("/products");
  const allLots = useApi<R[]>("/stock/lots?inStock=1");
  const [modal, setModal] = useState<"adjust" | "loss" | "transfer" | "inventory" | null>(null);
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
        <Button variant="secondary" onClick={() => setModal("adjust")}><SlidersHorizontal className="h-4 w-4" />Ajustement</Button>
        <Button variant="secondary" onClick={() => setModal("loss")}><MinusCircle className="h-4 w-4" />Perte</Button>
        <Button variant="secondary" onClick={() => setModal("transfer")}><ArrowLeftRight className="h-4 w-4" />Transfert</Button>
        <Button onClick={() => { setInventoryKey(crypto.randomUUID()); setModal("inventory"); }}><ClipboardCheck className="h-4 w-4" />Inventaire</Button></>} />
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "levels", label: "Niveaux de stock" }, { id: "lots", label: "Lots et péremptions" }, { id: "moves", label: "Historique des mouvements" }]} />
      {tab === "levels" && <DataTable<R> loading={levels.loading} rows={levels.data} searchKeys={["name", "sku"]} toolbar={<Select value={kind} onChange={setKind} placeholder="Tous les types" options={Object.entries(KIND_LABELS).map(([value, label]) => ({ value, label }))} />} columns={[
        { key: "name", label: "Produit", render: (r) => <div><div className="font-medium text-navy-900">{r.name}</div><div className="text-xs text-slate-500">{r.sku} · {KIND_LABELS[r.kind]}</div></div> },
        { key: "warehouseQty", label: "Entrepôt", align: "right", render: (r) => fmtNum(r.warehouseQty) }, { key: "posQty", label: "Points de vente", align: "right", render: (r) => fmtNum(r.posQty), hideOnMobile: true },
        { key: "totalQty", label: "Total", align: "right", render: (r) => <b>{fmtNum(r.totalQty)} {r.unit}</b> }, { key: "minStock", label: "Seuil", align: "right", render: (r) => fmtNum(r.minStock), hideOnMobile: true },
        { key: "value", label: "Valeur", align: "right", render: (r) => fmtMoney(r.value) }, { key: "alert", label: "État", render: (r) => r.alert ? <Badge tone="red">Stock bas</Badge> : <Badge tone="green">OK</Badge> }]} />}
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
        fields={[{ name: "productId", label: "Produit", type: "select", required: true, options: po }, { name: "locationId", label: "Emplacement", type: "select", options: lo, help: "Par défaut : entrepôt principal" },
          { name: "qty", label: modal === "loss" ? "Quantité perdue" : "Quantité (+ entrée, − sortie)", type: "number", required: true },
          ...(modal === "adjust" ? [{ name: "unitCost", label: "Coût unitaire (USD, si entrée)", type: "number" as const }, { name: "expiryDate", label: "Péremption (si entrée)", type: "date" as const }] : []),
          { name: "reason", label: "Motif (obligatoire)", type: "textarea", required: true }]}
        onSubmit={async (v) => { await api("/stock/adjust", { body: { ...v, type: modal === "loss" ? "loss" : "adjustment", idempotencyKey: crypto.randomUUID() } }); toast("Mouvement enregistré"); refresh(); }} />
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
