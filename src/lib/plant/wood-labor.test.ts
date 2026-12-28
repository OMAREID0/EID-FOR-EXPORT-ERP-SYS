import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { backupBooks, restoreBooks } from "./backup-tables.ts";
import { companyPnl } from "./company-pnl.ts";
import { PlantError } from "./errors.ts";
import type { LaborTarget } from "./labor-targets.ts";
import { letCountsStand, oldCounts, toCountAgain } from "./counts.ts";
import {
  accountBalance,
  addBatchDirectCost,
  cancelDocument,
  cancelLoad,
  closeBatch,
  createContainer,
  voidContainer,
  postLaborLog,
  postOpening,
  postPayroll,
  postWoodDelivery,
  type Q,
  settledCostPerBag,
  settleWoodPile,
  setBatchOutput,
  setBatchStatus,
  startBatch,
  startLine,
  tonsSinceSettled,
} from "./posting.ts";
import { supplierBalanceCents } from "./party-balance.ts";
import { assertBooksSurviveBackup, assertRefused, giveRates, makeTestDb } from "./test-db.ts";
import { ACCOUNTS as A } from "./types.ts";

const by = { createdBy: "test", notes: "" };
const code = (expected: string) => (e: unknown) => e instanceof PlantError && e.code === expected;

async function books() {
  const { q } = await makeTestDb();
  await giveRates(q);
  const wood = (await q<{ id: number }>(`select id from wood_types order by id limit 1`))[0]!.id;
  const supplier = (await q<{ id: number }>(`insert into suppliers (name) values ('Wood man') returning id`))[0]!.id;
  await postOpening(q, {
    partyType: "Vault", partyId: null, accountCode: A.CashVault, docDate: "2026-03-01",
    amount: 100_000_00n, direction: "Debit", createdBy: "test",
  });
  return { q, wood, supplier };
}

type Books = Awaited<ReturnType<typeof books>>;

async function deliver(b: Books, docDate: string, weightTons: string, pricePerTon: string, extra = {}) {
  return postWoodDelivery(b.q, {
    ...by, docDate, supplierId: b.supplier, woodTypeId: b.wood, weightTons, pricePerTon,
    ageUnit: "NOW", ageValue: 0, ...extra,
  });
}

async function load(b: Books, chamberId: number, woodConsumedTons: string, startDocDate: string) {
  return startBatch(b.q, { chamberId, species: [{ woodTypeId: b.wood, tons: woodConsumedTons }], startDocDate, createdBy: "test" });
}

async function close(q: Q, batchId: number, endDocDate: string, bags = 100) {
  for (const status of ["InProgress", "Cooling", "Unloading"] as const) {
    await setBatchStatus(q, { batchId, status, userId: "test" });
  }
  const kg = (await q<{ kg: string }>(`select kg from bag_weights where is_active order by kg limit 1`))[0]!.kg;
  await setBatchOutput(q, { batchId, totalBags: bags, bagWeightKg: String(kg), endDocDate });
  await closeBatch(q, { batchId, closedBy: "test", acceptAbnormalYield: true, endDocDate });
}

const pile = async (q: Q) => {
  const r = (await q<{ t: string; v: string }>(
    `select coalesce(sum(tons_remaining),0)::text as t, coalesce(sum(value_piastres),0)::text as v from wood_lots`,
  ))[0]!;
  return { tons: Number(r.t), value: BigInt(r.v) };
};

