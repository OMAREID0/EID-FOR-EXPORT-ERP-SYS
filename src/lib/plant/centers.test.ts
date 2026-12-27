import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { centerPnl, internalCorrected, internalHeld } from "./center-pnl.ts";
import { closePeriod } from "./periods.ts";
import {
  countCharcoal,
  createContainer,
  finishBatch,
  postExpense,
  postLaborLog,
  postOpening,
  postSale,
  postSortingOrder,
  postWoodDelivery,
  reopenBatch,
  unshipContainer,
  postExportInvoice,
  shipContainer,
  startBatch,
} from "./posting.ts";
import { saveRate } from "./rates.ts";
import { assertBooksSurviveBackup, giveRates, makeTestDb } from "./test-db.ts";
import { ACCOUNTS as A } from "./types.ts";

const by = { createdBy: "test", notes: "" };
const all = { from: null, to: null };
const march = { from: "2026-03-01", to: "2026-03-31" };
const april = { from: "2026-04-01", to: "2026-04-30" };

/** 100 bags that cost 100 each, handed over at the given market price. */
async function books(price: string) {
  const { q } = await makeTestDb();
  await giveRates(q, price);
  await q(`update company_settings set sift_percent = 0 where id = 1`);
  const id = async (sql: string) => (await q<{ id: number }>(sql))[0]!.id;
  const wood = await id(`select id from wood_types where code = 'lemon'`);
  const grade = await id(`select id from charcoal_grades where code = 'lemon'`);
  const bag = await id(`select id from bag_types where weight_kg = 20 order by id limit 1`);
  const supplier = await id(`insert into suppliers (name) values ('S') returning id`);
  const buyer = await id(`insert into customers (name, customer_type) values ('B', 'Export') returning id`);
  await postOpening(q, {
    partyType: "Vault", partyId: null, accountCode: A.CashVault, docDate: "2026-03-01",
    amount: 100_000_00n, direction: "Debit", createdBy: "test",
  });
  await postWoodDelivery(q, {
    ...by, docDate: "2026-03-01", supplierId: supplier, woodTypeId: wood, weightTons: "50", pricePerTon: "1000",
  });
  const run = async (chamberId = 1, endDocDate = "2026-03-08") => {
    const batch = await startBatch(q, {
      chamberId, species: [{ woodTypeId: wood, tons: "10" }], startDocDate: "2026-03-02", createdBy: "test",
    });
    await finishBatch(q, { batchId: batch.id, totalBags: 100, bagTypeId: bag, endDocDate, closedBy: "test" });
    return batch.id;
  };
  const sell = (quantityBags: number, unitPrice: string, docDate = "2026-03-10") =>
    postSale(q, {
      ...by, docDate, customerId: buyer, gradeId: grade, bagWeightKg: "20", quantityBags, unitPrice,
      amountPaid: "0", paymentMethod: "CreditOnAccount",
    });
  const figures = async (range: typeof march | typeof all = all) => {
    const c = await centerPnl(q, range);
    return {
      factory: c.factory.profit, trading: c.trading.profit, admin: c.admin, change: c.internalChange, company: c.company,
    };
  };
  const count = async (counted: string) => {
    const [lot] = await q<{ grade: number }>(`select grade_id as grade from charcoal_lots limit 1`);
    await countCharcoal(q, { docDate: "2026-03-11", gradeId: lot!.grade, bagWeightKg: "20", counted, userId: "test", role: "Admin" });
  };
  return { q, buyer, bag, run, sell, count, figures };
}

