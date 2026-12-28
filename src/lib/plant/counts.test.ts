/** A count stands: what is typed, put right or cancelled later changes what it missed or found, and not the stock. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { companyPnl } from "./company-pnl.ts";
import { type CountNews, letCountsStand, oldCounts } from "./counts.ts";
import { postDay } from "./daily.ts";
import type { DayBody } from "./day-rows.ts";
import { closeChecks } from "./close-checks.ts";
import { openMonths } from "./periods.ts";
import { correctFirstStock, openingItems, postOpeningPage } from "./opening-stock.ts";
import { closePeriod } from "./periods.ts";
import {
  accountBalance,
  buyPacking,
  cancelDocument,
  correctCharcoalPurchase,
  correctLoad,
  correctPacking,
  correctSorting,
  correctWoodDelivery,
  countCharcoal,
  countPacking,
  finishBatch,
  moveLotToPacking,
  plantAlerts,
  postCharcoalPurchase,
  postSale,
  postSortingOrder,
  postWoodDelivery,
  reopenBatch,
  savePackingItem,
  settleWoodPile,
  startLine,
} from "./posting.ts";
import { assertBooksSurviveBackup, assertRefused, giveRates, makeTestDb } from "./test-db.ts";
import { ACCOUNTS as A } from "./types.ts";

const by = { createdBy: "test", notes: "" };
/** The 5th is 5 March, and the 35th is 4 April. */
const on = (day: number) => new Date(Date.UTC(2026, 2, day)).toISOString().slice(0, 10);
const march = { from: "2026-03-01", to: "2026-03-31" };
const april = { from: "2026-04-01", to: "2026-04-30" };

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
    ({ ...owed, docDate: on(day), woodTypeId: lemon, weightTons, pricePerTon, ageUnit: "WEEKS", ageValue: 3, ...more });
  const bags = (day: number, n: number, pricePerBag: string, more: object = {}) => ({ ...owed, ...size, docDate: on(day), bags: n, pricePerBag, ...more });
  const sacks = (day: number, quantity: number, totalAmount: string) => ({ ...owed, docDate: on(day), itemId, quantity, totalAmount });
  /** As the program does it. */
  const keep = <T extends object>(work: () => Promise<T>) => letCountsStand(q, "test", work);
  return {
    q, lemon, mango, itemId, gradeId, wood, bags, sacks, keep,
    truck: async (...args: Parameters<typeof wood>) => (await keep(() => postWoodDelivery(q, wood(...args)))).id,
    buy: async (...args: Parameters<typeof bags>) => (await keep(() => postCharcoalPurchase(q, bags(...args)))).id,
    buySacks: async (...args: Parameters<typeof sacks>) => (await keep(() => buyPacking(q, sacks(...args)))).id,
    burn: async (day: number, tons: string, chamberId = 1) =>
      (await keep(() => startLine(q, { chamberIds: [chamberId], species: [{ woodTypeId: lemon, tons }], startDocDate: on(day), createdBy: "test" }))).ids[0]!,
    sell: (day: number, quantityBags: number, sacksUsed = 0) =>
      keep(() => postSale(q, {
        ...by, ...size, docDate: on(day), customerId, quantityBags, unitPrice: "300", amountPaid: "0", paymentMethod: "CreditOnAccount",
        packing: sacksUsed ? [{ itemId, quantity: sacksUsed }] : [],
      })),
    countWood: (day: number, tonsCounted: string, more: object = {}) => settleWoodPile(q, { ...by, docDate: on(day), woodTypeId: lemon, tonsCounted, ...more }),
    countBags: (day: number, counted: string) => countCharcoal(q, { ...size, docDate: on(day), counted, userId: "test", role: "Admin" }),
    countSacks: (day: number, counted: number) => countPacking(q, { docDate: on(day), itemId, counted, createdBy: "test" }),
    cancel: (kind: Parameters<typeof cancelDocument>[1]["kind"], id: number) =>
      keep(() => cancelDocument(q, { kind, id, createdBy: "test", reason: "typed twice" })),
    closeMarch: async () => closePeriod(q, { periodId: await id(`select id from fiscal_periods where code = '2026-03'`), closedBy: "test" }),
    money: (...codes: string[]) => Promise.all(codes.map((code) => accountBalance(q, code))),
    stock: async () => (await q(
      `select (select coalesce(sum(tons_remaining), 0)::float8 from wood_lots where wood_type_id = $1) as wood,
              (select coalesce(sum(bags_remaining), 0)::float8 from charcoal_lots where grade_id = $2) as bags, (select quantity from packing_items) as sacks`,
      [lemon, gradeId],
    ))[0],
    /** What the counts missed and found, by month: the loss, and what of it was put right for that month. */
    lost: async () => (await q<{ month: string; v: string }>(
      `select to_char(coalesce(e.corrects_on, e.doc_date), 'YYYY-MM') as month, sum(l.debit - l.credit)::float8::text as v
         from journal_lines l join journal_entries e on e.id = l.entry_id where l.account_code in ('${A.WoodVariance}', '${A.StockCount}')
        group by 1 having sum(l.debit - l.credit) <> 0 order by 1`,
    )).map((r) => `${r.month} ${r.v}`),
    again: async () => (await oldCounts(q)).map((c) => `${c.name.en}, ${c.day}, ${c.gap}`),
  };
}

