import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { centerPnl, internalHeld } from "./center-pnl.ts";
import { companyPnl } from "./company-pnl.ts";
import { PlantError } from "./errors.ts";
import { closePeriod } from "./periods.ts";
import {
  accountBalance,
  buyPacking,
  cancelDocument,
  correctCharcoalPurchase,
  correctPacking,
  countCharcoal,
  countPacking,
  createContainer,
  voidContainer,
  finishBatch,
  moveLotToPacking,
  packContainerBags,
  postCharcoalPurchase,
  postLaborLog,
  postOpening,
  postSale,
  postSortingOrder,
  postWoodDelivery,
  reopenBatch,
  savePackingItem,
  shipContainer,
  startLine,
} from "./posting.ts";
import { deleteRate, saveRate } from "./rates.ts";
import { assertBooksSurviveBackup, assertRefused, giveRates, makeTestDb } from "./test-db.ts";
import { ACCOUNTS as A } from "./types.ts";

const by = { createdBy: "test", notes: "" };
const all = { from: null, to: null };
const code = (c: string) => (e: unknown) => e instanceof PlantError && e.code === c;

async function books() {
  const { q } = await makeTestDb();
  await giveRates(q, "150");
  await q(`update company_settings set sift_percent = 0 where id = 1`);
  const id = async (sql: string) => (await q<{ id: number }>(sql))[0]!.id;
  const grade = (c: string) => id(`select id from charcoal_grades where code = '${c}'`);
  await postOpening(q, {
    partyType: "Vault", partyId: null, accountCode: A.CashVault, docDate: "2026-03-01",
    amount: 500_000_00n, direction: "Debit", createdBy: "test",
  });
  const supplier = await id(`insert into suppliers (name) values ('S') returning id`);
  const buyer = await id(`insert into customers (name, customer_type) values ('B', 'Export') returning id`);
  const worker = await id(`insert into workers (name, base_daily_rate) values ('W', 100) returning id`);
  const natural = await grade("natural");
  /** Raw bags of 20 kg from another factory. */
  const buyRaw = async (bags: number, pricePerBag: string, species = "lemon") =>
    (await postCharcoalPurchase(q, {
      ...by, docDate: "2026-03-02", supplierId: supplier, gradeId: await grade(species), bagWeightKg: "20", bags,
      pricePerBag, paymentMethod: "CreditOnAccount",
    })).id;
  const lots = (where = "true") =>
    q<{ id: number; code: string; kg: number; value: string; internal: string; species: string | null; cancelled: boolean }>(
      `select l.id, g.code, l.bags_remaining::float8 as kg, l.value_piastres::text as value, l.internal_piastres::text as internal,
              t.code as species, l.cancelled_on is not null as cancelled
         from charcoal_lots l join charcoal_grades g on g.id = l.grade_id left join wood_types t on t.id = l.wood_type_id
        where ${where} order by l.id`,
    );
  const sort = async (
    inputs: { lotId: number; bags: number }[],
    kilos: [string, string, string, string],
    docDate = "2026-03-10",
  ) =>
    postSortingOrder(q, {
      ...by, docDate, inputs, kilos: { natural: kilos[0], dars: kilos[1], sinn: kilos[2], turaab: kilos[3] },
    });
  const sell = (kg: number, unitPrice: string, more: Partial<Parameters<typeof postSale>[1]> = {}) =>
    postSale(q, {
      ...by, docDate: "2026-03-12", customerId: buyer, gradeId: natural, bagWeightKg: "1", quantityBags: kg, unitPrice,
      amountPaid: "0", paymentMethod: "CreditOnAccount", ...more,
    });
  return { q, id, grade, supplier, buyer, worker, natural, buyRaw, lots, sort, sell };
}