describe("Factory and Trading profit", () => {
  it("matches the example of the design", async () => {
    const b = await books("120");
    await b.run();
    assert.deepEqual(await b.figures(), { factory: 2_000_00n, trading: 0n, admin: 0n, change: 2_000_00n, company: 0n });
    await b.sell(60, "150");
    assert.deepEqual(await b.figures(), {
      factory: 2_000_00n, trading: 1_800_00n, admin: 0n, change: 800_00n, company: 3_000_00n,
    });
    await b.count("30");
    assert.deepEqual(await b.figures(), {
      factory: 2_000_00n, trading: 600_00n, admin: 0n, change: 600_00n, company: 2_000_00n,
    });
    await assertBooksSurviveBackup(b.q);
  });

  it("works when the charcoal cost more than the market price", async () => {
    const b = await books("80");
    await b.run();
    await b.sell(33, "150");
    // 33 bags leave with 33% of the 2,000 loss.
    assert.deepEqual(await b.figures(), {
      factory: -2_000_00n, trading: 2_310_00n, admin: 0n, change: -1_340_00n, company: 1_650_00n,
    });
    await b.sell(67, "150");
    const end = await b.figures();
    assert.equal(end.change, 0n);
    assert.equal(end.company, 5_000_00n);
    await assertBooksSurviveBackup(b.q);
  });

  it("puts a run right in the month it was finished, while that month is open", async () => {
    const b = await books("120");
    const id = await b.run(1, "2026-03-31");
    await reopenBatch(b.q, { batchId: id, reason: "recount", userId: "test" });
    assert.equal((await b.figures(march)).factory, 0n);
    assert.equal(await internalHeld(b.q), 0n);
    await finishBatch(b.q, { batchId: id, totalBags: 110, bagTypeId: b.bag, endDocDate: "2026-03-31", closedBy: "test" });
    assert.equal((await b.figures(march)).factory, 3_200_00n);
    assert.deepEqual(await b.figures(april), { factory: 0n, trading: 0n, admin: 0n, change: 0n, company: 0n });
    await assertBooksSurviveBackup(b.q);
  });

  it("keeps a run of a closed month out of the profit of the month it is put right in", async () => {
    const b = await books("120");
    const id = await b.run(1, "2026-03-31");
    const period = (await b.q<{ id: number }>(`select id from fiscal_periods where code = '2026-03'`))[0]!.id;
    await closePeriod(b.q, { periodId: period, mode: "HardClosed", closedBy: "test" });
    const again = async (totalBags: number, endDocDate: string) => {
      await reopenBatch(b.q, { batchId: id, reason: "recount", userId: "test" });
      await finishBatch(b.q, { batchId: id, totalBags, bagTypeId: b.bag, endDocDate, closedBy: "test" });
      assert.equal((await b.figures(march)).factory, 2_000_00n);
      assert.equal(await internalHeld(b.q), BigInt(totalBags) * 120_00n - 10_000_00n);
      return { april: (await b.figures(april)).factory, corrected: await internalCorrected(b.q) };
    };
    // It keeps its date, also a second time: all of it belongs to March.
    assert.deepEqual(await again(110, "2026-03-31"), { april: 0n, corrected: 1_200_00n });
    assert.deepEqual(await again(105, "2026-03-31"), { april: 0n, corrected: 600_00n });
    // It was really finished in April: March gives its 2,000 back, and April earns the run.
    assert.deepEqual(await again(110, "2026-04-03"), { april: 3_200_00n, corrected: -2_000_00n });
    await assertBooksSurviveBackup(b.q);
  });

  it("notices a hand-over that does not match the price of its run", async () => {
    const b = await books("120");
    await b.run();
    await b.q(`update internal_moves set internal_piastres = internal_piastres * 10`);
    await b.q(`update charcoal_lots set internal_piastres = internal_piastres * 10`);
    const { runStructuralChecks } = await import("./invariants.ts");
    assert.deepEqual((await runStructuralChecks(b.q)).filter((c) => !c.ok).map((c) => c.id), ["T23"]);
  });

  it("earns the internal profit of a container with its invoice, and gives it back when it is unshipped", async () => {
    const b = await books("120");
    await b.run(1);
    await b.run(2);
    const raw = await b.q<{ id: number }>(`select id from charcoal_lots order by id`);
    await postSortingOrder(b.q, {
      ...by, docDate: "2026-03-09", inputs: raw.map((l) => ({ lotId: l.id, bags: 100 })),
      kilos: { natural: "4000", dars: "0", sinn: "0", turaab: "0" },
    });
    assert.equal(await internalHeld(b.q), 4_000_00n);
    const box = await createContainer(b.q, {
      ...by, customerId: b.buyer, docDate: "2026-03-09", containerNo: "", containerType: "20'", sealNo: "", booking: "",
      vesselBl: "", loadingPort: "", dischargePort: "", incoterm: "FOB", laborNotes: "",
      lines: [{ packSizeKg: "20", bags: 133, unitPrice: "200" }],
    });
    await shipContainer(b.q, { shipmentId: box.id, shipDate: "2026-03-10", createdBy: "test" });
    // Shipped, not invoiced: nothing is sold yet.
    const nothingSold = { factory: 4_000_00n, trading: 0n, admin: 0n, change: 4_000_00n, company: 0n };
    assert.equal(await internalHeld(b.q), 4_000_00n);
    assert.deepEqual(await b.figures(), nothingSold);
    await postExportInvoice(b.q, { shipmentId: box.id, docDate: "2026-03-11", createdBy: "test" });
    // 2,660 of 4,000 kg: sold for 26,600, cost 13,300, handed over at 15,960.
    assert.equal(await internalHeld(b.q), 1_340_00n);
    assert.deepEqual(await b.figures(), {
      factory: 4_000_00n, trading: 10_640_00n, admin: 0n, change: 1_340_00n, company: 13_300_00n,
    });
    await assertBooksSurviveBackup(b.q);
    await unshipContainer(b.q, { shipmentId: box.id, createdBy: "test" });
    assert.equal(await internalHeld(b.q), 4_000_00n);
    assert.deepEqual(await b.figures(), nothingSold);
    const lots = await b.q<{ t: string }>(`select tons_remaining::text as t from charcoal_lots order by id`);
    assert.deepEqual(lots.map((l) => l.t), ["0.0000", "0.0000", "4.0000"]);
    await assertBooksSurviveBackup(b.q);
  });

  it("values bags found by a count at the hand-over price of their lot, even when it was empty", async () => {
    const b = await books("120");
    await b.run();
    await b.sell(100, "150");
    await b.count("5");
    assert.equal(await internalHeld(b.q), 100_00n);
    // Found: 5 bags at 120 is a Trading gain of 600, of which 500 is real.
    assert.deepEqual(await b.figures(), {
      factory: 2_000_00n, trading: 3_600_00n, admin: 0n, change: 100_00n, company: 5_500_00n,
    });
    await assertBooksSurviveBackup(b.q);
  });

  it("shares the Admin costs by the dated percent and keeps every center's own expenses", async () => {
    const b = await books("120");
    await b.run();
    const category = async (code: string) =>
      (await b.q<{ id: number }>(`select id from expense_categories where code = $1`, [code]))[0]!.id;
    const expense = async (code: string, amount: string) =>
      postExpense(b.q, {
        docDate: "2026-03-05", categoryId: await category(code), amount, paymentMethod: "CashVault", description: "",
        chamberId: null, batchId: null, createdBy: "test",
      });
    await expense("Water", "300");
    await expense("Admin", "1000");
    const worker = (await b.q<{ id: number }>(
      `insert into workers (name, base_daily_rate) values ('Sorter', 200) returning id`,
    ))[0]!.id;
    await postLaborLog(b.q, { ...by, docDate: "2026-03-05", workerId: worker, attendance: "Full", targets: [{ kind: "Sorting" }] });
    await saveRate(b.q, { kind: "AdminShare", key: "Factory", fromDate: "2026-03-01", value: "30", createdBy: "test" });
    const c = await centerPnl(b.q, march);
    assert.equal(c.factory.profit, 1_700_00n);
    assert.equal(c.trading.profit, -200_00n);
    assert.equal(c.factory.afterAdmin, 1_400_00n);
    assert.equal(c.trading.afterAdmin, -900_00n);
    assert.equal(c.company, -1_500_00n);
    assert.equal(c.factory.profit + c.trading.profit - c.admin - c.internalChange, c.company);
    await assertBooksSurviveBackup(b.q);
  });
});
