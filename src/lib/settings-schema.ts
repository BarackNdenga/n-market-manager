/** Format des paramètres d'entreprise, partagé par l'API et ses tests. */
import { z } from "zod";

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
    taxes: z.array(z.object({ code: z.string().min(1), label: z.string().min(1), ratePct: z.number().min(0).max(100), includedInPrice: z.boolean() })),
    priceRounding: z.enum(["none", "usd_1", "cdf_500"]),
    indirectCostAllocation: z.enum(["per_unit", "per_hour", "cost_pct"]),
    expenseApprovalThreshold: z.number().min(0),
    expenseReceiptThreshold: z.number().min(0),
    marginBasis: z.enum(["on_cost", "on_price"]),
    monthlyBudgetsEnabled: z.boolean(),
    saleDiscountMaxPct: z.number().min(0).max(100),
  }).partial().optional(),
});