describe("sorting raw charcoal into four grades", () => {
  it("shares the cost by kilograms and relative value, to the piastre", async () => {
    const b = await books();
    await b.buyRaw(100, "150.01");
    const raw = (await b.lots())[0]!;
    const done = await b.sort([{ lotId: raw.id, bags: 100 }], ["1500", "200", "150", "130"]);
    assert.equal(done.expectedKg, "2000.000");
    assert.equal(done.warn, false);
    const out = await b.lots("origin = 'Preparation'");
    assert.deepEqual(out.map((l) => [l.code, l.kg, l.species]), [
      ["natural", 1500, "lemon"], ["dars", 200, "lemon"], ["sinn", 150, "lemon"], ["turaab", 130, "lemon"],
    ]);
    // 15,001 EGP over 1500×1 + 200×0.6 + 150×0.3 + 130×0.05 = 1671.5 shares.
    assert.deepEqual(out.map((l) => l.value), ["1346186", "107695", "40386", "5833"]);
    assert.equal(out.reduce((sum, l) => sum + BigInt(l.value), 0n), 15_001_00n);
    assert.equal((await b.lots("origin = 'Purchase'"))[0]!.kg, 0);
    assert.equal((await companyPnl(b.q, all)).netProfit, 0n);
    await assertBooksSurviveBackup(b.q);
  });

  it("warns when the scale is more than 5% away, and names no species for a mix", async () => {
    const b = await books();
    await b.buyRaw(10, "100");
    await b.buyRaw(10, "120", "mango");
    const [lemon, mango] = await b.lots();
    const done = await b.sort([{ lotId: lemon!.id, bags: 5 }, { lotId: mango!.id, bags: 10 }], ["280", "0", "0", "0"]);
    assert.equal(done.expectedKg, "300.000");
    assert.equal(done.warn, true);
    const out = (await b.lots("origin = 'Preparation'"))[0]!;
    assert.deepEqual([out.kg, out.value, out.species], [280, "170000", null]);
  });

  it("keeps the values it used, and falls back to weight when every value is zero", async () => {
    const b = await books();
    await b.buyRaw(20, "100");
    const raw = (await b.lots())[0]!;
    await b.sort([{ lotId: raw.id, bags: 10 }], ["100", "100", "0", "0"]);
    for (const key of ["natural", "dars", "sinn", "turaab"]) {
      await saveRate(b.q, { kind: "GradeValue", key, fromDate: "2026-03-10", value: "0", createdBy: "test" });
    }
    await b.sort([{ lotId: raw.id, bags: 10 }], ["150", "50", "0", "0"]);
    const out = await b.lots("origin = 'Preparation'");
    assert.deepEqual(out.map((l) => l.value), ["62500", "37500", "75000", "25000"]);
    const last = (await b.q<{ id: number }>(`select id from dated_rates where kind = 'GradeValue' and key = 'dars' order by from_date`));
    await deleteRate(b.q, { id: last[1]!.id, createdBy: "test" });
    await assert.rejects(() => deleteRate(b.q, { id: last[0]!.id, createdBy: "test" }), code("VALIDATION"));
  });

  it("carries the internal profit of the Factory into the sorted lots", async () => {
    const b = await books();
    const wood = await b.id(`select id from wood_types where code = 'lemon'`);
    const bag = await b.id(`select id from bag_types where weight_kg = 20 order by id limit 1`);
    await postWoodDelivery(b.q, {
      ...by, docDate: "2026-03-01", supplierId: b.supplier, woodTypeId: wood, weightTons: "10", pricePerTon: "1000",
    });
    const run = await startLine(b.q, {
      chamberIds: [1], species: [{ woodTypeId: wood, tons: "10" }], startDocDate: "2026-03-02", createdBy: "test",
    });
    await finishBatch(b.q, { batchId: run.ids[0]!, totalBags: 100, bagTypeId: bag, endDocDate: "2026-03-08", closedBy: "test" });
    const raw = (await b.lots())[0]!;
    assert.equal(raw.internal, "500000");
    await b.sort([{ lotId: raw.id, bags: 100 }], ["1800", "100", "50", "50"]);
    assert.equal(await internalHeld(b.q), 5_000_00n);
    const lump = (await b.lots("origin = 'Preparation'"))[0]!;
    await b.sell(1800, "10");
    const c = await centerPnl(b.q, all);
    assert.equal(c.factory.profit, 5_000_00n);
    // Trading bought the lump charcoal at its real cost plus its part of the hand-over profit.
    assert.equal(c.trading.profit, 18_000_00n - BigInt(lump.value) - BigInt(lump.internal));
    await assert.rejects(() => reopenBatch(b.q, { batchId: run.ids[0]!, reason: "x", userId: "test" }), code("BAGS_SOLD"));
    await assertBooksSurviveBackup(b.q);
  });

  it("refuses sorted charcoal, too many bags, and an empty scale", async () => {
    const b = await books();
    await b.buyRaw(10, "100");
    const raw = (await b.lots())[0]!;
    await assert.rejects(() => b.sort([{ lotId: raw.id, bags: 11 }], ["100", "0", "0", "0"]), code("INSUFFICIENT_BAGS"));
    await assert.rejects(() => b.sort([{ lotId: raw.id, bags: 1 }], ["0", "0", "0", "0"]), code("INVALID_QTY"));
    await b.sort([{ lotId: raw.id, bags: 5 }], ["100", "0", "0", "0"]);
    const lump = (await b.lots("origin = 'Preparation'"))[0]!;
    await assert.rejects(() => b.sort([{ lotId: lump.id, bags: 5 }], ["5", "0", "0", "0"]), code("VALIDATION"));
  });

  it("says when a day is before the bags came, and refuses a day of a closed month", async () => {
    const b = await books();
    await b.buyRaw(20, "100");
    const raw = (await b.lots())[0]!;
    const sort = (docDate: string) => b.sort([{ lotId: raw.id, bags: 5 }], ["100", "0", "0", "0"], docDate);
    assert.deepEqual([(await sort("2026-03-01")).tooEarly, (await sort("2026-03-02")).tooEarly], [true, false]);
    const [month] = await b.q<{ id: number }>(`select id from fiscal_periods where code = '2026-03'`);
    await closePeriod(b.q, { periodId: month!.id, closedBy: "test" });
    await assertRefused(b.q, () => sort("2026-03-20"), "PERIOD_HARD_CLOSED");
    await sort("2026-04-01");
    await assertBooksSurviveBackup(b.q);
  });
});