describe("cost of wood", () => {
  it("adds the truck unloading to the wood, paid from the vault or owed to the supplier", async () => {
    const b = await books();
    const paid = await deliver(b, "2026-03-02", "10", "1000", { unloadingCost: "300", unloadingMethod: "CashVault" });
    assert.equal(paid.totalAmount, "10000.00");
    assert.equal(await accountBalance(b.q, A.CashVault), 99_700_00n);
    assert.equal(await supplierBalanceCents(b.q, b.supplier), 10_000_00n);
    await deliver(b, "2026-03-03", "10", "1000", { unloadingCost: "500", unloadingMethod: "CreditOnAccount" });
    assert.equal(await supplierBalanceCents(b.q, b.supplier), 20_500_00n);
    assert.equal(await accountBalance(b.q, A.AP), -20_500_00n);
    assert.equal(await accountBalance(b.q, A.WoodInventory), 20_800_00n);
    const run = await load(b, 1, "15", "2026-03-04");
    // 10 tons at 1,030 and 5 tons at 1,050.
    assert.equal(run.fifoWoodCost, "15550.00");
    await assertBooksSurviveBackup(b.q);
  });

  it("never leaves or loses a piastre when a lot is used in odd parts", async () => {
    const b = await books();
    await deliver(b, "2026-03-02", "7", "333.33", {
      unloadingCost: "100.01",
      patches: [
        { weightTons: "2.3333", ageUnit: "DAYS", ageValue: 9 },
        { weightTons: "4.6667", ageUnit: "NOW", ageValue: 0 },
      ],
    });
    const whole = await accountBalance(b.q, A.WoodInventory);
    let used = 0n;
    for (const [chamber, tons] of [[1, "1.1111"], [2, "2.2222"], [3, "0.0001"], [4, "3.6666"]] as const) {
      await load(b, chamber, tons, "2026-03-03");
      const now = await pile(b.q);
      assert.equal(await accountBalance(b.q, A.WoodInventory), now.value);
      used = whole - now.value;
    }
    assert.deepEqual(await pile(b.q), { tons: 0, value: 0n });
    assert.equal(used, whole);
    await assertBooksSurviveBackup(b.q);
  });
});

