/**
 * Assistant de gestion, en lecture seule.
 * Chaque réponse vient d'un outil : une question type, les droits nécessaires et un calcul sur les données de l'entreprise.
 * Aucun outil n'écrit, et aucun chiffre n'est produit autrement que par ces calculs. Pour ajouter une compétence : ajouter un outil à TOOLS.
 * Un modèle de langage pourra plus tard choisir l'outil et reformuler sa réponse ; il n'aura accès qu'à cette liste, avec les droits de la personne.
 */
import { z } from "zod";
import { sql, type SQL } from "drizzle-orm";
import { withTenant, type Tx } from "@/server/db/tx";
import { num, round2, today, type Ctx } from "@/server/lib/core";
import { fmtMoney, fmtNum } from "@/lib/format";
import { allowedReports } from "@/lib/reports";
import { searchHelp, words } from "@/lib/settings-catalog";
import { analysis } from "./analysis";
import { buildForecast } from "./budget";
import { listAccounts } from "./finance";
import { globalSearch } from "./reports";
import { stockLevels } from "./stock";

export const askSchema = z.object({ question: z.string().trim().min(2).max(300) });
export type Answer = { key: string; title: string; text: string; facts: { label: string; value: string }[]; columns?: string[]; rows?: string[][]; links?: { label: string; href: string }[]; source?: string };
type Tool = { key: string; question: string; keywords: string; /** Tous ces droits sont nécessaires. */ perms: string[]; run: (ctx: Ctx, tx: Tx) => Promise<Omit<Answer, "key">> };
type Row = Record<string, unknown>;
const n = (v: unknown) => num(v as string), usd = (v: number) => fmtMoney(v, "USD"), pct = (v: number) => `${fmtNum(v)} %`;
const back = (days: number) => new Date(Date.parse(today()) - days * 86400_000).toISOString().slice(0, 10);
const change = (now: number, before: number) => (before > 0 ? `${now >= before ? "+" : ""}${fmtNum(round2(((now - before) / before) * 100))} % par rapport aux 30 jours d'avant` : "pas de comparaison : aucune vente les 30 jours d'avant");
const rowsOf = async (tx: Tx, s: SQL) => (await tx.execute(s)).rows as Row[];
const LAST30 = "Ventes validées des 30 derniers jours, nettes des retours et des taxes, en USD.";

