/** Exports PDF (PDFKit), Excel (ExcelJS) et QR codes (qrcode). */
import PDFDocument from "pdfkit";
import ExcelJS from "exceljs";
import QRCode from "qrcode";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { payments, products, saleReturnItems, saleReturns, sales, tenants, customers, taxProfiles } from "@/db/schema";
import { withTenant } from "@/server/db/tx";
import { badRequest, notFound, num, type Ctx } from "@/server/lib/core";
import { fmtDate, fmtMoney, fmtNum, MOVEMENT_LABELS, KIND_LABELS, STATUS_LABELS } from "@/lib/format";
import { getSale } from "./sales";
import { lotTrace } from "./traceability";
import { beneficiaryDetail, getCertificate } from "./training";
import type { ReportData } from "./reports";
import { DISCLAIMER } from "./accounting";

const NAVY = "#0b1f3a";
const clean = (s: unknown) => String(s ?? "").replace(/[\u202f\u00a0]/g, " ").replace(/[→]/g, "->").replace(/[≠]/g, "<>");
const money = (v: unknown, cur = "USD") => clean(fmtMoney(num(v as string), cur));

function newDoc(opts: { landscape?: boolean } = {}) {
  const doc = new PDFDocument({ size: "A4", layout: opts.landscape ? "landscape" : "portrait", margin: 40, bufferPages: true, info: { Producer: "N-MARKET MANAGER" } });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((res) => doc.on("end", () => res(Buffer.concat(chunks))));
  return { doc, done };
}

function footer(doc: PDFKit.PDFDocument, note?: string) {
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const y = doc.page.height - 30;
    doc.fontSize(7).fillColor("#6b7280").text(clean(`${footers.get(doc) ?? note ?? "N-MARKET MANAGER"} — généré le ${fmtDate(new Date())} — page ${i + 1}/${range.count}`), 40, y, { width: doc.page.width - 80, align: "center", lineBreak: false });
  }
}

async function tenantInfo(tenantId: string) {
  const [t] = await db.select().from(tenants).where(eq(tenants.id, tenantId));
  return t;
}

type Company = Awaited<ReturnType<typeof tenantInfo>>;
/** Logo de l'entreprise (Paramètres → Documents). Une image illisible est ignorée : le document reste imprimable. */
function drawLogo(doc: PDFKit.PDFDocument, t: Company, x: number, y: number, size: number) {
  const logo = t.operationalConfig?.documents?.logo; if (!logo) return false;
  try { doc.image(Buffer.from(logo.split(",")[1] ?? "", "base64"), x, y, { fit: [size, size], align: "center" }); return true; } catch { return false; }
}
const footers = new WeakMap<PDFKit.PDFDocument, string>();

function header(doc: PDFKit.PDFDocument, t: Company, title: string, sub?: string) {
  doc.rect(0, 0, doc.page.width, 6).fill(NAVY); drawLogo(doc, t, doc.page.width - 100, 16, 60);
  const own = t.operationalConfig?.documents?.footer; if (own) footers.set(doc, own);
  doc.fillColor(NAVY).fontSize(16).font("Helvetica-Bold").text(clean(t.legalName || t.name), 40, 24);
  doc.font("Helvetica").fontSize(8).fillColor("#374151");
  const lines = [t.address, [t.phone, t.email].filter(Boolean).join(" - "), [t.taxInfo?.rccm && `RCCM ${t.taxInfo.rccm}`, t.taxInfo?.idnat && `ID NAT ${t.taxInfo.idnat}`, t.taxInfo?.nif && `NIF ${t.taxInfo.nif}`].filter(Boolean).join("  ")].filter(Boolean);
  lines.forEach((l) => doc.text(clean(l)));
  doc.moveDown(0.8).fillColor(NAVY).font("Helvetica-Bold").fontSize(14).text(clean(title));
  if (sub) doc.font("Helvetica").fontSize(8).fillColor("#6b7280").text(clean(sub));
  doc.moveDown(0.6).fillColor("#111827").font("Helvetica").fontSize(9);
}

