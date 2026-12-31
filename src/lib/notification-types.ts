/** Types d'alertes du centre de notifications. `perms` : il suffit d'avoir l'un de ces droits pour les recevoir. */
export const NOTIFICATION_TYPES = [
  { type: "stock", label: "Stock bas ou au-dessus du maximum", when: "Le stock passe sous le seuil minimum ou au-dessus du maximum du produit.", perms: ["stock.view"] },
  { type: "expiry", label: "Péremption", when: "Un lot est périmé ou approche de sa date.", perms: ["stock.view"] },
  { type: "production", label: "Production à traiter", when: "Une production attend des matières ou un contrôle qualité, ou un lot est refusé.", perms: ["production.view"] },
  { type: "equipment", label: "Entretien des équipements", when: "La date d'entretien prévue est atteinte.", perms: ["production.view"] },
  { type: "invoice", label: "Factures clients impayées", when: "Une facture reste impayée après le délai choisi dans les paramètres.", perms: ["sales.view", "finance.view"] },
  { type: "debt", label: "Factures fournisseurs échues", when: "La date d'échéance est dépassée et il reste un solde.", perms: ["purchases.view", "finance.view"] },
  { type: "expense", label: "Dépense importante", when: "Une dépense dépasse le seuil de validation des dépenses.", perms: ["approvals.manage"] },
  { type: "cash", label: "Risque de trésorerie", when: "La prévision passe sous le solde minimum choisi.", perms: ["finance.view"] },
  { type: "approval", label: "Validations en attente", when: "Une demande d'achat, une facture en écart ou une écriture attend une décision.", perms: ["approvals.manage", "accounting.validate"] },
  { type: "closure", label: "Mois à clôturer", when: "Un mois terminé contient des écritures et n'est pas clôturé.", perms: ["accounting.validate"] },
  { type: "tax", label: "Échéances fiscales", when: "Une obligation non réglée arrive à échéance dans les 15 jours, ou est dépassée.", perms: ["tax.view"] },
  { type: "training", label: "Séances de formation", when: "Une séance est prévue dans les deux jours.", perms: ["training.view"] },
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number]["type"];
