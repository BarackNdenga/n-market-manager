/** Scénario obligatoire 13 : enregistrer une immobilisation et son amortissement (linéaire, prorata en jours sur 360). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newTenant, purgeTenant } from "../helpers";
import { withTenant } from "@/server/db/tx";
import * as assets from "@/server/modules/assets";
import * as acc from "@/server/modules/accounting";
import * as fin from "@/server/modules/finance";
import * as reports from "@/server/modules/reports";
import * as tax from "@/server/modules/tax";
import { today } from "@/server/lib/core";

let t: Awaited<ReturnType<typeof newTenant>>; let cash: string;
const y = Number(today().slice(0, 4)) - 1; // exercice précédent : entièrement écoulé
const balance = async (code: string) => (await acc.trialBalance(t.ctx, null, null)).rows.find((r) => r.code === code)?.balance ?? 0;
const cashBalance = async () => (await fin.listAccounts(t.ctx)).find((a) => a.id === cash)!.balance;
const create = (p: Record<string, unknown> = {}) => assets.createAsset(t.ctx, assets.assetSchema.parse({ name: "Presse à jus", acquisitionDate: `${y}-01-01`, serviceDate: `${y}-01-16`, cost: 1200, months: 12, accountId: cash, ...p }));
beforeAll(async () => {
  t = await newTenant("Immobilisations");
  cash = (await fin.createAccount(t.ctx, fin.accountSchema.parse({ name: "Caisse", type: "cash", currency: "USD", openingBalance: 5000 }))).id;
});
afterAll(async () => { await purgeTenant(t.tenantId); });

describe("Immobilisations", () => {
  let id: string;
  it("l'achat sort de la caisse sans être une dépense de la période", async () => {
    id = (await create({ idempotencyKey: "k1" })).id;
    expect((await create({ idempotencyKey: "k1" })).id).toBe(id); // renvoi du formulaire
    expect(await cashBalance()).toBe(3800); expect(await balance("244")).toBe(1200);
    expect((await acc.incomeStatement(t.ctx, `${y}-01-01`, `${y}-12-31`)).result).toBe(0);
  });
  it("amortit au prorata depuis la mise en service, une seule fois par mois", async () => {
    expect(await assets.postDepreciation(t.ctx, `${y}-01`)).toMatchObject({ count: 1, total: 50 }); // 15 jours sur 30
    expect(await assets.postDepreciation(t.ctx, `${y}-01`)).toMatchObject({ count: 0, total: 0 });
    expect(await assets.postDepreciation(t.ctx, `${y}-03`)).toMatchObject({ count: 1, total: 200 }); // rattrape février oublié
    const [a] = await assets.listAssets(t.ctx);
    expect(a).toMatchObject({ depreciated: 250, netValue: 950 });
    expect(await balance("681")).toBe(250);
  });
  it("la page Fiscalité reprend les biens et leurs amortissements", async () => {
    expect((await tax.overview(t.ctx)).assets).toEqual({ count: 1, cost: 1200, netValue: 950 });
  });
  it("le résultat du tableau de bord reste égal au compte de résultat", async () => {
    const r = await withTenant(t.tenantId, t.workspaceId, (tx) => reports.periodResult(tx, t.tenantId, `${y}-01-01`, `${y}-12-31`));
    expect(r.netResult).toBe(-250); expect((await acc.incomeStatement(t.ctx, `${y}-01-01`, `${y}-12-31`)).result).toBe(-250);
    expect((await acc.balanceSheet(t.ctx, null)).balanced).toBe(true);
  });
  it("ne dépasse jamais la base amortissable (coût moins valeur résiduelle)", async () => {
    const old = await create({ name: "Ancien frigo", acquisitionDate: `${y - 5}-01-01`, serviceDate: `${y - 5}-01-01`, cost: 100, residualValue: 10, months: 7 });
    await assets.postDepreciation(t.ctx, `${y}-12`);
    expect((await assets.listAssets(t.ctx)).find((a) => a.id === old.id)).toMatchObject({ depreciated: 90, netValue: 10 });
  });
  it("refuse un mois non terminé et des données incohérentes", async () => {
    await expect(assets.postDepreciation(t.ctx, `${y + 2}-01`)).rejects.toThrow(/terminé/);
    expect(() => assets.assetSchema.parse({ name: "X", acquisitionDate: `${y}-01-01`, cost: 100, residualValue: 150, months: 12 })).toThrow(/résiduelle/);
    expect(() => assets.assetSchema.parse({ name: "Xx", acquisitionDate: `${y}-05-01`, serviceDate: `${y}-01-01`, cost: 100, months: 12 })).toThrow(/mise en service/);
  });
  it("un bien déjà possédé entre par le report à nouveau, sans toucher la caisse", async () => {
    const before = await cashBalance(); const equity = await balance("110");
    await create({ name: "Table inox", accountId: undefined, cost: 300 });
    expect(await cashBalance()).toBe(before); expect(await balance("110")).toBe(equity - 300);
  });
  it("un bien repris garde ses amortissements déjà passés hors du résultat de la période", async () => {
    const charge = await balance("681");
    const a = await create({ name: "Broyeur repris", accountId: undefined, acquisitionDate: `${y - 1}-01-01`, serviceDate: `${y - 1}-01-01`, cost: 480, months: 48, priorDepreciation: 120 });
    await assets.postDepreciation(t.ctx, `${y}-12`); // 24 mois à 10 $ = 240, dont 120 déjà repris
    expect((await assets.listAssets(t.ctx)).find((x) => x.id === a.id)).toMatchObject({ depreciated: 240, netValue: 240 });
    expect(await balance("681")).toBe(charge + 120 + 287.5); // + « Table inox » (300 $ sur 12 mois, au prorata)
    expect(() => assets.assetSchema.parse({ name: "Xx", acquisitionDate: `${y}-01-01`, cost: 100, months: 12, accountId: cash, priorDepreciation: 10 })).toThrow(/déjà possédé/);
  });
  it("deux calculs simultanés n'enregistrent qu'une dotation", async () => {
    const a = await create({ name: "Balance", cost: 120, serviceDate: `${y}-01-01` });
    await Promise.all([assets.postDepreciation(t.ctx, `${y}-12`), assets.postDepreciation(t.ctx, `${y}-12`)]);
    expect((await assets.listAssets(t.ctx)).find((x) => x.id === a.id)!.depreciated).toBe(120);
  });
  it("une saisie erronée s'annule tant qu'aucun amortissement n'est passé", async () => {
    const before = await cashBalance(); const wrong = await create({ name: "Erreur de saisie", cost: 40 });
    await assets.cancelAsset(t.ctx, wrong.id, "Saisie en double");
    expect(await cashBalance()).toBe(before);
    await expect(assets.cancelAsset(t.ctx, wrong.id, "Encore une fois")).rejects.toThrow(/déjà/);
    await expect(assets.cancelAsset(t.ctx, id, "Trop tard maintenant")).rejects.toThrow(/amorti/);
  });
});