describe("counting a wood pile at the end of the day", () => {
  it("posts nothing when the pile matches the books", async () => {
    const b = await books();
    await deliver(b, "2026-03-02", "60", "1000");
    await load(b, 1, "10", "2026-03-03");
    const r = await settleWoodPile(b.q, { ...by, docDate: "2026-03-03", woodTypeId: b.wood, tonsCounted: "50" });
    assert.deepEqual([r.tonsDifference, r.valueDifference, r.warn], ["0.0000", "0.00", false]);
    assert.equal(await accountBalance(b.q, A.WoodVariance), 0n);
    await assertBooksSurviveBackup(b.q);
  });

  it("takes missing wood from the oldest cut and makes it a Factory cost of the month", async () => {
    const b = await books();
    await deliver(b, "2026-03-02", "10", "1000", { unloadingCost: "100" });
    await deliver(b, "2026-03-05", "10", "2000");
    const r = await settleWoodPile(b.q, { ...by, docDate: "2026-03-05", woodTypeId: b.wood, tonsCounted: "18" });
    assert.equal(r.tonsDifference, "-2.0000");
    assert.equal(r.valueDifference, "-2020.00");
    assert.equal(r.warn, true);
    assert.deepEqual(await pile(b.q), { tons: 18, value: 28_080_00n });
    const pnl = await companyPnl(b.q, { from: "2026-03-01", to: "2026-03-31" });
    assert.equal(pnl.expensesByCenter.Factory, 2_020_00n);
    assert.equal(pnl.totalCost, 2_020_00n);
    assert.equal(pnl.corrections, 0n);
    await assertBooksSurviveBackup(b.q);
  });

  it("adds found wood at the cost of the last delivery, ready to burn the same day", async () => {
    const b = await books();
    await deliver(b, "2026-03-02", "10", "1000");
    await deliver(b, "2026-03-04", "5", "1200", { unloadingCost: "250" });
    // 20 tons are loaded today, and the books hold only 15.
    await assert.rejects(() => load(b, 1, "20", "2026-03-05"), code("INSUFFICIENT_WOOD"));
    const r = await settleWoodPile(b.q, {
      ...by, docDate: "2026-03-05", woodTypeId: b.wood, tonsCounted: "0", tonsToLoad: "20",
    });
    assert.deepEqual([r.tonsDifference, r.valueDifference], ["5.0000", "6250.00"]);
    const run = await load(b, 1, "20", "2026-03-05");
    assert.equal(run.fifoWoodCost, "22500.00");
    assert.deepEqual(await oldCounts(b.q), []);
    assert.deepEqual(await pile(b.q), { tons: 0, value: 0n });
    assert.equal(await accountBalance(b.q, A.WoodVariance), -6_250_00n);
    await assertBooksSurviveBackup(b.q);
  });

  it("counts wood that is still drying", async () => {
    const b = await books();
    await deliver(b, "2026-03-02", "10", "1000", { stage: "Drying" });
    const r = await settleWoodPile(b.q, { ...by, docDate: "2026-03-02", woodTypeId: b.wood, tonsCounted: "10" });
    assert.equal(r.tonsDifference, "0.0000");
  });

  it("asks for a price when the species never had a delivery", async () => {
    const b = await books();
    const count = { ...by, docDate: "2026-03-02", woodTypeId: b.wood, tonsCounted: "3" };
    await assert.rejects(() => settleWoodPile(b.q, count), code("PRICE_NEEDED"));
    const r = await settleWoodPile(b.q, { ...count, pricePerTon: "900" });
    assert.equal(r.valueDifference, "2700.00");
    await load(b, 1, "3", "2026-03-03");
    await assertBooksSurviveBackup(b.q);
  });

  it("refuses a count with an older date, and missing wood before the load is typed", async () => {
    const b = await books();
    await deliver(b, "2026-03-10", "10", "1000");
    const count = { ...by, woodTypeId: b.wood, tonsCounted: "5" };
    await assert.rejects(() => settleWoodPile(b.q, { ...count, docDate: "2026-03-09" }), code("LATER_WOOD"));
    await assert.rejects(
      () => settleWoodPile(b.q, { ...count, docDate: "2026-03-10", tonsToLoad: "3" }),
      code("LOAD_FIRST"),
    );
    assert.deepEqual(await pile(b.q), { tons: 10, value: 10_000_00n });
  });

  it("knows that wood a count found came with a truck that is typed later", async () => {
    const b = await books();
    await deliver(b, "2026-03-02", "50", "1000");
    const count = { ...by, docDate: "2026-03-04", woodTypeId: b.wood, tonsCounted: "60" };
    await settleWoodPile(b.q, count);
    await letCountsStand(b.q, "test", () => deliver(b, "2026-03-04", "10", "1000"));
    assert.deepEqual(await oldCounts(b.q), []);
    assert.deepEqual(await pile(b.q), { tons: 60, value: 60_000_00n });
    assert.equal(await accountBalance(b.q, A.WoodVariance), 0n);
    const [day] = await settledCostPerBag(b.q);
    assert.deepEqual([day!.tonsDifference, day!.tonsExpected, day!.warn], ["0.0000", "60.0000", false]);
    await assertBooksSurviveBackup(b.q);
  });

  it("leaves no profit or loss behind a count typed wrong and typed again", async () => {
    const b = await books();
    await deliver(b, "2026-03-01", "90", "1000", { unloadingCost: "900" });
    await deliver(b, "2026-03-02", "10", "2000");
    const lots = () => b.q(`select id, tons_remaining::text as t, value_piastres::text as v from wood_lots where tons_remaining > 0 order by id`);
    const before = await lots();
    const count = (tonsCounted: string, docDate = "2026-03-02") =>
      settleWoodPile(b.q, { ...by, docDate, woodTypeId: b.wood, tonsCounted });
    assert.equal((await count("10")).valueDifference, "-90900.00");
    assert.equal((await count("100")).valueDifference, "90900.00");
    assert.deepEqual(await lots(), before);
    await count("400");
    await count("100");
    assert.deepEqual(await lots(), before);
    // Half of the missing wood shows up at the next count. It is the same wood, at its own cost.
    await count("80");
    assert.equal((await count("90", "2026-03-09")).valueDifference, "10100.00");
    assert.equal(await accountBalance(b.q, A.WoodVariance), 10_100_00n);
    await assertBooksSurviveBackup(b.q);
  });

  it("waits for the loads it was told, and finds the wood of one that was more", async () => {
    const b = await books();
    await deliver(b, "2026-03-01", "60", "1000");
    await settleWoodPile(b.q, { ...by, docDate: "2026-03-02", woodTypeId: b.wood, tonsCounted: "40", tonsToLoad: "20" });
    const later = (chamber: number, tonsIn: string) => letCountsStand(b.q, "test", () => load(b, chamber, tonsIn, "2026-03-02"));
    assert.deepEqual((await later(1, "15")).counts, []);
    assert.deepEqual((await oldCounts(b.q)).map((c) => [c.gap, c.toLoad]), [[0n, 5_0000n]]);
    assert.deepEqual(await toCountAgain(b.q), []);
    const [told] = (await later(2, "15")).counts;
    assert.deepEqual([told!.was, told!.now, told!.again], ["0", "10000", false]);
    assert.deepEqual(await oldCounts(b.q), []);
    assert.deepEqual(await pile(b.q), { tons: 40, value: 40_000_00n });
    assert.equal(await accountBalance(b.q, A.WoodVariance), -10_000_00n);
    await assertBooksSurviveBackup(b.q);
  });

  it("shares the difference over the runs since the last count, without changing them", async () => {
    const b = await books();
    await deliver(b, "2026-03-01", "100", "1000");
    const first = await load(b, 1, "10", "2026-03-02");
    await settleWoodPile(b.q, { ...by, docDate: "2026-03-02", woodTypeId: b.wood, tonsCounted: "90" });
    const second = await load(b, 2, "10", "2026-03-03");
    const third = await load(b, 3, "30", "2026-03-04");
    assert.equal(await tonsSinceSettled(b.q, b.wood), 40_0000n);
    await close(b.q, second.id, "2026-03-06");
    await settleWoodPile(b.q, { ...by, docDate: "2026-03-07", woodTypeId: b.wood, tonsCounted: "46" });
    assert.equal(await tonsSinceSettled(b.q, b.wood), 0n);
    const [last, before] = await settledCostPerBag(b.q);
    assert.deepEqual(before!.runs.map((r) => [r.batchId, r.share]), [[first.id, "0.00"]]);
    assert.equal(last!.warn, true);
    assert.deepEqual(last!.runs.map((r) => [r.batchId, r.share]), [[second.id, "1000.00"], [third.id, "3000.00"]]);
    assert.equal(last!.runs[0]!.costPerBag, "100.000000");
    assert.equal(last!.runs[0]!.settledCostPerBag, "110.000000");
    assert.equal(last!.runs[1]!.settledCostPerBag, null);
    await assertBooksSurviveBackup(b.q);
  });
});