describe("sorting wages", () => {
  const attend = (b: Awaited<ReturnType<typeof books>>, targets: { kind: "Sorting" | "General" }[], dayRate = "300") =>
    postLaborLog(b.q, { ...by, docDate: "2026-03-10", workerId: b.worker, attendance: "Full", dayRate, targets });
  const labor = async (b: Awaited<ReturnType<typeof books>>) =>
    (await b.q<{ labor: string }>(`select labor_cost::text as labor from preparation_batches order by id`)).map((o) => o.labor);

  it("go to the orders of the day by weight, whatever is typed first", async () => {
    const b = await books();
    await b.buyRaw(30, "100");
    const raw = (await b.lots())[0]!;
    await attend(b, [{ kind: "Sorting" }]);
    assert.equal((await companyPnl(b.q, all)).expenses, 300_00n);
    await b.sort([{ lotId: raw.id, bags: 10 }], ["200", "0", "0", "0"]);
    assert.deepEqual(await labor(b), ["300.00"]);
    await b.sort([{ lotId: raw.id, bags: 5 }], ["80", "10", "10", "0"]);
    assert.deepEqual(await labor(b), ["200.00", "100.00"]);
    assert.equal((await companyPnl(b.q, all)).expenses, 0n);
    await attend(b, [{ kind: "Sorting" }, { kind: "General" }]);
    assert.deepEqual(await labor(b), ["100.00", "50.00"]);
    assert.equal((await companyPnl(b.q, all)).expenses, 150_00n);
    await assertBooksSurviveBackup(b.q);
  });

  it("follow the charcoal of an order that was already sold", async () => {
    const b = await books();
    await b.buyRaw(30, "100");
    const raw = (await b.lots())[0]!;
    await attend(b, [{ kind: "Sorting" }]);
    await b.sort([{ lotId: raw.id, bags: 10 }], ["200", "0", "0", "0"]);
    await b.sell(10, "20");
    // 10 of 200 kg are sold. They carry 1/20 of the 1,000 of charcoal and of the wages.
    const sold = async () => (await companyPnl(b.q, all)).cogs;
    assert.equal(await sold(), 65_00n);
    await b.sort([{ lotId: raw.id, bags: 10 }], ["200", "0", "0", "0"]);
    assert.deepEqual(await labor(b), ["150.00", "150.00"]);
    assert.equal(await sold(), 57_50n);
    await attend(b, [{ kind: "Sorting" }], "400");
    assert.deepEqual(await labor(b), ["200.00", "200.00"]);
    assert.equal(await sold(), 60_00n);
    await attend(b, [{ kind: "Sorting" }], "250");
    assert.deepEqual(await labor(b), ["125.00", "125.00"]);
    assert.equal(await sold(), 56_25n);
    assert.equal((await companyPnl(b.q, all)).expenses, 0n);
    await assertBooksSurviveBackup(b.q);
  });

  it("come back when the order is taken back", async () => {
    const b = await books();
    await b.buyRaw(30, "100");
    const before = await b.lots();
    await attend(b, [{ kind: "Sorting" }]);
    const one = await b.sort([{ lotId: before[0]!.id, bags: 10 }], ["200", "0", "0", "0"]);
    await b.sort([{ lotId: before[0]!.id, bags: 10 }], ["200", "0", "0", "0"]);
    await cancelDocument(b.q, { kind: "Sorting", id: one.id, createdBy: "test", reason: "" });
    assert.deepEqual(await labor(b), ["0.00", "300.00"]);
    const two = await b.q<{ id: number }>(`select id from preparation_batches where status = 'Closed'`);
    await cancelDocument(b.q, { kind: "Sorting", id: two[0]!.id, createdBy: "test", reason: "" });
    assert.deepEqual((await b.lots("not cancelled_on is not null")), before);
    assert.equal((await companyPnl(b.q, all)).expenses, 300_00n);
    await assert.rejects(
      () => cancelDocument(b.q, { kind: "Sorting", id: one.id, createdBy: "test", reason: "" }),
      code("ALREADY_REVERSED"),
    );
    await assertBooksSurviveBackup(b.q);
  });

  it("refuse to take back an order whose charcoal was sold, and name the sale", async () => {
    const b = await books();
    await b.buyRaw(10, "100");
    const order = await b.sort([{ lotId: (await b.lots())[0]!.id, bags: 10 }], ["200", "0", "0", "0"]);
    const sale = await b.sell(10, "20");
    await assert.rejects(
      () => cancelDocument(b.q, { kind: "Sorting", id: order.id, createdBy: "test", reason: "" }),
      (e: unknown) => e instanceof PlantError && e.code === "STOCK_USED" && e.message.includes(`sale ${sale.id}`),
    );
  });
});

