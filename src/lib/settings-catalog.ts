/**
 * Paramétrage guidé (mode GUIDED). Chaque paramètre listé ici est réellement lu par un module.
 * Pour en ajouter un : le faire lire par le module concerné (server/modules/config.ts), le tester, puis le décrire ici.
 * Il n'existe volontairement aucune réinitialisation générale.
 */
import { DOCUMENT_PREFIXES } from "@/lib/settings-schema";

export type SettingValue = string | number | string[] | undefined;
 
export type Settings = Record<string, any>;
export type Setting = {
  key: string; group: string; label: string; keywords: string;
  type: "text" | "longtext" | "image" | "number" | "select" | "multi"; pattern?: { re: RegExp; message: string }; /** Exemple valable, pour les tests. */ sample?: string; options?: { value: string; label: string }[]; min?: number; max?: number; integer?: boolean; unit?: string;
  /** Texte affiché quand la valeur est 0 ou absente (paramètre inactif). */ zero?: string;
  purpose: string; how: string; values: string; needs: string; modules: string[]; impact: string; checks: string;
  read: (s: Settings) => SettingValue; toPatch: (v: SettingValue, s: Settings) => Settings; preview: (v: SettingValue, s: Settings) => string;
};
type Meta = Omit<Setting, "read" | "toPatch" | "preview"> & Partial<Pick<Setting, "preview">>;

const show = (v: SettingValue) => (v === undefined || v === "" ? "non renseigné" : Array.isArray(v) ? v.join(", ") : String(v));
const usd = (v: SettingValue) => `${Number(v ?? 0).toLocaleString("fr-FR")} $`;
const make = (read: Setting["read"], toPatch: Setting["toPatch"]) => (m: Meta): Setting => ({
  ...m, read, toPatch, preview: m.preview ?? ((v, s) => `${m.label} : « ${show(read(s))} » deviendra « ${show(v)} ».`),
});
const field = (name: string) => make((s) => (s[name] == null ? undefined : name === "fxRate" || name === "profitTarget" ? Number(s[name]) : s[name]), (v) => ({ [name]: v ?? null }));
const legal = (name: string) => make((s) => s.taxInfo?.[name] || undefined, (v, s) => ({ taxInfo: { ...(s.taxInfo ?? {}), [name]: v } }));
const config = (name: string) => make((s) => s.operationalConfig?.[name], (v) => ({ operationalConfig: { [name]: v } }));
const THRESHOLDS = { purchase: 0, adjustment: 0, loss: 0 };
const approval = (name: keyof typeof THRESHOLDS) => make((s) => s.operationalConfig?.approvalThresholds?.[name], (v, s) => ({ operationalConfig: { approvalThresholds: { ...THRESHOLDS, ...(s.operationalConfig?.approvalThresholds ?? {}), [name]: v } } }));
const MARKETER = { stockLimit: 0, commissionType: "percentage", commissionValue: 0 };
const marketer = (name: keyof typeof MARKETER) => make((s) => s.operationalConfig?.marketer?.[name], (v, s) => ({ operationalConfig: { marketer: { ...MARKETER, ...(s.operationalConfig?.marketer ?? {}), [name]: v } } }));

const documents = (name: "logo" | "footer" | "terms") => make((s) => s.operationalConfig?.documents?.[name] || undefined, (v) => ({ operationalConfig: { documents: { [name]: v ?? "" } } }));
const prefix = (key: string, standard: string) => make((s) => s.operationalConfig?.documents?.prefixes?.[key] ?? standard, (v) => ({ operationalConfig: { documents: { prefixes: { [key]: v } } } }));

