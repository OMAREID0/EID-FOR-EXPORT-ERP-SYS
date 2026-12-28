/**
 * Everyday mistakes, each in two sets of books: typed right from the start, and put right later. The
 * stock, the balances and every month have to be the same, and nothing has to be counted again.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { letCountsStand, oldCounts } from "./counts.ts";
import { postDay } from "./daily.ts";
import type { DayBody } from "./day-rows.ts";
import { runStructuralChecks } from "./invariants.ts";
import { correctFirstStock, openingItems, postOpeningPage } from "./opening-stock.ts";
import { closePeriod } from "./periods.ts";
import {
  buyPacking,
  cancelDocument,
  correctCharcoalPurchase,
  correctLoad,
  correctPacking,
  correctPlain,
  correctSale,
  correctSorting,
  countCharcoal,
  countPacking,
  createContainer,
  daysToOffer,
  finishBatch,
  packContainerBags,
  postCharcoalPurchase,
  postSale,
  postSortingOrder,
  postWoodDelivery,
  previewCloseBatch,
  previewContainerTake,
  previewWoodConsume,
  reopenBatch,
  replacePackLines,
  savePackingItem,
  settleWoodPile,
  shipContainer,
  startLine,
  unshipContainer,
} from "./posting.ts";
import { assertBooksSurviveBackup, assertRefused, giveRates, makeTestDb } from "./test-db.ts";

const by = { createdBy: "test", notes: "" };
/** The 5th is 5 March, and the 35th is 4 April. */
const on = (day: number) => new Date(Date.UTC(2026, 2, day)).toISOString().slice(0, 10);
const page = (...rows: Record<string, string>[]) => ({ rows: rows.map((row, i) => ({ key: String(i), ...row })), book: "", page: "" });
/** Every document rounds to a piastre. */
const ROUNDING = 5;