describe("selling sorted charcoal", () => {
  it("takes bags × their average weight, and prices by the kilo", async () => {
    const b = await books();
    await b.buyRaw(20, "100");
    await b.sort([{ lotId: (await b.lots())[0]!.id, bags: 20 }], ["400", "0", "0", "0"]);
    const sale = await b.sell(0, "12.50", { bagCount: 15, averageBagKg: "19.8", channel: "Shop" });
    assert.equal(sale.weightTons, "0.2970");
    assert.equal(sale.revenue, "3712.50");
    assert.equal(sale.cogs, "1485.00");
    const row = (await b.q(`select quantity_bags::text as kg, bag_count, average_bag_kg::text as average, channel from sales_transactions`))[0];
    assert.deepEqual(row, { kg: "297.000", bag_count: 15, average: "19.800", channel: "Shop" });
    assert.equal((await b.lots("origin = 'Preparation'"))[0]!.kg, 103);
  });

  it("cuts no dust from sorted charcoal, even while the old dust percent is on", async () => {
    const b = await books();
    await b.q(`update company_settings set sift_percent = 15 where id = 1`);
    await b.buyRaw(20, "100");
    await b.sort([{ lotId: (await b.lots())[0]!.id, bags: 20 }], ["400", "0", "0", "0"]);
    await b.sell(100, "10");
    assert.equal((await b.lots("origin = 'Preparation'"))[0]!.kg, 300);
    assert.equal((await b.q(`select 1 from auto_sift_events`)).length, 0);
  });

  it("charges its own costs and empty bags to Trading, and to that invoice", async () => {
    const b = await books();
    await b.buyRaw(20, "100");
    await b.sort([{ lotId: (await b.lots())[0]!.id, bags: 20 }], ["400", "0", "0", "0"]);
    const item = (await savePackingItem(b.q, { name: "Paper 5 kg", bagTypeId: null })).id;
    await buyPacking(b.q, {
      ...by, docDate: "2026-03-05", itemId: item, quantity: 300, totalAmount: "100", paymentMethod: "CreditOnAccount",
      supplierId: b.supplier,
    });
    await b.sell(200, "10", {
      packing: [{ itemId: item, quantity: 100 }],
      costs: [
        { kind: "Transport", amount: "50", paymentMethod: "CashVault" },
        { kind: "Commission", amount: "20", paymentMethod: "CreditOnAccount", supplierId: b.supplier },
      ],
    });
    assert.equal(await accountBalance(b.q, A.SellingCosts), 103_33n);
    assert.equal(await accountBalance(b.q, A.PackingMaterials), 66_67n);
    const c = await centerPnl(b.q, all);
    assert.equal(c.trading.expenses, 103_33n);
    assert.equal(c.company, 2_000_00n - 1_000_00n - 103_33n);
    await assertBooksSurviveBackup(b.q);
    await assert.rejects(
      () => b.sell(1, "10", { packing: [{ itemId: item, quantity: 201 }] }),
      code("INSUFFICIENT_PACKING"),
    );
  });
});

