import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { makeTestDb } from "./test-db.ts";
import { backupBooks, backupChecksum, restoreBooks, VERSION_2_TABLES } from "./backup-tables.ts";
import { companyPnl, markupOf, monthlyMarkup, wholeMarkup, type CompanyPnl } from "./company-pnl.ts";
import { PlantError } from "./errors.ts";
import { runStructuralChecks } from "./invariants.ts";
import { assertPeriodOpen, closePeriod, findPeriodForDate } from "./periods.ts";
import { postJournal, postWoodDelivery, reverseJournal, type JournalLine, type Q } from "./posting.ts";
import { withSetting } from "./posting-core.ts";
import { seedDemo } from "./seed.ts";
import { ACCOUNTS as A } from "./types.ts";

const dir = join(dirname(fileURLToPath(import.meta.url)), "../../../migrations");

async function makeDb() {
  return (await makeTestDb()).q;
}

let source = 0;
async function post(q: Q, docDate: string, lines: [string, bigint, bigint, JournalLine["center"]?][]) {
  source += 1;
  return postJournal(q, {
    sourceType: "Test",
    sourceId: source,
    docDate,
    createdBy: "test",
    memo: "test",
    lines: lines.map(([account, debit, credit, center]) => ({ account, debit, credit, center })),
  });
}

const april = { from: "2026-04-01", to: "2026-04-30" };

