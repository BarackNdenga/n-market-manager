"use client";
import { useState, type FormEvent } from "react";
import { AlertTriangle, BookOpenCheck, CalendarClock, FileCheck2, Plus, ShieldCheck } from "lucide-react";
import { Badge, Button, Card, ErrorBox, Field, Kpi, PageHeader, Spinner, inputCls } from "@/components/ui";
import { InvoiceTaxesCard, type InvoiceTaxes } from "@/components/invoice-taxes";
import { api, useApi, useCan, useToast, useUser } from "@/lib/client";
import { fmtDate, fmtMoney, todayKinshasa } from "@/lib/format";

type TaxType = "IS" | "IRPP" | "VAT" | "IPR" | "OTHER";
type Rule = { id: string; taxType: TaxType; version: number; legalReference: string; rate: string | null; threshold: string | null; publicationDate: string | null; effectiveFrom: string; effectiveTo: string | null; justification: string; evidenceReference: string | null; createdAt: string };
type Obligation = { id: string; tax_type: TaxType; period_from: string; period_to: string; due_date: string | null; currency: "CDF" | "USD"; indicative_amount: string; declared_amount: string | null; declaration_reference: string | null; status: string; paid_amount: string };
type Profile = { id: string; legalName: string; legalForm: string; regimeStatus: string; regimeName: string | null; accountingCurrency: string; commercialCurrencies: string[]; activities: string[]; nifStatus: string; nif: string | null; rccm: string | null; idnat: string | null; taxRegistrationDate: string | null; taxCenter: string | null; vatStatus: string; vatThreshold: string | null; primaryAdminId: string; updatedAt?: string };
type Overview = { assets: { count: number; cost: number; netValue: number }; invoiceTaxes: InvoiceTaxes; profile: Profile; period: { monthFrom: string; yearFrom: string; to: string }; revenue: { month: Record<"USD" | "CDF", number>; year: Record<"USD" | "CDF", number> }; purchases: Record<"USD" | "CDF", number>; expenses: Record<"USD" | "CDF", number>; taxTotals: Record<"USD" | "CDF", { declared: number; paid: number; balance: number }>; accountingResult: { amount: number; currency: string; note: string }; estimatedTax: null; estimatedTaxNote: string; obligations: Obligation[]; rules: Rule[]; remainingObligations: number; nextDeadlines: Obligation[] };

const TAX_LABEL: Record<TaxType, string> = { IS: "Impôt sur les sociétés (IS)", IRPP: "Impôt sur le revenu des personnes physiques (IRPP)", VAT: "TVA", IPR: "Impôt professionnel sur les rémunérations (IPR)", OTHER: "Autres obligations" };
const TAX_OPTIONS = Object.entries(TAX_LABEL) as [TaxType, string][];
const isod = (s: string | null | undefined) => s ? String(s).slice(0, 10) : "—";
const statusText: Record<string, string> = { draft: "Brouillon", declared: "Déclaré — paiement attendu", paid: "Payé", pending_verification: "À vérifier", pending_review: "À vérifier", in_progress: "En cours d’obtention", registered: "Enregistré", not_applicable: "Non applicable", confirmed: "Confirmé", simplified_if_eligible: "Régime simplifié à vérifier", subject: "Assujettissement confirmé", not_subject: "Non assujetti" };