async function books() {
  const { q } = await makeTestDb();
  await giveRates(q, "150");
  await q(`update company_settings set sift_percent = 0 where id = 1`);
  const id = async (sql: string) => (await q<{ id: number }>(sql))[0]!.id;
  const supplierId = await id(`insert into suppliers (name) values ('S') returning id`);
  const customerId = await id(`insert into customers (name, customer_type) values ('B', 'Export') returning id`);
  const [lemon, bag] = [await id(`select id from wood_types where code = 'lemon'`), await id(`select id from bag_types where weight_kg = 20 order by id limit 1`)];
  const grade = (code: string) => id(`select id from charcoal_grades where code = '${code}'`);
  const [guava, made, lump, dust] = [await grade("guava"), await grade("lemon"), await grade("natural"), await grade("fines")];
  const itemId = (await savePackingItem(q, { name: "sack", bagTypeId: null })).id;
  const owed = { ...by, supplierId, paymentMethod: "CreditOnAccount" as const };
  /** As the program does it: all of it, or nothing. */
  const keep = async <T extends object>(work: () => Promise<T>) => {
    await q("begin");
    try {
      const done = await letCountsStand(q, "test", work);
      await q("commit");
      return done;
    } catch (e) {
      await q("rollback");
      throw e;
    }
  };
  const pack = (quantity: number) => (quantity ? [{ itemId, quantity }] : []);
  const lines = (bags: number) => [{ packSizeKg: "5.000", bags, unitPrice: "3", gradeId: lump }];
  return {
    q, lemon, bag, itemId, guava, made, lump, dust, keep, pack, lines,
    truck: (day: number, weightTons: string, pricePerTon = "1000") =>
      keep(() => postWoodDelivery(q, { ...owed, docDate: on(day), woodTypeId: lemon, weightTons, pricePerTon, ageUnit: "WEEKS", ageValue: 3 })),
    buy: (day: number, bags: number, pricePerBag = "100") =>
      keep(() => postCharcoalPurchase(q, { ...owed, docDate: on(day), gradeId: guava, bagWeightKg: "20", bags, pricePerBag })),
    /** The price of a purchase was typed wrong. */
    price: ({ id }: { id: number }, day: number, bags: number, pricePerBag: string) =>
      keep(() => correctCharcoalPurchase(q, id, { ...owed, docDate: on(day), gradeId: guava, bagWeightKg: "20", bags, pricePerBag })),
    buySacks: (day: number, quantity: number, each = 5) =>
      keep(() => buyPacking(q, { ...owed, docDate: on(day), itemId, quantity, totalAmount: String(quantity * each) })),
    burn: async (day: number, tons: string, kiln = 1) =>
      (await keep(() => startLine(q, { chamberIds: [kiln], species: [{ woodTypeId: lemon, tons }], startDocDate: on(day), createdBy: "test" }))).ids[0]!,
    finish: (batchId: number, day: number, totalBags: number, sacks = 0) =>
      keep(() => finishBatch(q, { batchId, totalBags, bagTypeId: bag, endDocDate: on(day), closedBy: "test", packing: pack(sacks) })),
    /** The load of a run was typed wrong. */
    load: (batchId: number, day: number, tons: string, chamberId: number) =>
      keep(() => correctLoad(q, { batchId, chamberId, species: [{ woodTypeId: lemon, tons }], startDocDate: on(day), createdBy: "test" })),
    reopen: (batchId: number) => keep(async () => ((await reopenBatch(q, { batchId, reason: "Typed wrong", userId: "test" })), {})),
    sold: (day: number, quantityBags: number, sacks = 0, gradeId = guava) => ({
      ...by, docDate: on(day), customerId, gradeId, bagWeightKg: "20", quantityBags, unitPrice: "300", amountPaid: "0",
      paymentMethod: "CreditOnAccount" as const, packing: pack(sacks),
    }),
    sell(...sale: Parameters<typeof this.sold>) {
      return keep(() => postSale(q, this.sold(...sale)));
    },
    /** 20 kg of guava a bag. */
    sorted: async (day: number, purchase: number, bags: number) => {
      const lotId = await id(`select id from charcoal_lots where purchase_id = ${purchase}`);
      const kilos = { natural: String(14 * bags), dars: String(4 * bags), sinn: String(bags), turaab: String(bags) };
      return { ...by, docDate: on(day), inputs: [{ lotId, bags }], kilos };
    },
    async sort(...order: Parameters<typeof this.sorted>) {
      const args = await this.sorted(...order);
      return keep(() => postSortingOrder(q, args));
    },
    container: async (day: number, bags: number) =>
      (await keep(() => createContainer(q, {
        ...by, customerId, docDate: on(day), containerNo: "", containerType: "20'", sealNo: "", booking: "", vesselBl: "", loadingPort: "",
        dischargePort: "", incoterm: "FOB", laborNotes: "", currency: "USD", lines: lines(bags),
      }))).id,
    ship: (shipmentId: number, day: number) => keep(() => shipContainer(q, { shipmentId, shipDate: on(day), createdBy: "test" })),
    unship: (shipmentId: number) => keep(async () => ((await unshipContainer(q, { shipmentId, createdBy: "test" })), {})),
    day: (day: number, body: DayBody) => keep(async () => {
      const done = await postDay(q, { docDate: on(day), createdBy: "test", body });
      assert.deepEqual(done.problems, []);
      return done;
    }),
    firstDay: (body: DayBody) => keep(async () => {
      const done = await postOpeningPage(q, { docDate: on(1), createdBy: "test", body });
      assert.deepEqual(done.problems, []);
      return done;
    }),
    countWood: (day: number, tonsCounted: string, tonsToLoad = "0") => settleWoodPile(q, { ...by, docDate: on(day), woodTypeId: lemon, tonsCounted, tonsToLoad }),
    countBags: (day: number, counted: string, gradeId = guava) =>
      countCharcoal(q, { docDate: on(day), gradeId, bagWeightKg: gradeId === lump ? "1" : "20", counted, userId: "test", role: "Admin" }),
    countSacks: (day: number, counted: number) => countPacking(q, { docDate: on(day), itemId, counted, createdBy: "test" }),
    cancel: (kind: Parameters<typeof cancelDocument>[1]["kind"], { id }: { id: number }) =>
      keep(() => cancelDocument(q, { kind, id, createdBy: "test", reason: "Typed twice" })),
    closeMarch: async () => closePeriod(q, { periodId: await id(`select id from fiscal_periods where code = '2026-03'`), closedBy: "test" }),
  };
}
type Books = Awaited<ReturnType<typeof books>>;