describe("company profit from the ledger", () => {
  it("splits operations, earlier-month corrections, separate income and tax", async () => {
    const q = await makeDb();
    await post(q, "2026-04-05", [[A.AR, 100_000n, 0n], [A.SalesRevenue, 0n, 100_000n]]);
    await post(q, "2026-04-05", [[A.SalesCOGS, 60_000n, 0n], [A.CharcoalInventory, 0n, 60_000n]]);
    await post(q, "2026-04-06", [[A.FactoryExpenses, 10_000n, 0n], [A.CashVault, 0n, 10_000n]]);
    await post(q, "2026-04-06", [[A.AdminExpenses, 5_000n, 0n], [A.CashVault, 0n, 5_000n]]);
    await post(q, "2026-04-07", [[A.WoodVariance, 4_000n, 0n], [A.WoodInventory, 0n, 4_000n]]);
    await q(`insert into accounts (code, name, kind, report_class, cost_center)
             values ('4199', 'Earlier months', 'expense', 'correction', 'Factory')`);
    await post(q, "2026-04-07", [["4199", 9_000n, 0n], [A.CharcoalInventory, 0n, 9_000n]]);
    await post(q, "2026-04-08", [[A.AR, 7_000n, 0n], [A.FxUnrealised, 0n, 7_000n]]);
    await post(q, "2026-04-30", [[A.IncomeTax, 2_000n, 0n], [A.IncomeTaxPayable, 0n, 2_000n]]);
    await post(q, "2026-05-01", [[A.FactoryExpenses, 99_999n, 0n], [A.CashVault, 0n, 99_999n]]);
    const pnl = await companyPnl(q, april);
    assert.equal(pnl.operatingProfit, 21_000n);
    assert.equal(pnl.totalCost, 79_000n);
    assert.equal(pnl.corrections, -9_000n);
    assert.equal(pnl.separate, 7_000n);
    assert.equal(pnl.netProfit, 17_000n);
    assert.deepEqual(pnl.expensesByCenter, { Factory: 14_000n, Trading: 0n, Admin: 5_000n });
    assert.equal(monthlyMarkup(pnl).afterTax, "24.05");
  });

  it("leaves what is outside a month to the percent of a longer time", async () => {
    const q = await makeDb();
    await post(q, "2026-04-05", [[A.AR, 100_000n, 0n], [A.SalesRevenue, 0n, 100_000n]]);
    await post(q, "2026-04-05", [[A.SalesCOGS, 80_000n, 0n], [A.CharcoalInventory, 0n, 80_000n]]);
    await post(q, "2026-04-09", [[A.CashVault, 30_000n, 0n], [A.ExportRebates, 0n, 30_000n]]);
    // A bill of March that came after its month was closed, and 1,000 less for a sale of March.
    await withSetting(q, "app.corrects_on", "2026-03-31", async () => {
      await post(q, "2026-04-01", [[A.FactoryExpenses, 20_000n, 0n], [A.AP, 0n, 20_000n]]);
      await post(q, "2026-04-01", [[A.SalesRevenue, 1_000n, 0n], [A.AR, 0n, 1_000n]]);
    });
    const pnl = await companyPnl(q, april);
    assert.deepEqual(
      [pnl.operatingProfit, pnl.corrections, pnl.correctedCost, pnl.separate, pnl.netProfit, pnl.expenses],
      [20_000n, -21_000n, 20_000n, 30_000n, 29_000n, 0n],
    );
    assert.equal(markupOf(pnl, april).afterTax, "25.00");
    // All the profit over all the costs: 29,000 ÷ 100,000.
    assert.equal(wholeMarkup(pnl).afterTax, "29.00");
    for (const range of [{ from: "2026-03-01", to: "2026-04-30" }, { from: null, to: null }]) {
      assert.equal(markupOf(await companyPnl(q, range), range).afterTax, "29.00");
    }
  });

  it("does not count unsold stock, asset purchases or cash the owner takes", async () => {
    const q = await makeDb();
    await post(q, "2026-04-02", [[A.WoodInventory, 50_000n, 0n], [A.AP, 0n, 50_000n]]);
    await post(q, "2026-04-03", [[A.WIP, 50_000n, 0n], [A.WoodInventory, 0n, 50_000n]]);
    await post(q, "2026-04-04", [[A.CharcoalInventory, 50_000n, 0n], [A.WIP, 0n, 50_000n]]);
    await post(q, "2026-04-05", [[A.FixedAssets, 80_000n, 0n], [A.CashVault, 0n, 80_000n]]);
    await post(q, "2026-04-06", [[A.OwnerDrawings, 30_000n, 0n], [A.CashVault, 0n, 30_000n]]);
    const pnl = await companyPnl(q, april);
    assert.equal(pnl.netProfit, 0n);
    assert.equal(pnl.totalCost, 0n);
  });

  it("lets one line override the account's cost center, and a reversal keeps it", async () => {
    const q = await makeDb();
    const { reverseJournal } = await import("./posting.ts");
    const id = await post(q, "2026-04-05", [[A.LaborPeriod, 400n, 0n, "Trading"], [A.WagesPayable, 0n, 400n]]);
    assert.equal((await companyPnl(q, april)).expensesByCenter.Trading, 400n);
    await reverseJournal(q, { entryId: id, docDate: "2026-04-06", createdBy: "test", reason: "typo" });
    assert.deepEqual((await companyPnl(q, april)).expensesByCenter, { Factory: 0n, Trading: 0n, Admin: 0n });
  });

  it("can run its migration twice without changing anything", async () => {
    const pg = new PGlite();
    await pg.waitReady;
    const files = readdirSync(dir).filter((f) => f.endsWith(".sql") && f >= "0002" && f <= "0016z").sort();
    for (const file of files) await pg.exec(readFileSync(join(dir, file), "utf8"));
    const before = (await pg.query(`select * from accounts order by code`)).rows;
    await pg.exec(readFileSync(join(dir, "0016_foundation.sql"), "utf8"));
    assert.deepEqual((await pg.query(`select * from accounts order by code`)).rows, before);
  });

  it("refuses an account whose kind and reporting class disagree", async () => {
    const q = await makeDb();
    await assert.rejects(() => q(`insert into accounts (code, name, kind) values ('5999', 'Lost', 'expense')`));
    await assert.rejects(() => q(`update accounts set report_class = 'expense', cost_center = 'Admin' where code = '1100'`));
  });
});