type Col = { label: string; w: number; align?: "left" | "right" | "center" };
function table(doc: PDFKit.PDFDocument, cols: Col[], rows: string[][], opts: { totals?: string[] } = {}) {
  const total = cols.reduce((s, c) => s + c.w, 0);
  const width = doc.page.width - 80;
  const widths = cols.map((c) => (c.w / total) * width);
  const drawRow = (cells: string[], bold = false, fill?: string) => {
    const h = Math.max(...cells.map((c, i) => doc.heightOfString(clean(c), { width: widths[i] - 6, lineBreak: true }))) + 6;
    if (doc.y + h > doc.page.height - 50) { doc.addPage(); drawHead(); }
    const y = doc.y;
    if (fill) doc.rect(40, y, width, h).fill(fill);
    doc.fillColor(fill === NAVY ? "#ffffff" : "#111827").font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(8);
    let x = 40;
    cells.forEach((c, i) => { doc.text(clean(c), x + 3, y + 3, { width: widths[i] - 6, align: cols[i].align ?? "left" }); x += widths[i]; });
    doc.moveTo(40, y + h).lineTo(40 + width, y + h).strokeColor("#e5e7eb").lineWidth(0.5).stroke();
    doc.y = y + h;
  };
  const drawHead = () => drawRow(cols.map((c) => c.label), true, NAVY);
  drawHead();
  rows.forEach((r) => drawRow(r));
  if (opts.totals) drawRow(opts.totals, true, "#eef2f7");
  doc.fillColor("#111827").font("Helvetica");
  doc.x = 40; // sinon le texte suivant reste enfermé dans la dernière colonne
}

// ───────────── Rapports ─────────────
const cell = (type: string, v: unknown, cur = "USD"): string => {
  if (v == null || v === "") return "";
  if (type === "money") return money(v, cur);
  if (type === "num") return typeof v === "number" || /^-?\d+(\.\d+)?$/.test(String(v)) ? clean(fmtNum(v as string, 2)) : String(v);
  if (type === "date") return fmtDate(String(v).slice(0, 10));
  const s = String(v);
  return clean(STATUS_LABELS[s] ?? MOVEMENT_LABELS[s] ?? KIND_LABELS[s] ?? s);
};

export async function reportPdf(ctx: Ctx, r: ReportData): Promise<Buffer> {
  const t = await tenantInfo(ctx.tenantId);
  const { doc, done } = newDoc({ landscape: r.columns.length > 6 });
  header(doc, t, r.title, r.subtitle);
  table(doc, r.columns.map((c) => ({ label: c.label, w: c.type === "text" ? 2 : 1.2, align: c.type === "text" || c.type === "date" ? "left" : "right" })),
    r.rows.map((row) => r.columns.map((c) => cell(c.type, row[c.key], r.currency))), r.totals ? { totals: r.columns.map((c) => (r.totals![c.key] != null ? cell(c.type, r.totals![c.key], r.currency) : "")) } : {});
  if (!r.rows.length) doc.moveDown().fontSize(9).fillColor("#6b7280").text("Aucune donnée sur la période.");
  footer(doc);
  doc.end();
  return done;
}

