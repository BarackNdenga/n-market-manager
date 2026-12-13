/** Applique les migrations SQL (dossier ./drizzle) puis le durcissement PostgreSQL (RLS, immutabilité, équilibre comptable). */
import "dotenv/config";
import path from "path";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { applyHardening } from "../src/db/hardening";

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL est requis");
  const pool = new Pool({ connectionString: url });
  await migrate(drizzle(pool), { migrationsFolder: path.resolve(__dirname, "../drizzle") });
  await applyHardening(pool);
  await pool.end();
  console.log("Migrations et durcissement appliqués.");
}
main().catch((e) => { console.error(e); process.exit(1); });