export default function FiscalitePage() {
  const { data, loading, error, reload } = useApi<Overview>("/tax/overview");
  const accounts = useApi<{ id: string; name: string; currency: string }[]>("/finance/accounts");
  const { id: userId } = useUser();
  const can = useCan();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [action, setAction] = useState<{ item: Obligation; type: "declare" | "pay" } | null>(null);
  const canManage = can("tax.manage") && data?.profile.primaryAdminId === userId;

  async function submitProfile(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); setBusy(true); setErr("");
    const fd = new FormData(e.currentTarget);
    try {
      await api("/tax/profile", { method: "PATCH", body: {
        legalName: String(fd.get("legalName") ?? ""), legalForm: "SARLU",
        regimeStatus: String(fd.get("regimeStatus")), regimeName: String(fd.get("regimeName") ?? "").trim() || null,
        accountingCurrency: "CDF", commercialCurrencies: fd.getAll("currency").map(String),
        activities: String(fd.get("activities") ?? "").split(/[;,]/).map((x) => x.trim()).filter(Boolean),
        nifStatus: String(fd.get("nifStatus")), nif: String(fd.get("nif") ?? "").trim() || null,
        rccm: String(fd.get("rccm") ?? "").trim() || null, idnat: String(fd.get("idnat") ?? "").trim() || null,
        taxRegistrationDate: String(fd.get("taxRegistrationDate") ?? "") || null,
        taxCenter: String(fd.get("taxCenter") ?? "").trim() || null,
        vatStatus: String(fd.get("vatStatus")), vatThreshold: String(fd.get("vatThreshold") ?? "") ? Number(fd.get("vatThreshold")) : null,
      } });
      toast("Profil fiscal enregistré et journalisé."); reload();
    } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  }

  async function submitRule(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); setBusy(true); setErr(""); const form = e.currentTarget; const fd = new FormData(form);
    try {
      await api("/tax/rules", { body: { taxType: fd.get("taxType"), legalReference: fd.get("legalReference"), rate: String(fd.get("rate") ?? "") ? Number(fd.get("rate")) : null,
        threshold: String(fd.get("threshold") ?? "") ? Number(fd.get("threshold")) : null,
        publicationDate: fd.get("publicationDate") || null, effectiveFrom: fd.get("effectiveFrom"), effectiveTo: fd.get("effectiveTo") || null,
        justification: fd.get("justification"), evidenceReference: fd.get("evidenceReference") || null, accountId: fd.get("accountId") || undefined } });
      form.reset(); toast("Nouvelle version ajoutée; les versions antérieures sont conservées."); reload();
    } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  }

  async function submitObligation(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); setBusy(true); setErr(""); const form = e.currentTarget; const fd = new FormData(form);
    try {
      await api("/tax/obligations", { body: { taxType: fd.get("taxType"), periodFrom: fd.get("periodFrom"), periodTo: fd.get("periodTo"),
        dueDate: fd.get("dueDate") || null, currency: fd.get("currency"), indicativeAmount: String(fd.get("indicativeAmount") ?? "") ? Number(fd.get("indicativeAmount")) : 0,
        ruleVersionId: fd.get("ruleVersionId") || null, notes: fd.get("notes") || null } });
      form.reset(); toast("Obligation ajoutée en brouillon."); reload();
    } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  }

  async function submitAction(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); if (!action) return; setBusy(true); setErr(""); const fd = new FormData(e.currentTarget);
    try {
      if (action.type === "declare") await api(`/tax/obligations/${action.item.id}/declare`, { body: { amount: Number(fd.get("amount")), reference: fd.get("reference") || null, notes: fd.get("notes") || null } });
      else await api(`/tax/obligations/${action.item.id}/payments`, { body: { amount: Number(fd.get("amount")), paymentDate: fd.get("paymentDate"), reference: fd.get("reference") || null, evidenceReference: fd.get("evidenceReference") || null, accountId: fd.get("accountId") || undefined } });
      setAction(null); toast(action.type === "declare" ? "Déclaration enregistrée dans le suivi interne." : "Paiement enregistré et historisé."); reload();
    } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  }

  if (loading && !data) return <Spinner />;
  if (error) return <ErrorBox message={error} />;
  if (!data) return null;
  const p = data.profile;
  return <div className="space-y-4">
    <PageHeader title="Fiscalité" subtitle="Suivi interne configurable — ne remplace pas une validation par un professionnel fiscal en RDC." actions={<Badge tone={canManage ? "green" : "blue"}>{canManage ? "Administrateur principal" : "Consultation"}</Badge>} />
    <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /><div><b>Aucun taux légal n’est préconfiguré et aucun calcul d’impôt n’est présenté comme officiel.</b> Une taxe n’est ajoutée aux ventes que si vous l’activez ci-dessous. Les règles et le régime doivent être vérifiés avant utilisation déclarative.</div></div>
    {err && <ErrorBox message={err} />}

    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <Kpi label="Chiffre d’affaires — mois USD" value={fmtMoney(data.revenue.month.USD, "USD")} hint={`Du ${fmtDate(data.period.monthFrom)} au ${fmtDate(data.period.to)}`} />
      <Kpi label="Chiffre d’affaires — mois CDF" value={fmtMoney(data.revenue.month.CDF, "CDF")} />
      <Kpi label="Chiffre d’affaires — année USD" value={fmtMoney(data.revenue.year.USD, "USD")} hint={`Année ${data.period.yearFrom.slice(0, 4)}`} />
      <Kpi label="Chiffre d’affaires — année CDF" value={fmtMoney(data.revenue.year.CDF, "CDF")} />
      <Kpi label="Résultat comptable actuel" value={fmtMoney(data.accountingResult.amount, data.accountingResult.currency)} hint="Base historique de la comptabilité : USD" />
      <Kpi label="Impôts déclarés — CDF" value={fmtMoney(data.taxTotals.CDF.declared, "CDF")} hint={`USD séparés : ${fmtMoney(data.taxTotals.USD.declared, "USD")}`} />
      <Kpi label="Impôts payés — CDF" value={fmtMoney(data.taxTotals.CDF.paid, "CDF")} hint={`USD séparés : ${fmtMoney(data.taxTotals.USD.paid, "USD")} · ${data.remainingObligations} obligation(s) ouvertes`} />
      <Kpi label="Reste à payer déclaré — CDF" value={fmtMoney(data.taxTotals.CDF.balance, "CDF")} hint={`USD séparés : ${fmtMoney(data.taxTotals.USD.balance, "USD")}`} tone={data.taxTotals.CDF.balance > 0 || data.taxTotals.USD.balance > 0 ? "warn" : "default"} />
    </div>
    <p className="text-xs text-slate-500">Les ventes sont ventilées selon leur devise d’origine; aucune conversion rétroactive USD/CDF n’est effectuée. {data.accountingResult.note}</p>

    <Card title="Activité reliée à la comptabilité (année en cours)">
      <div className="grid gap-3 sm:grid-cols-3"><div><div className="text-xs uppercase text-slate-500">Factures fournisseurs (montants d’origine)</div><b>{fmtMoney(data.purchases.CDF, "CDF")} · {fmtMoney(data.purchases.USD, "USD")}</b></div><div><div className="text-xs uppercase text-slate-500">Dépenses validées (montants d’origine)</div><b>{fmtMoney(data.expenses.CDF, "CDF")} · {fmtMoney(data.expenses.USD, "USD")}</b></div><div><div className="text-xs uppercase text-slate-500">Immobilisations</div><b>{data.assets.count ? `${data.assets.count} bien(s) · ${fmtMoney(data.assets.cost, "USD")}` : "Aucun bien enregistré"}</b>{data.assets.count > 0 && <div className="text-xs text-slate-500">Valeur nette : {fmtMoney(data.assets.netValue, "USD")}</div>}</div></div>
      <p className="mt-2 text-xs text-slate-500">Les totaux fournisseurs et dépenses sont des indicateurs comptables, pas des déductions fiscales calculées. Les biens et leurs amortissements viennent de la Comptabilité ; leurs durées fiscales restent à valider par un professionnel.</p>
    </Card>

    <div className="grid gap-4 xl:grid-cols-2">
      <Card title="Profil fiscal de l’entreprise" actions={<Badge tone={p.vatStatus === "subject" ? "amber" : "blue"}>TVA : {statusText[p.vatStatus] ?? p.vatStatus}</Badge>}>
        <form key={String(p.updatedAt ?? p.id)} onSubmit={submitProfile} className="grid gap-3 sm:grid-cols-2">
          <Field label="Raison sociale"><input name="legalName" className={inputCls} defaultValue={p.legalName} required disabled={!canManage} /></Field>
          <Field label="Forme juridique"><input className={inputCls} value="SARLU" readOnly /></Field>
          <Field label="Régime fiscal — état de validation"><select name="regimeStatus" className={inputCls} defaultValue={p.regimeStatus} disabled={!canManage}><option value="pending_verification">À déterminer / vérifier</option><option value="simplified_if_eligible">Régime simplifié — éligibilité à vérifier</option><option value="confirmed">Confirmé après avis professionnel</option></select></Field>
          <Field label="Nom du régime (si validé)"><input name="regimeName" className={inputCls} defaultValue={p.regimeName ?? ""} disabled={!canManage} placeholder="Laisser vide tant que non validé" /></Field>
          <div className="sm:col-span-2"><Field label="Activités (séparées par virgule)"><input name="activities" className={inputCls} defaultValue={p.activities.join(", ")} disabled={!canManage} /></Field></div>
          <div className="sm:col-span-2"><span className="mb-1 block text-sm font-medium text-slate-700">Devise comptable demandée : CDF · Devises commerciales</span><div className="flex gap-4 text-sm"><label className="flex items-center gap-2"><input type="checkbox" name="currency" value="USD" defaultChecked={p.commercialCurrencies.includes("USD")} disabled={!canManage} /> USD</label><label className="flex items-center gap-2"><input type="checkbox" name="currency" value="CDF" defaultChecked={p.commercialCurrencies.includes("CDF")} disabled={!canManage} /> CDF</label></div></div>
          <Field label="NIF — état"><select name="nifStatus" className={inputCls} defaultValue={p.nifStatus} disabled={!canManage}><option value="in_progress">En cours d’obtention</option><option value="registered">Enregistré</option><option value="not_applicable">Non applicable</option></select></Field>
          <Field label="NIF"><input name="nif" className={inputCls} defaultValue={p.nif ?? ""} disabled={!canManage} placeholder="Aucun faux numéro" /></Field>
          <Field label="RCCM"><input name="rccm" className={inputCls} defaultValue={p.rccm ?? ""} disabled={!canManage} /></Field>
          <Field label="Identification nationale"><input name="idnat" className={inputCls} defaultValue={p.idnat ?? ""} disabled={!canManage} /></Field>
          <Field label="Date d’immatriculation fiscale"><input type="date" name="taxRegistrationDate" className={inputCls} defaultValue={p.taxRegistrationDate ?? ""} disabled={!canManage} /></Field>
          <Field label="Centre fiscal compétent"><input name="taxCenter" className={inputCls} defaultValue={p.taxCenter ?? ""} disabled={!canManage} /></Field>
          <Field label="Statut TVA"><select name="vatStatus" className={inputCls} defaultValue={p.vatStatus} disabled={!canManage}><option value="pending_verification">En attente de vérification</option><option value="not_subject">Non assujetti — à confirmer</option><option value="subject">Assujetti — à confirmer avec justificatif</option></select></Field>
          <Field label="Seuil TVA (seulement si vérifié)"><input type="number" min="0" step="0.01" name="vatThreshold" className={inputCls} defaultValue={p.vatThreshold ?? ""} disabled={!canManage} placeholder="Non renseigné" /></Field>
          {canManage && <div className="sm:col-span-2"><Button loading={busy}>Enregistrer le profil</Button></div>}
        </form>
      </Card>

      <Card title={<span className="flex items-center gap-2"><FileCheck2 className="h-4 w-4" />Obligations & échéances</span>}>
        {canManage && <form onSubmit={submitObligation} className="mb-4 grid gap-2 rounded-lg bg-slate-50 p-3 sm:grid-cols-2">
          <Field label="Impôt"><select name="taxType" className={inputCls}>{TAX_OPTIONS.map(([v,l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
          <Field label="Devise"><select name="currency" className={inputCls}><option value="CDF">CDF</option><option value="USD">USD</option></select></Field>
          <Field label="Période — du"><input required type="date" name="periodFrom" className={inputCls} /></Field><Field label="Période — au"><input required type="date" name="periodTo" className={inputCls} /></Field>
          <Field label="Échéance (si connue)"><input type="date" name="dueDate" className={inputCls} /></Field>
          <Field label="Montant indicatif saisi manuellement"><input type="number" min="0" step="0.01" name="indicativeAmount" className={inputCls} defaultValue="0" /></Field>
          <Field label="Version de règle sourcée"><select name="ruleVersionId" className={inputCls}><option value="">Aucune version attachée</option>{data.rules.map((r) => <option key={r.id} value={r.id}>{TAX_LABEL[r.taxType]} v{r.version} — {r.legalReference}</option>)}</select></Field>
          <Field label="Notes / justificatif"><input name="notes" className={inputCls} /></Field>
          <div className="sm:col-span-2"><Button size="sm" loading={busy}><Plus className="h-4 w-4" />Créer un brouillon</Button><span className="ml-2 text-xs text-slate-500">Le montant indicatif n’est pas calculé par le logiciel.</span></div>
        </form>}
        <div className="space-y-2">
          {!data.obligations.length ? <p className="text-sm text-slate-500">Aucune obligation enregistrée.</p> : data.obligations.map((o) => {
            const bal = o.declared_amount == null ? null : Math.max(0, Number(o.declared_amount) - Number(o.paid_amount));
            return <div key={o.id} className="rounded-lg border border-slate-200 p-3 text-sm">
              <div className="flex flex-wrap items-start justify-between gap-2"><div><b>{TAX_LABEL[o.tax_type]}</b><div className="text-xs text-slate-500">Période {fmtDate(o.period_from)} — {fmtDate(o.period_to)}{o.due_date ? ` · échéance ${fmtDate(o.due_date)}` : ""}</div></div><Badge tone={o.status === "paid" ? "green" : o.status === "draft" ? "gray" : "amber"}>{statusText[o.status] ?? o.status}</Badge></div>
              <div className="mt-2 flex flex-wrap justify-between gap-2 text-xs"><span>Indicatif saisi : {fmtMoney(Number(o.indicative_amount), o.currency)}</span><span>Déclaré : {o.declared_amount == null ? "—" : fmtMoney(Number(o.declared_amount), o.currency)}</span><span>Payé : {fmtMoney(Number(o.paid_amount), o.currency)}</span>{bal != null && <b>Reste : {fmtMoney(bal, o.currency)}</b>}</div>
              {o.declaration_reference && <div className="mt-1 text-xs text-slate-500">Référence : {o.declaration_reference}</div>}
              {canManage && o.status === "draft" && <Button size="sm" className="mt-2" onClick={() => { setErr(""); setAction({ item: o, type: "declare" }); }}>Saisir montant déclaré</Button>}
              {canManage && o.status === "declared" && <Button size="sm" className="mt-2" onClick={() => { setErr(""); setAction({ item: o, type: "pay" }); }}>Enregistrer un paiement</Button>}
            </div>;
          })}
        </div>
      </Card>
    </div>

    <InvoiceTaxesCard key={JSON.stringify(data.invoiceTaxes)} data={data.invoiceTaxes} canManage={canManage} onSaved={reload} />

    <Card title={<span className="flex items-center gap-2"><BookOpenCheck className="h-4 w-4" />Versions documentées des règles fiscales</span>}>
      {canManage && <form onSubmit={submitRule} className="mb-4 grid gap-2 rounded-lg bg-slate-50 p-3 sm:grid-cols-2 xl:grid-cols-4">
        <Field label="Impôt"><select name="taxType" className={inputCls}>{TAX_OPTIONS.map(([v,l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
        <Field label="Référence juridique"><input required name="legalReference" className={inputCls} placeholder="Référence exacte vérifiée" /></Field>
        <Field label="Taux % (laisser vide si non vérifié)"><input type="number" min="0" max="100" step="0.0001" name="rate" className={inputCls} /></Field>
        <Field label="Seuil (optionnel)"><input type="number" min="0" step="0.01" name="threshold" className={inputCls} /></Field>
        <Field label="Publication"><input type="date" name="publicationDate" className={inputCls} /></Field>
        <Field label="Entrée en vigueur"><input required type="date" name="effectiveFrom" className={inputCls} /></Field>
        <Field label="Fin d’application"><input type="date" name="effectiveTo" className={inputCls} /></Field>
        <Field label="Justification / auteur"><input required name="justification" className={inputCls} placeholder="Auteur et raison de création" /></Field>
        <div className="xl:col-span-3"><Field label="Lien / justificatif (URL ou référence documentaire)"><input name="evidenceReference" className={inputCls} /></Field></div>
        <div className="flex items-end"><Button size="sm" loading={busy}><Plus className="h-4 w-4" />Ajouter une version</Button></div>
      </form>}
      {!data.rules.length ? <p className="text-sm text-slate-500">Aucune règle configurée. Cette situation est volontaire : aucun taux n’est codé par défaut.</p> : <div className="overflow-x-auto"><table className="min-w-full text-left text-sm"><thead><tr className="border-b text-xs uppercase text-slate-500"><th className="p-2">Type / version</th><th className="p-2">Référence juridique</th><th className="p-2">Taux</th><th className="p-2">Validité</th><th className="p-2">Justificatif</th></tr></thead><tbody>{data.rules.map((r) => <tr key={r.id} className="border-b border-slate-100"><td className="p-2">{TAX_LABEL[r.taxType]} · v{r.version}</td><td className="p-2">{r.legalReference}</td><td className="p-2">{r.rate == null ? "Non renseigné" : `${r.rate} %`}{r.threshold != null ? ` · seuil ${r.threshold}` : ""}</td><td className="p-2">{fmtDate(r.effectiveFrom)} → {r.effectiveTo ? fmtDate(r.effectiveTo) : "sans fin saisie"}</td><td className="p-2">{r.evidenceReference ?? "—"}</td></tr>)}</tbody></table></div>}
      <p className="mt-3 text-xs text-slate-500">Créer une nouvelle version pour tout changement; les versions et justificatifs enregistrés ne sont pas modifiables ni supprimables. Une version ne déclenche pas à elle seule de calcul de taxe.</p>
    </Card>

    <Card title={<span className="flex items-center gap-2"><CalendarClock className="h-4 w-4" />Synthèse de conformité & facturation</span>}>
      <ul className="space-y-2 text-sm text-slate-700">
        <li>• Régime fiscal : <b>{statusText[p.regimeStatus] ?? p.regimeStatus}</b>{p.regimeName ? ` — ${p.regimeName}` : ""}</li>
        <li>• NIF : <b>{statusText[p.nifStatus] ?? p.nifStatus}</b>{p.nif ? ` — ${p.nif}` : " — aucun numéro affiché tant qu’il n’est pas fourni"}</li>
        <li>• TVA collectée, déductible et nette : <b>non calculées</b>; assujettissement en attente de confirmation.</li>
        <li>• Déclarations enregistrées ici : suivi interne uniquement; l’application ne transmet pas de déclaration à la DGI.</li>
        <li>• Les PDF de vente existants sont des factures commerciales internes et ne sont pas des factures normalisées DGI.</li>
      </ul>
    </Card>

    {action && <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/40 p-4"><form onSubmit={submitAction} className="w-full max-w-md space-y-3 rounded-xl bg-white p-5 shadow-xl"><div className="flex items-center gap-2 font-semibold"><ShieldCheck className="h-5 w-5 text-navy-800" />{action.type === "declare" ? "Enregistrer la déclaration" : "Enregistrer le paiement"}</div><p className="text-sm text-slate-600">{TAX_LABEL[action.item.tax_type]} · {fmtDate(action.item.period_from)} — {fmtDate(action.item.period_to)}. Action interne de suivi, sans transmission à la DGI.</p><Field label={action.type === "declare" ? `Montant déclaré (${action.item.currency})` : `Montant payé (${action.item.currency})`}><input required type="number" min="0.01" step="0.01" name="amount" className={inputCls} /></Field>{action.type === "pay" && <Field label="Date du paiement"><input required type="date" name="paymentDate" defaultValue={todayKinshasa()} className={inputCls} /></Field>}<Field label={action.type === "declare" ? "Référence de déclaration" : "Référence du paiement"}><input name="reference" className={inputCls} /></Field>{action.type === "declare" ? <Field label="Notes / motif"><input name="notes" className={inputCls} /></Field> : <><Field label="Référence de la preuve de paiement"><input name="evidenceReference" className={inputCls} /></Field><Field label="Payé depuis" help="Le compte est débité et l'écriture comptable créée. Sans compte, le paiement reste une simple trace."><select name="accountId" className={inputCls}><option value="">Hors des comptes suivis</option>{(accounts.data ?? []).filter((a) => a.currency === action.item.currency).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></Field></>}{err && <ErrorBox message={err} />}<div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={() => setAction(null)}>Annuler</Button><Button loading={busy}>Enregistrer</Button></div></form></div>}
  </div>;
}