/** "Wood · Lemon 2026-03-10: 1000 → 0" */
const told = (counts: CountNews[]) => counts.map((c) => `${c.en} ${c.day}: ${c.was} → ${c.now}${c.again ? ", count again" : ""}`);

describe("a count stands", () => {
  it("when wood was typed twice, and burned and counted since", async () => {
    const b = await books();
    await b.truck(2, "10", "1000");
    const once = await b.truck(3, "10", "1200");
    const twice = await b.truck(3, "10", "1200");
    await b.burn(5, "16");
    await b.countWood(10, "4");
    assert.deepEqual(await b.money(A.WoodVariance, A.WoodInventory), [12_000_00n, 4_800_00n]);
    assert.deepEqual(told((await b.cancel("WoodDelivery", once)).counts), ["Wood · Lemon 2026-03-10: -10000 → 0"]);
    // Ten tons at 1,000 and six at 1,200 are in the kiln, and four are left.
    assert.deepEqual(await b.money(A.WoodVariance, A.WoodInventory, A.WIP), [0n, 4_800_00n, 17_200_00n]);
    // Without the other one too, the count found the ten tons that he burned and saw.
    assert.deepEqual(told((await b.cancel("WoodDelivery", twice)).counts), ["Wood · Lemon 2026-03-10: 0 → 10000"]);
    assert.deepEqual(await b.money(A.WoodVariance, A.WoodInventory, A.WIP), [-10_000_00n, 4_000_00n, 16_000_00n]);
    assert.deepEqual([await b.again(), (await b.stock())!.wood], [[], 4]);
    await assertBooksSurviveBackup(b.q);
  });

  it("when a truck is typed late, and the count found its wood", async () => {
    const b = await books();
    await b.truck(2, "10", "1000");
    await b.countWood(10, "14");
    await b.burn(12, "13");
    assert.deepEqual(await b.money(A.WoodVariance, A.WoodInventory, A.WIP), [-4_000_00n, 1_000_00n, 13_000_00n]);
    const late = await b.truck(8, "4", "1500");
    assert.deepEqual(await b.money(A.WoodVariance, A.WoodInventory, A.WIP), [0n, 1_500_00n, 14_500_00n]);
    // It was a mistake, and the books are as before.
    await b.cancel("WoodDelivery", late);
    assert.deepEqual(await b.money(A.WoodVariance, A.WoodInventory, A.WIP), [-4_000_00n, 1_000_00n, 13_000_00n]);
    await assertBooksSurviveBackup(b.q);
  });

  it("when a truck was another species, or came on another day", async () => {
    const b = await books();
    const id = await b.truck(4, "10", "1000", { woodTypeId: b.mango });
    await b.truck(2, "10", "900");
    await b.countWood(6, "20");
    await b.countWood(6, "0", { woodTypeId: b.mango });
    const fixed = await correctWoodDelivery(b.q, id, b.wood(4, "10", "1000"));
    assert.deepEqual([await b.lost(), await b.money(A.WoodInventory)], [[], [19_000_00n]]);
    // It came on the 8th. Then the count of the 6th found other wood, like that of the truck before it.
    await correctWoodDelivery(b.q, fixed.id, b.wood(8, "10", "1000"));
    assert.deepEqual([await b.lost(), await b.money(A.WoodInventory), await b.again()], [["2026-03 -9000"], [28_000_00n], []]);
    await assertBooksSurviveBackup(b.q);
  });

  it("when kilns burned a truck before the day it really came", async () => {
    const b = await books();
    await b.truck(2, "10", "900", { ageValue: 1 });
    const id = await b.truck(4, "10", "1000", { ageValue: 9 });
    const run = await b.burn(5, "8");
    // The kiln took the oldest wood. On that day there was only the other truck.
    await correctWoodDelivery(b.q, id, b.wood(7, "10", "1000", { ageValue: 9 }));
    assert.deepEqual(await b.money(A.WIP, A.WoodInventory), [7_200_00n, 11_800_00n]);
    await b.burn(6, "2", 2);
    const [other] = await b.q<{ id: number }>(`select id from wood_deliveries where reversed_on is null order by id limit 1`);
    await assertRefused(b.q, () => correctWoodDelivery(b.q, other!.id, b.wood(7, "10", "900", { ageValue: 1 })), "INVALID_DATE", `kiln run ${run} on 2026-03-05`);
    await assertBooksSurviveBackup(b.q);
  });

  it("in the month of the first count since then, and the counts after it stay as they are", async () => {
    for (const closed of [false, true]) {
      const b = await books();
      // 10 tons, 100 bags and 100 sacks came, and more was typed. The first counts fit, and the second ones miss something.
      const wood = await b.truck(2, "12", "1000");
      const bags = await b.buy(2, 120, "100");
      const sacks = await b.buySacks(2, 120, "1200");
      await b.burn(5, "4");
      await b.countWood(31, "8");
      await b.countBags(31, "120");
      await b.countSacks(31, 120);
      await b.burn(33, "3", 2);
      await b.countWood(34, "3");
      await b.countBags(34, "104");
      await b.countSacks(34, 90);
      assert.deepEqual(await b.lost(), ["2026-04 3900"]);
      if (closed) await b.closeMarch();
      const profit = async () => [await companyPnl(b.q, march), await companyPnl(b.q, april)].map((p) => [p.operatingProfit, p.corrections]);
      const before = await profit();
      await b.keep(() => correctWoodDelivery(b.q, wood, b.wood(2, "10", "1000")));
      await b.keep(() => correctCharcoalPurchase(b.q, bags, b.bags(2, 100, "100")));
      await b.keep(() => correctPacking(b.q, sacks, b.sacks(2, 100, "1000")));
      // March found two tons, 20 bags and 20 sacks.
      assert.deepEqual([await b.lost(), await b.again()], [["2026-03 -4200", "2026-04 3900"], []]);
      const [own, right] = [before[1]![0]!, 4_200_00n];
      assert.deepEqual(await profit(), closed ? [before[0], [own, right]] : [[before[0]![0]! + right, 0n], [own, 0n]]);
      assert.deepEqual(await b.stock(), { wood: 3, bags: 104, sacks: 90 });
      await assertBooksSurviveBackup(b.q);
    }
  });

  it("when bags of charcoal and empty bags were typed twice, or came on another day", async () => {
    const b = await books();
    await b.buy(5, 100, "100");
    await b.buy(6, 90, "110");
    const twice = await b.buy(6, 90, "110");
    await b.buySacks(5, 500, "2500");
    const sacksTwice = await b.buySacks(5, 500, "2500");
    await b.sell(8, 120, 120);
    await b.countBags(10, "70");
    await b.countSacks(10, 380);
    await b.cancel("CharcoalPurchase", twice);
    await b.cancel("PackingPurchase", sacksTwice);
    // 120 sold bags: a hundred at 100 and twenty at 110.
    const right = [[], 7_700_00n, 1_900_00n, 12_200_00n];
    const now = async () => [await b.lost(), ...(await b.money(A.CharcoalInventory, A.PackingMaterials, A.SalesCOGS))];
    assert.deepEqual(await now(), right);
    // Ten bags and ten sacks of the 9th are typed with the 15th. One count finds them, and the next one misses them.
    await b.countBags(10, "80");
    await b.countSacks(10, 390);
    const [bags, sacks] = [await b.buy(15, 10, "110"), await b.buySacks(15, 10, "50")];
    await b.countBags(20, "80");
    await b.countSacks(20, 390);
    const typed = await b.keep(() => correctCharcoalPurchase(b.q, bags, b.bags(9, 10, "110")));
    assert.deepEqual(told(typed.counts), ["Store · Guava · 20 kg 2026-03-10: 10 → 0", "Store · Guava · 20 kg 2026-03-20: -10 → 0"]);
    const shelf = await b.keep(() => correctPacking(b.q, sacks, b.sacks(9, 10, "50")));
    assert.deepEqual(told(shelf.counts), ["Empty bags · sack 2026-03-10: 10 → 0", "Empty bags · sack 2026-03-20: -10 → 0"]);
    assert.deepEqual(await now(), [[], 8_800_00n, 1_950_00n, 12_200_00n]);
    await assertBooksSurviveBackup(b.q);
  });

  it("when goods of a closed month came in the next one, after the count", async () => {
    const b = await books();
    const [wood, bags, sacks] = [await b.truck(20, "10", "1000"), await b.buy(20, 100, "100"), await b.buySacks(20, 150, "1500")];
    await b.countWood(31, "0");
    await b.countBags(31, "0");
    await b.countSacks(31, 0);
    await b.closeMarch();
    assert.deepEqual(await b.lost(), ["2026-03 21500"]);
    await b.keep(() => correctWoodDelivery(b.q, wood, b.wood(38, "10", "1000")));
    await b.keep(() => correctCharcoalPurchase(b.q, bags, b.bags(38, 100, "100")));
    await b.keep(() => correctPacking(b.q, sacks, b.sacks(38, 150, "1500")));
    assert.deepEqual([await b.lost(), await b.stock(), await b.again()], [[], { wood: 10, bags: 100, sacks: 150 }, []]);
    assert.deepEqual(await b.money(A.WoodInventory, A.CharcoalInventory, A.PackingMaterials), [10_000_00n, 10_000_00n, 1_500_00n]);
    await assertBooksSurviveBackup(b.q);
  });

  it("for a load and a sorting order of a closed month, which keep their day when they are put right", async () => {
    /** On 30 March 5 tons went in kiln 2, and 30 bags were sorted. Or he typed it wrong, and sees it in April. */
    const month = async (wrong: boolean) => {
      const b = await books();
      await b.truck(2, "10", "1000");
      const [lot] = await b.q<{ id: number }>(`select id from charcoal_lots where purchase_id = $1`, [await b.buy(2, 100, "100")]);
      const [natural] = await b.q<{ id: number }>(`select id from charcoal_grades where code = 'natural'`);
      const order = (bags: number, lump: string) =>
        ({ ...by, docDate: on(30), inputs: [{ lotId: lot!.id, bags }], kilos: { natural: lump, dars: "120", sinn: "36", turaab: "24" } });
      const batchId = await b.burn(30, wrong ? "6" : "5", wrong ? 1 : 2);
      const { id } = await b.keep(() => postSortingOrder(b.q, wrong ? order(40, "560") : order(30, "420")));
      await b.countWood(31, "5");
      await b.countBags(31, "69");
      await countCharcoal(b.q, { docDate: on(31), gradeId: natural!.id, bagWeightKg: "1", counted: "415", userId: "test", role: "Admin" });
      await b.closeMarch();
      if (wrong) {
        const species = [{ woodTypeId: b.lemon, tons: "5" }];
        const load = await b.keep(() => correctLoad(b.q, { batchId, chamberId: 2, species, startDocDate: on(30), createdBy: "test" }));
        assert.deepEqual(told(load.counts), ["Wood · Lemon 2026-03-31: 1000 → 0"]);
        const sorted = await b.keep(() => correctSorting(b.q, id, order(30, "420")));
        assert.deepEqual(told(sorted.counts), ["Store · Guava · 20 kg 2026-03-31: 9 → -1", "Store · Lump charcoal 2026-03-31: -145 → -5"]);
        assert.deepEqual(await b.q(`select doc_date::text as day, replaces_id from preparation_batches where status = 'Closed'`), [{ day: on(30), replaces_id: id }]);
      }
      await assertBooksSurviveBackup(b.q);
      return { lost: await b.lost(), stock: await b.stock(), again: await b.again(), money: await b.money(A.WoodInventory, A.WIP, A.CharcoalInventory) };
    };
    const right = await month(false);
    assert.deepEqual(right.stock, { wood: 5, bags: 69, sacks: 0 });
    assert.deepEqual(await month(true), right);
  });

  it("for goods that nobody used, however often they were counted", async () => {
    const b = await books();
    await b.buy(2, 100, "100");
    const twice = await b.buy(2, 100, "100");
    await b.countBags(31, "98");
    await b.countBags(40, "97");
    await b.cancel("CharcoalPurchase", twice);
    assert.deepEqual([await b.lost(), (await b.stock())!.bags], [["2026-03 200", "2026-04 100"], 97]);
    // The only truck never came. The second count found a little wood all the same.
    const only = await b.truck(2, "10", "1000");
    await b.countWood(31, "0");
    await b.countWood(40, "0.4");
    await b.cancel("WoodDelivery", only);
    assert.deepEqual([await b.lost(), (await b.stock())!.wood, await b.again()], [["2026-03 200", "2026-04 -300"], 0.4, []]);
    await assertBooksSurviveBackup(b.q);
  });

  it("when more empty bags came than he typed, and all of them were used", async () => {
    const b = await books();
    await b.buy(2, 10, "100");
    const id = await b.buySacks(2, 500, "2500");
    await b.countSacks(5, 520);
    await b.sell(6, 1, 520);
    await b.keep(() => correctPacking(b.q, id, b.sacks(2, 520, "2600")));
    assert.deepEqual([await b.lost(), await b.stock(), await b.money(A.PackingMaterials, A.SellingCosts)], [[], { wood: 0, bags: 9, sacks: 0 }, [0n, 2_600_00n]]);
    // Fewer than were used before anybody counted cannot be.
    const few = await b.buySacks(10, 100, "500");
    await b.sell(11, 1, 90);
    await assertRefused(b.q, () => correctPacking(b.q, few, b.sacks(10, 80, "400")), "STOCK_USED", "90 of these bags were already used");
    // They can after a count. The ones that it still misses are lost in the month of the count.
    const typed = await b.buySacks(12, 50, "250");
    await b.countSacks(33, 22);
    await b.keep(() => correctPacking(b.q, typed, b.sacks(12, 23, "115")));
    assert.deepEqual([await b.lost(), (await b.stock())!.sacks, await b.money(A.PackingMaterials)], [["2026-04 55"], 22, [110_00n]]);
    await assertBooksSurviveBackup(b.q);
  });

  it("for sales and loads that are typed late, also when nothing was left", async () => {
    const b = await books();
    await b.truck(2, "10", "1000");
    await b.buy(2, 30, "100");
    await b.buySacks(2, 40, "200");
    await b.countWood(10, "0");
    await b.countBags(10, "0");
    await b.countSacks(10, 10);
    assert.deepEqual(await b.lost(), ["2026-03 13150"]);
    // 20 bags in 25 sacks and 9 tons went before the count, and he finds the papers now.
    assert.deepEqual(told((await b.sell(8, 20, 25)).counts), ["Store · Guava · 20 kg 2026-03-10: -30 → -10", "Empty bags · sack 2026-03-10: -30 → -5"]);
    await b.burn(7, "9");
    assert.deepEqual([await b.lost(), await b.stock(), await b.again()], [["2026-03 2025"], { wood: 0, bags: 0, sacks: 10 }, []]);
    // More than there was on that day is another mistake.
    await assertRefused(b.q, () => b.sell(8, 11), "INSUFFICIENT_BAGS");
    await assertRefused(b.q, () => b.burn(8, "2", 2), "INSUFFICIENT_WOOD", "1000 kg are missing");
    await assertBooksSurviveBackup(b.q);
  });

  it("through a kiln that is opened again, and a sorting order that is taken back", async () => {
    const b = await books();
    await b.truck(2, "10", "1000");
    const run = await b.burn(3, "10");
    const bagTypeId = (await b.q<{ id: number }>(`select id from bag_types where weight_kg = 20 order by id limit 1`))[0]!.id;
    const raw = (await b.q<{ id: number }>(`select id from charcoal_grades where code = 'lemon'`))[0]!.id;
    const finish = () => b.keep(() => finishBatch(b.q, { batchId: run, totalBags: 60, bagTypeId, endDocDate: on(9), closedBy: "test" }));
    await finish();
    await countCharcoal(b.q, { gradeId: raw, bagWeightKg: "20", docDate: on(10), counted: "57", userId: "test", role: "Admin" });
    const lost = await b.lost();
    await b.keep(async () => (await reopenBatch(b.q, { batchId: run, reason: "A cost", userId: "test" }), {}));
    // The bags come back when it is finished, so there is nothing to count.
    assert.deepEqual((await plantAlerts(b.q)).countAgain, []);
    assert.deepEqual(told((await finish()).counts), ["Store · Lemon · 20 kg 2026-03-10: 0 → -3"]);
    assert.deepEqual([await b.lost(), await b.again()], [lost, []]);
    // Bags that came after the count are sorted, and the order is taken back.
    const [lot] = await b.q<{ id: number }>(`select id from charcoal_lots where purchase_id = $1`, [await b.buy(12, 50, "100", { gradeId: raw })]);
    const order = await b.keep(() => postSortingOrder(b.q, {
      ...by, docDate: on(13), inputs: [{ lotId: lot!.id, bags: 20 }], kilos: { natural: "350", dars: "30", sinn: "15", turaab: "5" },
    }));
    assert.deepEqual([order.counts, (await b.cancel("Sorting", order.id)).counts, await b.again()], [[], [], []]);
    await assertBooksSurviveBackup(b.q);
  });

  it("when a lot is moved to the empty bags, and more of it comes back", async () => {
    const b = await books();
    const [lot] = await b.q<{ id: number }>(`select id from charcoal_lots where purchase_id = $1`, [await b.buy(2, 100, "5")]);
    const sold = await b.sell(3, 40);
    const move = () => b.keep(() => moveLotToPacking(b.q, { lotId: lot!.id, itemId: b.itemId, docDate: on(4), createdBy: "test" }));
    await move();
    await b.cancel("Sale", sold.id);
    await move();
    assert.deepEqual([await b.stock(), await b.money(A.PackingMaterials)], [{ wood: 0, bags: 0, sacks: 100 }, [500_00n]]);
    await assertBooksSurviveBackup(b.q);
  });

  it("on the page of a day, with the loads that were typed beside it", async () => {
    const b = await books();
    await b.truck(2, "10", "1000");
    const page = (rows: Record<string, string>[]) => ({ rows: rows.map((row, i) => ({ key: String(i), ...row })), book: "", page: "" });
    const post = async (day: number, body: DayBody) => {
      await b.q("begin");
      const done = await postDay(b.q, { docDate: on(day), createdBy: "test", body });
      await b.q("commit");
      assert.deepEqual(done.problems, []);
      return done.warnings.filter((w) => w.count).map((w) => `${w.section} ${told([w.count!])[0]}`);
    };
    // 10 tons came on the 8th, and he forgot them. The count finds nine, after a load of three.
    const lemon = String(b.lemon);
    assert.deepEqual(await post(10, { loads: page([{ kiln: "3", wood: lemon, kg: "3000" }]), counts: page([{ what: `wood:${lemon}`, counted: "16000" }]) }), []);
    assert.deepEqual(await b.lost(), ["2026-03 -9000"]);
    const supplier = String((await b.q<{ id: number }>(`select id from suppliers`))[0]!.id);
    const wood = page([{ supplier, wood: lemon, kg: "10000", price: "1", ageUnit: "NOW" }]);
    assert.deepEqual(await post(8, { wood }), ["counts Wood · Lemon 2026-03-10: 9000 → -1000"]);
    assert.deepEqual([await b.lost(), (await b.stock())!.wood, await b.again()], [["2026-03 1000"], 16, []]);
    await assertBooksSurviveBackup(b.q);
  });
});

