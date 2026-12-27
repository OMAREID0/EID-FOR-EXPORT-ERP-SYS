import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { companyPnl } from "./company-pnl.ts";
import { costTrace } from "./cost-trace.ts";
import { PlantError } from "./errors.ts";
import {
  accountBalance,
  addBatchDirectCost,
  buyPacking,
  countCharcoal,
  finishBatch,
  postLaborLog,
  postOpening,
  postSale,
  postWoodDelivery,
  previewCloseBatch,
  type Q,
  reopenBatch,
  savePackingItem,
  setBatchStatus,
  settleWoodPile,
  type SpeciesLoad,
  startBatch,
  startLine,
} from "./posting.ts";
import { deleteRate, rateOn, saveRate } from "./rates.ts";
import { assertBooksSurviveBackup, giveRates, makeTestDb } from "./test-db.ts";
import { ACCOUNTS as A } from "./types.ts";

const by = { createdBy: "test", notes: "" };
const code = (expected: string) => (e: unknown) => e instanceof PlantError && e.code === expected;

/** Lemon at 1,000 a ton and mango at 2,000 a ton, 100 tons each, and money in the vault. */
async function books(rates = true) {
  const { q } = await makeTestDb();
  if (rates) await giveRates(q);
  await q(`update company_settings set sift_percent = 0 where id = 1`);
  const id = async (sql: string) => (await q<{ id: number }>(sql))[0]!.id;
  const lemon = await id(`select id from wood_types where code = 'lemon'`);
  const mango = await id(`select id from wood_types where code = 'mango'`);
  const supplier = await id(`insert into suppliers (name) values ('Wood man') returning id`);
  const bag = await id(`select id from bag_types where weight_kg = 20 order by id limit 1`);
  await postOpening(q, {
    partyType: "Vault", partyId: null, accountCode: A.CashVault, docDate: "2026-03-01",
    amount: 100_000_00n, direction: "Debit", createdBy: "test",
  });
  for (const [woodTypeId, pricePerTon] of [[lemon, "1000"], [mango, "2000"]] as const) {
    await postWoodDelivery(q, {
      ...by, docDate: "2026-03-01", supplierId: supplier, woodTypeId, weightTons: "100", pricePerTon,
    });
  }
  const start = (chamberId: number, species: SpeciesLoad[], startDocDate = "2026-03-02") =>
    startBatch(q, { chamberId, species, startDocDate, createdBy: "test" });
  const finish = (batchId: number, totalBags: number, extra = {}) =>
    finishBatch(q, { batchId, totalBags, bagTypeId: bag, endDocDate: "2026-03-08", closedBy: "test", ...extra });
  const lots = (batchId: number) =>
    q<{ grade: string; bags: string; tons: string; value: string; internal: string }>(
      `select g.code as grade, l.bags_remaining::int::text as bags, l.tons_remaining::text as tons,
              l.value_piastres::text as value, l.internal_piastres::text as internal
         from charcoal_lots l join charcoal_grades g on g.id = l.grade_id
        where l.batch_id = $1 and l.cancelled_on is null order by l.id`,
      [batchId],
    );
  return { q, lemon, mango, supplier, bag, start, finish, lots };
}

const fuel = async (q: Q, batchId: number, amount: string) =>
  addBatchDirectCost(q, {
    batchId, categoryId: (await q<{ id: number }>(`select id from expense_categories where code = 'Fuel'`))[0]!.id,
    amount, paymentMethod: "CashVault", docDate: "2026-03-03", description: "Diesel", createdBy: "test",
  });