export async function reportXlsx(ctx: Ctx, r: ReportData): Promise<Buffer> {
  const t = await tenantInfo(ctx.tenantId);
  const wb = new ExcelJS.Workbook();
  wb.creator = "N-MARKET MANAGER"; wb.created = new Date();
  const ws = wb.addWorksheet(r.title.slice(0, 30));
  ws.addRow([t.legalName || t.name]).font = { bold: true, size: 14, color: { argb: "FF0B1F3A" } };
  ws.addRow([r.title]).font = { bold: true, size: 12 };
  ws.addRow([r.subtitle]).font = { italic: true, color: { argb: "FF6B7280" } };
  ws.addRow([]);
  const head = ws.addRow(r.columns.map((c) => c.label));
  head.font = { bold: true, color: { argb: "FFFFFFFF" } };
  head.eachCell((c) => { c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0B1F3A" } }; });
  const conv = (c: { type: string }, v: unknown) => {
    if (v == null) return null;
    if (c.type === "money" || c.type === "num") return Number(v) || (v === 0 || v === "0" ? 0 : String(v));
    if (c.type === "date") return fmtDate(String(v).slice(0, 10));
    return clean(STATUS_LABELS[String(v)] ?? MOVEMENT_LABELS[String(v)] ?? KIND_LABELS[String(v)] ?? v);
  };
  for (const row of r.rows) ws.addRow(r.columns.map((c) => conv(c, row[c.key])));
  if (r.totals) {
    const tr = ws.addRow(r.columns.map((c) => (r.totals![c.key] == null ? null : conv(c, r.totals![c.key]))));
    tr.font = { bold: true };
  }
  r.columns.forEach((c, i) => {
    const col = ws.getColumn(i + 1);
    col.width = c.type === "text" ? 28 : 16;
    if (c.type === "money") col.numFmt = `#,##0.00 "${(r.currency ?? "USD") === "USD" ? "$" : r.currency}"`;
    if (c.type === "num") col.numFmt = "#,##0.###";
  });
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// ───────────── Facture / reçu ─────────────
export async function invoicePdf(ctx: Ctx, saleId: string): Promise<Buffer> {
  const d = await getSale(ctx, saleId);
  const t = await tenantInfo(ctx.tenantId);
  const [taxProfile] = await withTenant(ctx.tenantId, ctx.workspaceId, (tx) => tx.select().from(taxProfiles).where(eq(taxProfiles.tenantId, ctx.tenantId)));
  const s = d.sale;
  const cur = s.currency;
  const { doc, done } = newDoc();
  const verifiedTaxInfo = {
    rccm: taxProfile?.rccm ?? undefined,
    idnat: taxProfile?.idnat ?? undefined,
    nif: taxProfile?.nifStatus === "registered" && taxProfile.nif ? taxProfile.nif : undefined,
  };
  header(doc, { ...t, taxInfo: verifiedTaxInfo }, s.status === "quote" || (s.status === "cancelled" && !s.invoiceNumber && s.quoteNumber === s.number) ? `DEVIS ${s.number}` : !s.invoiceNumber ? `COMMANDE ${s.number}` : `FACTURE ${s.invoiceNumber}`, `Réf. vente ${s.number} - Date ${fmtDate(s.saleDate)} - Point de vente : ${d.posName ?? "Entrepôt / comptoir"} - Vendeur : ${s.sellerName ?? ""}`);
  doc.font("Helvetica-Bold").fontSize(8).fillColor("#9a3412").text(`DOCUMENT COMMERCIAL INTERNE — NON NORMALISÉ DGI — ${s.taxLines.length ? "TAXES CALCULÉES SELON LES TAUX SAISIS PAR L'ENTREPRISE" : "TVA NON CALCULÉE PAR CE DOCUMENT"}`).fillColor("#111827").font("Helvetica");
  doc.font("Helvetica-Bold").fontSize(9).text("Client : ", { continued: true }).font("Helvetica").text(clean(d.customer ? `${d.customer.name}${d.customer.phone ? " - " + d.customer.phone : ""}` : "Client comptoir"));
  if (s.status === "quote" && s.validUntil) doc.font("Helvetica-Bold").text(`Valable jusqu'au ${fmtDate(s.validUntil)}`).font("Helvetica");
  if (s.status === "cancelled") doc.fillColor("#b91c1c").font("Helvetica-Bold").text(clean(`ANNULÉE : ${s.cancelReason ?? ""}`)).fillColor("#111827").font("Helvetica");
  doc.moveDown(0.5);
  table(doc, [{ label: "Désignation (lots)", w: 5 }, { label: "Qté", w: 1, align: "right" }, { label: "Prix unit.", w: 1.4, align: "right" }, { label: "Remise", w: 1.2, align: "right" }, { label: "Total", w: 1.5, align: "right" }],
    (d.items as Record<string, unknown>[]).map((it) => {
      const lots = (it.lots as { lotNumber: string }[]).map((l) => l.lotNumber).join(", ");
      return [`${it.product_name}${lots ? `\nLot(s) : ${lots}` : ""}`, `${fmtNum(it.qty as string)} ${it.unit}${it.entered_unit ? `\n(${fmtNum(it.entered_qty as string)} ${it.entered_unit})` : ""}`, money(it.unit_price, cur), money(it.discount, cur), money(it.line_total, cur)];
    }));
  doc.moveDown(0.8);
  const kv = (k: string, v: string, bold = false) => { doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(9).text(clean(`${k} : ${v}`), { align: "right" }); };
  kv("Sous-total", money(s.subtotal, cur)); if (num(s.discountTotal) > 0) kv("Remises totales", money(s.discountTotal, cur));
  if (s.taxLines.length) { kv("Montant hors taxes", money(num(s.total) - num(s.taxTotal), cur)); for (const l of s.taxLines) kv(`${l.label} (${fmtNum(l.ratePct, 2)} % sur ${money(l.base, cur)})`, money(l.amount, cur)); }
  kv(s.taxLines.length ? "TOTAL TTC" : "TOTAL", money(s.total, cur), true); if (num(s.returnedTotal) > 0) kv("Retours", money(s.returnedTotal, cur));
  if (s.invoiceNumber) { kv("Montant payé", money(s.paid, cur)); kv("RESTE À PAYER", money(s.balance, cur), true); }
  if (cur !== "USD") kv("Taux de change appliqué", `1 USD = ${fmtNum(s.fxRate, 2)} ${cur}`);
  if ((d.payments as unknown[]).length) {
    doc.moveDown().font("Helvetica-Bold").text("Paiements");
    table(doc, [{ label: "Reçu", w: 2 }, { label: "Date", w: 1.5 }, { label: "Compte", w: 2 }, { label: "Montant", w: 1.5, align: "right" }],
      (d.payments as Record<string, unknown>[]).map((p) => [`${p.reference}${p.status === "cancelled" ? " (annulé)" : ""}`, fmtDate(String(p.payment_date)), String(p.account_name), money(p.amount, String(p.currency))]));
  }
  if (s.notes) doc.moveDown().font("Helvetica").fontSize(8).text(clean(`Notes : ${s.notes}`));
  const terms = t.operationalConfig?.documents?.terms; if (terms) doc.moveDown().font("Helvetica-Bold").fontSize(8).text("Conditions").font("Helvetica").text(clean(terms));
  footer(doc, "Merci de votre confiance");
  doc.end();
  return done;
}

const clientLine = (doc: PDFKit.PDFDocument, c: { name: string; phone: string | null; address: string | null } | null) =>
  doc.font("Helvetica-Bold").fontSize(9).text("Client : ", { continued: true }).font("Helvetica").text(clean(c ? [c.name, c.phone, c.address].filter(Boolean).join(" - ") : "Client comptoir"));

/** Bon de livraison : quantités et lots, sans prix, à signer à la remise. */
export async function deliveryNotePdf(ctx: Ctx, saleId: string): Promise<Buffer> {
  const d = await getSale(ctx, saleId); const s = d.sale;
  if (s.status !== "validated") throw badRequest("Le bon de livraison exige une vente validée.");
  const { doc, done } = newDoc();
  header(doc, await tenantInfo(ctx.tenantId), `BON DE LIVRAISON - ${s.invoiceNumber}`, `Date ${fmtDate(s.saleDate)} - Départ : ${d.posName ?? "Entrepôt / comptoir"}`);
  clientLine(doc, d.customer); doc.moveDown(0.5);
  table(doc, [{ label: "Désignation", w: 4 }, { label: "Lot(s) et péremption", w: 4 }, { label: "Quantité", w: 1.5, align: "right" }], (d.items as Record<string, unknown>[]).map((it) => [
    String(it.product_name), (it.lots as { lotNumber: string; expiry: string | null }[]).map((l) => `${l.lotNumber}${l.expiry ? ` (${fmtDate(l.expiry)})` : ""}`).join("\n"), `${fmtNum(it.qty as string)} ${it.unit}`]));
  doc.moveDown(2).fontSize(9).text("Reçu en bon état le : ____ / ____ / ________"); doc.moveDown().text("Nom et signature du client : ______________________________"); doc.moveDown().text("Nom et signature du livreur : ______________________________");
  footer(doc, "Bon de livraison"); doc.end();
  return done;
}

/** Avoir : document du retour déjà enregistré ; il ne crée aucune opération. */
export async function creditNotePdf(ctx: Ctx, returnId: string): Promise<Buffer> {
  const r = await withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [ret] = await tx.select().from(saleReturns).where(and(eq(saleReturns.id, returnId), eq(saleReturns.tenantId, ctx.tenantId)));
    if (!ret) throw notFound("Avoir introuvable");
    const items = await tx.select({ name: products.name, unit: products.unit, qty: saleReturnItems.qty, value: saleReturnItems.value }).from(saleReturnItems).innerJoin(products, eq(products.id, saleReturnItems.productId)).where(eq(saleReturnItems.returnId, returnId));
    return { ret, items };
  });
  const d = await getSale(ctx, r.ret.saleId); const cur = d.sale.currency; // vérifie aussi le droit de voir cette vente
  const { doc, done } = newDoc();
  header(doc, await tenantInfo(ctx.tenantId), `AVOIR ${r.ret.number}`, `Date ${fmtDate(r.ret.returnDate)} - Facture d'origine ${d.sale.invoiceNumber}`);
  clientLine(doc, d.customer); doc.text(clean(`Motif : ${r.ret.reason}`)).moveDown(0.5);
  table(doc, [{ label: "Désignation", w: 5 }, { label: "Quantité", w: 1.5, align: "right" }, { label: "Valeur", w: 1.5, align: "right" }], r.items.map((i) => [i.name, `${fmtNum(i.qty)} ${i.unit}`, money(i.value, cur)]));
  doc.moveDown(0.8);
  for (const [k, v] of [["TOTAL DE L'AVOIR", r.ret.returnValue], ["Déduit de la dette", r.ret.appliedToBalance], ["Remboursé", r.ret.refundAmount]] as const) doc.text(clean(`${k} : ${money(v, cur)}`), { align: "right" });
  footer(doc, "Avoir"); doc.end();
  return done;
}

export async function receiptPdf(ctx: Ctx, paymentId: string): Promise<Buffer> {
  const t = await tenantInfo(ctx.tenantId);
  const row = await withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const [p] = await tx.select().from(payments).where(and(eq(payments.id, paymentId), eq(payments.tenantId, ctx.tenantId)));
    if (!p) throw notFound("Paiement introuvable");
    if (ctx.role === "marketer") {
      const [own] = p.saleId ? await tx.select({ id: sales.id }).from(sales).where(and(eq(sales.id, p.saleId), eq(sales.sellerId, ctx.userId))) : [];
      if (!own) throw notFound("Paiement introuvable");
    }
    const [c] = p.customerId ? await tx.select().from(customers).where(eq(customers.id, p.customerId)) : [null];
    const r = await tx.execute((await import("drizzle-orm")).sql`select number, invoice_number, balance, currency from sales where id = ${p.saleId ?? "00000000-0000-0000-0000-000000000000"}`);
    return { p, c, sale: r.rows[0] as { number: string; invoice_number: string | null; balance: string; currency: string } | undefined };
  });
  const { doc, done } = newDoc();
  header(doc, t, `REÇU ${row.p.reference}`, `Date ${fmtDate(row.p.paymentDate)}`);
  const line = (k: string, v: string) => doc.font("Helvetica-Bold").text(`${k} : `, { continued: true }).font("Helvetica").text(clean(v));
  line("Reçu de", row.c?.name ?? "Client comptoir");
  line("Montant", money(row.p.amount, row.p.currency));
  line("Mode de paiement", row.p.method);
  if (row.sale) { line("Facture", row.sale.invoice_number ?? row.sale.number); line("Reste à payer sur la facture", money(row.sale.balance, row.sale.currency)); }
  if (row.p.status === "cancelled") doc.fillColor("#b91c1c").font("Helvetica-Bold").text("PAIEMENT ANNULÉ");
  footer(doc, "Reçu de paiement");
  doc.end();
  return done;
}