const TOOLS: Tool[] = [
  { key: "sales", question: "Comment vont mes ventes ?", keywords: "vente ventes chiffre affaires vendu analyser évolution", perms: ["sales.view", "reports.view"], run: async (ctx) => {
    const now = await analysis(ctx, back(29), today(), {}), before = await analysis(ctx, back(59), back(30), {}), best = now.byProduct[0];
    return { title: "Vos ventes sur 30 jours", text: now.totals.sales ? `${change(now.totals.revenue, before.totals.revenue)}.` : "Aucune vente validée sur les 30 derniers jours.", source: LAST30, links: [{ label: "Rapport des ventes par jour", href: "/rapports?type=sales_day" }],
      facts: [{ label: "Chiffre d'affaires net", value: usd(now.totals.revenue) }, { label: "30 jours d'avant", value: usd(before.totals.revenue) }, { label: "Nombre de ventes", value: fmtNum(now.totals.sales) }, ...(best ? [{ label: "Produit le plus vendu", value: `${best.name} (${usd(best.revenue)})` }] : [])] };
  } },
  { key: "profit", question: "Quels produits sont les plus rentables ?", keywords: "rentable rentables rentabilité marge bénéfice gagne produit produits", perms: ["sales.view", "reports.view"], run: async (ctx) => {
    const a = await analysis(ctx, back(89), today(), {}), rows = [...a.byProduct].sort((x, y) => y.margin - x.margin);
    return { title: "Rentabilité par produit sur 90 jours", text: rows.length ? `${rows[0].name} rapporte le plus de marge.` : "Aucune vente sur cette période.", facts: [{ label: "Marge brute totale", value: usd(a.totals.margin) }, { label: "Taux de marge", value: pct(a.totals.marginPct) }],
      columns: ["Produit", "Chiffre d'affaires", "Marge", "Marge %"], rows: rows.slice(0, 10).map((r) => [r.name, usd(r.revenue), usd(r.margin), pct(r.marginPct)]), source: "Marge brute = ventes nettes moins coût des lots vendus, sur les ventes validées. Les charges générales ne sont pas comprises.", links: [{ label: "Rapport par produit", href: "/rapports?type=sales_product" }] };
  } },
  { key: "shortage", question: "Quels produits risquent la rupture ?", keywords: "rupture ruptures manque stock stocks bas risque réapprovisionner commander", perms: ["stock.view"], run: async (ctx, tx) => {
    const sold = new Map((await rowsOf(tx, sql`select product_id, -sum(qty) / 30.0 as daily from stock_movements where tenant_id = ${ctx.tenantId} and type in ('sale', 'production_out', 'sale_return', 'sale_cancel') and movement_date > ${back(30)}::date group by product_id`)).map((r) => [String(r.product_id), n(r.daily)]));
    const rows = (await stockLevels(ctx, {})).map((s) => { const daily = sold.get(s.id) ?? 0; return { s, days: daily > 0 ? s.totalQty / daily : null }; }).filter(({ s, days }) => s.alert || (days !== null && days <= 7)).sort((a, b) => (a.days ?? 999) - (b.days ?? 999));
    return { title: "Risques de rupture", text: rows.length ? `${rows.length} produit(s) à surveiller.` : "Aucun produit sous son seuil, ni moins de 7 jours de stock.", facts: [], columns: ["Produit", "Disponible", "Seuil", "Jours de stock"], rows: rows.slice(0, 15).map(({ s, days }) => [s.name, `${fmtNum(s.totalQty)} ${s.unit}`, fmtNum(s.minStock), days === null ? "Pas de sortie récente" : fmtNum(Math.max(0, Math.floor(days)))]),
      source: "Jours de stock = quantité disponible divisée par la sortie moyenne des 30 derniers jours.", links: [{ label: "Ouvrir les stocks", href: "/stocks" }] };
  } },
  { key: "cost", question: "Combien me coûte ma production ?", keywords: "coût coûts production produire rendement perte fabrication", perms: ["production.view", "costing.view"], run: async (ctx, tx) => {
    const rows = await rowsOf(tx, sql`select p.name, p.unit, sum(r.total_cost) as cost, sum(r.sellable_qty) as qty, sum(r.loss_qty) as loss, avg(r.yield_pct) as yield from productions r join products p on p.id = r.product_id where r.tenant_id = ${ctx.tenantId} and r.status in ('completed', 'quality_control', 'controlled') and r.completed_at > ${back(90)}::date group by p.id order by cost desc`);
    return { title: "Coûts de production sur 90 jours", text: rows.length ? "Voici le coût réel par produit fabriqué." : "Aucune production terminée sur 90 jours.", facts: rows.length ? [{ label: "Coût total", value: usd(round2(rows.reduce((s, r) => s + n(r.cost), 0))) }] : [], columns: ["Produit", "Coût total", "Coût par unité", "Rendement", "Pertes"],
      rows: rows.slice(0, 10).map((r) => [String(r.name), usd(round2(n(r.cost))), n(r.qty) > 0 ? `${usd(round2(n(r.cost) / n(r.qty)))} / ${r.unit}` : "—", pct(round2(n(r.yield))), `${fmtNum(n(r.loss))} ${r.unit}`]), source: "Coûts enregistrés sur chaque production terminée : matières, emballages, main-d'œuvre, énergie, transport et charges imputées.", links: [{ label: "Coûts et rentabilité", href: "/rentabilite" }] };
  } },
  { key: "cash", question: "Résume ma trésorerie", keywords: "trésorerie argent caisse banque solde liquidité disponible", perms: ["finance.view"], run: async (ctx, tx) => {
    const accounts = (await listAccounts(ctx)).filter((a) => a.active), f = await buildForecast(tx, ctx, 3), tension = f.scenarios.normal.tension[0];
    const [r] = await rowsOf(tx, sql`select (select coalesce(sum(balance / fx_rate), 0) from sales where tenant_id = ${ctx.tenantId} and status = 'validated') as due, (select coalesce(sum((total - paid) / fx_rate), 0) from supplier_invoices where tenant_id = ${ctx.tenantId}) as owed`);
    return { title: "Votre trésorerie", text: tension ? `Attention : la prévision normale passe sous le minimum en ${tension.split("-").reverse().join("/")}.` : "La prévision normale ne montre pas de manque dans les 3 mois.", facts: [{ label: "Disponible", value: usd(round2(accounts.reduce((s, a) => s + a.balanceUsd, 0))) }, { label: "Les clients vous doivent", value: usd(round2(n(r.due))) }, { label: "Vous devez aux fournisseurs", value: usd(round2(n(r.owed))) }],
      columns: ["Compte", "Solde"], rows: accounts.map((a) => [a.name, fmtMoney(a.balance, a.currency)]), source: "Soldes calculés sur les mouvements enregistrés ; les francs sont convertis au taux actuel. La prévision dépend de vos hypothèses.", links: [{ label: "Prévisions", href: "/finances?tab=forecast" }] };
  } },
  { key: "debtors", question: "Quels clients me doivent de l'argent ?", keywords: "créance créances client clients doit doivent impayé impayée impayées facture factures dette retard", perms: ["sales.view", "customers.view"], run: async (ctx, tx) => {
    const rows = await rowsOf(tx, sql`select coalesce(c.name, 'Clients comptoir') as name, c.phone, count(*)::int as c, sum(s.balance / s.fx_rate) as due, max(${today()}::date - s.sale_date) as days from sales s left join customers c on c.id = s.customer_id where s.tenant_id = ${ctx.tenantId} and s.status = 'validated' and s.balance > 0 group by c.id order by due desc`);
    return { title: "Factures à encaisser", text: rows.length ? `${rows.length} client(s) ont une facture non soldée.` : "Toutes les factures sont payées.", facts: [{ label: "Total à encaisser", value: usd(round2(rows.reduce((s, r) => s + n(r.due), 0))) }], columns: ["Client", "Téléphone", "Factures", "Reste dû", "Plus ancienne"], rows: rows.slice(0, 15).map((r) => [String(r.name), String(r.phone ?? "—"), String(r.c), usd(round2(n(r.due))), `${r.days} jours`]), source: "Soldes des ventes validées, en USD au taux de chaque facture.", links: [{ label: "Rapport des créances", href: "/rapports?type=receivables" }] };
  } },
  { key: "anomalies", question: "Y a-t-il des anomalies ?", keywords: "anomalie anomalies problème problèmes erreur erreurs bizarre contrôle vérifier alerte", perms: [], run: async (ctx, tx) => {
    const id = ctx.tenantId, out: string[][] = [], can = (p: string) => ctx.permissions.includes(p);
    if (can("sales.view") && can("reports.view") && seesAllSales(ctx)) for (const p of (await analysis(ctx, back(29), today(), {})).byProduct.filter((x) => x.margin < 0)) out.push(["Vente à perte", `${p.name} : marge de ${usd(p.margin)} sur 30 jours`]);
    if (can("stock.view")) for (const r of await rowsOf(tx, sql`select p.name, l.lot_number, sum(m.qty) as qty, p.unit from stock_movements m join lots l on l.id = m.lot_id join products p on p.id = l.product_id where m.tenant_id = ${id} and l.expiry_date < ${today()}::date group by l.id, p.id having sum(m.qty) > 0 order by p.name limit 10`)) out.push(["Lot périmé en stock", `${r.name}, lot ${r.lot_number} : ${fmtNum(n(r.qty))} ${r.unit}`]);
    if (can("finance.view")) for (const a of (await listAccounts(ctx)).filter((x) => x.balance < 0)) out.push(["Solde négatif", `${a.name} : ${fmtMoney(a.balance, a.currency)}`]);
    if (can("purchases.view")) for (const r of await rowsOf(tx, sql`select number from supplier_invoices where tenant_id = ${id} and match_status = 'disputed' limit 10`)) out.push(["Facture fournisseur en écart", String(r.number)]);
    if (can("production.view")) for (const r of await rowsOf(tx, sql`select x.number, x.yield_pct, x.usual from (select number, yield_pct, completed_at, avg(yield_pct) over (partition by product_id) as usual, count(*) over (partition by product_id) as c from productions where tenant_id = ${id} and status in ('completed', 'quality_control', 'controlled')) x where x.c >= 3 and x.yield_pct < x.usual * 0.8 and x.completed_at > ${back(90)}::date limit 10`)) out.push(["Rendement faible", `${r.number} : ${pct(n(r.yield_pct))} contre ${pct(round2(n(r.usual)))} d'habitude`]);
    return { title: "Points à vérifier", text: out.length ? `${out.length} point(s) trouvé(s).` : "Rien d'anormal dans les contrôles auxquels vous avez accès.", facts: [], columns: ["Contrôle", "Détail"], rows: out, source: "Contrôles faits : ventes à perte, lots périmés, soldes négatifs, factures en écart, rendements inférieurs de 20 % à l'habitude. Seuls ceux de vos modules sont exécutés." };
  } },
];