describe("a kiln with several species", () => {
  it("gives each species its own wood cost and shares the rest by tons", async () => {
    const b = await books();
    const run = await b.start(1, [{ woodTypeId: b.lemon, tons: "8" }, { woodTypeId: b.mango, tons: "2" }]);
    assert.equal(run.fifoWoodCost, "12000.00");
    await fuel(b.q, run.id, "1000");
    await b.finish(run.id, 100);
    // Lemon 8,000 + 800. Mango 4,000 + 200. Market price 100 a bag.
    assert.deepEqual(await b.lots(run.id), [
      { grade: "lemon", bags: "80", tons: "1.6000", value: "880000", internal: "-80000" },
      { grade: "mango", bags: "20", tons: "0.4000", value: "420000", internal: "-220000" },
    ]);
    await assertBooksSurviveBackup(b.q);
  });

  it("never loses a bag, a piastre or a kilo when the shares do not divide", async () => {
    const b = await books();
    const guava = (await b.q<{ id: number }>(`select id from wood_types where code = 'guava'`))[0]!.id;
    await postWoodDelivery(b.q, {
      ...by, docDate: "2026-03-01", supplierId: b.supplier, woodTypeId: guava, weightTons: "9.9999", pricePerTon: "777.77",
    });
    const run = await b.start(1, [
      { woodTypeId: b.lemon, tons: "3.3333" }, { woodTypeId: b.mango, tons: "3.3331" }, { woodTypeId: guava, tons: "3.3337" },
    ]);
    await fuel(b.q, run.id, "100.01");
    await b.finish(run.id, 100, { averageBagKg: "19.437" });
    const lots = await b.lots(run.id);
    assert.equal(lots.reduce((n, l) => n + Number(l.bags), 0), 100);
    const total = (await b.q<{ c: string; t: string }>(
      `select total_batch_cost::text as c, total_output_tons::text as t from production_batches where id = $1`, [run.id],
    ))[0]!;
    assert.equal(lots.reduce((n, l) => n + BigInt(l.value), 0n), BigInt(Math.round(Number(total.c) * 100)));
    assert.equal(lots.reduce((n, l) => n + Math.round(Number(l.tons) * 10_000), 0), Math.round(Number(total.t) * 10_000));
    assert.equal(total.t, "1.9437");
    await assertBooksSurviveBackup(b.q);
  });

  it("refuses to finish when a species would get no bag, and a species typed twice", async () => {
    const b = await books();
    const run = await b.start(1, [{ woodTypeId: b.lemon, tons: "9.9" }, { woodTypeId: b.mango, tons: "0.1" }]);
    await assert.rejects(() => b.finish(run.id, 10), code("INVALID_QTY"));
    await assert.rejects(
      () => b.start(2, [{ woodTypeId: b.lemon, tons: "1" }, { woodTypeId: b.lemon, tons: "1" }]),
      code("VALIDATION"),
    );
  });

  it("settles each species with the count of its own pile", async () => {
    const b = await books();
    const run = await b.start(1, [{ woodTypeId: b.lemon, tons: "8" }, { woodTypeId: b.mango, tons: "2" }]);
    await b.finish(run.id, 100);
    await settleWoodPile(b.q, { ...by, docDate: "2026-03-09", woodTypeId: b.lemon, tonsCounted: "91" });
    assert.equal((await costTrace(b.q, run.id)).settledCostPerBag, null);
    await settleWoodPile(b.q, { ...by, docDate: "2026-03-09", woodTypeId: b.mango, tonsCounted: "98.5" });
    const trace = await costTrace(b.q, run.id);
    // 1 ton of lemon was missing (1,000) and half a ton of mango was found (1,000).
    assert.equal(trace.costPerBag, "120.000000");
    assert.equal(trace.settledCostPerBag, "120.000000");
    await settleWoodPile(b.q, { ...by, docDate: "2026-03-10", woodTypeId: b.mango, tonsCounted: "97.5" });
    assert.equal((await costTrace(b.q, run.id)).settledCostPerBag, "120.000000");
    await assertBooksSurviveBackup(b.q);
  });
});

describe("starting and stepping", () => {
  it("starts a whole line, or nothing at all", async () => {
    const b = await books();
    const args = { species: [{ woodTypeId: b.lemon, tons: "10" }], startDocDate: "2026-03-02", createdBy: "test" };
    const line = await startLine(b.q, { ...args, chamberIds: [1, 2, 3, 4] });
    assert.equal(line.ids.length, 4);
    const left = await b.q<{ t: string }>(`select sum(tons_remaining)::text as t from wood_lots where wood_type_id = $1`, [b.lemon]);
    assert.equal(left[0]!.t, "60.0000");
    await assert.rejects(() => startLine(b.q, { ...args, chamberIds: [4, 5] }), code("CHAMBER_BUSY"));
    await assertBooksSurviveBackup(b.q);
  });

  it("keeps the first day of every step", async () => {
    const b = await books();
    const run = await b.start(1, [{ woodTypeId: b.lemon, tons: "10" }]);
    const step = (status: "InProgress" | "Cooling", docDate: string) =>
      setBatchStatus(b.q, { batchId: run.id, status, docDate, userId: "test" });
    await assert.rejects(() => step("InProgress", "2026-03-01"), code("INVALID_DATE"));
    await step("InProgress", "2026-03-03");
    await step("Cooling", "2026-03-06");
    const steps = await b.q<{ status: string; d: string }>(
      `select status, doc_date::text as d from batch_steps where batch_id = $1 order by id`, [run.id],
    );
    assert.deepEqual(steps, [
      { status: "Loading", d: "2026-03-02" }, { status: "InProgress", d: "2026-03-03" }, { status: "Cooling", d: "2026-03-06" },
    ]);
    await b.finish(run.id, 100);
    await assertBooksSurviveBackup(b.q);
  });
});