const DOCS = ["Ventes (commandes)", "Rapports PDF et Excel"];
const identity = (key: string, label: string, needs: string, keywords = ""): Meta => ({
  key, group: "Entreprise", label, keywords: `entreprise société identité en-tête facture document ${keywords}`, type: "text",
  purpose: `Affiche l'information « ${label.toLowerCase()} » dans l'en-tête de vos documents.`, how: "La valeur est reprise à chaque génération d'un document PDF ou Excel.",
  values: "Texte libre, tel qu'il doit apparaître sur le document.", needs, modules: ["Factures et reçus", "Rapports PDF et Excel"],
  impact: "Tous les documents générés ensuite portent la nouvelle valeur, y compris la réimpression d'une ancienne facture.", checks: "Comparez avec le document officiel, puis ouvrez une facture PDF pour vérifier l'en-tête.",
});
const threshold = (key: string, label: string, what: string, modules: string[], keywords: string): Meta => ({
  key, group: "Validations et seuils", label, keywords: `seuil validation approbation contrôle plafond ${keywords}`, type: "number", min: 0, unit: "USD", zero: "Désactivé",
  purpose: `Oblige un responsable à intervenir pour ${what} d'un montant important.`, how: "Au-dessus du seuil, l'enregistrement est refusé à toute personne n'ayant pas le droit « Valider les opérations au-dessus des seuils ».",
  values: "Montant en dollars. 0 désactive le contrôle. Une opération en francs est convertie au taux de sa date.", needs: "Le montant à partir duquel la direction veut être consultée.", modules,
  impact: "S'applique aux prochains enregistrements. Les opérations déjà enregistrées ne changent pas.", checks: "Vérifiez dans Rôles et permissions qui possède le droit de validation, puis essayez avec un compte qui ne l'a pas.",
  preview: (v) => (Number(v) > 0 ? `Au-dessus de ${usd(v)}, seuls les responsables autorisés pourront enregistrer cette opération.` : "Aucun contrôle de montant : toute personne ayant accès au module pourra enregistrer l'opération."),
});

