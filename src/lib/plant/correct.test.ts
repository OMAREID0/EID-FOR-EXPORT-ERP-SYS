import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { centerPnl } from "./center-pnl.ts";
import { companyPnl } from "./company-pnl.ts";
import { letCountsStand, toCountAgain } from "./counts.ts";
import { dashboardViews } from "./dashboard.ts";
import { customerMoves, supplierBalanceCents, supplierMoves } from "./party-balance.ts";
import { inMonth, paperDay } from "./month-list.ts";
import { closePeriod } from "./periods.ts";
import {
  accountBalance,
  addBatchDirectCost,
  addPurchaseCost,
  buyPacking,
  cancelDocument,
  cancelLoad,
  correctCharcoalPurchase,
  correctLoad,
  correctPacking,
  correctPlain,
  correctSale,
  correctWoodDelivery,
  countCharcoal,
  countPacking,
  createContainer,
  type DeliveryArgs,
  finishBatch,
  postCharcoalPurchase,
  postExpense,
  postLaborLog,
  postOpening,
  postOwnerMove,
  postPayroll,
  postSale,
  postSalePayment,
  postSupplierPayment,
  postWoodDelivery,
  reopenBatch,
  reverseJournal,
  savePackingItem,
  setBatchStatus,
  setStepDate,
  settleWoodPile,
  shipContainer,
  startBatch,
  startLine,
  unshipContainer,
  walletBalance,
  withSetting,
  workerWagesAccrued,
} from "./posting.ts";
import { assertBooksSurviveBackup, assertRefused, giveRates, makeTestDb } from "./test-db.ts";
import { ACCOUNTS as A } from "./types.ts";

const by = { createdBy: "test", notes: "" };
const all = { from: null, to: null };
const march = { from: "2026-03-01", to: "2026-03-31" };
const april = { from: "2026-04-01", to: "2026-04-30" };

async function books() {
  const { q } = await makeTestDb();
  await giveRates(q, "150");
  await q(`update company_settings set sift_percent = 0 where id = 1`);
  const id = async (sql: string) => (await q<{ id: number }>(sql))[0]!.id;
  for (const [partyType, accountCode, amount] of [["Vault", A.CashVault, 100_000_00n], ["Shop", A.ShopCash, 1_000_00n]] as const) {
    await postOpening(q, {
      partyType, partyId: null, accountCode, docDate: "2026-03-01", amount, direction: "Debit", createdBy: "test",
    });
  }
  const b = {
    q,
    id,
    s1: await id(`insert into suppliers (name) values ('First') returning id`),
    s2: await id(`insert into suppliers (name) values ('Second') returning id`),
    buyer: await id(`insert into customers (name, customer_type) values ('B', 'Local') returning id`),
    worker: await id(`insert into workers (name, base_daily_rate) values ('W', 100) returning id`),
    lemon: await id(`select id from wood_types where code = 'lemon'`),
    grade: await id(`select id from charcoal_grades where code = 'lemon'`),
    fuel: await id(`select id from expense_categories where code = 'Fuel'`),
    bag: await id(`select id from bag_types where weight_kg = 20 order by id limit 1`),
  };
  const closeMarch = async () =>
    closePeriod(q, { periodId: await id(`select id from fiscal_periods where code = '2026-03'`), closedBy: "test" });
  const net = async (range: typeof march | typeof all = all) => (await companyPnl(q, range)).netProfit;
  return { ...b, closeMarch, net };
}
type Books = Awaited<ReturnType<typeof books>>;

/** What has to be counted again. */
const again = async (b: Books) => (await toCountAgain(b.q)).map((c) => `${c.en}, ${c.day}`);

const truck = (b: Books, more: object = {}) => ({
  ...by, docDate: "2026-03-02", supplierId: b.s1, woodTypeId: b.lemon, weightTons: "10", pricePerTon: "1000", ageUnit: "NOW",
  ageValue: 0, ...more,
});

/** 100 bags made from 10 of the tons delivered, finished on 10 March. */
async function run(b: Books, tons = "10") {
  const batchId = (await startLine(b.q, {
    chamberIds: [1], species: [{ woodTypeId: b.lemon, tons }], startDocDate: "2026-03-03", createdBy: "test",
  })).ids[0]!;
  await finishBatch(b.q, { batchId, totalBags: 100, bagTypeId: b.bag, endDocDate: "2026-03-10", closedBy: "test" });
  return batchId;
}

const sale = (b: Books, more: object = {}) => ({
  ...by, docDate: "2026-03-12", customerId: b.buyer, gradeId: b.grade, bagWeightKg: "20", quantityBags: 50, unitPrice: "200",
  amountPaid: "0", paymentMethod: "CreditOnAccount" as const, ...more,
});

const snapshot = async (b: Books) => ({
  accounts: await b.q(`select account_code, sum(debit - credit)::text as v from journal_lines group by 1 having sum(debit - credit) <> 0 order by 1`),
  wood: await b.q(`select tons_remaining::text as t, value_piastres::text as v from wood_lots where cancelled_on is null order by id`),
  bags: await b.q(`select bags_remaining::text as t, value_piastres::text as v, internal_piastres::text as i from charcoal_lots where cancelled_on is null order by id`),
  cash: await b.q(`select wallet, sum(case direction when 'Inflow' then amount else -amount end)::text as v from treasury_ledger group by 1 order by 1`),
});

describe("a later cost of bought charcoal", () => {
  it("is corrected and cancelled in the store, in sales and in a container that waits for its invoice", async () => {
    const b = await books();
    const natural = await b.id(`select id from charcoal_grades where code = 'natural'`);
    const { id: purchaseId } = await postCharcoalPurchase(b.q, {
      ...by, docDate: "2026-03-02", supplierId: b.s1, gradeId: natural, bagWeightKg: "1", bags: 1000, pricePerBag: "10",
      paymentMethod: "CreditOnAccount",
    });
    const cost = (amount: string, paymentMethod: "CreditOnAccount" | "CashVault" = "CreditOnAccount") => ({
      purchaseId, docDate: "2026-03-05", amount, paymentMethod, description: "Truck", createdBy: "test",
    });
    const values = async () => [
      await accountBalance(b.q, A.CharcoalInventory),
      await accountBalance(b.q, A.SalesCOGS),
      await accountBalance(b.q, A.ContainersNotInvoiced),
      await supplierBalanceCents(b.q, b.s1),
      await walletBalance(b.q, "Vault"),
    ];
    await postSale(b.q, sale(b, { gradeId: natural, bagWeightKg: "1", quantityBags: 400, unitPrice: "20" }));
    const before = [6_000_00n, 4_000_00n, 0n, 10_000_00n, 100_000_00n];
    assert.deepEqual(await values(), before);
    const first = await addPurchaseCost(b.q, cost("100"));
    assert.deepEqual(await values(), [6_060_00n, 4_040_00n, 0n, 10_100_00n, 100_000_00n]);

    // 200 kg leave with a container after the cost was typed.
    const box = await createContainer(b.q, {
      ...by, customerId: b.buyer, docDate: "2026-03-12", containerNo: "", containerType: "20'", sealNo: "", booking: "",
      vesselBl: "", loadingPort: "", dischargePort: "", incoterm: "FOB", laborNotes: "",
      lines: [{ packSizeKg: "5", bags: 40, unitPrice: "100" }],
    });
    await shipContainer(b.q, { shipmentId: box.id, shipDate: "2026-03-13", createdBy: "test" });
    assert.deepEqual(await values(), [4_040_00n, 4_040_00n, 2_020_00n, 10_100_00n, 100_000_00n]);

    const second = await correctPlain(b.q, "PurchaseCost", first.id, cost("300", "CashVault"), addPurchaseCost);
    assert.deepEqual(await values(), [4_120_00n, 4_120_00n, 2_060_00n, 10_000_00n, 99_700_00n]);
    await assertBooksSurviveBackup(b.q);
    await assertRefused(
      b.q, () => cancelDocument(b.q, { kind: "CharcoalPurchase", id: purchaseId, createdBy: "test", reason: "" }), "STOCK_USED",
    );
    await cancelDocument(b.q, { kind: "PurchaseCost", id: second.id, createdBy: "test", reason: "" });
    assert.deepEqual(await values(), [4_000_00n, 4_000_00n, 2_000_00n, 10_000_00n, 100_000_00n]);
    await unshipContainer(b.q, { shipmentId: box.id, createdBy: "test" });
    assert.deepEqual(await values(), before);
    await assertBooksSurviveBackup(b.q);
    const lines = (await supplierMoves(b.q, b.s1)).map((m) => `${m.kind} ${m.amount}`);
    assert.deepEqual(lines, ["Bag purchase 10000.00", "Bag purchase cost 100.00", "Bag purchase cost taken back -100.00"]);
  });
});