describe("overhead, prices and the average bag", () => {
  it("charges overhead by the tons, and takes it back when the run is opened again", async () => {
    const b = await books();
    await saveRate(b.q, { kind: "Overhead", key: "", fromDate: "2026-03-01", value: "50", createdBy: "test" });
    const run = await b.start(1, [{ woodTypeId: b.lemon, tons: "10" }]);
    const closed = await b.finish(run.id, 100);
    assert.equal(closed.totalBatchCost, "10500.00");
    assert.equal(await accountBalance(b.q, A.OverheadVariance), -500_00n);
    assert.equal(await accountBalance(b.q, A.WIP), 0n);
    await assertBooksSurviveBackup(b.q);

    await reopenBatch(b.q, { batchId: run.id, reason: "recount", userId: "test" });
    assert.equal(await accountBalance(b.q, A.OverheadVariance), 0n);
    assert.equal(await accountBalance(b.q, A.CharcoalInventory), 0n);
    assert.equal(await accountBalance(b.q, A.WIP), 10_000_00n);
    await fuel(b.q, run.id, "100");
    await saveRate(b.q, { kind: "Overhead", key: "", fromDate: "2026-04-01", value: "60.5", createdBy: "test" });
    const again = await b.finish(run.id, 90, { endDocDate: "2026-04-03" });
    assert.equal(again.totalBatchCost, "10705.00");
    assert.equal(await accountBalance(b.q, A.OverheadVariance), -605_00n);
    await assertBooksSurviveBackup(b.q);
  });

  it("gives back its counts and empty bags when it is opened again, each in its own month", async () => {
    const b = await books();
    const { id: itemId } = await savePackingItem(b.q, { name: "sack", bagTypeId: null });
    await buyPacking(b.q, {
      ...by, docDate: "2026-03-01", itemId, quantity: 500, totalAmount: "6000", paymentMethod: "CreditOnAccount", supplierId: b.supplier,
    });
    const run = await b.start(1, [{ woodTypeId: b.lemon, tons: "10" }]);
    const packing = [{ itemId, quantity: 100 }];
    await b.finish(run.id, 100, { endDocDate: "2026-03-28", packing });
    const grade = (await b.q<{ id: number }>(`select grade_id as id from charcoal_lots`))[0]!.id;
    const count = (docDate: string, counted: string) =>
      countCharcoal(b.q, { docDate, gradeId: grade, bagWeightKg: "20", counted, userId: "test", role: "Admin" });
    await count("2026-03-30", "95");
    await count("2026-04-05", "90");
    const lost = async (month: string) => (await companyPnl(b.q, { from: `${month}-01`, to: `${month}-30` })).expenses;
    assert.deepEqual([await lost("2026-03"), await lost("2026-04")], [560_00n, 560_00n]);

    await reopenBatch(b.q, { batchId: run.id, reason: "recount", userId: "test" });
    assert.deepEqual([await lost("2026-03"), await lost("2026-04")], [0n, 0n]);
    // The finish form starts from the empty bags it was packed in.
    assert.deepEqual((await previewCloseBatch(b.q, run.id)).batch.packing, packing);
    await assertBooksSurviveBackup(b.q);
    await b.finish(run.id, 90, { endDocDate: "2026-03-28", packing });
    assert.deepEqual([await lost("2026-03"), await lost("2026-04")], [0n, 0n]);
    assert.equal(await accountBalance(b.q, A.CharcoalInventory), 11_200_00n);
    assert.equal(await accountBalance(b.q, A.PackingMaterials), 4_800_00n);
    await assertBooksSurviveBackup(b.q);
    // Opened a second time: only what the second finish took.
    await reopenBatch(b.q, { batchId: run.id, reason: "recount", userId: "test" });
    assert.deepEqual((await previewCloseBatch(b.q, run.id)).batch.packing, packing);
    await b.finish(run.id, 90, { endDocDate: "2026-03-28" });
    await reopenBatch(b.q, { batchId: run.id, reason: "recount", userId: "test" });
    assert.deepEqual((await previewCloseBatch(b.q, run.id)).batch.packing, []);
    await assertBooksSurviveBackup(b.q);
  });

  it("refuses to finish without an overhead rate or a market price, and says which", async () => {
    const b = await books(false);
    const run = await b.start(1, [{ woodTypeId: b.lemon, tons: "10" }]);
    await assert.rejects(() => b.finish(run.id, 100), code("RATE_NEEDED"));
    await assert.rejects(
      () => b.finish(run.id, 100, { overheadRate: "0" }),
      (e: unknown) => e instanceof PlantError && e.code === "PRICE_NEEDED" && /20\.000 kg bag of Lemon/.test(e.message),
    );
    const typed = { overheadRate: "0", marketPrices: [{ woodTypeId: b.lemon, price: "140" }] };
    const shown = await previewCloseBatch(b.q, run.id, { totalBags: 100, bagWeightKg: "20", endDocDate: "2026-03-08", ...typed });
    assert.equal(shown.species[0]!.internal, "4000.00");
    await b.finish(run.id, 100, typed);
    // The price typed on the form is in force from that day.
    assert.equal(await rateOn(b.q, "MarketPrice", "lemon:20.000", "2026-03-07"), null);
    assert.equal(await rateOn(b.q, "MarketPrice", "lemon:20.000", "2026-05-01"), "140.000000");
    assert.equal((await b.lots(run.id))[0]!.internal, "400000");
    await assertBooksSurviveBackup(b.q);
  });

  it("keeps a finished run unchanged when a price is changed or deleted later", async () => {
    const b = await books();
    const run = await b.start(1, [{ woodTypeId: b.lemon, tons: "10" }]);
    await b.finish(run.id, 100);
    const before = await costTrace(b.q, run.id);
    for (const r of await b.q<{ id: number }>(`select id from dated_rates where kind in ('MarketPrice', 'Overhead')`)) {
      await deleteRate(b.q, { id: r.id, createdBy: "test" });
    }
    assert.deepEqual(await costTrace(b.q, run.id), before);
    assert.equal(before.species[0]!.marketPrice, "100.000000");
    await assertBooksSurviveBackup(b.q);
  });

  it("uses the measured average weight for tons and yield, and the listed size for stock", async () => {
    const b = await books();
    const run = await b.start(1, [{ woodTypeId: b.lemon, tons: "10" }]);
    const closed = await b.finish(run.id, 100, { averageBagKg: "19.4" });
    assert.equal(closed.outputTons, "1.9400");
    assert.equal(closed.yieldPercent, "19.4000");
    const customer = (await b.q<{ id: number }>(
      `insert into customers (name, customer_type) values ('C', 'Local') returning id`,
    ))[0]!.id;
    const grade = (await b.q<{ id: number }>(`select id from charcoal_grades where code = 'lemon'`))[0]!.id;
    await postSale(b.q, {
      ...by, docDate: "2026-03-09", customerId: customer, gradeId: grade, bagWeightKg: "20", quantityBags: 25,
      unitPrice: "150", amountPaid: "0", paymentMethod: "CreditOnAccount",
    });
    assert.deepEqual(await b.lots(run.id), [
      { grade: "lemon", bags: "75", tons: "1.4550", value: "750000", internal: "0" },
    ]);
    await assert.rejects(
      async () => b.finish((await b.start(2, [{ woodTypeId: b.lemon, tons: "10" }])).id, 100, { averageBagKg: "194" }),
      code("INVALID_BAG"),
    );
    await assertBooksSurviveBackup(b.q);
  });
});