// ───────────── Fiche de traçabilité avec QR code ─────────────
export async function lotSheetPdf(ctx: Ctx, lotId: string, origin: string): Promise<Buffer> {
  const d = await lotTrace(ctx, lotId);
  const t = await tenantInfo(ctx.tenantId);
  const qr = await QRCode.toBuffer(`${origin}/tracabilite/${lotId}`, { width: 200, margin: 1 });
  const { doc, done } = newDoc();
  header(doc, t, `FICHE DE TRACABILITE - LOT ${d.lot.lotNumber}`, `${d.lot.productName} (${d.lot.sku})`);
  doc.image(qr, doc.page.width - 150, 30, { width: 100 });
  const kv = (k: string, v: unknown) => doc.font("Helvetica-Bold").fontSize(9).text(`${k} : `, { continued: true }).font("Helvetica").text(clean(v ?? "—"));
  kv("Origine du lot", d.lot.kind === "production" ? "Production interne" : d.lot.kind === "supplier" ? "Réception fournisseur" : "Ajustement");
  kv("Qualité", STATUS_LABELS[String(d.lot.qualityStatus)] ?? d.lot.qualityStatus);
  kv("Date", fmtDate(d.lot.receivedAt)); kv("Date de péremption", d.lot.expiryDate ? fmtDate(d.lot.expiryDate) : "Non renseignée");
  if (d.lot.supplierName) { kv("Fournisseur", d.lot.supplierName); kv("N° de lot fournisseur", d.lot.supplierLotRef); }
  kv("Quantité initiale", `${fmtNum(d.quantities.produced)} ${d.lot.unit}`); kv("Quantité vendue", fmtNum(d.quantities.sold)); kv("Quantité restante", fmtNum(d.quantities.remaining));
  if (d.production) {
    const p = d.production as Record<string, unknown>;
    doc.moveDown().font("Helvetica-Bold").fontSize(10).fillColor(NAVY).text("Fabrication").fillColor("#111827");
    kv("Production", `${p.number} - recette ${p.recipe_name}`); kv("Responsable", p.responsible_name); kv("Rendement", `${fmtNum(p.yield_pct as string, 2)} %`);
    const params = Object.entries((p.params as Record<string, unknown>) ?? {}); if (params.length) kv("Paramètres de fabrication", params.map(([k, v]) => `${k}=${v}`).join(" ; "));
    doc.moveDown(0.4).font("Helvetica-Bold").text("Matières premières et emballages utilisés");
    table(doc, [{ label: "Matière", w: 2 }, { label: "Qté", w: 1, align: "right" }, { label: "Lot interne", w: 1.6 }, { label: "Fournisseur", w: 2 }, { label: "Lot fournisseur", w: 1.6 }, { label: "Réception", w: 1.3 }],
      (d.consumptions as Record<string, unknown>[]).map((c) => [String(c.product_name), `${fmtNum(c.qty as string)} ${c.unit}`, String(c.lot_number), String(c.supplier_name ?? "—"), String(c.supplier_lot_ref ?? "—"), c.received_at ? fmtDate(String(c.received_at).slice(0, 10)) : "—"]));
  }
  if ((d.checks as unknown[]).length) {
    doc.moveDown().font("Helvetica-Bold").fontSize(10).fillColor(NAVY).text("Contrôles qualité").fillColor("#111827");
    table(doc, [{ label: "Paramètre", w: 2 }, { label: "Valeur", w: 1 }, { label: "Limites", w: 1.5 }, { label: "Résultat", w: 1 }, { label: "Contrôleur", w: 1.5 }],
      (d.checks as Record<string, unknown>[]).map((c) => [String(c.parameter), c.value_num != null ? `${fmtNum(c.value_num as string)} ${c.unit ?? ""}` : String(c.value_text ?? "—"), `${c.min_value ?? "-"} / ${c.max_value ?? "-"}`, c.result === "pass" ? "Conforme" : "NON CONFORME", String(c.checked_by ?? "")]));
  }
  doc.moveDown().font("Helvetica-Bold").fontSize(10).fillColor(NAVY).text("Clients destinataires").fillColor("#111827");
  if ((d.recipients as unknown[]).length)
    table(doc, [{ label: "Client", w: 2 }, { label: "Téléphone", w: 1.3 }, { label: "Facture", w: 1.5 }, { label: "Date", w: 1 }, { label: "Qté", w: 0.8, align: "right" }],
      (d.recipients as Record<string, unknown>[]).map((r) => [String(r.customer_name ?? "Comptoir"), String(r.customer_phone ?? ""), String(r.invoice_number ?? r.number), fmtDate(String(r.sale_date).slice(0, 10)), fmtNum(r.qty as string)]));
  else doc.font("Helvetica").fontSize(9).text("Aucune vente enregistrée pour ce lot.");
  footer(doc, "Fiche de traçabilité");
  doc.end();
  return done;
}