describe("monthly markup limits", () => {
  const month = (revenue: bigint, cost: bigint, incomeTax = 0n): CompanyPnl => ({
    revenue,
    cogs: cost,
    expenses: 0n,
    operatingProfit: revenue - cost,
    corrections: 0n,
    correctedCost: 0n,
    separate: 0n,
    incomeTax,
    netProfit: revenue - cost - incomeTax,
    totalCost: cost,
    expensesByCenter: { Factory: 0n, Trading: 0n, Admin: 0n },
  });
  const cost = 10_000_000n;
  for (const [name, revenue, state, alert, printed] of [
    ["a loss", 9_999_999n, "Loss", true, "-0.01"],
    ["break even", 10_000_000n, "BelowMinimum", true, "0.00"],
    ["one piastre under 10%", 10_999_999n, "BelowMinimum", true, "9.99"],
    ["exactly 10%", 11_000_000n, "Acceptable", false, "10.00"],
    ["one piastre under 20%", 11_999_999n, "Acceptable", false, "19.99"],
    ["exactly 20%", 12_000_000n, "OnTarget", false, "20.00"],
    ["exactly 30%", 13_000_000n, "OnTarget", false, "30.00"],
    ["just over 30%", 13_000_001n, "CheckData", false, "30.00"],
    ["no sales", 0n, "NoSales", true, "-100.00"],
  ] as const) {
    it(name, () => {
      const m = monthlyMarkup(month(revenue, cost));
      assert.equal(m.state, state);
      assert.equal(m.alert, alert);
      assert.equal(m.afterTax, printed);
    });
  }

  it("judges the figure after tax", () => {
    const m = monthlyMarkup(month(11_100_000n, cost, 200_000n));
    assert.equal(m.afterTax, "9.00");
    assert.equal(m.state, "BelowMinimum");
  });

  it("does not divide by zero, and an empty month raises nothing", () => {
    assert.equal(monthlyMarkup(month(100n, 0n)).state, "NotComputable");
    const empty = monthlyMarkup(month(0n, 0n));
    assert.equal(empty.state, "NoSales");
    assert.equal(empty.alert, false);
  });
});

describe("months after 2026", () => {
  it("creates a new year's months on first use, and they can be closed", async () => {
    const q = await makeDb();
    await assertPeriodOpen(q, "2027-01-15");
    await assertPeriodOpen(q, "2027-01-16");
    const n = await q<{ n: number }>(`select count(*)::int as n from fiscal_periods where code like '2027-%'`);
    assert.equal(n[0]!.n, 12);
    const jan = (await findPeriodForDate(q, "2027-01-15"))!;
    assert.equal(jan.end_date, "2027-01-31");
    await closePeriod(q, { periodId: jan.id, closedBy: "test" });
    await assert.rejects(
      () => assertPeriodOpen(q, "2027-01-20"),
      (e: unknown) => e instanceof PlantError && e.code === "PERIOD_HARD_CLOSED",
    );
  });

  it("gives February 29 days in a leap year", async () => {
    const q = await makeDb();
    await assertPeriodOpen(q, "2028-02-29");
    assert.equal((await findPeriodForDate(q, "2028-02-29"))!.end_date, "2028-02-29");
  });
});

