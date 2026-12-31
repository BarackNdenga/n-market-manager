/** Les protections PostgreSQL s'appliquent au démarrage, même si un autre processus (entretien automatique) verrouille les mêmes tables. */
import { afterAll, expect, it } from "vitest";
import { Pool } from "pg";
import { applyHardening } from "@/db/hardening";

const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 4 });
afterAll(async () => { await pool.end(); });

it("recommence après un blocage croisé au lieu de refuser l'accès aux données", async () => {
  const other = await pool.connect();
  try {
    await other.query("BEGIN"); await other.query("SET LOCAL deadlock_timeout = '30s'"); await other.query("LOCK TABLE sale_items IN ACCESS SHARE MODE");
    const pid = (await other.query("select pg_backend_pid() as pid")).rows[0].pid;
    const done = applyHardening(pool).then(() => "ok", (e: Error) => e.message);
    let held: string | undefined;
    for (let i = 0; i < 200 && !held; i++) {
      const { rows } = await pool.query(`select l.relation::regclass::text as t from pg_locks l join pg_class c on c.oid = l.relation and c.relkind = 'r' and c.relnamespace = 'public'::regnamespace
        where l.granted and l.mode = 'AccessExclusiveLock' and $1::int = any(pg_blocking_pids(l.pid)) limit 1`, [pid]);
      held = rows[0]?.t; if (!held) await new Promise((r) => setTimeout(r, 5));
    }
    expect(held).toBeTruthy();
    await other.query(`LOCK TABLE ${held} IN ACCESS SHARE MODE`); await other.query("COMMIT");
    expect(await done).toBe("ok");
  } finally { other.release(); }
});