describe("where the cost of a bag comes from", () => {
  it("shows wood, unloading, wages, bought costs and overhead on their own lines", async () => {
    const b = await books();
    const guava = (await b.q<{ id: number }>(`select id from wood_types where code = 'guava'`))[0]!.id;
    await postWoodDelivery(b.q, {
      ...by, docDate: "2026-03-01", supplierId: b.supplier, woodTypeId: guava, weightTons: "20", pricePerTon: "500",
      unloadingCost: "400", unloadingMethod: "CashVault",
    });
    await saveRate(b.q, { kind: "Overhead", key: "", fromDate: "2026-03-01", value: "30", createdBy: "test" });
    const worker = (await b.q<{ id: number }>(
      `insert into workers (name, base_daily_rate) values ('Hand', 300) returning id`,
    ))[0]!.id;
    const run = await b.start(1, [{ woodTypeId: guava, tons: "10" }]);
    await postLaborLog(b.q, {
      ...by, docDate: "2026-03-03", workerId: worker, attendance: "Full", targets: [{ kind: "Kiln", id: run.id }],
    });
    await fuel(b.q, run.id, "500");
    await b.finish(run.id, 100);
    const t = await costTrace(b.q, run.id);
    assert.deepEqual(t.parts.map((p) => [p.kind, p.label, p.amount, p.perBag]), [
      ["Wood", "", "5000.00", "50.000000"],
      ["Unloading", "", "200.00", "2.000000"],
      ["Wages", "", "300.00", "3.000000"],
      ["Bought", "Diesel", "500.00", "5.000000"],
      ["Overhead", "", "300.00", "3.000000"],
    ]);
    assert.equal(t.costPerBag, "63.000000");
    assert.equal(t.handMethod.costPerBag, "60.000000");
    assert.equal(t.handMethod.costPerBagNoUnloading, "58.000000");
    await assertBooksSurviveBackup(b.q);
  });
});