export async function lotQrPng(origin: string, lotId: string): Promise<Buffer> {
  return QRCode.toBuffer(`${origin}/tracabilite/${lotId}`, { width: 300, margin: 2 });
}

// ───────────── Rapport bénéficiaire ─────────────
export async function beneficiaryPdf(ctx: Ctx, id: string): Promise<Buffer> {
  const d = await beneficiaryDetail(ctx, id);
  const t = await tenantInfo(ctx.tenantId);
  const b = d.beneficiary;
  const { doc, done } = newDoc();
  header(doc, t, `DOSSIER D'ACCOMPAGNEMENT ${b.code}`, b.fullName);
  const kv = (k: string, v: unknown) => doc.font("Helvetica-Bold").fontSize(9).text(`${k} : `, { continued: true }).font("Helvetica").text(clean(v || "—"));
  kv("Entreprise", b.companyName); kv("Projet", b.projectName); kv("Domaine", b.domain); kv("Programme", d.program?.name); kv("Statut", b.status);
  kv("Début", b.startDate ? fmtDate(b.startDate) : "—"); kv("Objectifs", b.objectives); kv("Frais convenus", money(b.agreedFee, b.currency)); kv("Payé", money(d.paid, b.currency)); kv("Solde", money(d.balance, b.currency));
  doc.moveDown().font("Helvetica-Bold").fontSize(10).fillColor(NAVY).text("Séances et présences").fillColor("#111827");
  table(doc, [{ label: "Séance", w: 3 }, { label: "Date", w: 1.2 }, { label: "Présent", w: 1 }, { label: "Note", w: 1 }], (d.sessions as Record<string, unknown>[]).map((s) => [String(s.title), fmtDate(String(s.session_date).slice(0, 10)), s.present ? "Oui" : "Non", s.score != null ? String(s.score) : "—"]));
  doc.moveDown().font("Helvetica-Bold").fontSize(10).fillColor(NAVY).text("Résultats et recommandations").fillColor("#111827");
  if (b.diagnostic) kv("Diagnostic de départ", b.diagnostic); if (d.progress.total) kv("Actions réalisées", `${d.progress.done} sur ${d.progress.total}`);
  d.notes.forEach((n) => doc.font("Helvetica").fontSize(9).text(clean(`[${fmtDate(n.createdAt)}] ${n.type === "result" ? "Résultat" : n.type === "recommendation" ? "Recommandation" : n.type === "action" ? (n.doneAt ? "Action réalisée" : `Action à réaliser${n.dueDate ? ` avant le ${fmtDate(n.dueDate)}` : ""}`) : "Note"} - ${n.content}`)));
  footer(doc, "Rapport d'accompagnement");
  doc.end();
  return done;
}