describe("cancelling a document", () => {
  it("puts back the ledger, the stock, the cash and the statement", async () => {
    const b = await books();
    await postWoodDelivery(b.q, truck(b));
    await run(b);
    const start = await snapshot(b);
    const made = [
      ["WoodDelivery", (await postWoodDelivery(b.q, truck(b, { docDate: "2026-03-15", unloadingCost: "300" }))).id],
      ["CharcoalPurchase", (await postCharcoalPurchase(b.q, {
        ...by, docDate: "2026-03-15", supplierId: b.s1, gradeId: b.grade, bagWeightKg: "20", bags: 7, pricePerBag: "90", paymentMethod: "CashVault",
      })).id],
      ["Sale", (await postSale(b.q, sale(b, {
        amountPaid: "700", paymentMethod: "Mixed", paidWallet: "Shop",
        costs: [{ kind: "Transport", amount: "60", paymentMethod: "CashVault" }],
      }))).id],
      ["SupplierPayment", (await postSupplierPayment(b.q, { ...by, docDate: "2026-03-16", supplierId: b.s1, amount: "400", paymentMethod: "CashVault" })).id],
      ["Expense", (await postExpense(b.q, {
        docDate: "2026-03-16", categoryId: b.fuel, amount: "55", paymentMethod: "CashVault", description: "", chamberId: null, batchId: null, createdBy: "test",
      })).id],
      ["OwnerMove", (await postOwnerMove(b.q, { ...by, docDate: "2026-03-16", direction: "Took", wallet: "Shop", amount: "80" })).id],
      ["Payroll", (await postPayroll(b.q, {
        periodFrom: "2026-03-01", periodTo: "2026-03-16", workerId: b.worker, amount: "90", paymentMethod: "Shop", docDate: "2026-03-16",
        createdBy: "test", advance: true,
      })).id],
    ] as const;
    await assertBooksSurviveBackup(b.q);
    for (const [kind, id] of [...made].reverse()) await cancelDocument(b.q, { kind, id, createdBy: "test", reason: "" });
    assert.deepEqual(await snapshot(b), start);
    for (const [kind, id] of made) {
      await assertRefused(b.q, () => cancelDocument(b.q, { kind, id, createdBy: "test", reason: "" }), "ALREADY_REVERSED");
    }
    const lines = (await supplierMoves(b.q, b.s1)).filter((m) => m.docDate >= "2026-03-15");
    assert.deepEqual(lines.map((m) => [m.kind, m.amount]), [
      ["Bag purchase", "630.00"], ["Bag purchase taken back", "-630.00"], ["Delivery", "10000.00"], ["Delivery taken back", "-10000.00"],
      ["Payment", "-630.00"], ["Payment taken back", "630.00"], ["Payment", "-400.00"], ["Payment taken back", "400.00"],
    ]);
    await assertBooksSurviveBackup(b.q);
  });

  it("is refused for wood that was burned, and names the kiln", async () => {
    const b = await books();
    const { id } = await postWoodDelivery(b.q, truck(b));
    const batch = await run(b, "4");
    await assertRefused(b.q, () => cancelDocument(b.q, { kind: "WoodDelivery", id, createdBy: "test", reason: "" }), "STOCK_USED", `kiln run ${batch} (4 tons)`);
  });

  it("is refused for money that belongs to another document", async () => {
    const b = await books();
    await postCharcoalPurchase(b.q, {
      ...by, docDate: "2026-03-15", supplierId: b.s1, gradeId: b.grade, bagWeightKg: "20", bags: 7, pricePerBag: "90", paymentMethod: "CashVault",
    });
    const paid = await b.id(`select id from supplier_payments`);
    await assertRefused(b.q, () => cancelDocument(b.q, { kind: "SupplierPayment", id: paid, createdBy: "test", reason: "" }), "VALIDATION", "purchase of charcoal");
  });
});

