/** Une migration absente du journal n'est jamais exécutée, sans aucun message d'erreur. */
import fs from "fs";
import path from "path";
import { expect, it } from "vitest";

const dir = path.resolve(process.cwd(), "drizzle");
it("chaque fichier de migration est inscrit au journal, dans l'ordre", () => {
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).map((f) => f.replace(".sql", "")).sort();
  const entries = JSON.parse(fs.readFileSync(path.join(dir, "meta/_journal.json"), "utf8")).entries as { tag: string; when: number }[];
  expect(entries.map((e) => e.tag)).toEqual(files);
  expect(entries.every((e, i) => i === 0 || e.when > entries[i - 1].when)).toBe(true);
});