/** What is left of everything, the balances, and what every month earned and lost, in piastres. */
async function figures(b: Books): Promise<Record<string, number>> {
  const rows = await b.q<{ of: string; v: number }>(
    `select 'wood ' || wood_type_id as of, sum(tons_remaining)::float8 * 1000 as v from wood_lots group by 1
      union all select 'coal ' || grade_id || ' ' || bag_weight_kg, sum(bags_remaining)::float8 * 1000 from charcoal_lots group by 1
      union all select 'sacks ' || id, quantity * 1000 from packing_items
      union all select case when a.report_class = 'balance' then '' else to_char(coalesce(e.corrects_on, e.doc_date), 'YYYY-MM ') end || l.account_code,
                       (sum(l.debit - l.credit) * 100)::float8
                  from journal_lines l join journal_entries e on e.id = l.entry_id join accounts a on a.code = l.account_code group by 1`,
  );
  return Object.fromEntries(rows.map((r) => [r.of, r.v]));
}

const sacksHad = (quantity: string): DayBody => ({ hadSacks: page({ name: "sack", quantity, total: String(Number(quantity) * 5) }) });

/** What he did. In the second set of books `right` is false. */
const STORIES: Record<string, (b: Books, right: boolean) => Promise<unknown>> = {
  "a load of the day of the count, typed after it": async (b, right) => {
    await b.truck(2, "10");
    if (right) await b.burn(10, "9");
    await b.countWood(10, "1");
    if (!right) await b.burn(10, "9");
  },
  "a sale in empty bags of the day of the count, typed after it": async (b, right) => {
    await b.buy(2, 100);
    await b.buySacks(2, 100);
    if (right) await b.sell(10, 90, 90);
    await b.countBags(10, "10");
    await b.countSacks(10, 10);
    if (!right) await b.sell(10, 90, 90);
  },
  "a kiln that was finished with too many bags, and opened again after the empty ones were counted that evening": async (b, right) => {
    await b.truck(2, "10");
    await b.buySacks(2, 100);
    const run = await b.burn(3, "10");
    await b.finish(run, 10, right ? 90 : 95, right ? 90 : 95);
    await b.countSacks(10, 5);
    if (right) return;
    await b.reopen(run);
    await b.finish(run, 10, 90, 90);
  },
  "sorting from before the count, typed when newer bags at another price are in the store": async (b, right) => {
    const sorted: DayBody = { sorted: page({ raw: `${b.guava}:20.000`, bags: "80", natural: "1120", dars: "320", sinn: "80", turaab: "80" }) };
    await b.buy(2, 100);
    if (right) await b.day(5, sorted);
    await b.countBags(10, "15");
    await b.buy(12, 100, "150");
    if (!right) await b.day(5, sorted);
  },
  "a sale from before the count, typed in the next month, when newer bags at another price are in the store": async (b, right) => {
    await b.buy(2, 60);
    await b.buy(4, 60, "120");
    if (right) await b.sell(25, 70);
    await b.countBags(31, "45");
    await b.buy(33, 100, "150");
    if (!right) await b.sell(25, 70);
  },
  "a load from before the count, typed after a truck at another price came": async (b, right) => {
    await b.truck(2, "5");
    await b.truck(3, "5", "1200");
    if (right) await b.burn(25, "6");
    await b.countWood(31, "3");
    await b.truck(33, "10", "1500");
    if (!right) await b.burn(25, "6");
  },
  "a load that the count waited for, typed with the day before it": async (b, right) => {
    await b.truck(2, "10");
    if (right) await b.burn(9, "3");
    await (right ? b.countWood(10, "7") : b.countWood(10, "7", "3"));
    if (!right) await b.burn(9, "3");
  },
  "a load whose kiln was typed wrong, while the count waits for another one": async (b, right) => {
    await b.truck(2, "20");
    await b.countWood(10, "12", "8");
    const run = await b.burn(10, "3", right ? 1 : 2);
    if (!right) await b.load(run, 10, "3", 1);
    assert.deepEqual((await oldCounts(b.q)).map((c) => [c.toLoad, c.gap]), [[50000n, 0n]]);
    await b.burn(10, "5", 3);
  },
  "two kilns opened again at once to correct their loads, when the charcoal of both was counted": async (b, right) => {
    await b.truck(2, "30");
    const tons = right ? "9" : "10";
    const march = await b.burn(3, tons, 1);
    await b.finish(march, 8, 60);
    await b.countBags(31, "55", b.made);
    const april = await b.burn(33, tons, 2);
    await b.finish(april, 40, 60);
    await b.countBags(50, "108", b.made);
    if (right) return;
    await b.reopen(march);
    await b.reopen(april);
    await b.load(march, 3, "9", 1);
    await b.load(april, 33, "9", 2);
    await b.finish(march, 8, 60);
    await b.finish(april, 40, 60);
  },
  "a sale typed late while a run is open again": async (b, right) => {
    await b.truck(2, "20");
    await b.finish(await b.burn(3, "10"), 8, 60);
    if (right) await b.sell(10, 10, 0, b.made);
    await b.countBags(12, "50", b.made);
    const run = await b.burn(13, "10", 2);
    await b.finish(run, 28, right ? 60 : 65);
    await b.countBags(36, "110", b.made);
    if (right) return;
    await b.reopen(run);
    await b.sell(10, 10, 0, b.made);
    await b.finish(run, 28, 60);
  },
  "a sale that moves over a count, when all the bags of that day were sold since": async (b, right) => {
    await b.buy(2, 60);
    const early = right ? null : await b.sell(13, 10);
    await b.countBags(15, "60");
    await b.buy(16, 50);
    if (right) await b.sell(18, 10);
    await b.countBags(19, "98");
    await b.sell(20, 70);
    await b.closeMarch();
    if (early) await b.keep(() => correctSale(b.q, early.id, b.sold(18, 10)));
  },
  "a sorting order that moves over a count, when all the bags of that day were sold since": async (b, right) => {
    const { id } = await b.buy(2, 60);
    const early = right ? null : await b.sort(13, id, 10);
    await b.countBags(15, "60");
    await b.buy(16, 50);
    if (right) await b.sort(18, id, 10);
    await b.countBags(19, "98");
    await b.sell(20, 70);
    await b.closeMarch();
    if (!early) return;
    const later = await b.sorted(18, id, 10);
    await b.keep(() => correctSorting(b.q, early.id, later));
  },
  "a sorting order that was typed twice, what it made was counted, and then the price of the raw bags changed": async (b, right) => {
    const bought = await b.buy(2, 100, right ? "150" : "100");
    const twice = right ? null : await b.sort(5, bought.id, 30);
    await b.sort(5, bought.id, 30);
    await b.countBags(10, "68");
    await b.countBags(10, "415", b.lump);
    if (!twice) return;
    await b.price(bought, 2, 100, "150");
    await b.cancel("Sorting", twice);
  },
  "a sale that lost a part as dust, typed twice, the dust was counted, and then the price of the bags changed": async (b, right) => {
    await b.q(`update company_settings set sift_percent = 15 where id = 1`);
    const bought = await b.buy(2, 100, right ? "150" : "100");
    await b.sell(4, 20);
    const twice = right ? null : await b.sell(5, 40);
    await b.sell(5, 40);
    await b.countBags(10, "80");
    await b.countBags(10, "3", b.dust);
    if (!twice) return;
    await b.price(bought, 2, 100, "150");
    await b.cancel("Sale", twice);
  },
  "a purchase typed late, after a count that was typed twice, when the bags are sold": async (b, right) => {
    await b.buy(2, 100);
    if (right) await b.buy(8, 10);
    else await b.countBags(10, "130");
    await b.countBags(10, "110");
    await b.sell(12, 90);
    if (!right) await b.buy(8, 10);
  },
  "a container that left before the count, taken back after it, and gone on another day": async (b, right) => {
    await b.sort(3, (await b.buy(2, 100)).id, 100);
    const box = await b.container(4, 200);
    if (!right) await b.ship(box, 5);
    await b.countBags(10, right ? "1390" : "390", b.lump);
    if (!right) {
      await b.countBags(10, "1390", b.lump);
      await b.unship(box);
    }
    await b.ship(box, 12);
    await b.countBags(20, "390", b.lump);
  },
  "a kiln and a sale with empty bags, typed in the next month, when dearer ones came and were used": async (b, right) => {
    await b.truck(2, "10");
    await b.buy(2, 100);
    await b.buySacks(2, 200);
    const late = async () => {
      await b.finish(await b.burn(3, "10"), 20, 60, 60);
      await b.sell(25, 40, 40);
    };
    if (right) await late();
    await b.buySacks(30, 100, 9);
    await b.sell(33, 10, 60);
    if (!right) await late();
  },
  "a kiln and a container that were taken back, and not finished when their month was closed": async (b, right) => {
    await b.truck(2, "10");
    const run = await b.burn(3, "10");
    await b.finish(run, 10, right ? 90 : 95);
    await b.sort(3, (await b.buy(2, 100)).id, 100);
    const box = await b.container(4, right ? 190 : 200);
    await b.ship(box, 30);
    await b.countBags(31, "88", b.made);
    await b.countBags(31, "440", b.lump);
    if (!right) {
      await b.reopen(run);
      await b.unship(box);
      await replacePackLines(b.q, box, b.lines(190));
    }
    await b.closeMarch();
    if (right) return;
    await b.finish(run, 10, 90);
    await b.ship(box, 30);
  },
  "a container without an invoice, with too many bags, taken back after its month was closed": async (b, right) => {
    const { id } = await b.buy(2, 200);
    await b.sort(3, id, 100);
    const box = await b.container(4, right ? 190 : 200);
    await b.ship(box, 30);
    await b.countBags(31, "450", b.lump);
    await b.closeMarch();
    await b.sort(35, id, 100);
    if (right) return;
    await b.unship(box);
    await replacePackLines(b.q, box, b.lines(190));
    assert.equal((await daysToOffer(b.q, box)).ship, on(30));
    await b.ship(box, 30);
  },
  "empty bags of a container, more than there were, put right after the month was closed": async (b, right) => {
    await b.buySacks(2, 100);
    const box = await b.container(4, 10);
    const used = (quantity: number) => ({ ...by, shipmentId: box, docDate: on(30), uses: b.pack(quantity) });
    const { id } = await b.keep(() => packContainerBags(b.q, used(right ? 50 : 60)));
    await b.countSacks(31, 50);
    await b.closeMarch();
    if (!right) await b.keep(() => correctPlain(b.q, "ContainerCost", id, used(50), packContainerBags));
  },
  "a sale with empty bags, typed before the dearer ones that came on that day": async (b, right) => {
    await b.buy(2, 100);
    await b.buySacks(2, 100);
    if (right) await b.buySacks(25, 100, 9);
    await b.sell(25, 40, 40);
    if (!right) await b.buySacks(25, 100, 9);
    await b.sell(33, 10, 60);
  },
  "empty bags of the first day, ten times too many, used and counted": async (b, right) => {
    await b.firstDay(sacksHad(right ? "100" : "1000"));
    await b.buy(2, 60);
    await b.sell(5, 1, 40);
    await b.countSacks(10, 58);
    await b.sell(12, 1, 20);
    if (right) return;
    const [sacks] = await openingItems(b.q);
    await b.keep(() => correctFirstStock(b.q, { id: sacks!.id, quantity: "100", price: "500", createdBy: "test" }));
  },
};