describe("correcting a truck of wood after it was burned", () => {
  it("follows the price to the pile, the charcoal in stock, and what was sold", async () => {
    const b = await books();
    const { id } = await postWoodDelivery(b.q, truck(b, { weightTons: "20" }));
    const batch = await run(b);
    await postSale(b.q, sale(b, { quantityBags: 25 }));
    assert.equal(await b.net(), 2_500_00n);
    // 1,100 and not 1,000: 1,000 more on the pile, 750 on the 75 bags left, 250 on the 25 sold.
    await correctWoodDelivery(b.q, id, truck(b, { weightTons: "20", pricePerTon: "1100", supplierId: b.s2 }));
    assert.equal(await accountBalance(b.q, A.WoodInventory), 11_000_00n);
    assert.equal(await accountBalance(b.q, A.CharcoalInventory), 8_250_00n);
    assert.equal(await b.net(), 2_250_00n);
    assert.equal(await supplierBalanceCents(b.q, b.s1), 0n);
    assert.equal(await supplierBalanceCents(b.q, b.s2), 22_000_00n);
    const [cost] = await b.q(`select total_batch_cost::text as total, cost_per_bag::text as bag from production_batches where id = $1`, [batch]);
    assert.deepEqual(cost, { total: "11000.00", bag: "110.000000" });
    // The bags were handed over at 150, so the Factory earns less and Trading the same.
    const c = await centerPnl(b.q, all);
    assert.equal(c.factory.profit, 4_000_00n);
    assert.equal(c.trading.profit, 1_250_00n);
    await assertBooksSurviveBackup(b.q);
  });

  it("changes the weight as long as enough is left", async () => {
    const b = await books();
    const { id } = await postWoodDelivery(b.q, truck(b, { weightTons: "20" }));
    await run(b);
    await correctWoodDelivery(b.q, id, truck(b, { weightTons: "16" }));
    const [lot] = await b.q(`select tons_original::text as made, tons_remaining::text as left, value_piastres::text as value from wood_lots`);
    assert.deepEqual(lot, { made: "16.0000", left: "6.0000", value: "600000" });
    await assertBooksSurviveBackup(b.q);
    const again = await b.id(`select id from wood_deliveries where reversed_on is null`);
    await assertRefused(b.q, () => correctWoodDelivery(b.q, again, truck(b, { weightTons: "9" })), "STOCK_USED", "10 tons");
  });

  it("also moves the price of wood that one count missed and the next one found", async () => {
    const b = await books();
    const { id } = await postWoodDelivery(b.q, truck(b, { weightTons: "20" }));
    await run(b, "5");
    const count = (tonsCounted: string) => settleWoodPile(b.q, { ...by, docDate: "2026-03-20", woodTypeId: b.lemon, tonsCounted });
    await count("10");
    await count("13");
    await correctWoodDelivery(b.q, id, truck(b, { weightTons: "21", pricePerTon: "1100" }));
    // 21 came, 5 burned, and 13 were there at the last count: 3 are missing.
    assert.equal(await accountBalance(b.q, A.WoodInventory), 14_300_00n);
    assert.equal(await accountBalance(b.q, A.WoodVariance), 3_300_00n);
    assert.equal(await accountBalance(b.q, A.CharcoalInventory), 5_500_00n);
    const [counts] = await b.q(`select sum(value_difference)::text as v from wood_settlements`);
    assert.deepEqual([counts, await again(b)], [{ v: "-3300.00" }, []]);
    await assertBooksSurviveBackup(b.q);
  });

  it("also moves the price of wood that a count found, and says the pile is still right", async () => {
    const b = await books();
    await postWoodDelivery(b.q, truck(b, { docDate: "2026-02-20", weightTons: "5", pricePerTon: "900" }));
    const { id } = await postWoodDelivery(b.q, truck(b, { pricePerTon: "10000" }));
    await settleWoodPile(b.q, { ...by, docDate: "2026-03-02", woodTypeId: b.lemon, tonsCounted: "17" });
    assert.equal(await accountBalance(b.q, A.WoodVariance), -20_000_00n);
    const fixed = await correctWoodDelivery(b.q, id, truck(b));
    assert.deepEqual(await again(b), []);
    assert.equal(await accountBalance(b.q, A.WoodVariance), -2_000_00n);
    assert.equal(await accountBalance(b.q, A.WoodInventory), 16_500_00n);
    // 16 of the 17 tons burn: 5 at 900, 10 at 1,000 and 1 of the two that were found.
    await run(b, "16");
    await correctWoodDelivery(b.q, fixed.id, truck(b, { pricePerTon: "1200" }));
    assert.equal(await accountBalance(b.q, A.WoodVariance), -2_400_00n);
    assert.equal(await accountBalance(b.q, A.CharcoalInventory), 4_500_00n + 12_000_00n + 1_200_00n);
    assert.equal(await accountBalance(b.q, A.WoodInventory), 1_200_00n);
    await assertBooksSurviveBackup(b.q);
  });

  it("gives found wood the price of the delivery before it when its own is cancelled", async () => {
    const b = await books();
    await postWoodDelivery(b.q, truck(b, { docDate: "2026-02-20", weightTons: "5", pricePerTon: "900" }));
    const { id } = await postWoodDelivery(b.q, truck(b));
    await settleWoodPile(b.q, { ...by, docDate: "2026-03-02", woodTypeId: b.lemon, tonsCounted: "17" });
    await cancelDocument(b.q, { kind: "WoodDelivery", id, createdBy: "test", reason: "" });
    // He saw 17 tons, and only five came. The count found the other twelve.
    assert.equal(await accountBalance(b.q, A.WoodVariance), -10_800_00n);
    assert.equal(await accountBalance(b.q, A.WoodInventory), 15_300_00n);
    await assertBooksSurviveBackup(b.q);
  });

  it("cannot come after the kiln that burned it", async () => {
    const b = await books();
    const { id } = await postWoodDelivery(b.q, truck(b, { weightTons: "20" }));
    const batch = await run(b);
    await assertRefused(b.q, () => correctWoodDelivery(b.q, id, truck(b, { weightTons: "20", docDate: "2026-03-04" })), "INVALID_DATE", `kiln run ${batch} on 2026-03-03`);
    await correctWoodDelivery(b.q, id, truck(b, { weightTons: "20", docDate: "2026-03-03" }));
    await assertBooksSurviveBackup(b.q);
  });

  it("knows that wood a count missed never came, also after that month was closed", async () => {
    const b = await books();
    const { id } = await postWoodDelivery(b.q, truck(b, { weightTons: "12" }));
    await run(b, "9");
    const count = (docDate: string, tonsCounted: string) => settleWoodPile(b.q, { ...by, docDate, woodTypeId: b.lemon, tonsCounted });
    await count("2026-03-20", "0.5");
    const fixed = await correctWoodDelivery(b.q, id, truck(b, { weightTons: "11" }));
    // 11 came, 9 are burned, and he saw half a ton.
    assert.deepEqual(await again(b), []);
    assert.deepEqual([await accountBalance(b.q, A.WoodVariance), await accountBalance(b.q, A.WoodInventory)], [1_500_00n, 500_00n]);
    await b.closeMarch();
    const before = await b.net(march);
    const right = await correctWoodDelivery(b.q, fixed.id, truck(b, { weightTons: "10" }));
    assert.deepEqual(await again(b), []);
    assert.deepEqual([await accountBalance(b.q, A.WoodVariance), await accountBalance(b.q, A.WoodInventory)], [500_00n, 500_00n]);
    assert.deepEqual([await b.net(march), await b.net(april)], [before, 1_000_00n]);
    // Less came than he thinks he burned. The count says what was there, so it finds the rest.
    await correctWoodDelivery(b.q, right.id, truck(b, { weightTons: "8" }));
    assert.deepEqual([await accountBalance(b.q, A.WoodVariance), await accountBalance(b.q, A.WoodInventory)], [-1_500_00n, 500_00n]);
    await assertBooksSurviveBackup(b.q);
  });

  it("refuses less wood than the kilns took when nothing was counted since, and names the price", async () => {
    const b = await books();
    const { id } = await postWoodDelivery(b.q, truck(b));
    await run(b, "9");
    await assertRefused(b.q, () => correctWoodDelivery(b.q, id, truck(b, { weightTons: "8" })), "STOCK_USED", "Keep the 10000 kg and type the price 0.80 instead");
    await assertBooksSurviveBackup(b.q);
  });

  it("misses more wood at the count when more of it came", async () => {
    const b = await books();
    const { id } = await postWoodDelivery(b.q, truck(b));
    await settleWoodPile(b.q, { ...by, docDate: "2026-03-20", woodTypeId: b.lemon, tonsCounted: "9" });
    const { counts } = await letCountsStand(b.q, "test", () => correctWoodDelivery(b.q, id, truck(b, { weightTons: "11" })));
    assert.deepEqual(counts.map((c) => [c.en, c.day, c.was, c.now, c.again]), [["Wood · Lemon", "2026-03-20", "-1000", "-2000", false]]);
    assert.deepEqual([await accountBalance(b.q, A.WoodVariance), await accountBalance(b.q, A.WoodInventory)], [2_000_00n, 9_000_00n]);
    await assertBooksSurviveBackup(b.q);
  });

  it("keeps the wood of its kiln when only its age was wrong, or it held wood of two ages", async () => {
    const b = await books();
    const age = (ageUnit: string, ageValue: number) => ({ ageUnit, ageValue });
    const { id } = await postWoodDelivery(b.q, truck(b, age("WEEKS", 3)));
    await postWoodDelivery(b.q, truck(b, { ...age("WEEKS", 1), pricePerTon: "2000" }));
    await run(b, "10");
    await postSale(b.q, sale(b));
    await settleWoodPile(b.q, { ...by, docDate: "2026-03-20", woodTypeId: b.lemon, tonsCounted: "9.5" });
    const before = await snapshot(b);
    const older = await correctWoodDelivery(b.q, id, truck(b, age("MONTHS", 3)));
    assert.deepEqual(await snapshot(b), before);
    const two = [{ weightTons: "6", ...age("MONTHS", 3) }, { weightTons: "4", ...age("WEEKS", 2) }] as DeliveryArgs["patches"];
    const parts = await correctWoodDelivery(b.q, older.id, truck(b, { patches: two }));
    assert.deepEqual((await snapshot(b)).accounts, before.accounts);
    const lots = () => b.q(`select tons_original::float8 as came, tons_remaining::float8 as here, age_input_unit as age from wood_lots where cancelled_on is null order by id`);
    assert.deepEqual(await lots(), [
      { came: 6, here: 0, age: "MONTHS" }, { came: 10, here: 9.5, age: "WEEKS" }, { came: 4, here: 0, age: "WEEKS" },
    ]);
    await correctWoodDelivery(b.q, parts.id, truck(b, age("MONTHS", 3)));
    assert.deepEqual(await snapshot(b), before);
    await assertBooksSurviveBackup(b.q);
  });
});