describe("a count that does not fit any more", () => {
  it("is named on Home and before the month is closed, until it is counted again", async () => {
    const b = await books();
    await b.truck(2, "6", "1000");
    await b.countWood(10, "6");
    const id = await b.truck(12, "10", "1000");
    await b.burn(13, "14");
    // It cannot have come before the count: 16 tons would have been there, he saw six, and burned 14 since.
    const { counts } = await b.keep(() => correctWoodDelivery(b.q, id, b.wood(8, "10", "1000")));
    assert.deepEqual(told(counts), ["Wood · Lemon 2026-03-10: 0 → -2000, count again"]);
    const looks = async () => {
      const month = (await openMonths(b.q)).find((m) => m.code === "2026-03")!;
      const listed = (await closeChecks(b.q, month)).find((c) => c.item === "counts")!.missing;
      return [(await plantAlerts(b.q)).countAgain.map((c) => c.en), listed.map((c) => c.name?.en)];
    };
    assert.deepEqual(await looks(), [["Wood · Lemon"], ["Wood · Lemon"]]);
    await b.countWood(14, "0");
    assert.deepEqual(await looks(), [[], []]);
    await assertBooksSurviveBackup(b.q);
  });

  it("waits for wood that he was going to load that day", async () => {
    const b = await books();
    await b.truck(2, "10", "1000");
    await b.countWood(10, "7", { tonsToLoad: "3" });
    assert.deepEqual((await oldCounts(b.q)).map((c) => [c.gap, c.toLoad]), [[0n, 3_0000n]]);
    assert.deepEqual((await plantAlerts(b.q)).countAgain, []);
    // One ton more than he said. That one was there too.
    await b.burn(10, "4");
    assert.deepEqual([await b.again(), await b.lost(), (await b.stock())!.wood], [[], ["2026-03 -1000"], 7]);
    await assertBooksSurviveBackup(b.q);
  });
});

describe("books of a program between two versions", () => {
  it("learn which wood was found before the first truck", async () => {
    const b = await books();
    const pile: DayBody = { hadWood: { rows: [{ key: "a", wood: String(b.lemon), kg: "10000", price: "2", ageUnit: "WEEKS", age: "6" }], book: "", page: "" } };
    await b.q("begin");
    assert.deepEqual((await postOpeningPage(b.q, { docDate: "2026-03-01", createdBy: "test", body: pile })).problems, []);
    await b.q("commit");
    await b.countWood(4, "11");
    // Found again, at a price that he typed himself.
    await b.countWood(5, "12", { pricePerTon: "700" });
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
