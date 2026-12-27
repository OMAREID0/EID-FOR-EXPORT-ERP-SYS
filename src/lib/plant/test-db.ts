/** Shared by the tests: an in-memory database with every migration, and a private scans folder. */
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach } from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { PGLITE_PARSERS } from "../db-parsers.ts";
import { PlantError } from "./errors.ts";
import type { Q } from "./posting-core.ts";

// Some tests delete every scan. They must never reach the real Data/container-files folder.
process.env.PLANT_FILES_DIR = mkdtempSync(join(tmpdir(), "plant-test-files-"));

const dir = join(dirname(fileURLToPath(import.meta.url)), "../../../migrations");

/** The migrations run once for each test file. Every test then loads its own copy, which is faster. */
let migrated: Promise<Blob | File> | undefined;

// A loaded copy keeps a timer running, so an open one would stop the test file from ending.
const open: PGlite[] = [];
afterEach(() => Promise.all(open.splice(0).map((pg) => pg.close())));

async function migrate(): Promise<Blob | File> {
  const pg = new PGlite();
  await pg.waitReady;
  const files = readdirSync(dir).filter((f) => f.endsWith(".sql") && !f.startsWith("0001")).sort();
  for (const file of files) await pg.exec(readFileSync(join(dir, file), "utf8"));
  const data = await pg.dumpDataDir("none");
  await pg.close();
  return data;
}

export async function makeTestDb(): Promise<{ pg: PGlite; q: Q }> {
  migrated ??= migrate();
  const pg = new PGlite({ loadDataDir: await migrated, parsers: PGLITE_PARSERS });
  open.push(pg);
  await pg.waitReady;
  const q: Q = async <T>(text: string, params: unknown[] = []) =>
    (await pg.query(text, params)).rows as T[];
  return { pg, q };
}

/** Every table comes back the same from a backup, and every screen still agrees with the ledger. */
export async function assertBooksSurviveBackup(q: Q): Promise<void> {
  const { backupBooks, BOOK_TABLES, restoreBooks } = await import("./backup-tables.ts");
  const { runStructuralChecks } = await import("./invariants.ts");
  const saved = JSON.parse(JSON.stringify(await backupBooks(q))) as Record<string, unknown>;
  const { q: other } = await makeTestDb();
  await restoreBooks(other, saved);
  const again = JSON.parse(JSON.stringify(await backupBooks(other))) as Record<string, unknown>;
  for (const table of BOOK_TABLES) assert.deepEqual(again[table], saved[table], table);
  for (const books of [q, other]) {
    assert.deepEqual((await runStructuralChecks(books)).filter((check) => !check.ok), []);
  }
}

/** A run cannot close without them: overhead 0 and one market price for every species and bag. */
export async function giveRates(q: Q, price = "100"): Promise<void> {
  await q(
    `insert into dated_rates (kind, key, from_date, value)
     select 'MarketPrice', t.code || ':' || w.kg::numeric(18,3)::text, '2026-01-01'::date, $1::numeric
       from wood_types t cross join bag_weights w
     union all select 'Overhead', '', '2026-01-01'::date, 0`,
    [price],
  );
}

/** As in the program, a refused document leaves nothing behind. */
export async function assertRefused(q: Q, work: () => Promise<unknown>, code: string, text = ""): Promise<void> {
  await q("begin");
  await assert.rejects(work, (e: unknown) => e instanceof PlantError && e.code === code && e.message.includes(text));
  await q("rollback");
}