export const SETTINGS: Setting[] = [
  field("name")(identity("name", "Nom commercial", "Le nom utilisé auprès de vos clients.", "marque")),
  field("legalName")(identity("legalName", "Raison sociale", "Le nom exact inscrit au RCCM, avec la forme juridique.", "sarl sarlu")),
  field("address")(identity("address", "Adresse", "L'adresse du siège : avenue, commune, ville.")),
  field("phone")(identity("phone", "Téléphone", "Le numéro que vos clients peuvent appeler.")),
  field("email")(identity("email", "E-mail", "L'adresse électronique de contact.", "mail courriel")),
  legal("rccm")({ ...identity("rccm", "Numéro RCCM", "Votre extrait du Registre du commerce.", "registre commerce"), modules: DOCS, how: "Repris sur les rapports. Pour les factures, c'est la valeur du profil fiscal (page Fiscalité) qui est utilisée." }),
  legal("idnat")({ ...identity("idnat", "Identification nationale", "Votre attestation d'identification nationale.", "id nat"), modules: DOCS, how: "Repris sur les rapports. Pour les factures, c'est la valeur du profil fiscal (page Fiscalité) qui est utilisée." }),
  legal("nif")({ ...identity("nif", "Numéro d'impôt (NIF)", "L'attestation délivrée par l'administration fiscale.", "impôt fiscal"), modules: DOCS, how: "Repris sur les rapports. Sur les factures, le NIF n'apparaît que s'il est marqué « enregistré » dans le profil fiscal." }),
  documents("logo")({
    key: "documents.logo", group: "Documents", label: "Logo", keywords: "logo image facture document modèle personnaliser en-tête", type: "image", sample: "data:image/png;base64,AAAA",
    purpose: "Place votre logo en haut des documents PDF.", how: "L'image est réduite dans votre navigateur, puis imprimée sur les factures, reçus, bons, rapports et certificats.", values: "Image PNG ou JPEG. Un fond blanc ou transparent donne le meilleur résultat.",
    needs: "Le fichier de votre logo.", modules: ["Factures et reçus", "Rapports PDF", "Certificats"], impact: "Tous les PDF générés ensuite portent le logo, y compris une ancienne facture réimprimée.", checks: "Ouvrez une facture PDF et vérifiez que le logo est lisible.",
    preview: (v) => (v ? "Ce logo apparaîtra en haut de vos documents." : "Vos documents n'auront plus de logo."),
  }),
  documents("terms")({
    key: "documents.terms", group: "Documents", label: "Conditions sur les factures", keywords: "conditions mentions paiement facture texte modèle personnaliser", type: "longtext",
    purpose: "Rappelle vos conditions au client.", how: "Le texte est imprimé sous le total des factures et des devis.", values: "Texte libre, 1 000 caractères au maximum.", needs: "Vos conditions de paiement, de retour ou de garantie.",
    modules: ["Factures", "Devis"], impact: "Le texte apparaît aussi si vous réimprimez une ancienne facture.", checks: "Ouvrez une facture PDF et relisez le texte.",
  }),
  documents("footer")({
    key: "documents.footer", group: "Documents", label: "Pied de page des documents", keywords: "pied page mention document facture personnaliser modèle", type: "text",
    purpose: "Remplace la phrase imprimée en bas de chaque page.", how: "La date de création et le numéro de page restent ajoutés après votre texte.", values: "Texte court, 200 caractères au maximum.", needs: "La phrase ou la mention à afficher.",
    modules: ["Tous les documents PDF"], impact: "Tous les PDF générés ensuite portent ce texte.", checks: "Ouvrez un reçu PDF et regardez le bas de la page.",
  }),
  ...DOCUMENT_PREFIXES.map((d) => prefix(d.key, d.standard)({
    key: `documents.prefix.${d.key}`, group: "Documents", label: `Préfixe des numéros : ${d.label.toLowerCase()}`, keywords: `préfixe numéro numérotation document ${d.label}`, type: "text", sample: "NM",
    pattern: { re: /^[A-Z0-9]([A-Z0-9-]{0,8}[A-Z0-9])?$/, message: "1 à 10 lettres majuscules, chiffres ou tirets." },
    purpose: "Choisit les premières lettres du numéro.", how: `Le numéro garde la forme préfixe, année, numéro d'ordre. Le préfixe de départ est ${d.standard}.`, values: "1 à 10 lettres majuscules, chiffres ou tirets.", needs: "Un préfixe différent pour chaque type de document.",
    modules: [d.label], impact: "Les nouveaux numéros l'utilisent. La suite continue sans trou et les anciens numéros ne changent pas.", checks: "Créez un document et vérifiez son numéro.",
    preview: (v) => `Le prochain numéro commencera par ${v}-, avec la même suite.`,
  })),
  make((s) => s.operationalConfig?.entryApproval ?? "none", (v) => ({ operationalConfig: { entryApproval: v } }))({
    key: "accounting.entryApproval", group: "Comptabilité", label: "Validation des écritures manuelles", keywords: "écriture comptable validation double contrôle manuelle brouillon", type: "select", options: [{ value: "none", label: "Enregistrée tout de suite" }, { value: "required", label: "Validée par une autre personne" }],
    purpose: "Fait contrôler chaque écriture manuelle avant qu'elle compte.", how: "L'écriture attend dans Comptabilité, onglet « À valider ». Une autre personne ayant le droit de valider l'accepte ou la refuse avec un motif.", values: "Enregistrement direct, ou validation par une autre personne.",
    needs: "Au moins deux personnes : une qui saisit, une qui valide.", modules: ["Comptabilité"], impact: "S'applique aux prochaines écritures manuelles. Les écritures automatiques des ventes, achats et dépenses ne sont pas concernées.", checks: "Saisissez une écriture d'essai et vérifiez qu'elle attend une validation.",
  }),
  make((s) => s.operationalConfig?.receivableAlertDays ?? 30, (v) => ({ operationalConfig: { receivableAlertDays: v } }))({
    key: "sales.receivableAlert", group: "Ventes", label: "Alerte de facture impayée", keywords: "facture impayée créance client retard relance alerte", type: "number", min: 0, max: 365, integer: true, unit: "jours", zero: "Désactivée",
    purpose: "Rappelle les factures que vos clients n'ont pas payées.", how: "Une notification apparaît quand une facture garde un solde après ce nombre de jours.", values: "Nombre entier de 0 à 365. 0 désactive l'alerte.", needs: "Le délai que vous accordez d'habitude à vos clients.",
    modules: ["Ventes", "Notifications"], impact: "Seules les alertes changent : aucune facture n'est modifiée ni bloquée.", checks: "Ouvrez la cloche des notifications.", preview: (v) => (Number(v) > 0 ? `Une facture impayée depuis ${v} jours sera signalée.` : "Les factures impayées ne seront plus signalées."),
  }),
  field("fxRate")({
    key: "fxRate", group: "Devises", label: "Taux de change (CDF pour 1 USD)", keywords: "taux change dollar franc devise cdf usd conversion", type: "number", min: 1, unit: "CDF",
    purpose: "Convertit les opérations en francs congolais vers le dollar, votre devise de référence.", how: "Chaque opération garde le taux en vigueur à sa date. Le changement prend effet aujourd'hui et l'ancien taux reste dans l'historique.",
    values: "Nombre de francs pour 1 dollar, par exemple 2 800.", needs: "Le taux que votre entreprise applique ce jour (banque, bureau de change ou décision interne).",
    modules: ["Ventes", "Achats", "Finances", "Comptabilité", "Rapports"], impact: "Les opérations passées ne sont pas recalculées. Si une facture en francs est payée à un autre taux, l'écart est enregistré en gain ou perte de change.",
    checks: "Vérifiez qu'il ne manque pas un zéro, puis contrôlez l'équivalent en dollars d'une caisse en francs.",
    preview: (v, s) => `100 000 CDF valent ${(100000 / Number(s.fxRate)).toFixed(2)} $ avec le taux actuel et vaudront ${(100000 / Number(v)).toFixed(2)} $ avec le nouveau.`,
  }),
  field("profitTarget")({
    key: "profitTarget", group: "Pilotage", label: "Objectif de bénéfice mensuel", keywords: "objectif bénéfice résultat tableau de bord cible", type: "number", min: 0, unit: "USD", zero: "Aucun",
    purpose: "Compare le résultat du mois à l'objectif fixé par la direction.", how: "Le tableau de bord affiche la progression du résultat du mois vers cet objectif.", values: "Montant mensuel en dollars. 0 si aucun objectif n'est fixé.",
    needs: "Le bénéfice net mensuel que vous visez.", modules: ["Tableau de bord"], impact: "Seul l'affichage de la progression change : aucun calcul comptable n'est modifié.", checks: "Ouvrez le tableau de bord et vérifiez l'objectif affiché.",
    preview: (v) => `Le tableau de bord comparera le résultat du mois à ${usd(v)}.`,
  }),
  field("expiryAlertDays")({
    key: "expiryAlertDays", group: "Stocks", label: "Alerte de péremption", keywords: "péremption expiration alerte lot conservation dlc stock", type: "number", min: 1, max: 365, integer: true, unit: "jours",
    purpose: "Signale les lots à écouler avant leur date de péremption.", how: "Un lot en stock est signalé dès qu'il lui reste ce nombre de jours ou moins.", values: "Nombre entier de 1 à 365 jours.",
    needs: "Le délai dont vous avez besoin pour vendre un lot ou le retirer.", modules: ["Tableau de bord", "Alertes"], impact: "Les alertes sont recalculées immédiatement. Aucun lot n'est bloqué par ce réglage.", checks: "Consultez la liste des lots signalés sur le tableau de bord.",
    preview: (v) => `Les lots qui périment dans ${v} jours ou moins seront signalés.`,
  }),
  approval("purchase")(threshold("approval.purchase", "Seuil de validation des bons de commande", "un bon de commande fournisseur", ["Achats"], "achat commande fournisseur")),
  approval("adjustment")(threshold("approval.adjustment", "Seuil de validation des ajustements et inventaires", "un ajustement ou un écart d'inventaire", ["Stocks"], "ajustement inventaire stock écart")),
  approval("loss")(threshold("approval.loss", "Seuil de validation des pertes de stock", "une perte de stock", ["Stocks"], "perte casse stock")),
  config("expenseApprovalThreshold")(threshold("approval.expense", "Seuil de validation des dépenses", "une dépense", ["Finances"], "dépense charge caisse")),
  config("expenseReceiptThreshold")({
    ...threshold("expense.receipt", "Justificatif obligatoire à partir de", "une dépense", ["Finances"], "dépense justificatif pièce reçu"),
    purpose: "Évite les dépenses importantes sans pièce justificative.", how: "Au-dessus de ce montant, la dépense est refusée si la référence de la pièce n'est pas saisie, même pour un responsable.",
    needs: "Le montant à partir duquel vous exigez un reçu ou une facture.", checks: "Enregistrez une dépense au-dessus du montant sans référence : elle doit être refusée.",
    preview: (v) => (Number(v) > 0 ? `Toute dépense supérieure à ${usd(v)} exigera la référence d'une pièce.` : "Aucun justificatif ne sera exigé, quel que soit le montant."),
  }),
  config("threeWayMatchTolerancePct")({
    key: "purchase.matchTolerance", group: "Validations et seuils", label: "Écart accepté entre facture fournisseur et réception", keywords: "facture fournisseur rapprochement écart tolérance achat réception", type: "number", min: 0, max: 100, unit: "%", zero: "Aucun écart accepté",
    purpose: "Évite de payer une facture différente de la marchandise reçue.", how: "Au rapprochement, le montant facturé est comparé au montant de la réception. Si l'écart dépasse ce pourcentage, la facture ne peut pas être payée avant l'accord d'un responsable.",
    values: "Pourcentage de 0 à 100. 0 exige un montant identique.", needs: "La différence que vous acceptez sans vérification (arrondis, petits frais).", modules: ["Achats"], impact: "S'applique aux prochains rapprochements. Les factures déjà rapprochées ne changent pas.",
    checks: "Rapprochez une facture dont le montant dépasse la tolérance : elle doit passer en « Écart à valider ».",
    preview: (v) => `Pour une réception de 100 $, une facture entre ${(100 - Number(v)).toFixed(2)} $ et ${(100 + Number(v)).toFixed(2)} $ sera acceptée.`,
  }),
  config("saleDiscountMaxPct")({
    key: "sale.discount", group: "Ventes", label: "Remise maximale sans autorisation", keywords: "remise rabais réduction prix vente maximum", type: "number", min: 0, max: 100, unit: "%", zero: "Sans limite",
    purpose: "Empêche de vendre trop en dessous du prix du catalogue.", how: "Le contrôle additionne les remises et l'écart entre le prix saisi et le prix du catalogue. Au-delà, il faut le droit « Accorder une remise au-dessus du maximum autorisé ».",
    values: "Pourcentage de 0 à 100. 0 désactive le contrôle.", needs: "La remise que vos vendeurs peuvent accorder seuls.", modules: ["Ventes", "Marketeurs"], impact: "S'applique aux nouvelles ventes. Les ventes déjà enregistrées ne changent pas.", checks: "Vérifiez que les prix de vente du catalogue sont à jour, car ils servent de référence.",
    preview: (v) => (Number(v) > 0 ? `Un article à 100 $ pourra être vendu au minimum ${(100 - Number(v)).toFixed(2)} $ sans autorisation.` : "Aucune limite : les vendeurs pourront accorder n'importe quelle remise."),
  }),
  marketer("commissionType")({
    key: "marketer.commissionType", group: "Marketeurs", label: "Mode de commission par défaut", keywords: "commission commissions marketeur agent vendeur mode calcul", type: "select",
    options: [{ value: "percentage", label: "Pourcentage des montants encaissés" }, { value: "fixed_unit", label: "Montant fixe par unité vendue" }, { value: "base_price_gap", label: "Écart avec le prix de base" }],
    purpose: "Choisit comment un nouveau marketeur est rémunéré.", how: "La commission est acquise au fur et à mesure que le client paie. La règle est figée sur chaque vente au moment où elle est faite.",
    values: "Pourcentage des encaissements, montant fixe par unité, ou écart entre le prix de vente net et un prix de base.", needs: "L'accord de rémunération conclu avec vos marketeurs.", modules: ["Marketeurs", "Finances"],
    impact: "Sert aux marketeurs configurés ensuite. Pour un marketeur existant, modifiez sa fiche : ses ventes passées gardent l'ancienne règle.", checks: "Vérifiez aussi la valeur de la commission : elle n'a pas la même unité selon le mode.",
  }),
  marketer("commissionValue")({
    key: "marketer.commissionValue", group: "Marketeurs", label: "Valeur de commission par défaut", keywords: "commission commissions marketeur agent vendeur taux pourcentage montant", type: "number", min: 0,
    purpose: "Fixe le taux ou le montant proposé pour un nouveau marketeur.", how: "La valeur se lit selon le mode : pourcentage, ou dollars par unité vendue. Elle est ignorée pour l'écart avec le prix de base.",
    values: "Nombre positif : 10 signifie 10 % en mode pourcentage, ou 10 $ par unité en mode fixe.", needs: "Le mode de commission choisi et le taux convenu.", modules: ["Marketeurs", "Finances"],
    impact: "Sert aux marketeurs configurés ensuite. Les commissions déjà acquises ne changent pas.", checks: "Contrôlez le montant sur une vente encaissée avant de payer une commission.",
    preview: (v, s) => (s.operationalConfig?.marketer?.commissionType === "fixed_unit" ? `Pour 10 unités vendues et payées : ${usd(Number(v) * 10)} de commission.` : `Pour 100 $ encaissés : ${usd(v)} de commission en mode pourcentage.`),
  }),
  marketer("stockLimit")({
    key: "marketer.stockLimit", group: "Marketeurs", label: "Plafond de marchandise confiée par défaut", keywords: "marketeur stock confié plafond limite marchandise", type: "number", min: 0, unit: "USD", zero: "Sans plafond",
    purpose: "Limite la valeur des marchandises qu'un marketeur détient.", how: "Une remise de stock est refusée si elle ferait dépasser ce plafond, calculé au coût des produits.", values: "Montant en dollars. 0 signifie sans plafond.",
    needs: "Le risque maximal que vous acceptez par marketeur.", modules: ["Marketeurs", "Stocks"], impact: "Sert aux marketeurs configurés ensuite ; le plafond de chacun reste modifiable sur sa ligne.", checks: "Comparez avec la valeur du stock déjà confié à vos marketeurs.",
    preview: (v) => (Number(v) > 0 ? `Un nouveau marketeur pourra détenir au plus ${usd(v)} de marchandises.` : "Aucun plafond pour les nouveaux marketeurs."),
  }),
  config("paymentAccountTypes")({
    key: "finance.accountTypes", group: "Finances", label: "Types de comptes autorisés", keywords: "caisse banque mobile money compte trésorerie paiement mode", type: "multi",
    options: [{ value: "cash", label: "Caisse" }, { value: "bank", label: "Banque" }, { value: "mobile_money", label: "Mobile Money" }],
    purpose: "Limite les types de comptes de trésorerie que l'on peut ouvrir.", how: "La création d'un compte d'un type non coché est refusée.", values: "Un ou plusieurs types parmi caisse, banque et Mobile Money.",
    needs: "La liste des moyens d'encaissement que l'entreprise utilise réellement.", modules: ["Finances"], impact: "Les comptes existants restent utilisables, même si leur type n'est plus autorisé.", checks: "Gardez au moins un type coché et vérifiez vos comptes existants.",
  }),
];

