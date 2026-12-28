/** Goods that are put right under a count, and counts that do not fit the books any more. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { postDay } from "./daily.ts";
import type { DayBody } from "./day-rows.ts";
import { closeChecks, openMonths } from "./month-close.ts";
import { correctFirstStock, openingItems, postOpeningPage } from "./opening-stock.ts";
import { namingOldCounts, oldCounts } from "./old-counts.ts";
import {
  accountBalance,
  buyPacking,
  cancelDocument,
  correctCharcoalPurchase,
  correctPacking,
  correctWoodDelivery,
  countCharcoal,
  countPacking,
  plantAlerts,
  postCharcoalPurchase,
  postSale,
  postWoodDelivery,
  savePackingItem,
  settleWoodPile,
  startLine,
} from "./posting.ts";
import { assertBooksSurviveBackup, assertRefused, giveRates, makeTestDb } from "./test-db.ts";
import { ACCOUNTS as A } from "./types.ts";

const by = { createdBy: "test", notes: "" };

async function books() {
  const { q } = await makeTestDb();
  await giveRates(q, "150");
  await q(`update company_settings set sift_percent = 0 where id = 1`);
  const id = async (sql: string) => (await q<{ id: number }>(sql))[0]!.id;
  const supplierId = await id(`insert into suppliers (name) values ('S') returning id`);
  const customerId = await id(`insert into customers (name, customer_type) values ('B', 'Local') returning id`);
  const [lemon, mango] = [await id(`select id from wood_types where code = 'lemon'`), await id(`select id from wood_types where code = 'mango'`)];
  const gradeId = await id(`select id from charcoal_grades where code = 'guava'`);
  const itemId = (await savePackingItem(q, { name: "sack", bagTypeId: null })).id;
  const owed = { ...by, supplierId, paymentMethod: "CreditOnAccount" as const };
  const size = { gradeId, bagWeightKg: "20" };
  const wood = (day: number, weightTons: string, pricePerTon: string, more: object = {}) =>
    ({ ...owed, docDate: `2026-03-${String(day).padStart(2, "0")}`, woodTypeId: lemon, weightTons, pricePerTon, ageUnit: "WEEKS", ageValue: 3, ...more });
  const bags = (day: number, n: number, pricePerBag: string) => ({ ...owed, ...size, docDate: `2026-03-${String(day).padStart(2, "0")}`, bags: n, pricePerBag });
  const sacks = (day: number, quantity: number, totalAmount: string) => ({ ...owed, docDate: `2026-03-${String(day).padStart(2, "0")}`, itemId, quantity, totalAmount });
  return {
    q, lemon, mango, itemId, wood, bags, sacks,
    truck: async (...args: Parameters<typeof wood>) => (await postWoodDelivery(q, wood(...args))).id,
    burn: async (docDate: string, tons: string, chamberId = 1) =>
      (await startLine(q, { chamberIds: [chamberId], species: [{ woodTypeId: lemon, tons }], startDocDate: docDate, createdBy: "test" })).ids[0]!,
    sell: (docDate: string, quantityBags: number, sacksUsed = 0) =>
      postSale(q, {
        ...by, ...size, docDate, customerId, quantityBags, unitPrice: "300", amountPaid: "0", paymentMethod: "CreditOnAccount",
        packing: sacksUsed ? [{ itemId, quantity: sacksUsed }] : [],
      }),
    countWood: (docDate: string, tonsCounted: string, more: object = {}) => settleWoodPile(q, { ...by, docDate, woodTypeId: lemon, tonsCounted, ...more }),
    countBags: (docDate: string, counted: string) => countCharcoal(q, { ...size, docDate, counted, userId: "test", role: "Admin" }),
    countSacks: (docDate: string, counted: number) => countPacking(q, { docDate, itemId, counted, createdBy: "test" }),
    cancel: (kind: Parameters<typeof cancelDocument>[1]["kind"], id: number) =>
      cancelDocument(q, { kind, id, createdBy: "test", reason: "typed twice" }),
    money: (...codes: string[]) => Promise.all(codes.map((code) => accountBalance(q, code))),
    again: async () => (await oldCounts(q)).map((c) => `${c.en}, ${c.day}, ${c.gap}`),
  };
}

describe("goods put right under a count", () => {
  it("takes back wood that was typed twice, although it was burned and counted", async () => {
    const b = await books();
    await b.truck(2, "10", "1000");
    const once = await b.truck(3, "10", "1200");
    const twice = await b.truck(3, "10", "1200");
    await b.burn("2026-03-05", "16");
    await b.countWood("2026-03-10", "4");
    assert.deepEqual(await b.money(A.WoodVariance, A.WoodInventory), [12_000_00n, 4_800_00n]);

    await b.cancel("WoodDelivery", once);
    assert.deepEqual(await b.again(), []);
    // Ten tons at 1,000 and six at 1,200 are in the kiln, and four are left.
    assert.deepEqual(await b.money(A.WoodVariance, A.WoodInventory, A.WIP), [0n, 4_800_00n, 17_200_00n]);
    const [layers] = await b.q(`select sum(take_tons)::float8 as tons, sum(layer_cost)::float8 as cost from batch_wood_layers`);
    assert.deepEqual(layers, { tons: 16, cost: 17_200 });

    // Without the other one there would be less wood than he burned and counted.
    const before = await b.q(`select id, tons_remaining, value_piastres from wood_lots order by id`);
    await assertRefused(b.q, () => b.cancel("WoodDelivery", twice), "STOCK_USED", "kiln run");
    assert.deepEqual(await b.q(`select id, tons_remaining, value_piastres from wood_lots order by id`), before);
    await assertBooksSurviveBackup(b.q);
  });

  it("gives the wood of a truck that was typed late to the count that found it", async () => {
    const b = await books();
    await b.truck(2, "10", "1000");
    await b.countWood("2026-03-10", "14");
    assert.deepEqual(await b.money(A.WoodVariance, A.WoodInventory), [-4_000_00n, 14_000_00n]);
    await b.truck(8, "4", "1500");
    assert.deepEqual(await b.again(), []);
    assert.deepEqual(await b.money(A.WoodVariance, A.WoodInventory), [0n, 16_000_00n]);
    await assertBooksSurviveBackup(b.q);
  });

  it("puts a truck under its own species, and under its own day", async () => {
    const b = await books();
    const id = await b.truck(4, "10", "1000", { woodTypeId: b.mango });
    await b.truck(2, "10", "900");
    await b.countWood("2026-03-06", "20");
    await b.countWood("2026-03-06", "0", { woodTypeId: b.mango });
    const fixed = await correctWoodDelivery(b.q, id, b.wood(4, "10", "1000"));
    assert.deepEqual(await b.again(), []);
    assert.deepEqual(await b.money(A.WoodVariance, A.WoodInventory), [0n, 19_000_00n]);
    // It came on the 8th. Then the count of the 6th was wrong by ten tons.
    await correctWoodDelivery(b.q, fixed.id, b.wood(8, "10", "1000"));
    assert.deepEqual(await b.again(), ["Wood · Lemon, 2026-03-06, -10"]);
    await assertBooksSurviveBackup(b.q);
  });

  it("does the same for bags of charcoal and for empty bags", async () => {
    const b = await books();
    await postCharcoalPurchase(b.q, b.bags(5, 100, "100"));
    await postCharcoalPurchase(b.q, b.bags(6, 90, "110"));
    const twice = await postCharcoalPurchase(b.q, b.bags(6, 90, "110"));
    await buyPacking(b.q, b.sacks(5, 500, "2500"));
    const sacksTwice = await buyPacking(b.q, b.sacks(5, 500, "2500"));
    await b.sell("2026-03-08", 120, 120);
    await b.countBags("2026-03-10", "70");
    await b.countSacks("2026-03-10", 380);
    assert.deepEqual(await b.money(A.PackingMaterials, A.CharcoalInventory), [1_900_00n, 7_700_00n]);
    assert.notEqual((await b.money(A.StockCount))[0], 0n);

    await b.cancel("CharcoalPurchase", twice.id);
    await b.cancel("PackingPurchase", sacksTwice.id);
    assert.deepEqual(await b.again(), []);
    // 120 sold bags: a hundred at 100 and twenty at 110.
    assert.deepEqual(
      await b.money(A.StockCount, A.CharcoalInventory, A.PackingMaterials, A.SalesCOGS),
      [0n, 7_700_00n, 1_900_00n, 12_200_00n],
    );
    await assertBooksSurviveBackup(b.q);
  });
});

describe("a count that does not fit any more", () => {
  it("is named on Home and before the month is closed, until it is counted again", async () => {
    const b = await books();
    const id = await b.truck(2, "10", "1000");
    await b.countWood("2026-03-10", "9");
    const work = () => correctWoodDelivery(b.q, id, b.wood(2, "12", "1000"));
    const { countAgain } = await namingOldCounts(b.q, work);
    assert.deepEqual(countAgain.map(({ en, ar, day, gap }) => [en, ar, day, gap]), [["Wood · Lemon", "خشب · ليمون", "2026-03-10", "2"]]);
    const looks = async () => {
      const march = (await openMonths(b.q)).find((m) => m.code === "2026-03")!;
      const listed = (await closeChecks(b.q, march)).find((c) => c.item === "counts")!.missing;
      return [(await plantAlerts(b.q)).countAgain.map((c) => c.en), listed.map((c) => c.name?.en)];
    };
    assert.deepEqual(await looks(), [["Wood · Lemon"], ["Wood · Lemon"]]);
    // What comes and goes after that day changes nothing about it.
    await b.truck(12, "5", "1000");
    assert.deepEqual((await namingOldCounts(b.q, () => b.burn("2026-03-13", "3").then((run) => ({ run })))).countAgain, []);
    assert.deepEqual(await b.again(), ["Wood · Lemon, 2026-03-10, 2"]);
    await b.countWood("2026-03-14", "11");
    assert.deepEqual(await looks(), [[], []]);
    assert.deepEqual(await b.money(A.WoodVariance, A.WoodInventory), [3_000_00n, 11_000_00n]);
    await assertBooksSurviveBackup(b.q);
  });

  it("is named when bags were sold before it, or came right in two steps", async () => {
    const b = await books();
    const { id } = await postCharcoalPurchase(b.q, b.bags(2, 120, "100"));
    const sacks = await buyPacking(b.q, b.sacks(2, 120, "600"));
    await b.countBags("2026-03-10", "100");
    await b.countSacks("2026-03-10", 100);
    // Down to the counted number, and then up again: the loss of the count is gone by then.
    const low = await correctCharcoalPurchase(b.q, id, b.bags(2, 100, "100"));
    const lowSacks = await correctPacking(b.q, sacks.id, b.sacks(2, 100, "600"));
    assert.deepEqual(await b.again(), []);
    await correctCharcoalPurchase(b.q, low.id, b.bags(2, 110, "100"));
    await correctPacking(b.q, lowSacks.id, b.sacks(2, 110, "600"));
    assert.deepEqual(await b.again(), ["Store · Guava · 20 kg, 2026-03-10, 10", "Empty bags · sack, 2026-03-10, 10"]);
    await b.countBags("2026-03-10", "100");
    await b.countSacks("2026-03-10", 100);
    assert.deepEqual(await b.again(), []);
    assert.deepEqual(await b.money(A.CharcoalInventory), [10_000_00n]);
    await b.sell("2026-03-12", 5);
    assert.deepEqual(await b.again(), []);
    await b.sell("2026-03-09", 4);
    assert.deepEqual(await b.again(), ["Store · Guava · 20 kg, 2026-03-10, -4"]);
    await assertBooksSurviveBackup(b.q);
  });

  it("waits for wood that he was going to load that day", async () => {
    const b = await books();
    await b.truck(2, "10", "1000");
    await b.countWood("2026-03-10", "7", { tonsToLoad: "3" });
    const [waiting] = await oldCounts(b.q);
    assert.deepEqual([waiting!.gap, waiting!.waits], ["3", true]);
    assert.deepEqual((await plantAlerts(b.q)).countAgain, []);
    const { countAgain } = await namingOldCounts(b.q, () => b.burn("2026-03-10", "4").then((run) => ({ run })));
    assert.deepEqual(countAgain.map((c) => c.gap), ["-1"]);
    await assertBooksSurviveBackup(b.q);
  });

  it("is named by the page of the day, at the table where it stands", async () => {
    const b = await books();
    await b.truck(2, "10", "1000");
    await b.countWood("2026-03-10", "10");
    const body: DayBody = { loads: { rows: [{ key: "a", kiln: "3", wood: String(b.lemon), kg: "2000" }], book: "Kilns", page: "1" } };
    await b.q("begin");
    const done = await postDay(b.q, { docDate: "2026-03-09", createdBy: "test", body });
    await b.q("commit");
    assert.deepEqual(done.problems, []);
    const said = done.warnings.filter((w) => w.what === "countAgain");
    assert.deepEqual(said.map((w) => [w.section, w.count!.en, w.count!.gap]), [["counts", "Wood · Lemon", "-2"]]);
  });
});

describe("books of a program between two versions", () => {
  it("learn which wood was found before the first truck", async () => {
    const b = await books();
    const pile: DayBody = { hadWood: { rows: [{ key: "a", wood: String(b.lemon), kg: "10000", price: "2", ageUnit: "WEEKS", age: "6" }], book: "", page: "" } };
    await b.q("begin");
    assert.deepEqual((await postOpeningPage(b.q, { docDate: "2026-03-01", createdBy: "test", body: pile })).problems, []);
    await b.q("commit");
    await b.countWood("2026-03-04", "11");
    // Found again, at a price that he typed himself.
    await b.countWood("2026-03-05", "12", { pricePerTon: "700" });
    const flags = () => b.q<{ found: boolean }>(`select like_first_day as found from wood_lots order by id`);
    const right = await flags();
    assert.deepEqual(right.map((r) => r.found), [false, true, false]);
    await b.q(`update wood_lots set like_first_day = false`);
    for (const time of [1, 2]) {
      await b.q(`select plant_backfill_0024()`);
      assert.deepEqual(await flags(), right, `time ${time}`);
    }
    const [item] = await openingItems(b.q);
    await correctFirstStock(b.q, { id: item!.id, quantity: "10000", price: "3", createdBy: "test" });
    assert.deepEqual(await b.money(A.WoodInventory), [30_000_00n + 3_000_00n + 700_00n]);
    await assertBooksSurviveBackup(b.q);
  });
});