describe("wages reach the work that was done", () => {
  async function factory() {
    const b = await books();
    await deliver(b, "2026-03-01", "100", "1000");
    const worker = (await b.q<{ id: number }>(
      `insert into workers (name, base_daily_rate, night_rate) values ('Hand', 300, 100) returning id`,
    ))[0]!.id;
    const day = (docDate: string, targets?: LaborTarget[], extra = {}) =>
      postLaborLog(b.q, { ...by, docDate, workerId: worker, attendance: "Full", targets, ...extra });
    const direct = async (id: number) =>
      (await b.q<{ v: string }>(`select total_direct_cost::text as v from production_batches where id = $1`, [id]))[0]!.v;
    return { ...b, worker, day, direct };
  }

  it("charges a kiln, and moves the wage when the kiln was wrong", async () => {
    const f = await factory();
    const one = await load(f, 1, "10", "2026-03-02");
    const two = await load(f, 2, "10", "2026-03-02");
    await f.day("2026-03-02", [{ kind: "Kiln", id: one.id }]);
    assert.deepEqual([await f.direct(one.id), await f.direct(two.id)], ["300.00", "0.00"]);
    await f.day("2026-03-02", [{ kind: "Kiln", id: two.id }]);
    assert.deepEqual([await f.direct(one.id), await f.direct(two.id)], ["0.00", "300.00"]);
    assert.equal(await accountBalance(f.q, A.WagesPayable), -300_00n);
    await close(f.q, two.id, "2026-03-05");
    const lot = (await f.q<{ v: string }>(`select value_piastres::text as v from charcoal_lots`))[0]!;
    assert.equal(lot.v, "1030000");
    await assertBooksSurviveBackup(f.q);
  });

  it("shares a line over the runs that were open that day", async () => {
    const f = await factory();
    const early = await load(f, 1, "5", "2026-03-02");
    const inLine = await load(f, 4, "5", "2026-03-03");
    const other = await load(f, 5, "5", "2026-03-02");
    const later = await load(f, 2, "5", "2026-03-09");
    await close(f.q, early.id, "2026-03-04");
    const r = await f.day("2026-03-05", [{ kind: "Line", id: 1 }]);
    assert.deepEqual(r.shares, [{ target: "Kiln", id: inLine.id, amount: "300.00" }]);
    // The closed run was open on the 4th, so its half is a Factory expense.
    const half = await f.day("2026-03-04", [{ kind: "Line", id: 1 }]);
    assert.deepEqual(
      [...half.shares].sort((x, y) => x.target.localeCompare(y.target)),
      [{ target: "General", id: null, amount: "150.00" }, { target: "Kiln", id: inLine.id, amount: "150.00" }],
    );
    const none = await f.day("2026-03-01", [{ kind: "Line", id: 2 }]);
    assert.deepEqual(none.shares, [{ target: "General", id: null, amount: "300.00" }]);
    assert.deepEqual([await f.direct(other.id), await f.direct(later.id)], ["0.00", "0.00"]);
    await assertBooksSurviveBackup(f.q);
  });

  it("splits one day over several jobs without losing a piastre", async () => {
    const f = await factory();
    const run = await load(f, 1, "5", "2026-03-02");
    const r = await f.day("2026-03-02", [{ kind: "Kiln", id: run.id }, { kind: "Sorting" }, { kind: "General" }], { bonus: "0.01" });
    assert.deepEqual(r.shares.map((s) => s.amount), ["100.01", "100.00", "100.00"]);
    const pnl = await companyPnl(f.q, { from: "2026-03-01", to: "2026-03-31" });
    assert.deepEqual(pnl.expensesByCenter, { Factory: 100_00n, Trading: 100_00n, Admin: 0n });
    await assert.rejects(() => f.day("2026-03-02", [{ kind: "Sorting" }, { kind: "Sorting" }]), code("VALIDATION"));
    await assertBooksSurviveBackup(f.q);
  });

  it("adds night pay, and keeps an old day at the rate it was typed with", async () => {
    const f = await factory();
    assert.equal((await f.day("2026-03-02", undefined, { nightShift: true })).computedPay, "400.00");
    const half = { attendance: "Half" };
    assert.equal((await f.day("2026-03-03", undefined, { ...half, nightShift: true })).computedPay, "250.00");
    await f.q(`update workers set base_daily_rate = 500 where id = $1`, [f.worker]);
    assert.equal((await f.day("2026-03-02", undefined, { bonus: "50" })).computedPay, "450.00");
    assert.equal((await f.day("2026-03-04")).computedPay, "500.00");
  });

  it("keeps the rates of a day through a raise, and takes the ones typed for that day", async () => {
    const f = await factory();
    await f.q(`update workers set night_rate = 0 where id = $1`, [f.worker]);
    assert.equal((await f.day("2026-03-02", undefined, { nightShift: true })).computedPay, "300.00");
    await f.q(`update workers set base_daily_rate = 500, night_rate = 100 where id = $1`, [f.worker]);
    // Night pay was not set yet that day, so the day takes it now. The day rate stays.
    assert.equal((await f.day("2026-03-02")).computedPay, "400.00");
    assert.equal((await f.day("2026-03-02", undefined, { attendance: "Half" })).computedPay, "250.00");
    assert.equal((await f.day("2026-03-02")).computedPay, "400.00");
    assert.equal((await f.day("2026-03-02", undefined, { dayRate: "350", nightRate: "80" })).computedPay, "430.00");
    assert.equal((await f.day("2026-03-02", undefined, { bonus: "5" })).computedPay, "435.00");
  });

  it("reach the kiln also when the attendance was typed before the kiln was started", async () => {
    const f = await factory();
    const early = await f.day("2026-03-05", [{ kind: "Line", id: 1 }]);
    assert.deepEqual(early.shares.map((s) => s.target), ["General"]);
    await f.day("2026-03-04", [{ kind: "Line", id: 1 }]);
    const { ids } = await startLine(f.q, {
      chamberIds: [1, 2], species: [{ woodTypeId: f.wood, tons: "5" }], startDocDate: "2026-03-05", createdBy: "test",
    });
    assert.deepEqual([await f.direct(ids[0]!), await f.direct(ids[1]!)], ["150.00", "150.00"]);
    // The day before the start stays a Factory expense.
    assert.equal((await companyPnl(f.q, { from: null, to: null })).expenses, 300_00n);
    await assertBooksSurviveBackup(f.q);
  });

  it("never looks like a profit when a kiln starts after another one of its line was closed", async () => {
    const f = await factory();
    const line: LaborTarget[] = [{ kind: "Line", id: 1 }];
    const first = await load(f, 1, "5", "2026-03-02");
    const second = await load(f, 2, "5", "2026-03-02");
    await f.day("2026-03-05", line);
    await close(f.q, first.id, "2026-03-06");
    // Kiln 3 was typed late. The closed run keeps its 150, and the other two share the rest.
    const { ids: [third] } = await startLine(f.q, {
      chamberIds: [3], species: [{ woodTypeId: f.wood, tons: "5" }], startDocDate: "2026-03-05", createdBy: "test",
    });
    const wages = async () => [await f.direct(first.id), await f.direct(second.id), await f.direct(third!)];
    assert.deepEqual(await wages(), ["150.00", "75.00", "75.00"]);
    // Typed again, and with less pay than the closed run has already.
    await f.day("2026-03-05");
    assert.deepEqual(await wages(), ["150.00", "75.00", "75.00"]);
    assert.equal(await accountBalance(f.q, A.LaborPeriod), 0n);
    await f.day("2026-03-05", undefined, { dayRate: "120" });
    assert.deepEqual(await wages(), ["150.00", "0.00", "0.00"]);
    assert.equal(await accountBalance(f.q, A.LaborPeriod), -30_00n);
    await assertBooksSurviveBackup(f.q);
  });

  it("leaves a kiln the pay of its own job when the rest of its line is shared again", async () => {
    const f = await factory();
    const [first, own] = [await load(f, 5, "5", "2026-03-02"), await load(f, 6, "5", "2026-03-02")];
    // 150 for the line and 150 for kiln 6 alone.
    await f.day("2026-03-05", [{ kind: "Line", id: 2 }, { kind: "Kiln", id: own.id }]);
    await close(f.q, first.id, "2026-03-05");
    const { ids: [third] } = await startLine(f.q, {
      chamberIds: [7], species: [{ woodTypeId: f.wood, tons: "5" }], startDocDate: "2026-03-05", createdBy: "test",
    });
    assert.deepEqual([await f.direct(first.id), await f.direct(own.id), await f.direct(third!)], ["75.00", "187.50", "37.50"]);
    await assertBooksSurviveBackup(f.q);
  });

  it("refuses to close a run before a day whose wage it already has", async () => {
    const f = await factory();
    const run = await load(f, 1, "5", "2026-03-02");
    await f.day("2026-03-05", [{ kind: "Line", id: 1 }]);
    await assertRefused(f.q, () => close(f.q, run.id, "2026-03-04"), "LATER_WAGE", "2026-03-05");
    await close(f.q, run.id, "2026-03-05");
    // Saving the day again unchanged is fine, and an absence goes to Factory expense.
    await f.day("2026-03-05");
    const absent = await f.day("2026-03-05", undefined, { attendance: "Absent" });
    assert.deepEqual(absent.shares.map((s) => [s.target, s.amount]), [["Kiln", "300.00"], ["General", "-300.00"]]);
    await assertBooksSurviveBackup(f.q);
  });

  it("can be put on a new container after the books were restored on another PC", async () => {
    const f = await factory();
    const buyer = (await f.q<{ id: number }>(`insert into customers (name, customer_type) values ('E', 'Export') returning id`))[0]!.id;
    const workOn = async (books: Books, docDate: string) => {
      const box = await createContainer(books.q, {
        ...by, customerId: buyer, docDate, containerNo: "", containerType: "", sealNo: "", booking: "", vesselBl: "", loadingPort: "",
        dischargePort: "", incoterm: "FOB", laborNotes: "", lines: [{ packSizeKg: "5", bags: 1 }],
      });
      await postLaborLog(books.q, { ...by, docDate, workerId: f.worker, attendance: "Full", targets: [{ kind: "Container", id: box.id }] });
      await voidContainer(books.q, { shipmentId: box.id, docDate, createdBy: "test" });
    };
    await workOn(f, "2026-03-02");
    const { q: other } = await makeTestDb();
    await restoreBooks(other, JSON.parse(JSON.stringify(await backupBooks(f.q))) as Record<string, unknown>);
    await workOn({ ...f, q: other }, "2026-03-03");
    await assertBooksSurviveBackup(other);
  });

  it("lets a new run have its costs after a cancelled one was saved and restored", async () => {
    const f = await factory();
    const spend = async (books: Books, batchId: number) => addBatchDirectCost(books.q, {
      batchId, categoryId: (await books.q<{ id: number }>(`select id from expense_categories where code = 'Fuel'`))[0]!.id,
      amount: "50", paymentMethod: "CashVault", docDate: "2026-03-03", description: "", createdBy: "test",
    });
    const run = await load(f, 1, "5", "2026-03-02");
    const cost = await spend(f, run.id);
    await cancelDocument(f.q, { kind: "RunCost", id: cost.id, createdBy: "test", reason: "" });
    await cancelLoad(f.q, { batchId: run.id, userId: "test" });
    const { q } = await makeTestDb();
    await restoreBooks(q, JSON.parse(JSON.stringify(await backupBooks(f.q))) as Record<string, unknown>);
    const other = { ...f, q };
    await spend(other, (await load(other, 1, "5", "2026-03-02")).id);
    await assertBooksSurviveBackup(q);
  });

  it("leaves a closed run alone when a pay is corrected later", async () => {
    const f = await factory();
    const run = await load(f, 1, "5", "2026-03-02");
    await f.day("2026-03-02", [{ kind: "Kiln", id: run.id }]);
    await close(f.q, run.id, "2026-03-04");
    await assert.rejects(() => f.day("2026-03-02", [{ kind: "General" }]), code("IMMUTABLE"));
    const more = await f.day("2026-03-02", undefined, { bonus: "40" });
    assert.deepEqual(more.shares.map((s) => [s.target, s.amount]), [["Kiln", "300.00"], ["General", "40.00"]]);
    const less = await f.day("2026-03-02", undefined, { bonus: "0", deduction: "50" });
    assert.deepEqual(less.shares.map((s) => [s.target, s.amount]), [["Kiln", "300.00"], ["General", "-50.00"]]);
    assert.equal(await f.direct(run.id), "300.00");
    assert.equal(await accountBalance(f.q, A.WagesPayable), -250_00n);
    await assertBooksSurviveBackup(f.q);
  });

  it("charges a container, and gives the wage to Trading when the container is cancelled", async () => {
    const f = await factory();
    const customer = (await f.q<{ id: number }>(
      `insert into customers (name, customer_type) values ('Buyer', 'Export') returning id`,
    ))[0]!.id;
    const container = async () => (await createContainer(f.q, {
      ...by, customerId: customer, docDate: "2026-03-02", containerType: "20'", containerNo: "", sealNo: "",
      booking: "", vesselBl: "", loadingPort: "", dischargePort: "", incoterm: "FOB", laborNotes: "",
      lines: [{ packSizeKg: "5.000", bags: 1 }],
    })).id;
    const one = await container();
    const two = await container();
    const cost = async (id: number) => (await f.q<{ v: string }>(
      `select coalesce(sum(amount),0)::text as v from export_container_costs where shipment_id = $1`, [id],
    ))[0]!.v;
    await f.day("2026-03-02", [{ kind: "Container", id: one }]);
    assert.equal(await cost(one), "300.00");
    await f.day("2026-03-02", [{ kind: "Container", id: one }, { kind: "Container", id: two }]);
    assert.deepEqual([await cost(one), await cost(two)], ["150.00", "150.00"]);
    await voidContainer(f.q, { shipmentId: one, docDate: "2026-03-03", createdBy: "test" });
    assert.equal(await accountBalance(f.q, A.ContainersNotInvoiced), 150_00n);
    // The supplier debt is only the wood.
    assert.equal(await accountBalance(f.q, A.AP), -100_000_00n);
    const pnl = await companyPnl(f.q, { from: "2026-03-01", to: "2026-03-31" });
    assert.equal(pnl.expensesByCenter.Trading, 150_00n);
    const typed = (await f.q<{ targets: string }>(`select targets from daily_labor_logs`))[0]!.targets;
    assert.equal(typed, `Trading,Container:${two}`);
    // The same day can still be opened and saved.
    const again = await f.day("2026-03-02", undefined, { bonus: "10" });
    assert.deepEqual(again.shares.map((s) => [s.target, s.amount]), [["Trading", "155.00"], ["Container", "155.00"]]);
    await assertRefused(f.q, () => f.day("2026-03-03", [{ kind: "Container", id: one }]), "IMMUTABLE", "cancelled");
    await assertBooksSurviveBackup(f.q);
  });

  it("pays more than is owed only as an advance, and the next wages pay it back", async () => {
    const f = await factory();
    await f.day("2026-03-02");
    const pay = { periodFrom: "2026-03-01", periodTo: "2026-03-31", workerId: f.worker, docDate: "2026-03-02", createdBy: "test", paymentMethod: "CashVault" as const };
    await assert.rejects(() => postPayroll(f.q, { ...pay, amount: "1000" }), code("INSUFFICIENT_WAGES"));
    await postPayroll(f.q, { ...pay, amount: "1000", advance: true });
    assert.equal(await accountBalance(f.q, A.WagesPayable), 700_00n);
    for (const d of ["03", "04", "05"]) await f.day(`2026-03-${d}`);
    await assert.rejects(() => postPayroll(f.q, { ...pay, amount: "200.01" }), code("INSUFFICIENT_WAGES"));
    await postPayroll(f.q, { ...pay, amount: "200", advance: true });
    const marks = await f.q<{ is_advance: boolean }>(`select is_advance from payroll_payouts order by id`);
    assert.deepEqual(marks.map((m) => m.is_advance), [true, false]);
    assert.equal(await accountBalance(f.q, A.WagesPayable), 0n);
    await assertBooksSurviveBackup(f.q);
  });
});
