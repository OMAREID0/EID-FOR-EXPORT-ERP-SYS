/** The first day of the books: what is typed on its page, and what the books make of it later. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { companyPnl } from "./company-pnl.ts";
import { costTrace } from "./cost-trace.ts";
import { type CountNews, letCountsStand } from "./counts.ts";
import { dayStatuses } from "./daily.ts";
import { dashboardViews } from "./dashboard.ts";
import type { DayBody } from "./day-rows.ts";
import { backupBooks, restoreBooks } from "./backup-tables.ts";
import { readContainerFile } from "./container-files.ts";
import { CLOSE_ITEMS } from "./close-checks.ts";
import { closeMonth } from "./month-close.ts";
import { openMonths } from "./periods.ts";
import {
  assertNotPosted,
  correctFirstBalance,
  correctFirstStock,
  emptyBooks,
  openingItems,
  openingState,
  openingWorth,
  postOpeningPage,
  readOpeningPage,
  saveOpeningPage,
  typedStock,
} from "./opening-stock.ts";
import { customerMoves, supplierBalanceCents } from "./party-balance.ts";
import { closePeriod } from "./periods.ts";
import {
  accountBalance,
  addContainerFile,
  cancelDocument,
  cancelLoad,
  countCharcoal,
  countPacking,
  createContainer,
  finishBatch,
  postCustomerPayment,
  postExpense,
  postLaborLog,
  postOpening,
  postSale,
  postWoodDelivery,
  settledCostPerBag,
  settleWoodPile,
  startLine,
  tonsSinceSettled,
  walletBalance,
  workerWagesAccrued,
} from "./posting.ts";
import { REPORT_RUN, wholeRange } from "./report-queries.ts";
import { assertBooksSurviveBackup, assertRefused, giveRates, makeTestDb } from "./test-db.ts";
import { ACCOUNTS as A } from "./types.ts";

const by = { createdBy: "test", notes: "" };
/** What a correction says about the counts: "Wood · Lemon: -500 → -1500". */
const told = (counts: CountNews[]) => counts.map((c) => `${c.en}: ${c.was} → ${c.now}${c.again ? ", count again" : ""}`);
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
    }), "BEFORE_FIRST_DAY", "start on 2026-03-01");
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

  it("keeps the pile apart from the wood that was in a full kiln", async () => {
    const b = await books();
    await b.post({
      hadWood: page(
        { wood: b.lemon, kg: "9000", price: "1.4", ageUnit: "NOW", age: "" }, { wood: b.lemon, kg: "3000", price: "1.8", ageUnit: "NOW", age: "" },
      ),
      hadKilns: page({ kiln: "2", wood: b.lemon, kg: "8000", price: "3", days: "4", step: "Cooling", spent: "" }),
    });
    const lemon = Number(b.lemon);
    const count = (docDate: string, tonsCounted: string) => settleWoodPile(b.q, { ...by, docDate, woodTypeId: lemon, tonsCounted });
    // A ton more than he thought. It costs like the piles, 1.50 a kilo.
    assert.equal((await count("2026-03-02", "13")).valueDifference, "1500.00");
    const { ids: [run] } = await startLine(b.q, {
      chamberIds: [1], species: [{ woodTypeId: lemon, tons: "8" }], startDocDate: "2026-03-03", createdBy: "test",
    });
    // Only kiln 1 used this pile, so the ton that is missing is its own.
    assert.equal((await count("2026-03-04", "4")).tonsDifference, "-1.0000");
    const [last] = await settledCostPerBag(b.q, lemon);
    assert.deepEqual([last!.tonsUsed, last!.runs.map((r) => r.batchId)], ["8.0000", [run]]);
    assert.equal(await tonsSinceSettled(b.q, lemon), 0n);
    // Nobody typed how old the wood in the full kiln was.
    const [full] = await b.q<{ id: number }>(`select id from production_batches where chamber_id = 2`);
    await finishBatch(b.q, { batchId: full!.id, totalBags: 100, bagTypeId: Number(b.bag), endDocDate: "2026-03-05", closedBy: "test" });
    const yields = await REPORT_RUN.yields(b.q, { ...(await wholeRange(b.q)), partyId: 1, wallet: null });
    assert.deepEqual(yields.rows.map((r) => r[1]), [{ word: "ageNotKnown" }]);
    await assertBooksSurviveBackup(b.q);
  });

  it("is not a day that was worked, and its list shows the morning", async () => {
    const b = await books();
    const typed: DayBody = { ...whole(b) };
    delete typed.hadDebts;
    const { worth } = await b.post(typed);
    const status = async () => (await dayStatuses(b.q, "2026-03-01", "2026-03-01"))[0]!.status;
    assert.equal(await status(), "Empty");
    await postExpense(b.q, {
      docDate: "2026-03-01", categoryId: await b.id(`select id from expense_categories where code = 'Fuel'`), amount: "4000",
      paymentMethod: "CashVault", description: "", chamberId: null, batchId: null, createdBy: "test",
    });
    assert.equal(await status(), "Posted");
    assert.deepEqual(await openingWorth(b.q, "2026-03-01"), worth);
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
    await startLine(b.q, { chamberIds: [7], species: [{ woodTypeId: Number(b.lemon), tons: "5" }], startDocDate: "2026-03-02", createdBy: "test" });
    await assertRefused(b.q, () => cancel(of("hadWood")), "STOCK_USED", "not enough other wood");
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
    // The same man from two notebooks, written in two ways.
    const twice = await b.post({ hadDebts: page({ what: "customer", name: "أحمد", side: "owesUs", amount: "5" }, { what: "customer", name: "احمد", side: "owesUs", amount: "7" }) });
    assert.deepEqual(twice.problems.map((p) => [p.key, p.text]), [["1", "This one is on the page twice. Type one line with the sum of both."]]);
  });

  it("adds an export customer as one, so his receipts are watched from the first day", async () => {
    const b = await books();
    const owes = (what: string, name: string) => ({ what, name, side: "owesUs", amount: "9000" });
    const done = await b.post({ hadDebts: page(owes("exporter", "Gulf Trading"), owes("customer", "Nour"), owes("exporter", "Known Buyer")) });
    assert.deepEqual([done.problems, done.warnings.map((w) => [w.key, w.what])], [[], [["0", "newName"], ["1", "newName"], ["2", "newName"]]]);
    const kinds = () => b.q<{ name: string; kind: string }>(`select name, customer_type as kind from customers order by id`);
    assert.deepEqual((await kinds()).map((c) => c.kind), ["Export", "Local", "Export"]);
    // He was added as a local customer before, and here he says what he is.
    const [nour] = await b.q<{ id: number }>(`select id from customers where name = 'Nour'`);
    const [item] = await b.q<{ id: number }>(`select id from opening_balances where party_type = 'Customer' and party_id = $1`, [nour!.id]);
    await cancelDocument(b.q, { kind: "Opening", id: item!.id, reason: "wrong kind", createdBy: "test" });
    assert.deepEqual((await b.post({ hadDebts: page(owes("exporter", "nour")) })).problems, []);
    assert.deepEqual((await kinds()).map((c) => c.kind), ["Export", "Export", "Export"]);
    // Both kinds are customers, so the same name twice is still refused.
    const twice = await b.post({ hadDebts: page(owes("exporter", "Sahara"), owes("customer", "Sahara")) });
    assert.match(twice.problems[0]!.text!, /on the page twice/);
    // The bank paid 100 more than the 9,000 of the first day, so 100 is exchange profit.
    const pay = (amount: string) =>
      postCustomerPayment(b.q, { ...by, customerId: nour!.id, docDate: "2026-03-05", amount, paymentMethod: "Bank", forOldDebt: true });
    assert.equal((await pay("9100")).exchange, "100.00");
    await assertRefused(b.q, () => pay("9000"), "EXPORT_MONEY");
  });

  it("knows that a count found already what is typed only now", async () => {
    const b = await books();
    const had = (kg: string, bags: string, sacks: string): DayBody => ({
      hadWood: page({ wood: b.lemon, kg, price: "1", ageUnit: "NOW", age: "" }),
      hadCharcoal: page({ grade: b.raw, bag: b.bag, quantity: bags, price: "120" }),
      hadSacks: page({ name: "20 kg sack", quantity: sacks, total: "600" }),
    });
    assert.deepEqual((await b.post(had("5000", "100", "100"))).warnings.map((w) => w.what), ["newName"]);
    await settleWoodPile(b.q, { ...by, docDate: "2026-03-10", woodTypeId: Number(b.lemon), tonsCounted: "15" });
    await countCharcoal(b.q, { docDate: "2026-03-10", gradeId: Number(b.raw), bagWeightKg: "20", counted: "140", userId: "test", role: "Admin" });
    await countPacking(b.q, { docDate: "2026-03-10", itemId: 1, counted: 150, createdBy: "test" });
    // They were there on the first day, and he remembers it now.
    const later = async (kg: string, bags: string, sacks: string) => {
      const done = await b.post(had(kg, bags, sacks));
      assert.deepEqual(done.problems, []);
      return done.warnings.map((w) => [w.section, w.what, ...told([w.count!])]);
    };
    const stock = () => b.q(
      `select (select sum(tons_remaining)::float8 from wood_lots) as tons, (select sum(bags_remaining)::float8 from charcoal_lots) as bags,
              (select quantity from packing_items) as sacks`,
    );
    assert.deepEqual(await later("10000", "40", "50"), [
      ["hadWood", "countMoved", "Wood · Lemon: 10000 → 0"], ["hadCharcoal", "countMoved", "Store · Lemon · 20 kg: 40 → 0"],
      ["hadSacks", "countMoved", "Empty bags · 20 kg sack: 50 → 0"],
    ]);
    assert.deepEqual(await stock(), [{ tons: 15, bags: 140, sacks: 150 }]);
    assert.deepEqual([await accountBalance(b.q, A.WoodVariance), await accountBalance(b.q, A.StockCount)], [0n, 0n]);
    // Still more was there, and gone when he counted.
    assert.deepEqual((await later("1000", "5", "7")).map((w) => w[2]), [
      "Wood · Lemon: 0 → -1000", "Store · Lemon · 20 kg: 0 → -5", "Empty bags · 20 kg sack: 0 → -7",
    ]);
    assert.deepEqual(await stock(), [{ tons: 15, bags: 140, sacks: 150 }]);
    await assertBooksSurviveBackup(b.q);
  });
});

