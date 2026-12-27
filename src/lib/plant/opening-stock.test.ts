/** The first day of the books: what is typed on its page, and what the books make of it later. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { companyPnl } from "./company-pnl.ts";
import { costTrace } from "./cost-trace.ts";
import type { DayBody } from "./day-rows.ts";
import { closeMonth, openMonths } from "./month-close.ts";
import { emptyBooks, openingItems, openingState, postOpeningPage, readOpeningPage } from "./opening-stock.ts";
import { customerMoves, supplierBalanceCents } from "./party-balance.ts";
import {
  accountBalance,
  cancelDocument,
  cancelLoad,
  finishBatch,
  postCustomerPayment,
  postExpense,
  postLaborLog,
  postSale,
  postWoodDelivery,
  settleWoodPile,
  startLine,
  walletBalance,
  workerWagesAccrued,
} from "./posting.ts";
import { assertBooksSurviveBackup, assertRefused, giveRates, makeTestDb } from "./test-db.ts";
import { ACCOUNTS as A } from "./types.ts";

const by = { createdBy: "test", notes: "" };
const page = (...rows: Record<string, string>[]) => ({
  rows: rows.map((r, i) => ({ key: String(i), ...r })), book: "Stock book", page: "1",
});

/** Empty books with two woods, one worker, and a price list. */
async function books() {
  const { q } = await makeTestDb();
  await giveRates(q, "150");
  const id = async (sql: string) => (await q<{ id: number }>(sql))[0]!.id;
  await q(`insert into workers (name, base_daily_rate) values ('أحمد علي', 200)`);
  await q(`insert into suppliers (name) values ('Hassan')`);
  const known = {
    lemon: String(await id(`select id from wood_types where code = 'lemon'`)),
    mango: String(await id(`select id from wood_types where code = 'mango'`)),
    raw: String(await id(`select id from charcoal_grades where code = 'lemon'`)),
    lump: String(await id(`select id from charcoal_grades where code = 'natural'`)),
    bag: String(await id(`select id from bag_types where weight_kg = 20 order by id limit 1`)),
  };
  /** As the program does it: all lines are saved, or none. */
  const post = async (body: DayBody, docDate = "2026-03-01") => {
    await q("begin");
    try {
      const done = await postOpeningPage(q, { docDate, createdBy: "test", body });
      await q(done.problems.length ? "rollback" : "commit");
      return done;
    } catch (e) {
      await q("rollback");
      throw e;
    }
  };
  return { q, id, ...known, post };
}
type Books = Awaited<ReturnType<typeof books>>;

/** 178,000 of his, 30,000 owed: 148,000 is his own. */
const whole = (b: Books): DayBody => ({
  hadCash: page({ box: "Vault", amount: "50,000" }, { box: "Bank", amount: "20000" }),
  hadDebts: page(
    { what: "customer", name: "Nour", side: "owesUs", amount: "9000" },
    { what: "supplier", name: " hassan ", side: "weOwe", amount: "29400" },
    { what: "worker", name: "احمد  على", side: "weOwe", amount: "600" },
  ),
  hadWood: page({ wood: b.lemon, kg: "12000", price: "1.5", ageUnit: "WEEKS", age: "6" }),
  hadKilns: page(
    { kiln: "2", wood: b.lemon, kg: "8000", price: "1.25", days: "5", step: "Cooling", spent: "1000" },
    { kiln: "2", wood: b.mango, kg: "2000", price: "1", days: "5", step: "Cooling", spent: "" },
  ),
  hadCharcoal: page({ grade: b.raw, bag: b.bag, quantity: "100", price: "120" }, { grade: b.lump, bag: "", quantity: "1500", price: "10" }),
  hadSacks: page({ name: "20 kg sack", quantity: "1000", total: "6000" }),
  hadAssets: page({ name: "Truck", center: "Trading", value: "35000", months: "35" }),
});

