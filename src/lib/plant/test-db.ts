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

/** Every report runs, and its totals are the balances of the ledger. */
export async function assertReportsAgree(q: Q): Promise<void> {
  const { REPORT_RUN, wholeRange } = await import("./report-queries.ts");
  const { REPORT_IDS } = await import("./report-list.ts");
  const { accountBalance, walletBalance } = await import("./posting.ts");
  const { companyPnl } = await import("./company-pnl.ts");
  const { formatCents, parseCents } = await import("./decimal.ts");
  const { ACCOUNTS: A, WALLETS } = await import("./types.ts");
  const range = await wholeRange(q);
  const ledger = async (...codes: string[]) => {
    let sum = 0n;
    for (const code of codes) sum += await accountBalance(q, code);
    return formatCents(sum);
  };
  type Report = Awaited<ReturnType<(typeof REPORT_RUN)["profit"]>>;
  /** The sum of a column, as the report itself shows it. */
  const sum = (report: Report, column: number) => {
    if (report.total) return String(report.total[column]);
    return String(report.rows[0]?.[column] ?? "0.00");
  };
  const reports = new Map<string, Report>();
  for (const id of REPORT_IDS) {
    const report = await REPORT_RUN[id](q, { ...range, partyId: 1, wallet: null });
    for (const row of report.rows) assert.equal(row.length, report.columns.length, `${id}: cells`);
    reports.set(id, report);
  }
  const of = (id: (typeof REPORT_IDS)[number]) => reports.get(id)!;
  const flip = (v: string) => formatCents(-parseCents(v));
  const pnl = await companyPnl(q, range);
  const net = of("profit").columns.length - 1;
  assert.equal(sum(of("profit"), net), formatCents(pnl.netProfit), "profit by month");
  assert.equal(sum(of("spending"), 2), formatCents(pnl.totalCost), "cost by kind");
  const sheet = of("balanceSheet");
  assert.equal(sheet.rows[sheet.strong[0]!]![1], sheet.rows[sheet.strong[1]!]![1], "the two sides of the balance sheet");
  const flow = of("cashFlow").rows;
  assert.equal(flow[flow.length - 1]![1], await ledger(A.CashVault, A.Bank, A.BankSecond, A.ShopCash), "cash at the end");
  assert.equal(sum(of("suppliers"), 4), flip(await ledger(A.AP)), "supplier balances");
  assert.equal(sum(of("customers"), 6), await ledger(A.AR), "customer balances");
  assert.equal(sum(of("stock"), 5), await ledger(A.CharcoalInventory, A.PackingMaterials), "store");
  const owed = parseCents(sum(of("paySheet"), 8)) - parseCents(sum(of("paySheet"), 9));
  assert.equal(formatCents(owed), flip(await ledger(A.WagesPayable)), "wages owed");
  assert.equal(sum(of("assets"), 6), await ledger(A.FixedAssets, A.AccumulatedDepreciation), "asset values");
  const sales = ["salesByCustomer", "salesByGrade", "salesByChannel"] as const;
  for (const id of sales) assert.equal(sum(of(id), 5), sum(of("salesByInvoice"), 9), id);
  for (const wallet of WALLETS) {
    const book = await REPORT_RUN.cashBook(q, { ...range, partyId: null, wallet });
    const last = book.rows[book.rows.length - 1]!;
    assert.equal(last[5], formatCents(await walletBalance(q, wallet)), wallet);
  }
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
  await assertReportsAgree(q);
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

/** For tests that follow the money of one payment. */
export async function noBankFee(q: Q): Promise<void> {
  await q(`update dated_rates set value = 0 where kind = 'BankFee'`);
}