export type Guide = { key: string; title: string; keywords: string; steps: string[]; href: string };
export const GUIDES: Guide[] = [
  { key: "create-gl-account", title: "Créer un compte comptable", keywords: "créer ajouter compte comptable plan comptabilité syscohada code", href: "/comptabilite", steps: ["Ouvrez Comptabilité, puis « Nouveau compte ».", "Saisissez le code SYSCOHADA et l'intitulé : le premier chiffre donne la classe.", "Contrôlez le compte dans l'onglet « Plan comptable »."] },
  { key: "posting-rules", title: "Modifier une règle d'imputation comptable", keywords: "règle imputation comptable compte automatique écriture", href: "/comptabilite", steps: ["Créez d'abord le compte dans le plan comptable s'il n'existe pas.", "Ouvrez l'onglet « Règles d'imputation » et choisissez le compte de l'opération.", "La règle vaut pour les nouvelles écritures. Faites-la valider par votre comptable."] },
  { key: "recipe", title: "Configurer une recette", keywords: "configurer créer modifier recette fiche technique ingrédient composition production", href: "/production", steps: ["Créez d'abord les matières, les emballages et le produit fabriqué dans Produits.", "Dans Production, cliquez sur « Recette » et indiquez la quantité obtenue par lot de base.", "Ajoutez chaque ingrédient avec sa quantité dans l'unité du produit.", "Toute modification crée une nouvelle version : les ordres déjà planifiés gardent la leur."] },
  { key: "warehouse", title: "Ajouter un entrepôt", keywords: "ajouter créer entrepôt dépôt magasin emplacement stock", href: "/stocks", steps: ["Ouvrez Stocks, puis « Entrepôt ».", "Donnez un nom distinct au nouvel entrepôt.", "Utilisez « Transfert » pour y envoyer du stock. La production et les achats passent toujours par l'entrepôt principal."] },
  { key: "invoice", title: "Personnaliser une facture", keywords: "personnaliser facture document en-tête modèle nif rccm logo", href: "/administration", steps: ["Dans Paramètres guidés, groupe « Documents », ajoutez votre logo, vos conditions et le pied de page.", "Renseignez la raison sociale, l'adresse, le téléphone et l'e-mail.", "Dans Fiscalité, complétez le profil : RCCM, identification nationale et NIF enregistré y sont repris.", "Ouvrez une vente et téléchargez la facture PDF pour contrôler l'en-tête.", "Le logo et la mise en page ne sont pas encore modifiables."] },
  { key: "roles", title: "Modifier les droits d'un rôle", keywords: "droit permission rôle accès utilisateur autorisation", href: "/administration", steps: ["Ouvrez Administration, onglet « Rôles et permissions ».", "Choisissez le rôle, cochez ou décochez les droits, puis enregistrez.", "Le changement s'applique immédiatement à toutes les personnes de ce rôle."] },
  { key: "opening-stock", title: "Saisir un stock initial", keywords: "stock initial ouverture départ reprise quantité", href: "/stocks", steps: ["Ouvrez Stocks, puis « Ajustement ».", "Choisissez la nature « Stock initial », la quantité et le coût unitaire.", "La contrepartie est le report à nouveau : votre bénéfice n'est pas gonflé."] },
  { key: "currency-exchange", title: "Échanger des dollars contre des francs", keywords: "change échanger dollar franc transfert caisse devise", href: "/finances", steps: ["Ouvrez Finances, puis « Transfert interne ».", "Choisissez les deux caisses, le montant sorti et le montant réellement reçu.", "Le taux obtenu est enregistré. L'opération n'est ni une recette ni une dépense."] },
];