describe("the first day of the books", () => {
  it("takes everything he had, and none of it is profit", async () => {
    const b = await books();
    const done = await b.post(whole(b));
    assert.deepEqual(done.problems, []);
    // Nour and the sack are new names.
    assert.deepEqual(done.warnings.map((w) => [w.section, w.what]), [["hadDebts", "newName"], ["hadSacks", "newName"]]);
    const of = (code: string) => done.worth!.has.find((r) => r.code === code)?.amount;
    assert.deepEqual(
      [A.CashVault, A.Bank, A.AR, A.WoodInventory, A.WIP, A.CharcoalInventory, A.PackingMaterials, A.FixedAssets].map(of),
      ["50000.00", "20000.00", "9000.00", "18000.00", "13000.00", "27000.00", "6000.00", "35000.00"],
    );
    assert.deepEqual([done.worth!.hasTotal, done.worth!.owesTotal], ["178000.00", "178000.00"]);
    assert.equal(done.worth!.owes.find((r) => r.code === A.EquityOpen)?.amount, "148000.00");
    assert.equal((await companyPnl(b.q, { from: null, to: null })).netProfit, 0n);
    assert.equal(await supplierBalanceCents(b.q, 1), 29_400_00n);
    assert.equal(await workerWagesAccrued(b.q, 1), 600_00n);

    const state = await openingState(b.q);
    assert.deepEqual([state.startedOn?.slice(0, 10), state.open, state.canEmpty], ["2026-03-01", true, true]);
    const [settings] = await b.q(`select sift_percent::text as dust from company_settings`);
    assert.deepEqual(settings, { dust: "0.00" });
    await assertRefused(b.q, () => postExpense(b.q, {
      docDate: "2026-02-20", categoryId: 1, amount: "5", paymentMethod: "CashVault", description: "", chamberId: null, batchId: null, createdBy: "test",
    }), "PERIOD_HARD_CLOSED", "2026-02 is closed");
    assert.equal((await openingItems(b.q)).length, 11);
    assert.equal((await openingItems(b.q))[0]!.notebook, "Stock book · 1");
    await assertBooksSurviveBackup(b.q);
  });

  it("goes on from there: the kiln is finished, the wood burned, the charcoal sold and the debts paid", async () => {
    const b = await books();
    await b.post(whole(b));
    const [run] = await b.q<{ id: number; status: string; began: string }>(
      `select id, status, start_doc_date::text as began from production_batches`,
    );
    assert.deepEqual([run!.status, run!.began.slice(0, 10)], ["Cooling", "2026-02-24"]);
    // His day in the kiln on the 2nd is a cost of this run too.
    await postLaborLog(b.q, { ...by, docDate: "2026-03-02", workerId: 1, attendance: "Full", targets: [{ kind: "Kiln", id: run!.id }] });
    await finishBatch(b.q, { batchId: run!.id, totalBags: 100, bagTypeId: Number(b.bag), endDocDate: "2026-03-04", closedBy: "test" });
    const trace = await costTrace(b.q, run!.id);
    assert.deepEqual(trace.parts.filter((p) => p.amount !== "0.00").map((p) => [p.kind, p.amount]), [
      ["Wood", "12000.00"], ["Wages", "200.00"], ["Before", "1000.00"],
    ]);
    assert.equal(trace.total, "13200.00");

    await startLine(b.q, { chamberIds: [1], species: [{ woodTypeId: Number(b.lemon), tons: "12" }], startDocDate: "2026-03-05", createdBy: "test" });
    assert.equal(await accountBalance(b.q, A.WoodInventory), 0n);
    const buyer = (await b.q<{ id: number }>(`select id from customers where name = 'Nour'`))[0]!.id;
    const sold = await postSale(b.q, {
      ...by, docDate: "2026-03-06", customerId: buyer, gradeId: Number(b.lump), bagWeightKg: "1", quantityBags: 1500, unitPrice: "14",
      amountPaid: "0", paymentMethod: "CreditOnAccount",
    });
    assert.equal(sold.cogs, "15000.00");
    await postCustomerPayment(b.q, { ...by, docDate: "2026-03-07", customerId: buyer, amount: "9000", paymentMethod: "CashVault" });
    assert.equal(await walletBalance(b.q, "Vault"), 59_000_00n);
    await assertBooksSurviveBackup(b.q);
  });

  it("prices wood that a count finds before the first truck", async () => {
    const b = await books();
    await b.post({ hadWood: page({ wood: b.lemon, kg: "12000", price: "1.5", ageUnit: "NOW", age: "" }) });
    await settleWoodPile(b.q, { ...by, docDate: "2026-03-02", woodTypeId: Number(b.lemon), tonsCounted: "13" });
    assert.equal(await accountBalance(b.q, A.WoodInventory), 19_500_00n);
    await assertBooksSurviveBackup(b.q);
  });

  it("is not stopped by a book check that failed before it", async () => {
    const b = await books();
    // Somebody changed a cash row by hand in the old books.
    await b.post({ hadCash: page({ box: "Vault", amount: "500" }) });
    await b.q(`update treasury_ledger set amount = amount + 1`);
    const more = await b.post({ hadWood: page({ wood: b.lemon, kg: "1000", price: "1", ageUnit: "NOW", age: "" }) });
    assert.deepEqual(more.problems, []);
    assert.equal(await accountBalance(b.q, A.WoodInventory), 1_000_00n);
  });

  it("can be put right line by line while nothing of it was used", async () => {
    const b = await books();
    await b.post(whole(b));
    const cancel = (kind: "Opening" | "OpeningStock" | "Asset", id: number) =>
      cancelDocument(b.q, { kind, id, createdBy: "test", reason: "" });
    for (const item of await openingItems(b.q)) await cancel(item.kind, item.id);
    assert.deepEqual(await openingItems(b.q), []);
    const left = await b.q(`select account_code from journal_lines group by 1 having sum(debit - credit) <> 0`);
    assert.deepEqual(left, []);
    assert.deepEqual(await b.q(`select status from chambers where status <> 'Available'`), []);
    const nour = (await customerMoves(b.q)).map((m) => `${m.kind} ${m.amount}`);
    assert.deepEqual(nour, ["Opening 9000.00", "Opening taken back -9000.00"]);
    await assertBooksSurviveBackup(b.q);

    // The day stays, and the same lines can be typed again.
    const again = await b.post(whole(b), "2026-04-15");
    assert.deepEqual([again.problems, again.worth!.hasTotal], [[], "178000.00"]);
    assert.deepEqual(await b.q(`select distinct doc_date::text as d from opening_items where reversed_on is null`), [{ d: "2026-03-01" }]);
    await assertBooksSurviveBackup(b.q);
  });

  it("refuses to take back what was used, and says why", async () => {
    const b = await books();
    await b.post(whole(b));
    const items = await openingItems(b.q);
    const of = (section: string) => items.find((i) => i.section === section)!.id;
    const cancel = (id: number) => cancelDocument(b.q, { kind: "OpeningStock", id, createdBy: "test", reason: "" });
    const [run] = await b.q<{ id: number }>(`select id from production_batches`);
    await assertRefused(b.q, () => cancelLoad(b.q, { batchId: run!.id, userId: "test" }), "IMMUTABLE", "full on the first day");
    await postLaborLog(b.q, { ...by, docDate: "2026-03-02", workerId: 1, attendance: "Full", targets: [{ kind: "Kiln", id: run!.id }] });
    await assertRefused(b.q, () => cancel(of("hadKilns")), "HAS_COSTS", "Wages of 2026-03-02");
    await settleWoodPile(b.q, { ...by, docDate: "2026-03-02", woodTypeId: Number(b.lemon), tonsCounted: "11" });
    await assertRefused(b.q, () => cancel(of("hadWood")), "STOCK_USED", "already used");
    await postSale(b.q, {
      ...by, docDate: "2026-03-06", customerId: 1, gradeId: Number(b.raw), bagWeightKg: "20", quantityBags: 1, unitPrice: "200",
      amountPaid: "0", paymentMethod: "CreditOnAccount",
    });
    await assertRefused(b.q, () => cancel(of("hadCharcoal")), "STOCK_USED", "already used");
    await assertBooksSurviveBackup(b.q);
  });

  it("says what is wrong with a line, and saves nothing", async () => {
    const b = await books();
    await b.post({ hadCash: page({ box: "Vault", amount: "100" }) });
    const done = await b.post({
      hadCash: page({ box: "Vault", amount: "100" }, { box: "Shop", amount: "12,50" }),
      hadDebts: page({ what: "worker", name: "Nobody", side: "weOwe", amount: "5" }),
      hadKilns: page({ kiln: "3", wood: b.lemon, kg: "", price: "1", days: "1.5", step: "Loading", spent: "" }),
    });
    assert.deepEqual(done.problems.map((p) => [p.section, p.key, p.field ?? "", p.what]), [
      ["hadCash", "1", "amount", "notNumber"], ["hadKilns", "0", "kg", "missing"], ["hadKilns", "0", "days", "notWhole"],
      ["hadCash", "0", "", "refused"], ["hadDebts", "0", "", "refused"],
    ]);
    assert.match(done.problems[4]!.text!, /no worker named Nobody/);
    assert.equal(done.worth, null);
  });
});