const GLOSSARY: { term: string; keywords: string; text: string }[] = [
  { term: "Marge brute", keywords: "marge brute", text: "Chiffre d'affaires net moins le coût des marchandises vendues. Elle sert à payer les charges générales." },
  { term: "Marge sur coût variable", keywords: "marge coût variable contribution", text: "Chiffre d'affaires moins les coûts qui augmentent avec la quantité : matières, emballages, main-d'œuvre directe, énergie, transport." },
  { term: "Chiffre d'affaires net", keywords: "chiffre affaires net", text: "Ventes validées, moins les retours et les taxes. Une commande ou un devis n'y compte pas." },
  { term: "Résultat net", keywords: "résultat net bénéfice", text: "Marge brute plus formations et autres recettes, moins les charges, les pertes de stock, les commissions, les impôts et les amortissements." },
  { term: "Seuil de rentabilité", keywords: "seuil rentabilité point mort", text: "Ventes nécessaires pour couvrir toutes les charges fixes. En dessous, l'entreprise perd de l'argent." },
  { term: "Rendement", keywords: "rendement", text: "Quantité obtenue divisée par la quantité prévue par la recette, en pourcentage." },
  { term: "Créance", keywords: "créance", text: "Somme qu'un client vous doit encore sur une facture validée." },
  { term: "Amortissement", keywords: "amortissement", text: "Part du prix d'un équipement comptée en charge chaque mois pendant sa durée d'utilisation. L'argent, lui, est sorti à l'achat." },
  { term: "Consigne", keywords: "consigne", text: "Somme demandée au client pour une bouteille, puis rendue à son retour. Ce n'est pas une vente." },
];

