/** Diagnostic de configuration : contrôles en lecture seule sur les données réelles. Rien n'est corrigé automatiquement. */
import { sql } from "drizzle-orm";
import { withTenant } from "@/server/db/tx";
import { num, type Ctx } from "@/server/lib/core";
import { getConfig } from "./config";
import { accountsWithoutOpening, resolvedRules } from "./accounting";

export type Issue = { key: string; level: "error" | "warning" | "info"; area: string; title: string; why: string; fix: string; href: string };

export async function configurationDiagnostic(ctx: Ctx) {
  return withTenant(ctx.tenantId, ctx.workspaceId, async (tx) => {
    const issues: Issue[] = [];
    const add = (condition: boolean, issue: Issue) => { if (condition) issues.push(issue); };
    const names = (v: unknown) => { const a = (v as string[] | null) ?? []; return a.slice(0, 5).join(", ") + (a.length > 5 ? ` et ${a.length - 5} autre(s)` : ""); };
    const id = ctx.tenantId;
    const s = (await tx.execute(sql`select t.legal_name, t.address, t.phone, t.tax_info, t.fx_rate,
        (select max(rate_date)::text from exchange_rates where tenant_id = t.id) as last_rate,
        (select count(*)::int from accounts where tenant_id = t.id and active) as accounts,
        (select count(*)::int from accounts where tenant_id = t.id and active and currency = 'CDF') as cdf_accounts,
        (select array_agg(name order by name) from (select a.name from accounts a left join fin_transactions f on f.account_id = a.id where a.tenant_id = t.id group by a.id having a.opening_balance + coalesce(sum(f.amount), 0) < -0.005) x) as overdrawn,
        (select array_agg(name order by name) from products where tenant_id = t.id and active and kind = 'finished' and sale_price <= 0) as no_price,
        (select array_agg(name order by name) from products where tenant_id = t.id and active and kind = 'finished' and sale_price > 0 and cost_price > sale_price) as below_cost,
        (select array_agg(name order by name) from products p where tenant_id = t.id and active and kind = 'finished' and not exists (select 1 from recipes r where r.product_id = p.id and r.active)) as no_recipe,
        (select array_agg(name order by name) from products where tenant_id = t.id and active and kind = 'finished' and shelf_life_days is null) as no_shelf_life,
        (select array_agg(name order by name) from products where tenant_id = t.id and active and min_stock <= 0) as no_min,
        (select array_agg(distinct r.name) from recipes r join recipe_items i on i.recipe_id = r.id join products p on p.id = i.product_id where r.tenant_id = t.id and r.active and not p.active) as broken_recipes,
        (select count(*)::int from recipes where tenant_id = t.id and active) as recipes,
        (select count(*)::int from quality_specs where tenant_id = t.id and active) as specs,
        (select array_agg(u.name order by u.name) from users u where u.tenant_id = t.id and u.workspace_id = ${ctx.workspaceId} and u.active and u.role = 'marketer' and not exists (select 1 from marketers m where m.user_id = u.id)) as unconfigured,
        (select coalesce(sum(debit - credit), 0) from journal_lines where tenant_id = t.id) as imbalance,
        (select count(*)::int from journal_entries where tenant_id = t.id) as entries,
        (select count(*)::int from accounting_attestations where tenant_id = t.id) as attestations,
        (select row_to_json(x) from (select regime_status, vat_status, nif_status from tax_profiles where tenant_id = t.id limit 1) x) as tax
      from tenants t where t.id = ${id}`)).rows[0] as Record<string, unknown>;
    const has = (k: string) => Boolean((s[k] as unknown[] | null)?.length);
    const info = (s.tax_info ?? {}) as Record<string, string | undefined>;
    const missing = [[s.legal_name, "raison sociale"], [s.address, "adresse"], [s.phone, "téléphone"], [info.rccm, "RCCM"], [info.idnat, "identification nationale"], [info.nif, "NIF"]].filter(([v]) => !v).map(([, l]) => l);

    add(missing.length > 0, { key: "company.identity", level: "warning", area: "Entreprise", title: `Identité incomplète : ${missing.join(", ")}`, why: "Ces informations figurent sur vos factures et rapports. Un document incomplet peut être refusé par un client ou l'administration.", fix: "Renseignez-les dans Administration → Paramètres guidés, groupe Entreprise.", href: "/administration?tab=settings" });
    add(num(s.accounts as string) === 0, { key: "finance.accounts", level: "error", area: "Finances", title: "Aucun compte de trésorerie", why: "Sans caisse, banque ou Mobile Money, aucun paiement ni aucune dépense ne peut être enregistré.", fix: "Dans Finances, onglet Comptes, créez au moins une caisse avec son solde réel.", href: "/finances" });
    add(has("overdrawn"), { key: "finance.overdrawn", level: "error", area: "Finances", title: `Solde négatif : ${names(s.overdrawn)}`, why: "Une caisse ne peut pas contenir moins que zéro : une entrée manque ou une sortie est en trop.", fix: "Comparez les transactions du compte avec le comptage physique, puis enregistrez l'opération manquante.", href: "/finances" });
    add(num(s.cdf_accounts as string) > 0 && !s.last_rate, { key: "currency.rate", level: "warning", area: "Devises", title: `Taux de change jamais confirmé (${num(s.fx_rate as string)} CDF pour 1 $)`, why: "Vous avez un compte en francs, mais le taux est encore celui de la création de l'entreprise : les conversions peuvent être fausses.", fix: "Vérifiez le taux du jour et enregistrez-le dans Paramètres guidés, groupe Devises.", href: "/administration?tab=settings" });

    const openings = await accountsWithoutOpening(tx, id);
    add(openings.length > 0, { key: "accounting.openings", level: "error", area: "Comptabilité", title: `Solde d'ouverture sans écriture : ${names(openings.map((a) => a.name))}`, why: "La trésorerie affichée et la comptabilité ne concordent pas, car ces soldes de départ n'y figurent pas.", fix: "Dans Comptabilité → Règles d'imputation, utilisez « Reprendre les soldes d'ouverture ». L'opération ne s'exécute qu'une fois par compte.", href: "/comptabilite" });
    add(Math.abs(num(s.imbalance as string)) > 0.005, { key: "accounting.balance", level: "error", area: "Comptabilité", title: "Comptabilité déséquilibrée", why: `L'écart entre débits et crédits est de ${num(s.imbalance as string).toFixed(2)} $, alors qu'il doit toujours être nul.`, fix: "N'enregistrez plus d'écriture manuelle et faites vérifier la base de données par le support technique.", href: "/comptabilite" });
    const rules = await resolvedRules(tx, id);
    const codes = new Set((await tx.execute(sql`select code from gl_accounts where tenant_id = ${id} and active`)).rows.map((r) => String(r.code)));
    const absent = [...new Set(Object.values(rules).filter((c) => !codes.has(c)))];
    add(absent.length > 0, { key: "accounting.rules", level: "error", area: "Comptabilité", title: `Comptes absents du plan comptable : ${absent.join(", ")}`, why: "Des règles d'imputation utilisent ces comptes : les opérations concernées seront refusées.", fix: "Créez ces comptes dans Comptabilité, ou choisissez un autre compte dans l'onglet Règles d'imputation.", href: "/comptabilite" });
    add(num(s.entries as string) > 0 && num(s.attestations as string) === 0, { key: "accounting.attestation", level: "info", area: "Comptabilité", title: "Comptabilité jamais validée par un professionnel", why: "Les comptes utilisés par défaut suivent le SYSCOHADA, mais les états restent provisoires sans cette validation.", fix: "Faites contrôler les règles d'imputation et les états, puis enregistrez la validation dans l'onglet Validation comptable.", href: "/comptabilite" });
    const tax = s.tax as { regime_status: string; vat_status: string; nif_status: string } | null;
    add(!tax || [tax.regime_status, tax.vat_status].includes("pending_verification"), { key: "tax.profile", level: "warning", area: "Fiscalité", title: "Régime fiscal ou TVA à vérifier", why: "Tant que le régime n'est pas confirmé, les montants fiscaux affichés ne sont que des estimations internes.", fix: "Confirmez votre régime auprès de votre centre des impôts ou de votre comptable, puis complétez le profil dans Fiscalité.", href: "/fiscalite" });

    add(has("no_price"), { key: "products.no_price", level: "warning", area: "Produits", title: `Produits finis sans prix de vente : ${names(s.no_price)}`, why: "Le prix devra être saisi à la main à chaque vente et le contrôle des remises ne fonctionnera pas.", fix: "Ouvrez Produits et renseignez le prix de vente.", href: "/produits" });
    add(has("below_cost"), { key: "products.below_cost", level: "warning", area: "Produits", title: `Vendus sous leur coût : ${names(s.below_cost)}`, why: "Le coût enregistré dépasse le prix de vente : chaque unité vendue fait perdre de l'argent.", fix: "Vérifiez le coût de revient dans Coûts & rentabilité, puis ajustez le prix ou la recette.", href: "/produits" });
    add(has("no_recipe"), { key: "products.no_recipe", level: "info", area: "Production", title: `Produits finis sans recette active : ${names(s.no_recipe)}`, why: "Sans recette, le produit ne peut pas être fabriqué dans l'application et son coût ne peut pas être calculé.", fix: "Créez la recette dans Production. Ignorez ce point pour un produit acheté tout fait.", href: "/production" });
    add(has("broken_recipes"), { key: "recipes.inactive_items", level: "error", area: "Production", title: `Recettes utilisant un ingrédient désactivé : ${names(s.broken_recipes)}`, why: "La production ne pourra plus être approvisionnée normalement avec cet ingrédient.", fix: "Remplacez l'ingrédient dans la recette, ou réactivez-le dans Produits.", href: "/production" });
    add(num(s.recipes as string) > 0 && num(s.specs as string) === 0, { key: "quality.specs", level: "warning", area: "Qualité", title: "Aucune limite qualité définie", why: "Le contrôle qualité ne peut pas signaler automatiquement une mesure hors norme (pH, Brix, température…).", fix: "Faites valider les limites par un responsable qualité, puis saisissez-les dans Production → Limites qualité.", href: "/production" });
    add(has("no_shelf_life"), { key: "products.shelf_life", level: "info", area: "Qualité", title: `Durée de conservation non validée : ${names(s.no_shelf_life)}`, why: "La date de péremption devra être saisie à la main à chaque production.", fix: "Renseignez la durée validée et le nom du responsable qualité dans la fiche du produit.", href: "/produits" });
    add(has("no_min"), { key: "stock.min", level: "info", area: "Stocks", title: `Sans seuil minimum : ${names(s.no_min)}`, why: "Aucune alerte de stock bas ne sera donnée pour ces articles.", fix: "Indiquez un seuil minimum dans la fiche de chaque article.", href: "/produits" });
    add(has("unconfigured"), { key: "marketers.unconfigured", level: "warning", area: "Marketeurs", title: `Marketeurs sans règle de commission : ${names(s.unconfigured)}`, why: "Ils ne peuvent pas recevoir de stock et aucune commission n'est calculée sur leurs ventes.", fix: "Dans Marketeurs, cliquez sur « Configurer » et choisissez la personne.", href: "/marketeurs" });

    const c = await getConfig(tx, id);
    add(!!c.invoiceTaxes?.enabled && tax?.vat_status !== "subject" && !!c.taxes?.some((x) => /tva|vat/i.test(`${x.code} ${x.label}`)), { key: "tax.vat_status", level: "error", area: "Fiscalité", title: "TVA facturée sans statut « assujetti »", why: "Une entreprise non assujettie ne doit pas facturer la TVA à ses clients.", fix: "Corrigez le statut TVA du profil fiscal, ou désactivez les taxes sur facture.", href: "/fiscalite" });
    const noControl = !c.approvalThresholds?.purchase && !c.approvalThresholds?.adjustment && !c.approvalThresholds?.loss && !c.expenseApprovalThreshold && !c.saleDiscountMaxPct;
    add(noControl, { key: "settings.thresholds", level: "info", area: "Contrôle interne", title: "Aucun seuil de validation actif", why: "Dépenses, achats, pertes et remises peuvent être enregistrés sans limite de montant.", fix: "Fixez vos seuils dans Paramètres guidés, groupes Validations et seuils, et Ventes.", href: "/administration?tab=settings" });
    const inactive = [c.costMethod === "weighted_average" && "coût moyen pondéré", c.priceRounding && c.priceRounding !== "none" && "arrondi des prix", c.units?.length && "unités personnalisées"].filter(Boolean);
    add(inactive.length > 0, { key: "settings.inactive", level: "warning", area: "Paramètres", title: `Paramètres enregistrés mais sans effet : ${inactive.join(", ")}`, why: "Ces choix ont été saisis dans l'ancien écran, mais aucun module ne les applique. Ils sont conservés en attendant leur développement.", fix: "N'en tenez pas compte pour vos calculs. Le coût appliqué est le coût réel de chaque lot, sans arrondi ni taxe automatique.", href: "/administration?tab=settings" });

    const rank = { error: 0, warning: 1, info: 2 };
    issues.sort((a, b) => rank[a.level] - rank[b.level]);
    const count = (l: Issue["level"]) => issues.filter((i) => i.level === l).length;
    return { issues, counts: { error: count("error"), warning: count("warning"), info: count("info") } };
  });
}