describe("empty bags", () => {
  async function stock() {
    const b = await books();
    const item = (await savePackingItem(b.q, { name: "Woven 20 kg", bagTypeId: null })).id;
    const buy = async (quantity: number, totalAmount: string) =>
      (await buyPacking(b.q, {
        ...by, docDate: "2026-03-05", itemId: item, quantity, totalAmount, paymentMethod: "CreditOnAccount", supplierId: b.supplier,
      })).id;
    const held = async () =>
      (await b.q<{ quantity: number; value: string }>(`select quantity, value_piastres::text as value from packing_items`))[0]!;
    return { ...b, item, buy, held };
  }

  it("leave at their average cost, and the last ones take what is left", async () => {
    const b = await stock();
    await b.buy(3, "10");
    await b.buyRaw(10, "100");
    await b.sort([{ lotId: (await b.lots())[0]!.id, bags: 10 }], ["200", "0", "0", "0"]);
    for (const left of ["667", "333", "0"]) {
      await b.sell(1, "10", { packing: [{ itemId: b.item, quantity: 1 }] });
      assert.equal((await b.held()).value, left);
    }
    assert.equal(await accountBalance(b.q, A.PackingMaterials), 0n);
    await assertBooksSurviveBackup(b.q);
  });

  it("used at a kiln are a cost of the run, and come back when it is opened again", async () => {
    const b = await stock();
    await b.buy(200, "400");
    const wood = await b.id(`select id from wood_types where code = 'lemon'`);
    const bag = await b.id(`select id from bag_types where weight_kg = 20 order by id limit 1`);
    await postWoodDelivery(b.q, {
      ...by, docDate: "2026-03-01", supplierId: b.supplier, woodTypeId: wood, weightTons: "10", pricePerTon: "1000",
    });
    const run = (await startLine(b.q, {
      chamberIds: [1], species: [{ woodTypeId: wood, tons: "10" }], startDocDate: "2026-03-02", createdBy: "test",
    })).ids[0]!;
    const finish = () =>
      finishBatch(b.q, {
        batchId: run, totalBags: 100, bagTypeId: bag, endDocDate: "2026-03-08", closedBy: "test",
        packing: [{ itemId: b.item, quantity: 100 }],
      });
    assert.equal((await finish()).totalBatchCost, "10200.00");
    assert.deepEqual(await b.held(), { quantity: 100, value: "20000" });
    await reopenBatch(b.q, { batchId: run, reason: "x", userId: "test" });
    assert.deepEqual(await b.held(), { quantity: 200, value: "40000" });
    assert.equal(await accountBalance(b.q, A.WIP), 10_000_00n);
    assert.equal((await finish()).totalBatchCost, "10200.00");
    await assertBooksSurviveBackup(b.q);
  });

  it("packed in a container ship with it, and come back when it is cancelled", async () => {
    const b = await stock();
    await b.buy(100, "50");
    await b.buyRaw(10, "100");
    await b.sort([{ lotId: (await b.lots())[0]!.id, bags: 10 }], ["200", "0", "0", "0"]);
    const box = (await createContainer(b.q, {
      ...by, customerId: b.buyer, docDate: "2026-03-11", containerNo: "", containerType: "", sealNo: "", booking: "", vesselBl: "",
      loadingPort: "", dischargePort: "", incoterm: "FOB", laborNotes: "", lines: [{ packSizeKg: "5", bags: 40 }],
    })).id;
    await packContainerBags(b.q, { ...by, shipmentId: box, docDate: "2026-03-11", uses: [{ itemId: b.item, quantity: 40 }] });
    await shipContainer(b.q, { shipmentId: box, shipDate: "2026-03-12", createdBy: "test" });
    // 200 kg of charcoal for 1,000 and 40 bags at 0.50 wait for the invoice.
    assert.equal(await accountBalance(b.q, A.ContainersNotInvoiced), 1_020_00n);
    await assertBooksSurviveBackup(b.q);
    await voidContainer(b.q, { shipmentId: box, docDate: "2026-03-13", createdBy: "test", keepCosts: false });
    assert.deepEqual(await b.held(), { quantity: 100, value: "5000" });
    assert.equal((await companyPnl(b.q, all)).netProfit, 0n);
    await assertBooksSurviveBackup(b.q);
  });

  it("missing at a count are a cost, and typing the count again undoes it", async () => {
    const b = await stock();
    await b.buy(100, "50");
    assert.equal((await countPacking(b.q, { docDate: "2026-03-06", itemId: b.item, counted: 90, createdBy: "test" })).valueDifference, "-5.00");
    assert.equal(await accountBalance(b.q, A.StockCount), 5_00n);
    await countPacking(b.q, { docDate: "2026-03-06", itemId: b.item, counted: 100, createdBy: "test" });
    assert.equal(await accountBalance(b.q, A.StockCount), 0n);
    await assertBooksSurviveBackup(b.q);
  });

  it("can have their purchase put right after some were used", async () => {
    const b = await stock();
    const bought = await b.buy(100, "50");
    await b.buyRaw(10, "100");
    await b.sort([{ lotId: (await b.lots())[0]!.id, bags: 10 }], ["200", "0", "0", "0"]);
    await b.sell(1, "10", { packing: [{ itemId: b.item, quantity: 40 }] });
    // It was 100, not 50: the 40 used bags cost 20 more, the 60 left hold 30 more.
    await correctPacking(b.q, bought, {
      ...by, docDate: "2026-03-05", itemId: b.item, quantity: 100, totalAmount: "100", paymentMethod: "CreditOnAccount",
      supplierId: b.supplier,
    });
    assert.deepEqual(await b.held(), { quantity: 60, value: "6000" });
    assert.equal(await accountBalance(b.q, A.AP), -1_100_00n);
    await assert.rejects(
      () => correctPacking(b.q, bought, {
        ...by, docDate: "2026-03-05", itemId: b.item, quantity: 1, totalAmount: "1", paymentMethod: "CreditOnAccount", supplierId: b.supplier,
      }),
      code("ALREADY_REVERSED"),
    );
    await assertBooksSurviveBackup(b.q);
  });

  it("entered as charcoal in the old version move out without touching profit", async () => {
    const b = await stock();
    await b.buyRaw(500, "2");
    const lot = (await b.lots())[0]!;
    await moveLotToPacking(b.q, { lotId: lot.id, itemId: b.item, docDate: "2026-03-06", createdBy: "test" });
    assert.deepEqual(await b.held(), { quantity: 500, value: "100000" });
    assert.equal((await b.lots())[0]!.kg, 0);
    assert.equal((await companyPnl(b.q, all)).netProfit, 0n);
    // Their number is counted with the empty bags. Their price can still be put right.
    const gradeId = await b.grade("lemon");
    const bought = (bags: number, pricePerBag: string) => ({
      ...by, docDate: "2026-03-02", supplierId: b.supplier, gradeId, bagWeightKg: "20", bags, pricePerBag,
      paymentMethod: "CreditOnAccount" as const,
    });
    const id = await b.id(`select id from charcoal_purchases`);
    await assertRefused(b.q, () => correctCharcoalPurchase(b.q, id, bought(400, "2")), "STOCK_USED", "in the empty bags now");
    await correctCharcoalPurchase(b.q, id, bought(500, "3"));
    assert.deepEqual(await b.held(), { quantity: 500, value: "150000" });
    await assertBooksSurviveBackup(b.q);
  });
});