/** Certificat de formation : reprend les données figées à la délivrance. Le QR code mène au dossier, pour vérification interne. */
export async function certificatePdf(ctx: Ctx, id: string, origin: string): Promise<Buffer> {
  const c = await getCertificate(ctx, id), t = await tenantInfo(ctx.tenantId), { doc, done } = newDoc({ landscape: true });
  const w = doc.page.width, h = doc.page.height, center = (text: string, size: number, bold = false, color = "#111827") => doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(size).fillColor(color).text(clean(text), 80, doc.y, { width: w - 160, align: "center" });
  doc.lineWidth(3).strokeColor(NAVY).rect(24, 24, w - 48, h - 48).stroke().lineWidth(1).rect(32, 32, w - 64, h - 64).stroke();
  doc.y = drawLogo(doc, t, w / 2 - 35, 48, 70) ? 124 : 70; center(t.legalName || t.name, 16, true, NAVY); doc.moveDown(1.2); center("CERTIFICAT DE FORMATION", 28, true, NAVY); doc.moveDown(0.3); center(`N° ${c.number}`, 10, false, "#6b7280");
  doc.moveDown(1.2); center("Nous certifions que", 12); doc.moveDown(0.5); center(c.holderName, 24, true); doc.moveDown(0.5); center("a suivi la formation", 12); doc.moveDown(0.4); center(c.title, 18, true, NAVY); doc.moveDown(0.6);
  center([`${c.sessionsAttended} séance(s) suivie(s) sur ${c.sessionsTotal}`, c.durationHours && `programme de ${c.durationHours} heures`, c.averageScore && `moyenne ${fmtNum(c.averageScore)} / 100`].filter(Boolean).join(" - "), 11);
  if (c.mention) { doc.moveDown(0.4); center(`Mention : ${c.mention}`, 12, true); }
  doc.font("Helvetica").fontSize(10).fillColor("#111827").text(clean(`Délivré le ${fmtDate(c.issuedAt)}`), 80, h - 120).font("Helvetica-Bold").text(clean(c.signedBy), w - 300, h - 120, { width: 220, align: "center" }).font("Helvetica").fontSize(8).text("Signature et cachet", w - 300, h - 104, { width: 220, align: "center" });
  doc.image(await QRCode.toBuffer(`${origin}/accompagnements?certificat=${c.number}`, { margin: 0, width: 120 }), w / 2 - 28, h - 130, { width: 56 });
  if (c.revokedAt) doc.save().rotate(-25, { origin: [w / 2, h / 2] }).font("Helvetica-Bold").fontSize(90).fillColor("#b91c1c").fillOpacity(0.35).text("ANNULÉ", 0, h / 2 - 45, { width: w, align: "center", lineBreak: false }).restore();
  doc.end();
  return done;
}

export { DISCLAIMER };