describe("starting the books", () => {
  it("on books that have documents needs the first day of a month", async () => {
    const b = await books();
    await postWoodDelivery(b.q, {
      ...by, docDate: "2026-02-10", supplierId: 1, woodTypeId: Number(b.lemon), weightTons: "10", pricePerTon: "1000", ageUnit: "NOW", ageValue: 0,
    });
    assert.equal((await openingState(b.q)).oldBooks, true);
    await assertRefused(b.q, () => b.post({}, "2026-03-04"), "INVALID_DATE", "first day of a month");
    const done = await b.post({ hadCash: page({ box: "Shop", amount: "700" }) });
    assert.deepEqual(done.problems, []);
    // The wood of February stays, and February is locked.
    assert.equal(await accountBalance(b.q, A.WoodInventory), 10_000_00n);
    assert.equal(await walletBalance(b.q, "Shop"), 700_00n);
    await assertBooksSurviveBackup(b.q);
  });

  it("is over when the first month is closed", async () => {
    const b = await books();
    await b.post(whole(b));
    const [march] = await openMonths(b.q);
    assert.equal(march!.code, "2026-03");
    const why = { days: "x", wood: "x", assets: "x", runs: "x", rates: "x", checks: "x", drafts: "x", notebook: "x" };
    await closeMonth(b.q, { periodId: march!.id, reasons: why, createdBy: "test", appVersion: "test" });
    // March took 1,000 of the truck.
    assert.equal((await companyPnl(b.q, { from: "2026-03-01", to: "2026-03-31" })).netProfit, -1_000_00n);
    const state = await openingState(b.q);
    assert.deepEqual([state.open, state.canEmpty], [false, false]);
    await assertRefused(b.q, () => b.post({ hadCash: page({ box: "Shop", amount: "1" }) }), "PERIOD_HARD_CLOSED", "first month is closed");
    await assertRefused(b.q, () => emptyBooks(b.q, "test"), "PERIOD_HARD_CLOSED", "cannot be emptied");
  });

  it("can start again after a test, with the names, the prices and the typed page", async () => {
    const b = await books();
    await b.post(whole(b));
    await postSale(b.q, {
      ...by, docDate: "2026-03-06", customerId: 1, gradeId: Number(b.raw), bagWeightKg: "20", quantityBags: 5, unitPrice: "200",
      amountPaid: "0", paymentMethod: "CreditOnAccount",
    });
    // A line that was cancelled does not come back.
    const sacks = (await openingItems(b.q)).find((i) => i.section === "hadSacks")!;
    await cancelDocument(b.q, { kind: "OpeningStock", id: sacks.id, createdBy: "test", reason: "" });
    await b.post({ hadSacks: page({ name: "20 KG  sack", quantity: "900", total: "6000" }) });
    await emptyBooks(b.q, "test");
    for (const table of ["journal_entries", "sales_transactions", "wood_lots", "production_batches", "treasury_ledger", "opening_items", "fixed_assets"]) {
      assert.deepEqual(await b.q(`select count(*)::int as n from ${table}`), [{ n: 0 }], table);
    }
    assert.deepEqual(await b.q(`select name, quantity from packing_items`), [{ name: "20 kg sack", quantity: 0 }]);
    assert.ok((await b.q(`select 1 from customers where name = 'Nour'`)).length);
    assert.ok((await b.q(`select 1 from dated_rates`)).length);
    const state = await openingState(b.q);
    assert.deepEqual([state.startedOn, state.oldBooks], [null, false]);
    const { draft } = await readOpeningPage(b.q);
    assert.equal(draft!.day, "2026-03-01");
    assert.deepEqual(draft!.body.hadSacks!.rows.map((r) => r.quantity), ["900"]);
    assert.equal(draft!.body.hadKilns!.rows.length, 2);
    const again = await b.post(draft!.body, "2026-02-01");
    assert.deepEqual([again.problems, again.warnings, again.worth!.hasTotal], [[], [], "178000.00"]);
    const sale = await postSale(b.q, {
      ...by, docDate: "2026-02-06", customerId: 1, gradeId: Number(b.raw), bagWeightKg: "20", quantityBags: 5, unitPrice: "200",
      amountPaid: "0", paymentMethod: "CreditOnAccount",
    });
    assert.equal(sale.id, 1);
    await assertBooksSurviveBackup(b.q);
  });
});