describe("correcting bought charcoal after some was sold", () => {
  it("splits the change between the bags left and the bags sold, with its later costs", async () => {
    const b = await books();
    const buy = (bags: number, pricePerBag: string) => ({
      ...by, docDate: "2026-03-05", supplierId: b.s1, gradeId: b.grade, bagWeightKg: "20", bags, pricePerBag, paymentMethod: "CreditOnAccount" as const,
    });
    const { id } = await postCharcoalPurchase(b.q, buy(100, "100"));
    await addPurchaseCost(b.q, {
      purchaseId: id, docDate: "2026-03-05", amount: "500", paymentMethod: "CreditOnAccount", description: "transport", createdBy: "test",
    });
    await postSale(b.q, sale(b, { quantityBags: 40 }));
    assert.equal(await accountBalance(b.q, A.SalesCOGS), 4_200_00n);
    await correctCharcoalPurchase(b.q, id, buy(110, "110"));
    // 12,600 over 110 bags is 114.545 each: 40 are gone.
    assert.equal(await accountBalance(b.q, A.SalesCOGS), 4_581_82n);
    assert.equal(await accountBalance(b.q, A.CharcoalInventory), 8_018_18n);
    assert.equal(await supplierBalanceCents(b.q, b.s1), 12_600_00n);
    await assertRefused(b.q, async () => correctCharcoalPurchase(b.q, await b.id(`select id from charcoal_purchases where reversed_on is null`), buy(39, "110")), "STOCK_USED", "40 bags");
    await assertBooksSurviveBackup(b.q);
  });

  it("knows bags were sold even when a count found as many again", async () => {
    const b = await books();
    const bought = {
      ...by, docDate: "2026-03-05", supplierId: b.s1, gradeId: b.grade, bagWeightKg: "20", bags: 50, pricePerBag: "100", paymentMethod: "CreditOnAccount" as const,
    };
    const { id } = await postCharcoalPurchase(b.q, bought);
    const sold = await postSale(b.q, sale(b, { quantityBags: 20 }));
    await countCharcoal(b.q, { docDate: "2026-03-13", gradeId: b.grade, bagWeightKg: "20", counted: "50", userId: "test", role: "Admin" });
    await assertRefused(b.q, () => cancelDocument(b.q, { kind: "CharcoalPurchase", id, createdBy: "test", reason: "" }), "STOCK_USED", `sale ${sold.id} (20)`);
    await correctCharcoalPurchase(b.q, id, { ...bought, pricePerBag: "110" });
    assert.equal(await accountBalance(b.q, A.CharcoalInventory), 5_500_00n);
    await assertBooksSurviveBackup(b.q);
  });

  it("charges a cost that comes late to the bags already sold", async () => {
    const b = await books();
    const { id } = await postCharcoalPurchase(b.q, {
      ...by, docDate: "2026-03-05", supplierId: b.s1, gradeId: b.grade, bagWeightKg: "20", bags: 50, pricePerBag: "100", paymentMethod: "CreditOnAccount",
    });
    await postSale(b.q, sale(b));
    await addPurchaseCost(b.q, {
      purchaseId: id, docDate: "2026-03-20", amount: "300", paymentMethod: "CashVault", description: "transport", createdBy: "test",
    });
    assert.equal(await accountBalance(b.q, A.SalesCOGS), 5_300_00n);
    assert.equal(await accountBalance(b.q, A.CharcoalInventory), 0n);
    await assertBooksSurviveBackup(b.q);
  });
});

describe("a purchase that was counted and then corrected", () => {
  it("finds as many bags less as more of them came", async () => {
    const b = await books();
    const buy = (bags: number, pricePerBag = "100") => ({
      ...by, docDate: "2026-03-05", supplierId: b.s1, gradeId: b.grade, bagWeightKg: "20", bags, pricePerBag, paymentMethod: "CreditOnAccount" as const,
    });
    const count = () => countCharcoal(b.q, { docDate: "2026-03-20", gradeId: b.grade, bagWeightKg: "20", counted: "100", userId: "test", role: "Admin" });
    const { id } = await postCharcoalPurchase(b.q, buy(90));
    await count();
    const priced = await correctCharcoalPurchase(b.q, id, buy(90, "110"));
    assert.deepEqual(await again(b), []);
    await correctCharcoalPurchase(b.q, priced.id, buy(100));
    assert.deepEqual(await again(b), []);
    const [store] = await b.q(`select sum(bags_remaining)::float8 as bags, sum(value_piastres)::text as value from charcoal_lots`);
    assert.deepEqual(store, { bags: 100, value: "1000000" });
    assert.equal(await b.net(), 0n);
    await assertBooksSurviveBackup(b.q);
  });

  it("knows that bags a count missed never came, also after that month was closed", async () => {
    const b = await books();
    const buy = (bags: number) => ({
      ...by, docDate: "2026-03-05", supplierId: b.s1, gradeId: b.grade, bagWeightKg: "20", bags, pricePerBag: "100", paymentMethod: "CreditOnAccount" as const,
    });
    const { id } = await postCharcoalPurchase(b.q, buy(120));
    await postSale(b.q, sale(b, { quantityBags: 90 }));
    await countCharcoal(b.q, { docDate: "2026-03-20", gradeId: b.grade, bagWeightKg: "20", counted: "8", userId: "test", role: "Admin" });
    // A price that came right later lies on the counted bags too, and goes back with them.
    const priced = await correctCharcoalPurchase(b.q, id, { ...buy(120), pricePerBag: "90" });
    const fixed = await correctCharcoalPurchase(b.q, priced.id, buy(110));
    assert.deepEqual(await again(b), []);
    assert.deepEqual([await accountBalance(b.q, A.StockCount), await accountBalance(b.q, A.CharcoalInventory)], [1_200_00n, 800_00n]);
    await b.closeMarch();
    const before = await b.net(march);
    const right = await correctCharcoalPurchase(b.q, fixed.id, buy(100));
    assert.deepEqual(await again(b), []);
    assert.deepEqual([await accountBalance(b.q, A.StockCount), await accountBalance(b.q, A.CharcoalInventory)], [200_00n, 800_00n]);
    assert.deepEqual([await b.net(march), await b.net(april)], [before, 1_000_00n]);
    await assertRefused(b.q, () => correctCharcoalPurchase(b.q, right.id, buy(80)), "STOCK_USED", "Keep the number 100 and type the price 80 instead");
    await assertBooksSurviveBackup(b.q);
  });

  it("misses as many empty bags less as fewer of them came, also when all were used", async () => {
    const b = await books();
    const { id: itemId } = await savePackingItem(b.q, { name: "sack", bagTypeId: null });
    const buy = (quantity: number, totalAmount = "4000") => ({
      ...by, docDate: "2026-03-02", itemId, quantity, totalAmount, paymentMethod: "CreditOnAccount" as const, supplierId: b.s1,
    });
    const count = () => countPacking(b.q, { docDate: "2026-03-10", itemId, counted: 400, createdBy: "test" });
    const { id } = await buyPacking(b.q, buy(500));
    await count();
    const priced = await correctPacking(b.q, id, buy(500, "3000"));
    assert.deepEqual(await again(b), []);
    const fewer = await correctPacking(b.q, priced.id, buy(400));
    assert.deepEqual(await again(b), []);
    assert.deepEqual(await b.q(`select quantity, value_piastres::text as value from packing_items`), [{ quantity: 400, value: "400000" }]);
    assert.equal(await b.net(), 0n);
    // Fewer came than the count found. It found the rest, at the price of the others.
    await correctPacking(b.q, fewer.id, buy(350, "3500"));
    assert.deepEqual(await again(b), []);
    assert.deepEqual(await b.q(`select quantity, value_piastres::text as value from packing_items`), [{ quantity: 400, value: "400000" }]);
    assert.equal(await b.net(), 500_00n);
    await buyPacking(b.q, { ...buy(10), docDate: "2026-03-12" });
    await assertRefused(b.q, count, "LATER_STOCK", "2026-03-12");
    await assertBooksSurviveBackup(b.q);
  });
});