describe("counting the charcoal in the store", () => {
  const count = (b: Awaited<ReturnType<typeof books>>, counted: string, docDate = "2026-03-11") =>
    countCharcoal(b.q, { docDate, gradeId: b.natural, bagWeightKg: "1", counted, userId: "test", role: "Admin" });

  async function store() {
    const b = await books();
    for (const [kg, price] of [[100, "5"], [100, "9"]] as const) {
      await postCharcoalPurchase(b.q, {
        ...by, docDate: "2026-03-02", supplierId: b.supplier, gradeId: b.natural, bagWeightKg: "1", bags: kg, pricePerBag: price,
        paymentMethod: "CreditOnAccount",
      });
    }
    return b;
  }

  it("takes what is missing from the oldest lot, and puts what is found in the newest", async () => {
    const b = await store();
    assert.deepEqual(await count(b, "170"), { difference: "-30.000", valueDifference: "-150.00" });
    assert.deepEqual((await b.lots()).map((l) => l.kg), [70, 100]);
    assert.deepEqual(await count(b, "210", "2026-03-20"), { difference: "40.000", valueDifference: "240.00" });
    assert.deepEqual((await b.lots()).map((l) => l.kg), [100, 110]);
    await assertBooksSurviveBackup(b.q);
  });

  it("leaves no profit or loss behind a count typed wrong and typed again", async () => {
    const b = await store();
    const before = await b.lots();
    await count(b, "20");
    await count(b, "200");
    assert.deepEqual(await b.lots(), before);
    await count(b, "2000");
    await count(b, "200");
    assert.deepEqual(await b.lots(), before);
    assert.equal((await companyPnl(b.q, all)).netProfit, 0n);
    await assertBooksSurviveBackup(b.q);
  });

  it("refuses a day before the last movement, and charcoal the books never had", async () => {
    const b = await store();
    await b.sell(10, "20");
    await assert.rejects(() => count(b, "100", "2026-03-11"), code("LATER_STOCK"));
    const dars = await b.grade("dars");
    await assert.rejects(
      () => countCharcoal(b.q, { docDate: "2026-03-20", gradeId: dars, bagWeightKg: "1", counted: "5", userId: "test", role: "Admin" }),
      code("PRICE_NEEDED"),
    );
  });
});
