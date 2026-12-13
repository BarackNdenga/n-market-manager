/**
 * Initialisation PRODUCTION par l'exploitant depuis le conteneur Railway :
 * PLATFORM_OWNER_NAME / PLATFORM_OWNER_EMAIL / PLATFORM_OWNER_PASSWORD
 * COMPANY_NAME / COMPANY_ADMIN_NAME / COMPANY_ADMIN_EMAIL / COMPANY_ADMIN_PASSWORD / FX_RATE
 * Aucun mot de passe par défaut n'existe : tout est fourni par l'exploitant.
 */
import "dotenv/config";
import { needsSetup, runSetup, setupSchema } from "../src/server/modules/admin";

async function main() {
  const e = process.env;
  if (!(await needsSetup())) { console.log("Plateforme déjà initialisée."); process.exit(0); }
  const input = setupSchema.parse({
    ownerName: e.PLATFORM_OWNER_NAME, ownerEmail: e.PLATFORM_OWNER_EMAIL, ownerPassword: e.PLATFORM_OWNER_PASSWORD,
    companyName: e.COMPANY_NAME ?? "NÉHÉMIE MARKET (N-MARKET)", fxRate: Number(e.FX_RATE ?? 2800),
    adminName: e.COMPANY_ADMIN_NAME, adminEmail: e.COMPANY_ADMIN_EMAIL, adminPassword: e.COMPANY_ADMIN_PASSWORD,
  });
  const r = await runSetup(input);
  console.log(`Entreprise « ${r.tenant.name} » créée. Administrateur : ${r.admin.email}`);
  process.exit(0);
}
main().catch((err) => { console.error(err); process.exit(1); });