describe("goods dated before they came", () => {
  it("are taken, and the program says that a date looks wrong", async () => {
    const b = await books();
    await postCharcoalPurchase(b.q, {
      ...by, docDate: "2026-03-05", supplierId: b.s1, gradeId: b.grade, bagWeightKg: "20", bags: 100, pricePerBag: "100", paymentMethod: "CreditOnAccount",
    });
    assert.equal((await postSale(b.q, sale(b, { docDate: "2026-03-04", quantityBags: 10 }))).tooEarly, true);
    assert.equal((await postSale(b.q, sale(b, { docDate: "2026-03-05", quantityBags: 10 }))).tooEarly, false);
    // The wood that was there is burned first, although the wood that came later is older.
    await postWoodDelivery(b.q, truck(b, { weightTons: "5" }));
    await postWoodDelivery(b.q, truck(b, { docDate: "2026-03-06", weightTons: "5", ageUnit: "DAYS", ageValue: 60, pricePerTon: "2000" }));
    const start = (chamberId: number, tons: string) =>
      startLine(b.q, { chamberIds: [chamberId], species: [{ woodTypeId: b.lemon, tons }], startDocDate: "2026-03-04", createdBy: "test" });
    assert.equal((await start(1, "3")).tooEarly, false);
    assert.equal((await start(2, "3")).tooEarly, true);
    const costs = await b.q<{ v: string }>(`select fifo_wood_cost::text as v from production_batches order by id`);
    assert.deepEqual(costs, [{ v: "3000.00" }, { v: "4000.00" }]);
    await assertBooksSurviveBackup(b.q);
  });
});

describe("correcting a sale", () => {
  it("keeps the later payments, and gives late costs back with the bags", async () => {
    const b = await books();
    const { id: truckId } = await postWoodDelivery(b.q, truck(b));
    await run(b);
    const first = await postSale(b.q, sale(b, { amountPaid: "1000", paymentMethod: "Mixed", paidWallet: "Vault" }));
    await postSalePayment(b.q, { ...by, saleId: first.id, docDate: "2026-03-14", amount: "2500", wallet: "Bank" });
    await correctWoodDelivery(b.q, truckId, truck(b, { pricePerTon: "1200" }));
    const second = await correctSale(b.q, first.id, sale(b, { quantityBags: 40, amountPaid: "1000", paymentMethod: "Mixed", paidWallet: "Shop" }));
    assert.equal(second.cogs, "4800.00");
    assert.equal(await accountBalance(b.q, A.CharcoalInventory), 7_200_00n);
    assert.equal(await accountBalance(b.q, A.SalesCOGS), 4_800_00n);
    assert.equal(await walletBalance(b.q, "Shop"), 2_000_00n);
    assert.equal(await walletBalance(b.q, "Vault"), 100_000_00n);
    assert.equal(await accountBalance(b.q, A.AR), 4_500_00n);
    const [row] = await b.q(`select amount_paid::text as paid, replaces_id from sales_transactions where id = $1`, [second.id]);
    assert.deepEqual(row, { paid: "3500.00", replaces_id: first.id });
    assert.equal((await customerMoves(b.q, b.buyer)).filter((m) => m.kind.startsWith("Sale")).length, 7);
    await assertBooksSurviveBackup(b.q);
  });

  it("is refused when the customer already paid more than the new total", async () => {
    const b = await books();
    await postWoodDelivery(b.q, truck(b));
    await run(b);
    const { id } = await postSale(b.q, sale(b));
    await postSalePayment(b.q, { ...by, saleId: id, docDate: "2026-03-14", amount: "2500", wallet: "Bank" });
    await assertRefused(b.q, () => cancelDocument(b.q, { kind: "Sale", id, createdBy: "test", reason: "" }), "HAS_PAYMENTS");
    await assertRefused(b.q, () => correctSale(b.q, id, sale(b, { quantityBags: 10 })), "OVERPAY", "2500.00");
  });

  it("posts once when the same correction is sent twice", async () => {
    const b = await books();
    await postWoodDelivery(b.q, truck(b));
    await run(b);
    const { id } = await postSale(b.q, sale(b));
    const again = () => correctSale(b.q, id, sale(b, { quantityBags: 10, clientNonce: "one-click" }));
    assert.equal((await again()).id, (await again()).id);
    assert.equal((await b.q(`select 1 from sales_transactions where reversed_on is null`)).length, 1);
  });
});