describe("starting the books", () => {
  it("is not posted twice, and not on a day that has not come", async () => {
    const b = await books();
    // An empty page starts the books too, so a wrong year would lock every month before it.
    await assertRefused(b.q, () => b.post({}, `${new Date().getFullYear() + 36}-12-01`), "FUTURE_DATE");
    const body = { hadWood: page({ wood: b.lemon, kg: "12000", price: "1.5", ageUnit: "NOW", age: "" }) };
    await saveOpeningPage(b.q, { draft: { day: "2026-03-01", body }, posted: {} });
    await assertNotPosted(b.q, body);
    await b.post(body);
    // Another line waits in the draft now. The posted one is not among them.
    const { posted } = await readOpeningPage(b.q);
    await saveOpeningPage(b.q, { draft: { day: "2026-03-01", body: { hadCash: page({ key: "later", box: "Vault", amount: "5" }) } }, posted });
    await assertRefused(b.q, () => assertNotPosted(b.q, body), "ALREADY_POSTED");
    await assertNotPosted(b.q, {});
  });

  it("locks the days before the first day, also in its own month", async () => {
    const b = await books();
    await b.post({ hadCash: page({ box: "Vault", amount: "50000" }) }, "2026-03-15");
    const diesel = async (docDate: string) => postExpense(b.q, {
      docDate, categoryId: await b.id(`select id from expense_categories where code = 'Fuel'`), amount: "500", paymentMethod: "CashVault",
      description: "", chamberId: null, batchId: null, createdBy: "test",
    });
    await assertRefused(b.q, () => diesel("2026-03-14"), "BEFORE_FIRST_DAY");
    await diesel("2026-03-15");
  });

  it("takes another amount for cash that was spent since, and Home does not call it money that moved", async () => {
    const b = await books();
    await b.post({ hadCash: page({ box: "Vault", amount: "50000" }), hadDebts: page({ what: "supplier", name: "Hassan", side: "weOwe", amount: "900" }) });
    await postExpense(b.q, {
      docDate: "2026-03-02", categoryId: await b.id(`select id from expense_categories where code = 'Fuel'`), amount: "500",
      paymentMethod: "CashVault", description: "", chamberId: null, batchId: null, createdBy: "test",
    });
    const [cash, debt] = await openingItems(b.q);
    // Taking the line away would leave the vault 500 short.
    await assertRefused(b.q, () => cancelDocument(b.q, { kind: "Opening", id: cash!.id, createdBy: "test", reason: "" }), "INSUFFICIENT_FUNDS");
    await assertRefused(b.q, () => correctFirstBalance(b.q, { id: cash!.id, amount: "400", createdBy: "test" }), "INSUFFICIENT_FUNDS");
    await correctFirstBalance(b.q, { id: cash!.id, amount: "20,000", createdBy: "test" });
    await correctFirstBalance(b.q, { id: debt!.id, amount: "1000", createdBy: "test" });
    assert.deepEqual([await walletBalance(b.q, "Vault"), await supplierBalanceCents(b.q, 1)], [19_500_00n, 1_000_00n]);
    const home = await dashboardViews(b.q, { year: 2026, month: 3 });
    assert.deepEqual([home.viewA.cashIn, home.viewA.cashOut], ["0.00", "500.00"]);
    await assertBooksSurviveBackup(b.q);
    // The page keeps the right amounts for when the books are emptied.
    await emptyBooks(b.q, "test");
    const { draft } = await readOpeningPage(b.q);
    assert.deepEqual([draft!.body.hadCash!.rows[0]!.amount, draft!.body.hadDebts!.rows[0]!.amount], ["20,000", "1000"]);
  });

  it("ends the same when wood and charcoal were typed wrong and put right after they were used", async () => {
    /** Wood is loaded, found, burned; charcoal is sold and counted. */
    const month = async (woodPrice: string) => {
      const b = await books();
      const lemon = Number(b.lemon);
      await b.post({
        hadDebts: page({ what: "customer", name: "Nour", side: "owesUs", amount: "9000" }),
        hadWood: page({ wood: b.lemon, kg: "12000", price: woodPrice, ageUnit: "WEEKS", age: "6" }),
        hadCharcoal: page({ grade: b.raw, bag: b.bag, quantity: "100", price: "120" }),
      });
      const load = (chamberIds: number[], tons: string, startDocDate: string) =>
        startLine(b.q, { chamberIds, species: [{ woodTypeId: lemon, tons }], startDocDate, createdBy: "test" });
      const { ids } = await load([1, 2], "3", "2026-03-03");
      await settleWoodPile(b.q, { ...by, docDate: "2026-03-04", woodTypeId: lemon, tonsCounted: "7" });
      await load([3], "6.5", "2026-03-05");
      await finishBatch(b.q, { batchId: ids[0]!, totalBags: 40, bagTypeId: Number(b.bag), endDocDate: "2026-03-09", closedBy: "test" });
      await postSale(b.q, {
        ...by, docDate: "2026-03-10", customerId: 1, gradeId: Number(b.raw), bagWeightKg: "20", quantityBags: 60, unitPrice: "200",
        amountPaid: "0", paymentMethod: "CreditOnAccount",
      });
      await countCharcoal(b.q, { docDate: "2026-03-11", gradeId: Number(b.raw), bagWeightKg: "20", counted: "75", userId: "test", role: "Admin" });
      const item = async (section: string) => (await openingItems(b.q)).find((i) => i.section === section)!.id;
      const correct = async (section: string, quantity: string, price: string) =>
        told((await letCountsStand(b.q, "test", async () => correctFirstStock(b.q, { id: await item(section), quantity, price, createdBy: "test" }))).counts);
      const figures = async () => {
        const [stock] = await b.q(
          `select (select sum(value_piastres)::text from wood_lots) as wood, (select sum(value_piastres)::text from charcoal_lots) as charcoal,
                  (select string_agg(fifo_wood_cost::text, ',' order by id) from production_batches) as runs`,
        );
        return { ...stock, profit: (await companyPnl(b.q, { from: null, to: null })).netProfit, had: (await openingWorth(b.q, "2026-03-01")).hasTotal };
      };
      return { q: b.q, correct, figures };
    };
    const right = await (await month("1.5")).figures();
    const b = await month("15");
    for (const section of ["hadWood", "hadCharcoal"]) await assertRefused(b.q, () => b.correct(section, "12000", "-1.5"), "INVALID_AMOUNT");
    // Five tons, and the kilns took six before he counted. Then twelve, as it was.
    assert.deepEqual(await b.correct("hadWood", "5000", "1.5"), ["Wood · Lemon: 1000 → 8000"]);
    assert.deepEqual(await b.correct("hadWood", "12000", "1.5"), ["Wood · Lemon: 8000 → 1000"]);
    assert.deepEqual(await b.figures(), right);
    // The price of the charcoal, there and back.
    await b.correct("hadCharcoal", "100", "90");
    assert.notEqual((await b.figures()).profit, right.profit);
    assert.deepEqual(Object.values(await typedStock(b.q)), [{ quantity: "12000", price: "1.5" }, { quantity: "100", price: "90" }]);
    await b.correct("hadCharcoal", "100", "120");
    assert.deepEqual(await b.figures(), right);
    // Ten more were there, so the count found ten less.
    assert.deepEqual(await b.correct("hadCharcoal", "110", "120"), ["Store · Lemon · 20 kg: -5 → -15"]);
    // No day was typed because of it.
    assert.equal((await dayStatuses(b.q, "2026-03-01", "2026-03-01"))[0]!.status, "Empty");
    await assertBooksSurviveBackup(b.q);
  });

  it("knows that wood and bags a count missed were never there, when he typed too much of them", async () => {
    /** 8 tons are burned and 70 bags sold. Half a ton and 2 bags really went missing, and half a ton and 1 bag after that. */
    const month = async (kg: string, bags: string) => {
      const b = await books();
      const lemon = Number(b.lemon);
      const store = { gradeId: Number(b.raw), bagWeightKg: "20" };
      await b.post({
        hadDebts: page({ what: "customer", name: "Nour", side: "owesUs", amount: "9000" }),
        hadWood: page({ wood: b.lemon, kg, price: "1.5", ageUnit: "NOW", age: "" }),
        hadCharcoal: page({ grade: b.raw, bag: b.bag, quantity: bags, price: "90" }),
      });
      await startLine(b.q, { chamberIds: [1], species: [{ woodTypeId: lemon, tons: "8" }], startDocDate: "2026-03-03", createdBy: "test" });
      await postSale(b.q, {
        ...by, ...store, docDate: "2026-03-10", customerId: 1, quantityBags: 70, unitPrice: "200", amountPaid: "0", paymentMethod: "CreditOnAccount",
      });
      for (const [docDate, tonsCounted, counted] of [["2026-03-20", "1.5", "28"], ["2026-03-31", "1", "27"]] as const) {
        await settleWoodPile(b.q, { ...by, docDate, woodTypeId: lemon, tonsCounted });
        await countCharcoal(b.q, { ...store, docDate, counted, userId: "test", role: "Admin" });
      }
      const correct = async (section: string, quantity: string, price: string) => {
        const { id } = (await openingItems(b.q)).find((i) => i.section === section)!;
        return told((await letCountsStand(b.q, "test", () => correctFirstStock(b.q, { id, quantity, price, createdBy: "test" }))).counts);
      };
      const figures = async () => {
        const [stock] = await b.q(
          `select (select string_agg(tons_remaining || ' ' || value_piastres, ',' order by id) from wood_lots where cancelled_on is null) as wood,
                  (select string_agg(bags_remaining || ' ' || value_piastres, ',' order by id) from charcoal_lots) as charcoal,
                  (select string_agg(tons_expected || ' ' || value_difference, ',' order by id) from wood_settlements) as counts,
                  (select sum(bags)::text || ' ' || sum(cost_piastres) from internal_moves where kind = 'Count') as store`,
        );
        return { ...stock, runs: await settledCostPerBag(b.q), profit: (await companyPnl(b.q, { from: null, to: null })).netProfit };
      };
      return { ...b, correct, figures };
    };
    const right = await (await month("10000", "100")).figures();
    assert.equal(right.profit, 70n * 110_00n - 3n * 90_00n - 1_500_00n);
    const b = await month("12000", "120");
    assert.notDeepEqual(await b.figures(), right);
    // What he counted is still what is there. The first count takes the change, and the second one stays.
    assert.deepEqual(await b.correct("hadWood", "10000", "1.5"), ["Wood · Lemon: -2500 → -500"]);
    assert.deepEqual(await b.correct("hadCharcoal", "110", "90"), ["Store · Lemon · 20 kg: -22 → -12"]);
    assert.deepEqual(await b.correct("hadCharcoal", "100", "90"), ["Store · Lemon · 20 kg: -12 → -2"]);
    assert.deepEqual(await b.figures(), right);
    await assertBooksSurviveBackup(b.q);

    // Fewer bags than were sold before he counted cannot be. The price he is told to type leaves the same cost.
    await assertRefused(b.q, () => b.correct("hadCharcoal", "60", "90"), "STOCK_USED", "70 bags were already used by sale 1 (70). Keep the number 100 and type the price 54 instead");
    await b.correct("hadCharcoal", "100", "54");
    assert.deepEqual((await openingItems(b.q)).slice(1).map((i) => i.value), ["15000.00", "5400.00"]);
    // Less than what he saw: the count found the rest, and the same is still there. Then as it was.
    const stock = () => b.q(`select (select sum(tons_remaining)::float8 from wood_lots) as tons, (select sum(bags_remaining)::float8 from charcoal_lots) as bags`);
    assert.deepEqual(await b.correct("hadWood", "7000", "1.5"), ["Wood · Lemon: -500 → 2500"]);
    assert.deepEqual(await b.correct("hadCharcoal", "90", "90"), ["Store · Lemon · 20 kg: -2 → 8"]);
    assert.deepEqual(await stock(), [{ tons: 1, bags: 27 }]);
    await b.correct("hadWood", "10000", "1.5");
    await b.correct("hadCharcoal", "100", "90");
    assert.deepEqual(await b.figures(), right);
    await assertBooksSurviveBackup(b.q);
  });

  it("gives wood that a count found the price of the piles, whatever comes, goes or is corrected after it", async () => {
    const b = await books();
    const pile = (kg: string, price: string, key: string): DayBody => ({ hadWood: page({ key, wood: b.lemon, kg, price, ageUnit: "WEEKS", age: "6" }) });
    const count = (docDate: string, tonsCounted: string, more = {}) =>
      settleWoodPile(b.q, { ...by, docDate, woodTypeId: Number(b.lemon), tonsCounted, ...more });
    const found = async () => (await b.q(`select unit_cost::text as price, value_piastres::text as value from wood_lots where origin = 'Count' order by id`));
    await b.post(pile("10000", "15", "a"));
    await count("2026-03-04", "22");
    // A price that he types himself for the wood he found stays.
    await count("2026-03-05", "23", { pricePerTon: "700" });
    const his = { price: "700.00", value: "70000" };
    // Ten of the twelve tons that were found are this pile.
    await b.post(pile("10000", "5", "b"));
    assert.deepEqual(await found(), [{ price: "10000.00", value: "2000000" }, his]);
    const [first, second] = (await openingItems(b.q)).filter((i) => i.section === "hadWood");
    await correctFirstStock(b.q, { id: first!.id, quantity: "10000", price: "1.5", createdBy: "test" });
    assert.deepEqual(await found(), [{ price: "3250.00", value: "650000" }, his]);
    // Without the second pile the count found all twelve.
    await cancelDocument(b.q, { kind: "OpeningStock", id: second!.id, createdBy: "test", reason: "" });
    assert.deepEqual(await found(), [{ price: "1500.00", value: "1800000" }, his]);
    await assertBooksSurviveBackup(b.q);
  });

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

  it("leaves what older books knew before that day as it is", async () => {
    const b = await books();
    const opening = { docDate: "2026-01-01", createdBy: "test" };
    await postOpening(b.q, { ...opening, partyType: "Vault", partyId: null, accountCode: A.CashVault, amount: 100_000_00n, direction: "Debit" });
    // The older program wrote down that somebody had nothing.
    await postOpening(b.q, { ...opening, partyType: "Supplier", partyId: 1, accountCode: A.AP, amount: 0n, direction: "Credit" });
    await closePeriod(b.q, { periodId: await b.id(`select id from fiscal_periods where code = '2026-01'`), closedBy: "test" });
    const done = await b.post({ hadDebts: page({ what: "supplier", name: "Hassan", side: "weOwe", amount: "500" }) });
    assert.deepEqual(done.problems, []);
    assert.equal(await supplierBalanceCents(b.q, 1), 500_00n);
    // The vault is not on this page, so it cannot be taken back here. And real books are never emptied.
    assert.deepEqual((await openingItems(b.q)).map((i) => i.en), ["Hassan"]);
    const again = await b.post({ hadCash: page({ box: "Vault", amount: "80000" }) });
    assert.match(again.problems[0]!.text!, /know this one from before the first day/);
    assert.equal((await openingState(b.q)).canEmpty, false);
    await assertRefused(b.q, () => emptyBooks(b.q, "test"), "PERIOD_HARD_CLOSED");
    await assertBooksSurviveBackup(b.q);
  });

  it("is over when the first month is closed", async () => {
    const b = await books();
    await b.post(whole(b));
    const [march] = await openMonths(b.q);
    assert.equal(march!.code, "2026-03");
    const reasons = Object.fromEntries(CLOSE_ITEMS.map((item) => [item, "x"]));
    await closeMonth(b.q, { periodId: march!.id, reasons, createdBy: "test", appVersion: "test" });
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

  it("keeps the scanned papers of the emptied books apart from the new ones", async () => {
    const b = await books();
    await b.q(`insert into customers (name, customer_type) values ('Buyer', 'Export')`);
    /** The first container of the books, and its first paper. */
    const paper = async (words: string) => {
      const { id } = await createContainer(b.q, {
        docDate: "2026-03-05", customerId: 1, containerNo: "C-1", containerType: "40' HC", sealNo: "", booking: "", vesselBl: "",
        loadingPort: "", dischargePort: "", incoterm: "FOB", laborNotes: "", notes: "", lines: [{ packSizeKg: "20.000", bags: 1 }], createdBy: "test",
      });
      const file = await addContainerFile(b.q, {
        shipmentId: id, fileType: "Other", originalName: "paper.pdf", mime: "application/pdf", base64: Buffer.from(words).toString("base64"), uploadedBy: "test",
      });
      return { container: id, file: file.id };
    };
    const show = async (container: number) => {
      const [row] = await b.q<{ name: string }>(`select stored_name as name from export_container_files where shipment_id = $1`, [container]);
      return readContainerFile(container, row!.name).toString();
    };
    const first = await paper("a paper of the test");
    const saved = JSON.parse(JSON.stringify(await backupBooks(b.q)));
    await emptyBooks(b.q, "test");
    assert.deepEqual(await paper("a real paper"), first);
    assert.equal(await show(first.container), "a real paper");
    await restoreBooks(b.q, saved);
    assert.equal(await show(first.container), "a paper of the test");
  });
});
