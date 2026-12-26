/** Shared by the tests: an in-memory database with every migration, and a private scans folder. */
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import type { Q } from "./posting-core.ts";

// Some tests delete every scan. They must never reach the real Data/container-files folder.
process.env.PLANT_FILES_DIR = mkdtempSync(join(tmpdir(), "plant-test-files-"));

const dir = join(dirname(fileURLToPath(import.meta.url)), "../../../migrations");

export async function makeTestDb(): Promise<{ pg: PGlite; q: Q }> {
  const pg = new PGlite();
  await pg.waitReady;
  const files = readdirSync(dir).filter((f) => f.endsWith(".sql") && !f.startsWith("0001")).sort();
  for (const file of files) await pg.exec(readFileSync(join(dir, file), "utf8"));
  const q: Q = async <T>(text: string, params: unknown[] = []) =>
    (await pg.query(text, params)).rows as T[];
  return { pg, q };
}