describe("a document of a closed month", () => {
  it("is put right in the next month, and that month's own work does not move", async () => {
    const b = await books();
    const fuel = (more: object) => ({
      docDate: "2026-03-20", categoryId: b.fuel, amount: "1000", paymentMethod: "CashVault" as const, description: "", chamberId: null, batchId: null,
      createdBy: "test", ...more,
    });
    const { id } = await postExpense(b.q, fuel({}));
    await b.closeMarch();
    const closed = await companyPnl(b.q, march);
    const { id: fixed } = await correctPlain(b.q, "Expense", id, fuel({ amount: "400" }), postExpense);
    assert.deepEqual(await companyPnl(b.q, march), closed);
    const now = await companyPnl(b.q, april);
    assert.equal(now.corrections, 600_00n);
    assert.equal(now.operatingProfit, 0n);
    assert.equal(now.netProfit, 600_00n);
    const [row] = await b.q(`select doc_date::text as d from expenses_ledger where id = $1`, [fixed]);
    assert.deepEqual(row, { d: "2026-04-01" });
    const marks = await b.q<{ d: string | null }>(`select corrects_on::text as d from journal_entries where doc_date = '2026-04-01'`);
    assert.deepEqual(marks, [{ d: "2026-03-20" }, { d: "2026-03-20" }]);
    await assertBooksSurviveBackup(b.q);
  });

  it("is found in its own month, on its own page of the notebook, however often it is put right", async () => {
    const b = await books();
    await postWoodDelivery(b.q, truck(b));
    await run(b);
    const { id } = await withSetting(b.q, "app.source_note", "sales · 4", () => postSale(b.q, sale(b)));
    await b.closeMarch();
    const list = () => b.q<{ id: number; day: string; note: string }>(
      `select st.id, ${paperDay("Sale", "st")}::text as day, st.source_note as note from sales_transactions st
        where st.reversed_on is null and ${inMonth(paperDay("Sale", "st"))}`,
      ["2026-03"],
    );
    const { id: second } = await correctSale(b.q, id, sale(b, { unitPrice: "210" }));
    assert.deepEqual(await list(), [{ id: second, day: "2026-03-12", note: "sales · 4" }]);
    // April is closed too. The form opens with the day of the paper.
    await closePeriod(b.q, { periodId: await b.id(`select id from fiscal_periods where code = '2026-04'`), closedBy: "test" });
    const { id: third } = await correctSale(b.q, second, sale(b, { unitPrice: "220" }));
    assert.deepEqual(await list(), [{ id: third, day: "2026-03-12", note: "sales · 4" }]);
    const marks = await b.q(
      `select distinct doc_date::text as posted, corrects_on::text as day from journal_entries where doc_date >= '2026-04-01' order by 1`,
    );
    assert.deepEqual(marks, [{ posted: "2026-04-01", day: "2026-03-12" }, { posted: "2026-05-01", day: "2026-03-12" }]);
    await assertBooksSurviveBackup(b.q);
  });

  it("belongs to the open month when its date was the mistake", async () => {
    const b = await books();
    const fuel = (docDate: string) => ({
      docDate, categoryId: b.fuel, amount: "1000", paymentMethod: "CashVault" as const, description: "", chamberId: null, batchId: null, createdBy: "test",
    });
    const { id } = await postExpense(b.q, fuel("2026-03-20"));
    await b.closeMarch();
    await correctPlain(b.q, "Expense", id, fuel("2026-04-20"), postExpense);
    const now = await companyPnl(b.q, april);
    assert.deepEqual([now.corrections, now.expenses, now.netProfit], [1_000_00n, 1_000_00n, 0n]);
    await assertBooksSurviveBackup(b.q);
  });

  it("carries a corrected wood price into sold charcoal as a correction", async () => {
    const b = await books();
    const { id } = await postWoodDelivery(b.q, truck(b));
    await run(b);
    await postSale(b.q, sale(b));
    await b.closeMarch();
    await correctWoodDelivery(b.q, id, truck(b, { pricePerTon: "1300" }));
    const now = await companyPnl(b.q, april);
    assert.equal(now.corrections, -1_500_00n);
    assert.equal(now.operatingProfit, 0n);
    const [lot] = await b.q(`select doc_date::text as came, cut_date::text as cut from wood_lots`);
    assert.deepEqual(lot, { came: "2026-03-02", cut: "2026-03-02" });
    await assertBooksSurviveBackup(b.q);
  });

  it("keeps the day the truck came, however often it is put right", async () => {
    const b = await books();
    const { id } = await postWoodDelivery(b.q, truck(b));
    const bought = {
      ...by, docDate: "2026-03-05", supplierId: b.s1, gradeId: b.grade, bagWeightKg: "20", bags: 50, pricePerBag: "100", paymentMethod: "CreditOnAccount" as const,
    };
    const { id: bags } = await postCharcoalPurchase(b.q, bought);
    await b.closeMarch();
    // The second time the form offers 1 April, the day the first correction was posted.
    const once = await correctWoodDelivery(b.q, id, truck(b, { pricePerTon: "1300" }));
    await correctWoodDelivery(b.q, once.id, truck(b, { docDate: "2026-04-01", pricePerTon: "1100" }));
    const first = await correctCharcoalPurchase(b.q, bags, { ...bought, pricePerBag: "90" });
    await correctCharcoalPurchase(b.q, first.id, { ...bought, docDate: "2026-04-01", pricePerBag: "80" });
    const live = "cancelled_on is null";
    assert.deepEqual(await b.q(`select doc_date::text as came, cut_date::text as cut from wood_lots where ${live}`), [
      { came: "2026-03-02", cut: "2026-03-02" },
    ]);
    assert.deepEqual(await b.q(`select closed_doc_date::text as came from charcoal_lots where ${live}`), [{ came: "2026-03-05" }]);
    assert.equal((await companyPnl(b.q, april)).operatingProfit, 0n);
    await assertBooksSurviveBackup(b.q);
  });

  it("gives back the wage of a line when a load of that line is cancelled", async () => {
    const b = await books();
    await postWoodDelivery(b.q, truck(b));
    const { ids } = await startLine(b.q, {
      chamberIds: [1], species: [{ woodTypeId: b.lemon, tons: "10" }], startDocDate: "2026-03-28", createdBy: "test",
    });
    await postLaborLog(b.q, { ...by, docDate: "2026-03-29", workerId: b.worker, attendance: "Full", targets: [{ kind: "Line", id: 1 }] });
    await b.closeMarch();
    await cancelLoad(b.q, { batchId: ids[0]!, userId: "test" });
    assert.equal(await accountBalance(b.q, A.WIP), 0n);
    const now = await companyPnl(b.q, april);
    assert.deepEqual([now.corrections, now.operatingProfit], [-100_00n, 0n]);
    await assertBooksSurviveBackup(b.q);
  });

  it("lets a day's work be typed again, but not a new one", async () => {
    const b = await books();
    const day = (attendance: "Full" | "Half", docDate = "2026-03-20") =>
      postLaborLog(b.q, { ...by, docDate, workerId: b.worker, attendance, targets: [{ kind: "General" }] });
    await day("Full");
    await b.closeMarch();
    await day("Half");
    assert.equal(await workerWagesAccrued(b.q, b.worker), 50_00n);
    const now = await companyPnl(b.q, april);
    assert.deepEqual([now.corrections, now.expenses], [50_00n, 0n]);
    // Home splits the expenses of April the same way.
    const { viewB } = await dashboardViews(b.q, { year: 2026, month: 4 });
    assert.deepEqual([viewB.periodLabor, viewB.periodExpenses, viewB.corrections], ["0.00", "0.00", "50.00"]);
    await assertBooksSurviveBackup(b.q);
    await assertRefused(b.q, () => day("Full", "2026-03-21"), "PERIOD_HARD_CLOSED");
  });
});

describe("the cash boxes during a correction", () => {
  it("are checked once at the end", async () => {
    const b = await books();
    const took = (amount: string, wallet: "Shop" | "Vault") => ({ ...by, docDate: "2026-03-05", direction: "Took" as const, wallet, amount });
    const { id } = await postOwnerMove(b.q, took("1000", "Shop"));
    // The box is empty now, and taking 900 instead of 1,000 is still possible.
    const { id: next } = await correctPlain(b.q, "OwnerMove", id, took("900", "Shop"), postOwnerMove);
    assert.equal(await walletBalance(b.q, "Shop"), 100_00n);
    await assertRefused(b.q, () => correctPlain(b.q, "OwnerMove", next, took("1001", "Shop"), postOwnerMove), "INSUFFICIENT_FUNDS", "The shop cash box would end 1.00 EGP below zero");
  });
});

describe("books of older versions", () => {
  it("give the cash back when only the ledger of a document was reversed", async () => {
    const b = await books();
    await postWoodDelivery(b.q, truck(b));
    const { id } = await postSupplierPayment(b.q, { ...by, docDate: "2026-03-05", supplierId: b.s1, amount: "4000", paymentMethod: "CashVault" });
    const entry = await b.id(`select id from journal_entries where source_type = 'SupplierPayment'`);
    await reverseJournal(b.q, { entryId: entry, docDate: "2026-03-20", createdBy: "test", reason: "old Settings panel" });
    assert.equal(await walletBalance(b.q, "Vault"), 96_000_00n);
    await cancelDocument(b.q, { kind: "SupplierPayment", id, createdBy: "test", reason: "" });
    assert.equal(await walletBalance(b.q, "Vault"), 100_000_00n);
    await assertBooksSurviveBackup(b.q);
  });

  it("know which payment belongs to which purchase of charcoal", async () => {
    const b = await books();
    const buy = (more: object = {}) => postCharcoalPurchase(b.q, {
      ...by, docDate: "2026-03-05", supplierId: b.s1, gradeId: b.grade, bagWeightKg: "20", bags: 10, pricePerBag: "100",
      paymentMethod: "CashVault", ...more,
    });
    for (const more of [{}, { clientNonce: "one-click" }, {}, { bags: 20 }]) await buy(more);
    const links = () => b.q(`select id, purchase_id from supplier_payments order by id`);
    const right = await links();
    await b.q(`update supplier_payments set purchase_id = null`);
    await b.q(`select plant_backfill_0021()`);
    assert.deepEqual(await links(), right);
  });

  it("let a run be opened again that was finished before there were hand-overs", async () => {
    const b = await books();
    await postWoodDelivery(b.q, truck(b));
    const batchId = await run(b);
    await b.q(`delete from internal_moves`);
    await b.q(`update charcoal_lots set internal_piastres = 0`);
    await b.q(`update batch_species set market_price = null`);
    await reopenBatch(b.q, { batchId, reason: "recount", userId: "test" });
    await finishBatch(b.q, { batchId, totalBags: 90, bagTypeId: b.bag, endDocDate: "2026-03-10", closedBy: "test" });
    await assertBooksSurviveBackup(b.q);
  });
});