describe("books that are put right are like books that were typed right", () => {
  for (const [name, story] of Object.entries(STORIES)) {
    it(name, async () => {
      const [right, wrong] = [await books(), await books()];
      await story(right, true);
      await story(wrong, false);
      const [should, is] = [await figures(right), await figures(wrong)];
      const off = [...new Set([...Object.keys(should), ...Object.keys(is)])].sort()
        .filter((of) => Math.abs((should[of] ?? 0) - (is[of] ?? 0)) > ROUNDING)
        .map((of) => `${of}: ${is[of] ?? 0} instead of ${should[of] ?? 0}`);
      assert.deepEqual(off, []);
      assert.deepEqual((await oldCounts(wrong.q)).map((c) => `${c.name.en}, ${c.day}, ${c.gap}, ${c.toLoad}`), []);
      assert.deepEqual((await runStructuralChecks(wrong.q)).filter((c) => !c.ok), []);
      await assertBooksSurviveBackup(wrong.q);
    });
  }
});

describe("the forms", () => {
  it("take what a count will give back, so he can press the button", async () => {
    const b = await books();
    /** The program undoes the work of a preview. */
    const look = async <T>(work: () => Promise<T>) => {
      await b.q("begin");
      const seen = await work().finally(() => b.q("rollback"));
      return seen;
    };
    await b.truck(2, "10");
    await b.buySacks(2, 95);
    const run = await b.burn(3, "4");
    await b.finish(run, 10, 95, 95);
    await b.sort(3, (await b.buy(2, 100)).id, 100);
    const box = await b.container(4, 200);
    await b.ship(box, 5);
    await b.countWood(20, "0");
    await b.countSacks(20, 0);
    await b.countBags(20, "400", b.lump);
    await b.reopen(run);
    await b.unship(box);
    const finish = (endDocDate: string) => previewCloseBatch(b.q, run, { totalBags: 90, bagWeightKg: "20", endDocDate, packing: b.pack(90) });
    assert.equal((await look(() => finish(on(10)))).totalBatchCost, "4450.00");
    await assertRefused(b.q, () => look(() => finish(on(21))), "INSUFFICIENT_PACKING");
    const ship = (day: number) => look(() => previewContainerTake(b.q, { lines: b.lines(200), shipDate: on(day) }));
    assert.deepEqual([(await ship(5)).short, (await ship(21)).short], [false, true]);
    const load = (day: number) => look(() => previewWoodConsume(b.q, { woodTypeId: b.lemon, woodConsumedTons: "6", asOfDate: on(day) }));
    assert.deepEqual([(await load(8)).fifoWoodCost, (await load(21)).ok], ["6000.00", false]);
  });

  it("say how many empty bags were used, without the ones that a count missed", async () => {
    for (const typed of ["bought", "had on the first day"]) {
      const b = await books();
      if (typed === "bought") await b.buySacks(2, 1000);
      else await b.firstDay(sacksHad("1000"));
      await b.buy(2, 60);
      await b.sell(5, 1, 40);
      await b.countSacks(10, 60);
      const fewer = () =>
        typed === "bought"
          ? correctPacking(b.q, 1, { ...by, docDate: on(2), supplierId: 1, itemId: b.itemId, quantity: 30, totalAmount: "150", paymentMethod: "CreditOnAccount" })
          : correctFirstStock(b.q, { id: 1, quantity: "30", price: "150", createdBy: "test" });
      await assertRefused(b.q, fewer, "STOCK_USED", "40 of these bags were already used");
    }
  });
});