describe("backup to another PC", () => {
  async function used() {
    const q = await makeDb();
    const species = (await q<{ id: number }>(
      `insert into wood_types (code, name_en, name_ar) values ('mulberry', 'Mulberry', 'توت') returning id`,
    ))[0]!;
    const supplier = (await q<{ id: number }>(`insert into suppliers (name) values ('S') returning id`))[0]!;
    await postWoodDelivery(q, {
      docDate: "2026-04-02", supplierId: supplier.id, woodTypeId: species.id,
      weightTons: "5", pricePerTon: "1000", notes: "", createdBy: "test",
    });
    await q(`update fiscal_periods set status = 'HardClosed' where code = '2026-04'`);
    return JSON.parse(JSON.stringify(await backupBooks(q))) as Record<string, unknown>;
  }

  it("keeps added wood species and closed months", async () => {
    const dump = await used();
    const q = await makeDb();
    await restoreBooks(q, dump);
    const lot = await q<{ code: string }>(
      `select w.code from wood_lots l join wood_types w on w.id = l.wood_type_id`,
    );
    assert.deepEqual(lot, [{ code: "mulberry" }]);
    await assert.rejects(() => assertPeriodOpen(q, "2026-04-10"));
    const again = await q<{ id: number }>(
      `insert into wood_types (code, name_en, name_ar) values ('orange', 'Orange', 'برتقال') returning id`,
    );
    assert.ok(again[0]!.id > 0);
  });

  it("still restores a sealed backup made by the older version", async () => {
    const dump = await used();
    const old: Record<string, unknown> = { schemaVersion: 2 };
    for (const table of VERSION_2_TABLES) old[table] = dump[table];
    for (const lot of old.wood_lots as Record<string, unknown>[]) delete lot.value_piastres;
    // The names it came with.
    const first = (table: string) => (old[table] as Record<string, unknown>[])[0]!;
    first("company_settings").legal_name = "Nile Kiln Charcoal";
    first("bag_types").name_en = "25.000 kg";
    // The older program sealed only these tables, in this order.
    const body: Record<string, unknown> = {};
    for (const table of VERSION_2_TABLES) body[table] = old[table];
    old.checksum = createHash("sha256").update(JSON.stringify(body)).digest("hex");
    const q = await makeDb();
    await restoreBooks(q, old);
    const lots = await q<{ v: string }>(`select value_piastres::text as v from wood_lots`);
    assert.deepEqual(lots, [{ v: "500000" }]);
    const names = await q(`select legal_name as company, (select name_en from bag_types order by id limit 1) as bag from company_settings`);
    assert.deepEqual(names, [{ company: "EID FOR EXPORT", bag: "25 kg" }]);
    assert.ok((await q<{ n: number }>(`select count(*)::int as n from wood_types`))[0]!.n >= 4);
  });

  it("still restores a file made before the program gained another table", async () => {
    // Same as a later version adding a table: this file was sealed without one of them.
    const dump = await used();
    const older = { ...dump, tables: (dump.tables as string[]).filter((t) => t !== "export_pack_sizes") };
    delete (older as Record<string, unknown>).export_pack_sizes;
    const body: Record<string, unknown> = {};
    for (const table of older.tables) body[table] = (older as Record<string, unknown>)[table];
    (older as Record<string, unknown>).checksum = createHash("sha256").update(JSON.stringify(body)).digest("hex");
    const q = await makeDb();
    const sizes = (await q<{ n: number }>(`select count(*)::int as n from export_pack_sizes`))[0]!.n;
    await restoreBooks(q, older);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from wood_lots`))[0]!.n, 1);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from export_pack_sizes`))[0]!.n, sizes);
  });

  it("keeps list entries that an older file does not know", async () => {
    const dump = await used();
    const q = await makeDb();
    await q(`insert into charcoal_grades (code, name_en, name_ar) values ('added_later', 'Later', 'لاحق')`);
    await restoreBooks(q, dump);
    const n = await q<{ n: number }>(`select count(*)::int as n from charcoal_grades where code = 'added_later'`);
    assert.equal(n[0]!.n, 1);
    const twice = await q(`select code from charcoal_grades group by code having count(*) > 1`);
    assert.deepEqual(twice, []);
  });

  it("frees a kiln that has no open run in the restored books", async () => {
    const dump = await used();
    const q = await makeDb();
    await q(`update chambers set status = 'Loading' where id = 3`);
    const old: Record<string, unknown> = { schemaVersion: 2 };
    for (const table of VERSION_2_TABLES) old[table] = dump[table];
    old.checksum = backupChecksum(old);
    await restoreBooks(q, old);
    assert.equal((await q<{ status: string }>(`select status from chambers where id = 3`))[0]!.status, "Available");
  });

  it("refuses a file whose table list was changed", async () => {
    const dump = await used();
    dump.tables = (dump.tables as string[]).filter((t) => t !== "suppliers");
    const q = await makeDb();
    await assert.rejects(
      () => restoreBooks(q, dump),
      (e: unknown) => e instanceof PlantError && e.code === "BACKUP_CHECKSUM",
    );
  });

  it("refuses a backup from a newer version", async () => {
    const q = await makeDb();
    await assert.rejects(
      () => restoreBooks(q, { schemaVersion: 99 }),
      (e: unknown) => e instanceof PlantError && e.code === "BACKUP_VERSION",
    );
  });
});

describe("screens against the ledger", () => {
  it("is green on the demo month", async () => {
    const q = await makeDb();
    await seedDemo(q);
    const bad = (await runStructuralChecks(q)).filter((c) => !c.ok);
    assert.deepEqual(bad, []);
  });

  it("warns when a reversed sale fixed the ledger but not the vault or the bags", async () => {
    const q = await makeDb();
    await seedDemo(q);
    const entry = (await q<{ id: number }>(`select id from journal_entries where source_type = 'Sale'`))[0]!;
    await reverseJournal(q, { entryId: entry.id, docDate: "2026-03-20", createdBy: "test", reason: "typo" });
    const bad = (await runStructuralChecks(q)).filter((c) => !c.ok).map((c) => c.id);
    assert.deepEqual(bad, ["T20", "T21", "T27"]);
  });
});