describe("a sale of raw charcoal that lost a part as dust", () => {
  it("cuts the same part when it is corrected, also after the dust percent went to zero", async () => {
    const b = await books();
    await b.q(`update company_settings set sift_percent = 15 where id = 1`);
    await postCharcoalPurchase(b.q, {
      ...by, docDate: "2026-03-05", supplierId: b.s1, gradeId: b.grade, bagWeightKg: "20", bags: 100, pricePerBag: "100", paymentMethod: "CreditOnAccount",
    });
    const typed = { quantityBags: 40, unitPrice: "200" };
    let { id, revenue } = await postSale(b.q, sale(b, typed));
    assert.equal(revenue, "6800.00");
    await b.q(`update company_settings set sift_percent = 0 where id = 1`);
    for (let i = 0; i < 3; i += 1) ({ id, revenue } = await correctSale(b.q, id, sale(b, typed)));
    assert.equal(revenue, "6800.00");
    ({ id, revenue } = await correctSale(b.q, id, sale(b, { ...typed, quantityBags: 20 })));
    assert.equal(revenue, "3400.00");
    // A sale typed today is not cut.
    assert.equal((await postSale(b.q, sale(b, typed))).revenue, "8000.00");
    await assertBooksSurviveBackup(b.q);
  });

  it("cuts the usual part of the new number of bags", async () => {
    const b = await books();
    await b.q(`update company_settings set sift_percent = 15 where id = 1`);
    await postCharcoalPurchase(b.q, {
      ...by, docDate: "2026-03-05", supplierId: b.s1, gradeId: b.grade, bagWeightKg: "20", bags: 500, pricePerBag: "100", paymentMethod: "CreditOnAccount",
    });
    // 15% of 4 bags is one whole bag, which is not 15% of 40.
    for (const [typed, right, revenue] of [[4, 40, "6800.00"], [3, 30, "5000.00"], [10, 100, "17000.00"]] as const) {
      const { id } = await postSale(b.q, sale(b, { quantityBags: typed }));
      const fixed = await correctSale(b.q, id, sale(b, { quantityBags: right }));
      assert.equal(fixed.revenue, revenue);
      await cancelDocument(b.q, { kind: "Sale", id: fixed.id, createdBy: "test", reason: "" });
    }
    await assertBooksSurviveBackup(b.q);
  });

  it("leaves its dust at the price of the other bags when a cost is put right later", async () => {
    const fines = async (b: Books) =>
      b.q<{ bags: string; value: string }>(
        `select l.bags_remaining::float8::text as bags, l.value_piastres::text as value from charcoal_lots l
           join charcoal_grades g on g.id = l.grade_id where g.code = 'fines' and l.bags_remaining > 0`,
      );
    for (const typed of ["1000", "50"]) {
      const b = await books();
      await b.q(`update company_settings set sift_percent = 15 where id = 1`);
      const buy = (pricePerBag: string) => ({
        ...by, docDate: "2026-03-05", supplierId: b.s1, gradeId: b.grade, bagWeightKg: "20", bags: 100, pricePerBag, paymentMethod: "CreditOnAccount" as const,
      });
      const { id } = await postCharcoalPurchase(b.q, buy(typed));
      await postSale(b.q, sale(b, { quantityBags: 40 }));
      await correctCharcoalPurchase(b.q, id, buy("100"));
      // 34 of the 40 bags are on the invoice, and 6 are dust.
      const p = await companyPnl(b.q, march);
      assert.deepEqual([p.revenue, p.cogs], [6_800_00n, 3_400_00n], typed);
      assert.deepEqual(await fines(b), [{ bags: "6", value: "60000" }]);
      const dust = await b.id(`select id from charcoal_grades where code = 'fines'`);
      await postSale(b.q, sale(b, { docDate: "2026-04-05", gradeId: dust, quantityBags: 6, unitPrice: "20" }));
      assert.equal((await companyPnl(b.q, april)).operatingProfit, -480_00n);
      await assertBooksSurviveBackup(b.q);
    }
    const b = await books();
    await b.q(`update company_settings set sift_percent = 15 where id = 1`);
    const { id } = await postWoodDelivery(b.q, truck(b, { pricePerTon: "500" }));
    await run(b);
    await postSale(b.q, sale(b, { quantityBags: 100 }));
    await correctWoodDelivery(b.q, id, truck(b));
    assert.equal((await companyPnl(b.q, march)).cogs, 8_500_00n);
    assert.deepEqual(await fines(b), [{ bags: "15", value: "150000" }]);
    await assertBooksSurviveBackup(b.q);
  });

  it("keeps a price with three decimals", async () => {
    const b = await books();
    const natural = await b.id(`select id from charcoal_grades where code = 'natural'`);
    await postCharcoalPurchase(b.q, {
      ...by, docDate: "2026-03-05", supplierId: b.s1, gradeId: natural, bagWeightKg: "1", bags: 10_000, pricePerBag: "22.125", paymentMethod: "CreditOnAccount",
    });
    assert.equal(await supplierBalanceCents(b.q, b.s1), 221_250_00n);
    const sold = await postSale(b.q, sale(b, { gradeId: natural, bagWeightKg: "1", quantityBags: 10_000, unitPrice: "33.333" }));
    assert.equal(sold.revenue, "333330.00");
    await assertBooksSurviveBackup(b.q);
  });
});

describe("costs inside a kiln run", () => {
  it("can be put right while the run is open, and are refused after it closed", async () => {
    const b = await books();
    await postWoodDelivery(b.q, truck(b));
    const batchId = (await startLine(b.q, {
      chamberIds: [1], species: [{ woodTypeId: b.lemon, tons: "10" }], startDocDate: "2026-03-03", createdBy: "test",
    })).ids[0]!;
    const cost = { batchId, categoryId: b.fuel, amount: "70", paymentMethod: "CashVault" as const, docDate: "2026-03-04", description: "", createdBy: "test" };
    const { id } = await addBatchDirectCost(b.q, cost);
    const spent = await postExpense(b.q, { ...cost, chamberId: null });
    const { id: fixed } = await correctPlain(b.q, "RunCost", id, { ...cost, amount: "90" }, addBatchDirectCost);
    await cancelDocument(b.q, { kind: "Expense", id: spent.id, createdBy: "test", reason: "" });
    assert.equal(await accountBalance(b.q, A.WIP), 10_090_00n);
    const closed = await finishBatch(b.q, { batchId, totalBags: 100, bagTypeId: b.bag, endDocDate: "2026-03-10", closedBy: "test" });
    assert.equal(closed.totalBatchCost, "10090.00");
    await assertBooksSurviveBackup(b.q);
    await assertRefused(b.q, () => cancelDocument(b.q, { kind: "RunCost", id: fixed, createdBy: "test", reason: "" }), "IMMUTABLE", "Reopen the run first");
  });
});

