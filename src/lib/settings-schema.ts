/** Format des paramètres d'entreprise, partagé par l'API et ses tests. */
import { z } from "zod";

/** Documents dont le préfixe du numéro se choisit (`key` = nom de la suite dans `nextNumber`). */
export const DOCUMENT_PREFIXES = [
  { key: "invoice", label: "Factures", standard: "FAC" }, { key: "quote", label: "Devis", standard: "DEV" }, { key: "sale", label: "Ventes et commandes", standard: "VTE" }, { key: "receipt", label: "Reçus", standard: "REC" },
  { key: "sale_return", label: "Avoirs", standard: "RET" }, { key: "po", label: "Bons de commande", standard: "BC" }, { key: "certificate", label: "Certificats", standard: "CERT" },
] as const;

export const settingsSchema = z.object({
  name: z.string().min(2).optional(), legalName: z.string().nullish(), address: z.string().nullish(), phone: z.string().nullish(), email: z.string().nullish(),
  taxInfo: z.object({ rccm: z.string().optional(), idnat: z.string().optional(), nif: z.string().optional() }).optional(),
  fxRate: z.number().positive().optional(), profitTarget: z.number().min(0).optional(), expiryAlertDays: z.number().int().min(1).max(365).optional(),
  operationalConfig: z.object({
    costMethod: z.enum(["lot_actual", "weighted_average"]),
    approvalThresholds: z.object({ purchase: z.number().min(0), adjustment: z.number().min(0), loss: z.number().min(0) }),
    threeWayMatchTolerancePct: z.number().min(0).max(100),
    marketer: z.object({ stockLimit: z.number().min(0), commissionType: z.enum(["percentage", "fixed_unit", "base_price_gap"]), commissionValue: z.number().min(0) }),
    units: z.array(z.object({ name: z.string().min(1), symbol: z.string().min(1), baseUnit: z.string().min(1), factor: z.number().positive() })),
    purchaseCategories: z.array(z.string().min(1)),
    paymentAccountTypes: z.array(z.enum(["cash", "bank", "mobile_money"])).min(1),
    initialLocations: z.object({ warehouses: z.number().int().min(1), pointsOfSale: z.number().int().min(0) }),
    priceRounding: z.enum(["none", "usd_1", "cdf_500"]),
    indirectCostAllocation: z.enum(["per_unit", "per_hour", "cost_pct"]),
    expenseApprovalThreshold: z.number().min(0),
    expenseReceiptThreshold: z.number().min(0),
    marginBasis: z.enum(["on_cost", "on_price"]),
    monthlyBudgetsEnabled: z.boolean(),
    saleDiscountMaxPct: z.number().min(0).max(100),
    entryApproval: z.enum(["none", "required"]),
    receivableAlertDays: z.number().int().min(0).max(365),
    documents: z.object({
      logo: z.string().regex(/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/, "Le logo doit être une image PNG ou JPEG.").max(200_000, "Logo trop lourd : 150 Ko au maximum."),
      footer: z.string().max(200), terms: z.string().max(1000),
      prefixes: z.partialRecord(z.enum(DOCUMENT_PREFIXES.map((d) => d.key) as [string, ...string[]]), z.string().regex(/^[A-Z0-9]([A-Z0-9-]{0,8}[A-Z0-9])?$/, "Préfixe : 1 à 10 lettres majuscules, chiffres ou tirets.")).transform((v) => v as Record<string, string>),
    }).partial(),
  }).partial().optional(),
});