const STOP = new Set(["comment", "pour", "dans", "les", "des", "une", "mon", "mes", "faire", "modifier", "changer", "est", "que", "qui", "sur", "avec", "puis", "peut"]);
export const words = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !STOP.has(w)).map((w) => (w.length > 4 ? w.replace(/s$/, "") : w));
export type HelpHit = { key: string; title: string; kind: "setting" | "guide" };
/** Recherche locale par mots : le titre compte plus que les mots-clés. */
export function searchHelp(query: string): HelpHit[] {
  const wanted = words(query);
  const score = (title: string, keywords: string) => {
    const t = words(title), k = words(keywords);
    return wanted.reduce((n, w) => n + (t.includes(w) ? 3 : k.includes(w) ? 1 : t.concat(k).some((x) => w.length > 3 && x.startsWith(w)) ? 0.5 : 0), 0);
  };
  return [...GUIDES.map((g) => ({ key: g.key, title: g.title, kind: "guide" as const, n: score(g.title, g.keywords) })), ...SETTINGS.map((s) => ({ key: s.key, title: s.label, kind: "setting" as const, n: score(s.label, s.keywords) }))]
    .filter((x) => x.n > 0).sort((a, b) => b.n - a.n).slice(0, 8).map(({ key, title, kind }) => ({ key, title, kind }));
}