describe("a kiln run", () => {
  it("can be opened again while its kiln already burns the next load", async () => {
    const b = await books();
    await postWoodDelivery(b.q, truck(b, { weightTons: "20" }));
    const first = await run(b);
    const second = (await startLine(b.q, {
      chamberIds: [1], species: [{ woodTypeId: b.lemon, tons: "10" }], startDocDate: "2026-03-11", createdBy: "test",
    })).ids[0]!;
    await reopenBatch(b.q, { batchId: first, reason: "wrong bags", userId: "test" });
    // The wage of a later day belongs to the kiln that is burning, not to the run on the desk.
    const day = await postLaborLog(b.q, { ...by, docDate: "2026-03-12", workerId: b.worker, attendance: "Full", targets: [{ kind: "Line", id: 1 }] });
    assert.deepEqual(day.shares.map((s) => [s.target, s.id]), [["Kiln", second]]);
    await assertBooksSurviveBackup(b.q);
    await finishBatch(b.q, { batchId: first, totalBags: 90, bagTypeId: b.bag, endDocDate: "2026-03-10", closedBy: "test" });
    assert.deepEqual(await b.q(`select status from chambers where id = 1`), [{ status: "Loading" }]);
    await finishBatch(b.q, { batchId: second, totalBags: 100, bagTypeId: b.bag, endDocDate: "2026-03-20", closedBy: "test" });
    assert.deepEqual(await b.q(`select status from chambers where id = 1`), [{ status: "Available" }]);
    await assertBooksSurviveBackup(b.q);
  });

  it("keeps its step dates in order, and lets one be put right", async () => {
    const b = await books();
    await postWoodDelivery(b.q, truck(b));
    const batchId = (await startLine(b.q, {
      chamberIds: [1], species: [{ woodTypeId: b.lemon, tons: "10" }], startDocDate: "2026-03-03", createdBy: "test",
    })).ids[0]!;
    const step = (status: "InProgress" | "Cooling", docDate: string) => setBatchStatus(b.q, { batchId, status, docDate, userId: "test" });
    await step("InProgress", "2026-03-09");
    await assertRefused(b.q, () => step("Cooling", "2026-03-08"), "INVALID_DATE");
    await step("Cooling", "2026-03-15");
    const move = (docDate: string) => setStepDate(b.q, { batchId, status: "InProgress", docDate, userId: "test" });
    await move("2026-03-04");
    await assertRefused(b.q, () => move("2026-03-16"), "INVALID_DATE");
    await assertRefused(b.q, () => move("2026-03-02"), "INVALID_DATE");
  });

  it("gives its wood back when the load was a mistake", async () => {
    const b = await books();
    await postWoodDelivery(b.q, truck(b, { weightTons: "10.0001", pricePerTon: "999.99", unloadingCost: "77.77" }));
    const start = await snapshot(b);
    const load = () => startLine(b.q, {
      chamberIds: [1, 2], species: [{ woodTypeId: b.lemon, tons: "3.3333" }], startDocDate: "2026-03-03", createdBy: "test",
    });
    const { ids } = await load();
    await postLaborLog(b.q, { ...by, docDate: "2026-03-04", workerId: b.worker, attendance: "Full", targets: [{ kind: "Line", id: 1 }] });
    await assertBooksSurviveBackup(b.q);
    await cancelLoad(b.q, { batchId: ids[0]!, userId: "test" });
    const [other] = await b.q<{ v: string }>(`select total_direct_cost::text as v from production_batches`);
    assert.equal(other!.v, "100.00");
    await cancelLoad(b.q, { batchId: ids[1]!, userId: "test" });
    assert.deepEqual((await snapshot(b)).wood, start.wood);
    assert.equal(await accountBalance(b.q, A.WIP), 0n);
    assert.equal((await companyPnl(b.q, all)).expenses, 100_00n);
    assert.equal((await b.q(`select 1 from chambers where status = 'Available'`)).length, 8);
    await assertBooksSurviveBackup(b.q);
    const [next] = (await load()).ids;
    await addBatchDirectCost(b.q, {
      batchId: next!, categoryId: b.fuel, amount: "5", paymentMethod: "CashVault", docDate: "2026-03-04", description: "", createdBy: "test",
    });
    await assertRefused(b.q, () => cancelLoad(b.q, { batchId: next!, userId: "test" }), "HAS_COSTS");
  });

  it("can have its load put right, and keeps its steps, wages and costs", async () => {
    const mango = (b: Books) => b.id(`select id from wood_types where code = 'mango'`);
    /** 6 tons of lemon and 2 of mango in kiln 2 on the 3rd. Or he typed 8 of lemon in kiln 5 on the 5th, and sees it later. */
    const month = async (seen: "at once" | "while it burns" | "when it is finished") => {
      const b = await books();
      await postWoodDelivery(b.q, truck(b, { weightTons: "7.0001", pricePerTon: "999.99", unloadingCost: "77.77" }));
      await postWoodDelivery(b.q, truck(b, { weightTons: "9", pricePerTon: "1100" }));
      await postWoodDelivery(b.q, truck(b, { weightTons: "9", woodTypeId: await mango(b), pricePerTon: "2000" }));
      const right = {
        chamberId: 2, startDocDate: "2026-03-03", createdBy: "test",
        species: [{ woodTypeId: b.lemon, tons: "6" }, { woodTypeId: await mango(b), tons: "2" }],
      };
      const typed = { ...right, chamberId: 5, startDocDate: "2026-03-05", species: [{ woodTypeId: b.lemon, tons: "8" }] };
      const { id: batchId } = await startBatch(b.q, seen === "at once" ? right : typed);
      const fix = () => correctLoad(b.q, { ...right, batchId });
      const finish = () => finishBatch(b.q, { batchId, totalBags: 90, bagTypeId: b.bag, endDocDate: "2026-03-20", closedBy: "test" });
      // Line 1 has kilns 1 to 4, so the wage of the 4th is his only when the load is in the right kiln.
      for (const [docDate, targets] of [["2026-03-04", [{ kind: "Line", id: 1 }]], ["2026-03-07", [{ kind: "Kiln", id: batchId }]]] as const) {
        await postLaborLog(b.q, { ...by, docDate, workerId: b.worker, attendance: "Full", targets: [...targets] });
      }
      await setBatchStatus(b.q, { batchId, status: "InProgress", docDate: "2026-03-06", userId: "test" });
      await addBatchDirectCost(b.q, {
        batchId, categoryId: b.fuel, amount: "50", paymentMethod: "CashVault", docDate: "2026-03-08", description: "", createdBy: "test",
      });
      if (seen === "while it burns") {
        await assertRefused(b.q, () => correctLoad(b.q, { ...right, batchId, startDocDate: "2026-03-07" }), "INVALID_DATE", "2026-03-06");
        await fix();
        assert.deepEqual(await b.q(`select id, status from chambers where status <> 'Available'`), [{ id: 2, status: "InProgress" }]);
      }
      await finish();
      // The kiln burns its next load when he sees it, and that one stays where it is.
      const next = await startBatch(b.q, { ...typed, chamberId: 2, startDocDate: "2026-03-21", species: [{ woodTypeId: b.lemon, tons: "1" }] });
      if (seen === "when it is finished") {
        await assertRefused(b.q, fix, "IMMUTABLE", "Open it again first");
        await reopenBatch(b.q, { batchId, reason: "The load was wrong", userId: "test" });
        await fix();
        await finish();
      }
      assert.deepEqual(await b.q(`select id, status from chambers where status <> 'Available'`), [{ id: 2, status: "Loading" }]);
      await cancelLoad(b.q, { batchId: next.id, userId: "test" });
      await assertBooksSurviveBackup(b.q);
      return {
        ...(await snapshot(b)),
        run: await b.q(`select chamber_id, wood_consumed_tons, fifo_wood_cost, total_batch_cost, start_doc_date::text from production_batches`),
        steps: await b.q(`select status, doc_date::text from batch_steps order by doc_date, id`),
        holds: await b.q(`select wood_type_id, tons, wood_cost, bags from batch_species order by id`),
        wages: await b.q(`select target, batch_id, sum(amount)::text as v from labor_shares group by 1, 2 having sum(amount) <> 0 order by 1, 2`),
      };
    };
    const right = await month("at once");
    assert.equal(right.wages.length, 1);
    assert.deepEqual(await month("while it burns"), right);
    assert.deepEqual(await month("when it is finished"), right);
  });
});