/** Un marketeur ne voit que ses propres ventes : les outils qui totalisent celles de l'entreprise lui sont fermés. */
const seesAllSales = (ctx: Ctx) => ctx.role !== "marketer";
const allowed = (ctx: Ctx, t: Tool) => t.perms.every((p) => ctx.permissions.includes(p)) && (seesAllSales(ctx) || !t.perms.includes("sales.view"));
export const suggestions = (ctx: Ctx) => TOOLS.filter((t) => allowed(ctx, t)).map(({ key, question }) => ({ key, question }));

export async function ask(ctx: Ctx, question: string): Promise<Answer> {
  const wanted = words(question), hits = (text: string) => { const k = words(text); return wanted.filter((w) => k.includes(w)).length; };
  const how = /comment\s+(cr[ée]er|modifier|configurer|ajouter|changer|personnaliser|saisir|faire)|param[èe]tr|r[ée]gl(er|age)/i.test(question);
  if (/(que|qu'est|quoi|veut dire|signifie|d[ée]finition|c'est quoi|expli)/i.test(question) && !how) {
    const g = GLOSSARY.map((x) => ({ x, n: hits(x.keywords) / words(x.keywords).length })).sort((a, b) => b.n - a.n || words(b.x.keywords).length - words(a.x.keywords).length)[0];
    if (g.n === 1 && /(veut dire|signifie|d[ée]finition|c'est quoi|expli|qu'est)/i.test(question)) return { key: "glossary", title: g.x.term, text: g.x.text, facts: [] };
  }
  const best = how ? null : TOOLS.map((t) => ({ t, n: hits(`${t.question} ${t.keywords}`) })).sort((a, b) => b.n - a.n)[0];
  if (best && best.n > 0) {
    if (!allowed(ctx, best.t)) return { key: "denied", title: best.t.question, text: "Votre rôle ne donne pas accès à ces données. Demandez à l'administrateur.", facts: [] };
    return { key: best.t.key, ...(await withTenant(ctx.tenantId, ctx.workspaceId, (tx) => best.t.run(ctx, tx))) };
  }
  const links = [
    ...(ctx.permissions.includes("settings.manage") ? searchHelp(question).slice(0, 5).map((h) => ({ label: h.title, href: `/administration?tab=settings&aide=${encodeURIComponent(question)}` })) : []),
    ...allowedReports(ctx.permissions).filter((r) => ctx.permissions.includes("reports.view") && hits(r.label) > 0).slice(0, 4).map((r) => ({ label: `Rapport : ${r.label}`, href: `/rapports?type=${r.key}` })),
    ...(how ? [] : (await globalSearch(ctx, question.replace(/[?!.]/g, "").trim())).map((h) => ({ label: `${h.type} : ${h.label}${h.sub ? ` (${h.sub})` : ""}`, href: h.href }))),
  ].filter((l, i, all) => all.findIndex((x) => x.label === l.label) === i);
  if (links.length) return { key: "links", title: "Voici ce que j'ai trouvé", text: "Ouvrez la page qui correspond à votre question.", facts: [], links };
  return { key: "unknown", title: "Je n'ai pas de réponse sûre", text: "Je réponds seulement à partir des données de l'application. Choisissez une question proposée, ou tapez le nom d'un client, d'un produit ou d'une facture.", facts: [] };
}
