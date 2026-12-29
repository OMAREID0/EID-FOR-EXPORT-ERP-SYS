import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { companyPnl } from "./company-pnl.ts";
import { dayStatuses, markNoWork } from "./daily.ts";
import { formatCents } from "./decimal.ts";
import { postCashCount } from "./cash-count.ts";
import { CLOSE_ITEMS, type CloseItem, closeChecks, fairOverhead } from "./close-checks.ts";
import { bookMonthEnd, bookOpenMonths, closedMonths, closeMonth, monthFigures } from "./month-close.ts";
import { ensureFiscalYear, type Month, openMonths } from "./periods.ts";
import {
  accountBalance,
  buyPacking,
  correctPlain,
  correctSale,
  countCharcoal,
  countPacking,
  disposeAsset,
  finishBatch,
  money,
  plantAlerts,
  postAsset,
  postCharcoalPurchase,
  postCustomerPayment,
  postExpense,
  postLaborLog,
  postOpening,
  postOwnerMove,
  postPayroll,
  postRebate,
  postSale,
  postSupplierPayment,
  postWoodDelivery,
  savePackingItem,
  settleWoodPile,
  startBatch,
  startLine,
  taxYearToEnd,
  undoDisposal,
  walletBalance,
} from "./posting.ts";
import { percentOf, saveRate } from "./rates.ts";
import { assertBooksSurviveBackup, assertRefused, assertReportsAgree, giveRates, makeTestDb } from "./test-db.ts";
import { ACCOUNTS as A } from "./types.ts";

const by = { createdBy: "test", notes: "" };
const lastDay = (code: string) => {
  const [y, m] = code.split("-").map(Number) as [number, number];
  return `${code}-${new Date(Date.UTC(y, m, 0)).getUTCDate()}`;
};
const daysOf = (code: string) =>
  Array.from({ length: Number(lastDay(code).slice(8)) }, (_, i) => `${code}-${String(i + 1).padStart(2, "0")}`);

/**
 * 100,000 EGP of cash, 5,000 kg of lump charcoal at 10 EGP, a machine that loses 1,000 EGP a
 * month, and 20% income tax.
 */
async function books(start = "2026-03") {
  const { q } = await makeTestDb();
  await ensureFiscalYear(q, Number(start.slice(0, 4)));
  await q(`update company_settings set go_live_date = $1, sift_percent = 0 where id = 1`, [`${start}-01`]);
  const id = async (sql: string) => (await q<{ id: number }>(sql))[0]!.id;
  const supplier = await id(`insert into suppliers (name) values ('S') returning id`);
  const buyer = await id(`insert into customers (name, customer_type) values ('B', 'Local') returning id`);
  const grade = await id(`select id from charcoal_grades where code = 'natural'`);
  const fuel = await id(`select id from expense_categories where code = 'Fuel'`);
  await postOpening(q, {
    partyType: "Vault", partyId: null, accountCode: A.CashVault, docDate: `${start}-01`, amount: 100_000_00n, direction: "Debit",
    createdBy: "test",
  });
  await postCharcoalPurchase(q, {
    ...by, docDate: `${start}-02`, supplierId: supplier, gradeId: grade, bagWeightKg: "1", bags: 5000, pricePerBag: "10",
    paymentMethod: "CreditOnAccount",
  });
  await postAsset(q, {
    ...by, docDate: `${start}-01`, name: "Sorting machine", center: "Factory", value: "12000", startMonth: start,
    lifeMonths: 12, paymentMethod: "Owned", supplierId: null,
  });
  const rate = { fromDate: `${start}-01`, createdBy: "test" };
  await saveRate(q, { ...rate, kind: "Tax", key: "", value: "20" });
  const overhead = () => saveRate(q, { ...rate, kind: "Overhead", key: "", value: "0" });
  const sale = (docDate: string, kilos: number, unitPrice: string) => ({
    ...by, docDate, customerId: buyer, gradeId: grade, bagWeightKg: "1", quantityBags: kilos, unitPrice, amountPaid: "0",
    paymentMethod: "CreditOnAccount" as const,
  });
  const sell = (docDate: string, kilos: number, unitPrice: string) => postSale(q, sale(docDate, kilos, unitPrice));
  const spend = (docDate: string, amount: string) =>
    postExpense(q, {
      createdBy: "test", docDate, categoryId: fuel, amount, paymentMethod: "CashVault", description: "", chamberId: null, batchId: null,
    });
  const month = async (code: string): Promise<Month> => (await openMonths(q)).find((m) => m.code === code)!;
  const reasons = Object.fromEntries(CLOSE_ITEMS.map((item) => [item, "test"])) as Record<CloseItem, string>;
  const close = async (code: string) =>
    closeMonth(q, { periodId: (await month(code)).id, reasons, createdBy: "test", appVersion: "11.0.0" });
  const books = async () => (await q<{ v: string }>(
    `select (select count(*) from journal_entries) || '/' || (select count(*) from asset_depreciation) as v`))[0]!.v;
  /** The cash he counted on the evening of a day. */
  const count = (evening: string, wallet: "Vault" | "Shop", countedCash: string) =>
    postCashCount(q, { ...by, docDate: evening, wallet, countedCash });
  /** What the list for closing a month says, without the good lines. */
  const missing = async (code: string) =>
    Object.fromEntries((await closeChecks(q, await month(code))).filter((c) => c.missing.length).map((c) => [c.item, c.missing]));
  return { q, id, supplier, buyer, grade, fuel, overhead, sale, sell, spend, month, close, reasons, books, count, missing };
}
type Books = Awaited<ReturnType<typeof books>>;

/** March: 15,000 of sales that cost 10,000, 1,000 of diesel, 1,000 the machine lost. */
async function march(b: Books) {
  const { id } = await b.sell("2026-03-10", 1000, "15");
  await b.spend("2026-03-11", "1000");
  return id;
}

/** The month end of a trial, undone afterwards. */
async function trial<T>(b: Books, work: () => Promise<T>): Promise<T> {
  await b.q("begin");
  try {
    return await work();
  } finally {
    await b.q("rollback");
  }
}

describe("closing a month", () => {
  it("says what is missing, and closes only when each thing is done or has a reason", async () => {
    const b = await books();
    await march(b);
    const lemon = await b.id(`select id from wood_types where code = 'lemon'`);
    const truck = { ...by, supplierId: b.supplier, woodTypeId: lemon, weightTons: "10", pricePerTon: "1000" };
    await postWoodDelivery(b.q, { ...truck, docDate: "2026-03-12" });
    await settleWoodPile(b.q, { docDate: "2026-03-12", woodTypeId: lemon, tonsCounted: "10", createdBy: "test" });
    await postWoodDelivery(b.q, { ...truck, docDate: "2026-03-20" });
    const month = await b.month("2026-03");
    const look = async () => Object.fromEntries((await closeChecks(b.q, month)).map((c) => [c.item, c.missing]));

    const first = await look();
    assert.deepEqual(Object.keys(first), [...CLOSE_ITEMS]);
    // The 1st holds only opening balances and his own machine, so nobody typed it.
    assert.equal(first.days!.length, 31 - 5);
    assert.deepEqual(first.wood, [{ name: { en: "Lemon", ar: "ليمون" }, day: "2026-03-12" }]);
    assert.deepEqual(first.rates, [{ word: "overheadRate" }]);
    assert.deepEqual([first.assets!.length, first.runs!.length, first.drafts!.length, first.checks!.length], [0, 1, 0, 0]);
    assert.deepEqual(first.wages!.map((m) => m.day), ["2026-03-02", "2026-03-10", "2026-03-11", "2026-03-12", "2026-03-20"]);
    assert.deepEqual(first.cash, [{ wallet: "Vault", day: null }]);
    assert.deepEqual(first.charcoal, [{ name: { en: "Store · Lump charcoal", ar: "المخزن · فحم" }, day: null }]);
    const close = (reasons: Partial<Record<CloseItem, string>>) =>
      closeMonth(b.q, { periodId: month.id, reasons, createdBy: "test", appVersion: "" });
    await assertRefused(b.q, () => close({ ...b.reasons, wood: " " }), "REASON_REQUIRED");

    await settleWoodPile(b.q, { docDate: "2026-03-31", woodTypeId: lemon, tonsCounted: "20", createdBy: "test" });
    await markNoWork(b.q, { days: daysOf("2026-03"), noWork: true, createdBy: "test" });
    await b.overhead();
    const man = await b.id(`insert into workers (name, base_daily_rate) values ('W', 100) returning id`);
    for (const { day } of first.wages!) {
      await postLaborLog(b.q, { ...by, workerId: man, docDate: day!, attendance: "Full", targets: [{ kind: "General" }], bonus: "0", deduction: "0" });
    }
    await b.count("2026-03-31", "Vault", "99000");
    await countCharcoal(b.q, { docDate: "2026-03-31", gradeId: b.grade, bagWeightKg: "1", counted: "4000", userId: "test", role: "Admin" });
    assert.deepEqual(Object.keys(await b.missing("2026-03")), ["usual", "runs"]);
    await close({ runs: "They match", usual: "Salaries and rent are in" });
    const [log] = await b.q<{ after_json: string }>(`select after_json from audit_log where entity = 'Month'`);
    assert.deepEqual(JSON.parse(log!.after_json).reasons, { runs: "They match", usual: "Salaries and rent are in" });
    // The notebooks are compared once.
    const april = (await openMonths(b.q))[0]!;
    assert.equal(april.code, "2026-04");
    // Wood that first came in May is not asked for in April.
    const mango = await b.id(`select id from wood_types where code = 'mango'`);
    await postWoodDelivery(b.q, { ...truck, woodTypeId: mango, docDate: "2026-05-05" });
    assert.deepEqual((await closeChecks(b.q, april)).find((c) => c.item === "wood")!.missing, []);
    assert.deepEqual((await closeChecks(b.q, april)).find((c) => c.item === "runs")!.missing, []);
    await assertBooksSurviveBackup(b.q);
  });

  it("charges the machine and the tax, and keeps the figures", async () => {
    const b = await books();
    await march(b);
    const f = await b.close("2026-03");
    assert.deepEqual(
      [f.sales, f.cost, f.operatingProfit, f.incomeTax, f.corrections, f.netProfit],
      ["15000.00", "12000.00", "3000.00", "600.00", "0.00", "2400.00"],
    );
    assert.deepEqual(f.markup, { afterTax: "20.00", state: "OnTarget", alert: false });
    assert.deepEqual([f.year.from, f.year.netProfit, f.year.markup.afterTax], ["2026-03-01", "2400.00", "20.00"]);
    assert.equal(await accountBalance(b.q, A.IncomeTaxPayable), -600_00n);
    const total = (rows: { amount: string }[]) => rows.reduce((sum, r) => sum + Number(r.amount), 0);
    assert.equal(total(f.has), total(f.owes));

    const [kept] = await closedMonths(b.q);
    assert.deepEqual([kept!.code, kept!.appVersion, kept!.figures], ["2026-03", "11.0.0", f]);
    await assertRefused(b.q, () => b.spend("2026-03-20", "10"), "PERIOD_HARD_CLOSED");
    await assertRefused(b.q, () => b.spend("2026-02-20", "10"), "BEFORE_FIRST_DAY");
    await assertReportsAgree(b.q);
    await assertBooksSurviveBackup(b.q);
  });

  it("closes in order, once, and not before the month is over", async () => {
    const b = await books();
    await march(b);
    const april = await b.month("2026-04");
    const args = { reasons: b.reasons, createdBy: "test", appVersion: "" };
    await assertRefused(b.q, () => closeMonth(b.q, { ...args, periodId: april.id }), "NOT_NEXT");
    const first = await b.month("2026-03");
    await assertRefused(b.q, () => closeMonth(b.q, { ...args, periodId: first.id, today: "2026-03-30" }), "TOO_EARLY");
    await closeMonth(b.q, { ...args, periodId: first.id, today: "2026-03-31" });
    await assertRefused(b.q, () => closeMonth(b.q, { ...args, periodId: first.id }), "NOT_NEXT");
  });

  it("shows before closing exactly what closing gives, and a trial leaves nothing", async () => {
    const b = await books();
    await march(b);
    await b.sell("2026-04-08", 1000, "15");
    await b.count("2026-03-15", "Vault", "98900");
    const before = await b.books();
    const month = await b.month("2026-03");
    const shown = await trial(b, async () => {
      await bookMonthEnd(b.q, month, { docDate: month.to, createdBy: "test" });
      return monthFigures(b.q, month);
    });
    // Home shows all open months at once, each with its own share.
    const april = { from: "2026-04-01", to: "2026-04-30" };
    const home = await trial(b, async () => {
      await bookOpenMonths(b.q);
      return companyPnl(b.q, april);
    });
    assert.equal(await b.books(), before);
    assert.deepEqual(await b.close("2026-03"), shown);
    const closed = await b.close("2026-04");
    assert.equal(formatCents(home.netProfit), closed.netProfit);
    // Of March: 3,000, less the 100 that were missing in the vault.
    assert.equal(shown.operatingProfit, "2900.00");
    // 5,000 less the machine, and 20% of that.
    assert.deepEqual([closed.operatingProfit, closed.incomeTax], ["4000.00", "800.00"]);
  });

  it("gives tax back after a losing month, and never charges a loss", async () => {
    const b = await books();
    await march(b);
    await b.close("2026-03");
    await b.sell("2026-04-08", 100, "10");
    await b.spend("2026-04-09", "1500");
    const april = await b.close("2026-04");
    // 3,000 − 2,500 leave 500 for the year, and 100 of tax: 500 comes back.
    assert.deepEqual([april.operatingProfit, april.incomeTax, april.netProfit], ["-2500.00", "-500.00", "-2000.00"]);
    assert.deepEqual([april.markup.state, april.markup.alert], ["Loss", true]);
    await b.spend("2026-05-09", "4000");
    const may = await b.close("2026-05");
    assert.deepEqual([may.operatingProfit, may.incomeTax, may.year.incomeTax], ["-5000.00", "-100.00", "0.00"]);
    assert.equal(may.markup.state, "NoSales");
    assert.equal(may.markup.alert, true);
    assert.equal(await accountBalance(b.q, A.IncomeTaxPayable), 0n);
    await assertBooksSurviveBackup(b.q);
  });

  it("keeps a closed month as it was, and puts its mistakes and their tax beside the next one", async () => {
    const b = await books();
    const saleId = await march(b);
    const first = await b.close("2026-03");
    // The March price was 14, not 15: 1,000 less.
    await correctSale(b.q, saleId, b.sale("2026-03-10", 1000, "14"));
    await b.sell("2026-04-08", 1000, "15");
    const april = await b.close("2026-04");
    assert.deepEqual(
      [april.operatingProfit, april.incomeTax, april.corrections, april.netProfit],
      ["4000.00", "800.00", "-800.00", "2400.00"],
    );
    assert.equal(april.markup.afterTax, "29.09");
    // The mistake is in no month, but it is in the percent of the year: 4,800 ÷ 23,000.
    assert.deepEqual([april.year.netProfit, april.year.markup.afterTax, april.threeMonths.markup.afterTax], ["4800.00", "20.86", "20.86"]);
    // 20% of everything: 3,000 − 1,000 + 4,000.
    assert.equal(await accountBalance(b.q, A.IncomeTaxPayable), -1_200_00n);
    const again = await monthFigures(b.q, { id: 0, code: "2026-03", from: "2026-03-01", to: "2026-03-31" });
    assert.deepEqual(again, first);
    assert.deepEqual((await closedMonths(b.q)).map((m) => m.code), ["2026-04", "2026-03"]);

    // Nothing new in May but the machine: the tax on corrections is not booked twice.
    const may = await b.close("2026-05");
    assert.deepEqual([may.operatingProfit, may.incomeTax, may.corrections], ["-1000.00", "-200.00", "0.00"]);
    await assertReportsAgree(b.q);
    await assertBooksSurviveBackup(b.q);
  });

  it("starts the tax again on 1 January", async () => {
    const b = await books("2025-12");
    await b.sell("2025-12-10", 1000, "15");
    const december = await b.close("2025-12");
    assert.equal(december.incomeTax, "800.00");
    await b.spend("2026-01-10", "1000");
    const january = await b.close("2026-01");
    // A new year: the loss gives nothing back.
    assert.deepEqual([january.operatingProfit, january.incomeTax, january.year.from], ["-2000.00", "0.00", "2026-01-01"]);
    assert.equal(january.threeMonths.from, "2025-12-01");
    assert.equal(await accountBalance(b.q, A.IncomeTaxPayable), -800_00n);
  });

  it("takes a tax payment off the estimate, and not off the profit", async () => {
    const b = await books();
    await march(b);
    await b.close("2026-03");
    const tax = { ...by, docDate: "2026-04-05", direction: "Tax" as const, wallet: "Vault" as const };
    // More than the estimate of 600 would be in no profit.
    const much = await postOwnerMove(b.q, { ...tax, amount: "1000" });
    assert.deepEqual(much.over, { amount: "400.00", canEnd: false });
    assert.equal((await correctPlain(b.q, "OwnerMove", much.id, { ...tax, amount: "600" }, postOwnerMove)).over, null);
    assert.equal(await accountBalance(b.q, A.IncomeTaxPayable), 0n);
    assert.equal(await walletBalance(b.q, "Vault"), 100_000_00n - 1_000_00n - 600_00n);
    assert.equal((await companyPnl(b.q, { from: "2026-04-01", to: "2026-04-30" })).netProfit, 0n);
    const { REPORT_RUN } = await import("./report-queries.ts");
    const flow = await REPORT_RUN.cashFlow(b.q, { from: "2026-04-01", to: "2026-04-30", partyId: null, wallet: null });
    assert.deepEqual(flow.rows[1], [{ en: "Income tax paid", ar: "ضريبة دخل مدفوعة" }, "0.00", "600.00"]);
    await assertBooksSurviveBackup(b.q);
  });
});

describe("the last tax payment for a year", () => {
  /** 2025 is closed with 8,000 of profit and an estimate of 1,600. January 2026 has 500 of its own. */
  async function yearOver() {
    const b = await books("2025-01");
    await b.sell("2025-01-10", 4000, "15");
    for (let m = 1; m <= 12; m += 1) await b.close(`2025-${String(m).padStart(2, "0")}`);
    await b.sell("2026-01-10", 500, "15");
    await b.close("2026-01");
    assert.equal(await accountBalance(b.q, A.IncomeTaxPayable), -2_100_00n);
    return b;
  }
  const pay = { ...by, docDate: "2026-02-10", direction: "Tax" as const, wallet: "Vault" as const, lastOfYear: true };

  it("puts the difference to the estimate beside the month, and leaves the estimate of this year", async () => {
    const b = await yearOver();
    const { id } = await postOwnerMove(b.q, { ...pay, amount: "2000" });
    assert.equal(await accountBalance(b.q, A.IncomeTaxPayable), -500_00n);
    // It was less, 1,500: the same button takes the old difference back.
    await correctPlain(b.q, "OwnerMove", id, { ...pay, amount: "1500" }, postOwnerMove);
    assert.equal(await accountBalance(b.q, A.IncomeTaxPayable), -500_00n);
    await b.sell("2026-02-12", 100, "20");
    const february = await b.close("2026-02");
    assert.deepEqual(
      [february.operatingProfit, february.incomeTax, february.corrections, february.netProfit],
      ["1000.00", "200.00", "100.00", "900.00"],
    );
    // The next month does not take it back, and pays its own tax.
    await b.sell("2026-03-12", 100, "20");
    const march = await b.close("2026-03");
    assert.deepEqual([march.incomeTax, march.corrections], ["200.00", "0.00"]);
    assert.equal(await accountBalance(b.q, A.IncomeTaxPayable), -900_00n);
    await assertReportsAgree(b.q);
    await assertBooksSurviveBackup(b.q);
  });

  it("waits for the end of the year, and is not for a year that the books hold in part", async () => {
    const b = await yearOver();
    assert.deepEqual([await taxYearToEnd(b.q, "2026-02-10"), await taxYearToEnd(b.q, "2027-02-10")], [2025, null]);
    const part = await books("2025-06");
    assert.equal(await taxYearToEnd(part.q, "2026-02-10"), null);
    await assertRefused(part.q, () => postOwnerMove(part.q, { ...pay, amount: "10" }), "VALIDATION", "from its start");
  });
});

describe("cash that is missing", () => {
  it("is a cost of the month when it closes, less what he typed since", async () => {
    const b = await books();
    await march(b);
    await b.count("2026-03-20", "Vault", "98500");
    assert.deepEqual((await b.missing("2026-03")).cash, [{ wallet: "Vault", day: "2026-03-20", amounts: ["-500.00"] }]);
    assert.deepEqual((await plantAlerts(b.q)).cashGaps, [{ wallet: "Vault", day: "2026-03-20", off: "-500.00" }]);
    // A line he forgot explains a part of it. What he spends after the count has nothing to do with it.
    await b.spend("2026-03-18", "300");
    await b.spend("2026-03-25", "1000");
    assert.deepEqual((await b.missing("2026-03")).cash, [{ wallet: "Vault", day: "2026-03-20", amounts: ["-200.00"] }]);
    const f = await b.close("2026-03");
    // 10,000 of charcoal, 2,300 of diesel, 1,000 the machine lost, 200 missing.
    assert.deepEqual([f.cost, f.operatingProfit, f.adminCosts], ["13500.00", "1500.00", "200.00"]);
    assert.equal(f.boxes.find((x) => x.wallet === "Vault")!.amount, "97500.00");
    assert.equal(await walletBalance(b.q, "Vault"), 97_500_00n);
    assert.deepEqual((await plantAlerts(b.q)).cashGaps, []);
    // The program wrote it on the last day, when he did nothing.
    assert.deepEqual(await dayStatuses(b.q, "2026-03-31", "2026-03-31"), [{ day: "2026-03-31", status: "Empty" }]);

    // The next count fits, so nothing is charged twice.
    await b.sell("2026-04-08", 1000, "15");
    await b.count("2026-04-10", "Vault", "97500");
    assert.equal((await b.missing("2026-04")).cash, undefined);
    assert.equal((await b.close("2026-04")).operatingProfit, "4000.00");
    await assertReportsAgree(b.q);
    await assertBooksSurviveBackup(b.q);
  });

  it("is never more than the box holds, and what was found is a gain", async () => {
    const b = await books();
    await march(b);
    await postOwnerMove(b.q, { ...by, docDate: "2026-03-05", direction: "PutIn", wallet: "Shop", amount: "100" });
    await b.count("2026-03-05", "Shop", "20");
    await postExpense(b.q, {
      createdBy: "test", docDate: "2026-03-07", categoryId: await b.id(`select id from expense_categories where code = 'Tools'`), amount: "60",
      paymentMethod: "Shop", description: "", chamberId: null, batchId: null,
    });
    await b.count("2026-03-31", "Vault", "99070");
    assert.deepEqual((await b.missing("2026-03")).cash, [
      { wallet: "Vault", day: "2026-03-31", amounts: ["70.00"] },
      { wallet: "Shop", day: "2026-03-05", amounts: ["-80.00"] },
    ]);
    const f = await b.close("2026-03");
    // 3,000 less 60 of tools and 40 that were left in the box, and 70 more in the vault.
    assert.equal(f.operatingProfit, "2970.00");
    assert.deepEqual([await walletBalance(b.q, "Shop"), await walletBalance(b.q, "Vault")], [0n, 99_070_00n]);
    await assertReportsAgree(b.q);
    await assertBooksSurviveBackup(b.q);
  });
});

/** A pile counted wrong, and counted again in a later month. */
describe("a mistake of an older count", () => {
  it("stands beside the month that finds it, with its tax, for wood, charcoal and empty bags", async () => {
    const b = await books();
    await march(b);
    const lemon = await b.id(`select id from wood_types where code = 'lemon'`);
    const truck = (docDate: string) =>
      postWoodDelivery(b.q, { ...by, docDate, supplierId: b.supplier, woodTypeId: lemon, weightTons: "10", pricePerTon: "1000" });
    const pile = (docDate: string, tonsCounted: string) =>
      settleWoodPile(b.q, { docDate, woodTypeId: lemon, tonsCounted, createdBy: "test" });
    const store = (docDate: string, counted: string) =>
      countCharcoal(b.q, { docDate, gradeId: b.grade, bagWeightKg: "1", counted, userId: "test", role: "Admin" });
    const { id: sack } = await savePackingItem(b.q, { name: "Sack", bagTypeId: null });
    await buyPacking(b.q, {
      ...by, docDate: "2026-03-04", supplierId: b.supplier, itemId: sack, quantity: 100, totalAmount: "500", paymentMethod: "CreditOnAccount",
    });
    const sacks = (docDate: string, counted: number) => countPacking(b.q, { docDate, itemId: sack, counted, createdBy: "test" });
    const says = (f: Awaited<ReturnType<Books["close"]>>) => [f.operatingProfit, f.counts, f.corrections];

    await truck("2026-03-12");
    await pile("2026-03-31", "7");
    await store("2026-03-31", "3900");
    await sacks("2026-03-31", 80);
    // Missing: 3 tons, 100 kg of charcoal at 10, 20 bags at 5.
    assert.deepEqual(says(await b.close("2026-03")), ["-1100.00", "-4100.00", "0.00"]);

    // April finds 2 of the 3 tons, half of the charcoal and all the bags. None of that was earned in April.
    await truck("2026-04-05");
    await pile("2026-04-30", "19");
    await store("2026-04-30", "3950");
    await sacks("2026-04-30", 100);
    const april = await b.close("2026-04");
    // The machine lost 1,000. The 2,600 that came back carry 20% of the 500 the year is above zero.
    assert.deepEqual(says(april), ["-1000.00", "0.00", "2500.00"]);
    assert.equal(april.markup.alert, true);

    // May finds 5 kg more of the charcoal that March missed, and loses a ton: that is of May.
    await pile("2026-05-31", "18");
    await store("2026-05-31", "3955");
    assert.deepEqual(says(await b.close("2026-05")).slice(0, 2), ["-2000.00", "-1000.00"]);
    // June counts right after a slip. 18 to 20: both tons are mistakes of March and May.
    await pile("2026-06-10", "14");
    await pile("2026-06-30", "20");
    assert.deepEqual(says(await b.close("2026-06")).slice(0, 2), ["-1000.00", "0.00"]);
    // July sees the same pile, and August finds a ton that nobody ever missed.
    await pile("2026-07-31", "20");
    await b.close("2026-07");
    await pile("2026-08-31", "21");
    assert.deepEqual(says(await b.close("2026-08")).slice(0, 2), ["0.00", "1000.00"]);
    await assertReportsAgree(b.q);
    await assertBooksSurviveBackup(b.q);
  });

  it("is remembered when the next count makes the same one", async () => {
    const b = await books();
    const store = (docDate: string, counted: string) =>
      countCharcoal(b.q, { docDate, gradeId: b.grade, bagWeightKg: "1", counted, userId: "test", role: "Admin" });
    await store("2026-03-15", "4000");
    await store("2026-03-31", "4000");
    assert.equal((await b.close("2026-03")).counts, "-10000.00");
    await store("2026-04-30", "4000");
    assert.equal((await b.close("2026-04")).counts, "0.00");
    await store("2026-05-31", "5000");
    const may = await b.close("2026-05");
    assert.deepEqual([may.operatingProfit, may.counts, may.corrections], ["-1000.00", "0.00", "10000.00"]);
    await assertBooksSurviveBackup(b.q);
  });

  it("shows the percent without what a count found", async () => {
    const b = await books();
    await march(b);
    await countCharcoal(b.q, { docDate: "2026-03-31", gradeId: b.grade, bagWeightKg: "1", counted: "4500", userId: "test", role: "Admin" });
    const f = await b.close("2026-03");
    // 3,000 and the 5,000 of the 500 kg that nobody knew of.
    assert.deepEqual([f.operatingProfit, f.counts, f.markup.afterTax, f.withoutFound?.afterTax], ["8000.00", "5000.00", "91.42", "20.00"]);
  });

  it("does not let extra wood hide charcoal that is missing, and says what a machine brought", async () => {
    const b = await books();
    const lemon = await b.id(`select id from wood_types where code = 'lemon'`);
    await postWoodDelivery(b.q, { ...by, docDate: "2026-03-03", supplierId: b.supplier, woodTypeId: lemon, weightTons: "20", pricePerTon: "1000" });
    await b.sell("2026-03-10", 3000, "12");
    await settleWoodPile(b.q, { docDate: "2026-03-31", woodTypeId: lemon, tonsCounted: "24", createdBy: "test" });
    await countCharcoal(b.q, { docDate: "2026-03-31", gradeId: b.grade, bagWeightKg: "1", counted: "1600", userId: "test", role: "Admin" });
    const [machine] = await b.q<{ id: number }>(`select id from fixed_assets`);
    await disposeAsset(b.q, { id: machine!.id, docDate: "2026-03-20", amount: "15000", wallet: "Vault", createdBy: "test" });
    const f = await b.close("2026-03");
    // 6,000 on the sales, 4 tons too many, 400 kg missing, and 3,000 above the 12,000 of the machine.
    assert.deepEqual([f.operatingProfit, f.counts, f.found, f.missed, f.soldAbove], ["9000.00", "0.00", "4000.00", "4000.00", "3000.00"]);
    // Without the wood and the machine: 2,000 less tax over 34,000.
    assert.deepEqual([f.withoutFound?.afterTax, f.withoutFound?.alert], ["4.70", true]);

    // Two kinds of wood in one month: 2 tons too many of one, 2 tons missing of the other, and 500 of cash.
    const mango = await b.id(`select id from wood_types where code = 'mango'`);
    await postWoodDelivery(b.q, { ...by, docDate: "2026-04-03", supplierId: b.supplier, woodTypeId: mango, weightTons: "10", pricePerTon: "1000" });
    await settleWoodPile(b.q, { docDate: "2026-04-30", woodTypeId: lemon, tonsCounted: "26", createdBy: "test" });
    await settleWoodPile(b.q, { docDate: "2026-04-30", woodTypeId: mango, tonsCounted: "8", createdBy: "test" });
    await b.count("2026-04-30", "Vault", "114500");
    const april = await b.close("2026-04");
    assert.deepEqual([april.counts, april.found, april.missed, april.soldAbove], ["-500.00", "2000.00", "2500.00", "0.00"]);
  });

  it("does not call a machine sold that was put back on the list", async () => {
    const b = await books();
    await b.sell("2026-03-10", 4000, "15");
    const [machine] = await b.q<{ id: number }>(`select id from fixed_assets`);
    const sell = (amount: string) => disposeAsset(b.q, { id: machine!.id, docDate: "2026-03-20", amount, wallet: "Vault", createdBy: "test" });
    await sell("135000");
    await undoDisposal(b.q, { id: machine!.id, createdBy: "test" });
    await sell("13500");
    const f = await b.close("2026-03");
    assert.deepEqual([f.soldAbove, f.withoutFound?.afterTax], ["1500.00", "40.00"]);
  });

  it("in a cash box is no gain when the money is found, or its paper is typed late", async () => {
    // On 28 March 11,000 left the vault for the supplier, and nobody typed it. Or the count did not see an envelope.
    const late: ((b: Books) => Promise<unknown>)[] = [
      (b) => postSupplierPayment(b.q, { ...by, docDate: "2026-04-03", supplierId: b.supplier, amount: "11000", paymentMethod: "CashVault" }),
      (b) => postOwnerMove(b.q, { ...by, docDate: "2026-04-03", direction: "Took", wallet: "Vault", amount: "11000" }),
      async () => undefined,
    ];
    for (const [i, typeIt] of late.entries()) {
      const b = await books();
      await b.sell("2026-03-10", 1000, "15");
      await b.count("2026-03-31", "Vault", "89000");
      assert.equal((await b.close("2026-03")).counts, "-11000.00");
      await typeIt(b);
      // April sells for 40,500 what cost 30,000, burns 14,500 of diesel, and the machine loses 1,000.
      await b.sell("2026-04-10", 3000, "13.5");
      await b.spend("2026-04-12", "14500");
      await b.count("2026-04-30", "Vault", i < 2 ? "74500" : "85500");
      const april = await b.close("2026-04");
      assert.deepEqual([april.operatingProfit, april.counts, april.corrections, april.markup.state], ["-5000.00", "0.00", "11000.00", "Loss"]);
    }
  });

  it("leaves the box as it was counted, so what is missing after it is seen", async () => {
    for (const [counted, off] of [["94000", "0.00"], ["92000", "-2000.00"], ["89000", "-5000.00"], ["87000", "-7000.00"]] as const) {
      const b = await books();
      const bill = (amount: string) =>
        ({ createdBy: "test", docDate: "2026-03-14", categoryId: b.fuel, amount, paymentMethod: "CashVault" as const, description: "", chamberId: null, batchId: null });
      const { id } = await postExpense(b.q, bill("1000"));
      await b.count("2026-03-31", "Vault", "94000");
      assert.equal((await b.close("2026-03")).counts, "-5000.00");
      // The bill was 6,000. That is what was missing on 31 March.
      await correctPlain(b.q, "Expense", id, bill("6000"), postExpense);
      assert.equal(await walletBalance(b.q, "Vault"), 94_000_00n);
      assert.equal((await b.count("2026-04-30", "Vault", counted)).variance, off);
      const april = await b.close("2026-04");
      assert.deepEqual([april.counts, april.corrections], [off, "0.00"]);
      await assertReportsAgree(b.q);
    }
  });

  it("does not stand for a paper from after the count", async () => {
    const b = await books();
    await b.sell("2026-03-10", 1000, "15");
    await b.count("2026-03-20", "Vault", "100500");
    const receipt = (amount: string) => ({ ...by, docDate: "2026-03-25", customerId: b.buyer, amount, paymentMethod: "CashVault" as const });
    const { id } = await postCustomerPayment(b.q, receipt("100"));
    await b.close("2026-03");
    await correctPlain(b.q, "CustomerPayment", id, receipt("600"), postCustomerPayment);
    assert.equal(await walletBalance(b.q, "Vault"), 101_100_00n);
    await b.count("2026-04-30", "Vault", "100600");
    const april = await b.close("2026-04");
    assert.deepEqual([april.counts, april.corrections], ["-500.00", "0.00"]);
    await assertBooksSurviveBackup(b.q);
  });

  it("does not make a month look good when a closed one is put right", async () => {
    const b = await books();
    await march(b);
    const bill = { createdBy: "test", docDate: "2026-03-14", categoryId: b.fuel, paymentMethod: "CashVault" as const, description: "", chamberId: null, batchId: null };
    const { id } = await postExpense(b.q, { ...bill, amount: "100" });
    // The bill was 600, so 500 are missing.
    await b.count("2026-03-31", "Vault", "98400");
    assert.equal((await b.close("2026-03")).operatingProfit, "2400.00");
    await correctPlain(b.q, "Expense", id, { ...bill, amount: "600" }, postExpense);
    await b.count("2026-04-30", "Vault", "98400");
    const april = await b.close("2026-04");
    assert.deepEqual([april.operatingProfit, april.counts, april.corrections], ["-1000.00", "0.00", "0.00"]);
    assert.equal(await walletBalance(b.q, "Vault"), 98_400_00n);

    // The bill was only 500 after all: 100 more were missing in March, and the box stays as it is.
    await correctPlain(b.q, "Expense", (await b.q<{ id: number }>(`select max(id) as id from expenses_ledger where reversed_on is null and amount = 600`))[0]!.id,
      { ...bill, amount: "500" }, postExpense);

    // A bill he forgot is a cost of the month he types it in. What May had as missing is found again.
    await b.count("2026-05-10", "Vault", "98000");
    const may = await b.close("2026-05");
    assert.deepEqual([may.operatingProfit, may.counts], ["-1400.00", "-400.00"]);
    await b.spend("2026-06-02", "400");
    await b.count("2026-06-30", "Vault", "98000");
    const june = await b.close("2026-06");
    assert.deepEqual([june.operatingProfit, june.counts, june.corrections], ["-1400.00", "0.00", "400.00"]);
    await assertReportsAgree(b.q);
    await assertBooksSurviveBackup(b.q);
  });
});

describe("a percent of tax that is typed late", () => {
  it("charges the months before beside this one", async () => {
    const b = await books();
    await b.q(`delete from dated_rates where kind = 'Tax'`);
    await march(b);
    assert.equal((await b.close("2026-03")).incomeTax, "0.00");
    await saveRate(b.q, { fromDate: "2026-04-01", createdBy: "test", kind: "Tax", key: "", value: "20" });
    await b.sell("2026-04-08", 1000, "15");
    const april = await b.close("2026-04");
    // 20% of the 4,000 of April, and beside it 20% of the 3,000 of March.
    assert.deepEqual([april.operatingProfit, april.incomeTax, april.corrections, april.netProfit], ["4000.00", "800.00", "-600.00", "2600.00"]);
    assert.equal(april.markup.afterTax, "29.09");
    await assertReportsAgree(b.q);
  });
});

describe("a month that still runs", () => {
  it("is charged the machines for the days that are gone, and the tax of that", async () => {
    const b = await books();
    await march(b);
    const month = await b.month("2026-03");
    const f = await trial(b, async () => {
      await bookMonthEnd(b.q, month, { docDate: "2026-03-20", createdBy: "test" });
      return monthFigures(b.q, month);
    });
    // 20 of 31 days of the 1,000 a month.
    assert.deepEqual([f.operatingProfit, f.incomeTax], ["3354.84", "670.97"]);
    assert.equal((await b.close("2026-03")).operatingProfit, "3000.00");
  });
});

describe("an export rebate", () => {
  const rebate = { ...by, docDate: "2026-03-20", wallet: "Bank" as const, amount: "5000" };

  it("stands beside its month with its own tax, and counts in the percent of the year", async () => {
    const b = await books();
    await march(b);
    const { id } = await postRebate(b.q, rebate);
    const f = await b.close("2026-03");
    assert.deepEqual(
      [f.sales, f.operatingProfit, f.incomeTax, f.rebates, f.corrections, f.netProfit],
      ["15000.00", "3000.00", "600.00", "4000.00", "0.00", "6400.00"],
    );
    assert.deepEqual([f.markup.afterTax, f.year.markup.afterTax], ["20.00", "53.33"]);
    assert.equal(await accountBalance(b.q, A.IncomeTaxPayable), -1_600_00n);
    await assertReportsAgree(b.q);

    // It was only 4,000. That belongs to March too, so it stays out of April.
    await correctPlain(b.q, "Rebate", id, { ...rebate, amount: "4000" }, postRebate);
    const april = await b.close("2026-04");
    assert.deepEqual([april.operatingProfit, april.incomeTax, april.rebates, april.corrections], ["-1000.00", "-200.00", "0.00", "-800.00"]);
    // 20% of 3,000 − 1,000 + 4,000.
    assert.equal(await accountBalance(b.q, A.IncomeTaxPayable), -1_200_00n);
    await assertReportsAgree(b.q);
    await assertBooksSurviveBackup(b.q);
  });

  it("does not hide a month that lost money", async () => {
    const b = await books();
    await march(b);
    await b.spend("2026-03-12", "5000");
    await postRebate(b.q, rebate);
    const f = await b.close("2026-03");
    assert.deepEqual([f.markup.state, f.markup.alert, f.markup.afterTax], ["Loss", true, "-11.77"]);
    // The loss of 2,000 is taken off the rebate before its tax.
    assert.deepEqual([f.incomeTax, f.rebates, f.netProfit], ["0.00", "4400.00", "2400.00"]);
  });
});

describe("the list before closing", () => {
  it("asks for wages on days when somebody usually works", async () => {
    const b = await books();
    for (const day of ["06", "09", "13", "16"]) await b.sell(`2026-03-${day}`, 10, "15");
    const man = await b.id(`insert into workers (name, base_daily_rate) values ('W', 100) returning id`);
    await postLaborLog(b.q, { ...by, workerId: man, docDate: "2026-03-09", attendance: "Full", targets: [{ kind: "General" }], bonus: "0", deduction: "0" });
    // Two Mondays. On Fridays only the shop is open.
    assert.deepEqual((await b.missing("2026-03")).wages, [{ day: "2026-03-02" }, { day: "2026-03-16" }]);
  });

  it("asks for a cost that came in both months before", async () => {
    const b = await books();
    const phones = await b.id(`select id from expense_categories where code = 'Phones'`);
    const phone = (docDate: string) =>
      postExpense(b.q, {
        createdBy: "test", docDate, categoryId: phones, amount: "50", paymentMethod: "CashVault", description: "", chamberId: null, batchId: null,
      });
    for (const month of ["2026-03", "2026-04"]) await b.spend(`${month}-10`, "10");
    await phone("2026-04-11");
    // The first two months have nothing to be compared with.
    assert.deepEqual((await b.missing("2026-04")).usual, [{ word: "usualUnknown" }]);
    assert.deepEqual((await b.missing("2026-05")).usual, [{ name: { en: "Fuel", ar: "وقود" } }]);
    await b.spend("2026-05-10", "10");
    assert.equal((await b.missing("2026-05")).usual, undefined);
  });

  it("names a kiln that is full for too long, and one that burned to ash is a cost of its month", async () => {
    const b = await books();
    await giveRates(b.q);
    const lemon = await b.id(`select id from wood_types where code = 'lemon'`);
    await postWoodDelivery(b.q, { ...by, docDate: "2026-03-03", supplierId: b.supplier, woodTypeId: lemon, weightTons: "30", pricePerTon: "1000" });
    const load = async (kiln: number) =>
      (await startLine(b.q, { chamberIds: [kiln], species: [{ woodTypeId: lemon, tons: "10" }], startDocDate: "2026-03-05", createdBy: "test" })).ids[0]!;
    const [good, ash] = [await load(1), await load(3)];
    const finish = async (batchId: number, endDocDate: string, totalBags: number, size: number) =>
      finishBatch(b.q, { batchId, totalBags, bagTypeId: await b.id(`select id from bag_types where weight_kg = ${size} and is_active order by id limit 1`), endDocDate, closedBy: "test" });
    await finish(good, "2026-03-25", 100, 20);
    assert.equal((await b.missing("2026-03")).kilns, undefined);
    await b.close("2026-03");
    assert.deepEqual((await b.missing("2026-04")).kilns, [{ name: { en: "Kiln 3", ar: "غرفة 3" }, day: "2026-03-05" }]);
    // One bag of a size that he does not use, and that size is counted as nothing.
    await finish(ash, "2026-04-20", 1, 25);
    const raw = await b.id(`select id from charcoal_grades where code = 'lemon'`);
    await countCharcoal(b.q, { docDate: "2026-04-20", gradeId: raw, bagWeightKg: "25", counted: "0", userId: "test", role: "Admin" });
    assert.equal((await b.missing("2026-04")).kilns, undefined);
    const april = await b.close("2026-04");
    assert.deepEqual([april.operatingProfit, april.missed], ["-11000.00", "10000.00"]);
  });

  it("names old debts and advances, because they are in the profit", async () => {
    const b = await books();
    await march(b);
    const man = await b.id(`insert into workers (name, base_daily_rate) values ('W', 100) returning id`);
    const other = await b.id(`insert into suppliers (name) values ('Other') returning id`);
    await postSupplierPayment(b.q, { ...by, docDate: "2026-03-20", supplierId: other, amount: "700", paymentMethod: "CashVault", advance: true });
    await postPayroll(b.q, {
      workerId: man, amount: "400", periodFrom: "2026-03-01", periodTo: "2026-03-20", paymentMethod: "CashVault", docDate: "2026-03-20", createdBy: "test",
      advance: true,
    });
    assert.equal((await b.missing("2026-05")).debts, undefined);
    const names = async () => (await b.missing("2026-06")).debts?.map((m) => [m.name!.en, m.word, m.amounts![0]]);
    assert.deepEqual(await names(), [["B", "lateDebt", "15000.00"], ["Other", "oldAdvance", "700.00"], ["W", "oldAdvance", "400.00"]]);
    // The advance of the man is lost: a bonus on one of his days makes it a cost.
    await postLaborLog(b.q, { ...by, workerId: man, docDate: "2026-06-03", attendance: "Absent", targets: [{ kind: "General" }], bonus: "400", deduction: "0" });
    assert.deepEqual((await names())!.map(([name]) => name), ["B", "Other"]);
  });

  it("compares the overhead the kilns were charged with what was spent, and gives the price that fits", async () => {
    const b = await books();
    const lemon = await b.id(`select id from wood_types where code = 'lemon'`);
    const bag = await b.id(`select id from bag_types where weight_kg = 20 order by id limit 1`);
    await postWoodDelivery(b.q, { ...by, supplierId: b.supplier, woodTypeId: lemon, weightTons: "20", pricePerTon: "1000", docDate: "2026-03-03" });
    const { id } = await startBatch(b.q, { chamberId: 1, species: [{ woodTypeId: lemon, tons: "10" }], startDocDate: "2026-03-04", createdBy: "test" });
    await finishBatch(b.q, {
      batchId: id, totalBags: 100, bagTypeId: bag, endDocDate: "2026-03-12", closedBy: "test", overheadRate: "500",
      marketPrices: [{ woodTypeId: lemon, price: "300" }],
    });
    // Wood that a count did not find is no overhead.
    await settleWoodPile(b.q, { docDate: "2026-03-31", woodTypeId: lemon, tonsCounted: "9", createdBy: "test" });
    const month = await b.month("2026-03");
    // Only the machine: 1,000 on 10 tons.
    assert.deepEqual((await b.missing("2026-03")).overhead, [{ amounts: ["5000.00", "1000.00"] }]);
    assert.deepEqual(await fairOverhead(b.q, month), { fits: "100.00", now: "500.00", from: "2026-04-01" });
    await b.spend("2026-03-15", "3600");
    // A tenth more than was spent is left alone.
    assert.equal((await b.missing("2026-03")).overhead, undefined);
    assert.equal((await fairOverhead(b.q, month))!.fits, "460.00");
    // Over three months.
    await b.close("2026-03");
    await b.spend("2026-04-15", "1000");
    assert.deepEqual(await fairOverhead(b.q, await b.month("2026-04")), { fits: "660.00", now: "500.00", from: "2026-05-01" });
    assert.equal((await b.missing("2026-04")).overhead, undefined);
  });
});

/**
 * Four random months: sales, expenses, rebates, counts that miss or find money, and mistakes that
 * are put right before or after their month was closed. Whatever happened, the parts add up.
 */
describe("random months", () => {
  for (const seed of (process.env.CLOSE_SEEDS ?? "1,2,3").split(",").map(Number)) {
    it(`close right with seed ${seed}`, async () => {
      let state = seed * 7919;
      const upTo = (n: number) => {
        state = (state * 48271) % 2147483647;
        return state % n;
      };
      const b = await books("2025-11");
      const lots = await b.q<{ n: string }>(`select count(*)::text as n from charcoal_lots`);
      assert.equal(lots[0]!.n, "1");
      const sales: { id: number; docDate: string }[] = [];
      const rebates: { id: number; docDate: string }[] = [];
      const bills: { id: number; docDate: string }[] = [];
      const bill = (docDate: string, amount: string) =>
        ({ createdBy: "test", docDate, categoryId: b.fuel, amount, paymentMethod: "CashVault" as const, description: "", chamberId: null, batchId: null });
      const nets: { year: string; net: number }[] = [];
      for (const code of ["2025-11", "2025-12", "2026-01", "2026-02"]) {
        const on = () => `${code}-${String(3 + upTo(24)).padStart(2, "0")}`;
        for (let i = 0; i < 10; i += 1) {
          const amount = String(1 + upTo(3000));
          const rebate = { ...by, docDate: on(), wallet: "Vault" as const, amount };
          const what = upTo(7);
          if (what < 2) {
            const docDate = on();
            sales.push({ id: (await b.sell(docDate, 1 + upTo(120), String(5 + upTo(20)))).id, docDate });
          } else if (what === 2) {
            const docDate = on();
            bills.push({ id: (await postExpense(b.q, bill(docDate, amount))).id, docDate });
          } else if (what === 6 && bills.length) {
            const old = bills[upTo(bills.length)]!;
            const { id } = await correctPlain(b.q, "Expense", old.id, bill(old.docDate, amount), postExpense);
            old.id = id;
          }
          else if (what === 3) rebates.push({ id: (await postRebate(b.q, rebate)).id, docDate: rebate.docDate });
          else if (what === 4 && sales.length) {
            const old = sales[upTo(sales.length)]!;
            const { id } = await correctSale(b.q, old.id, b.sale(old.docDate, 1 + upTo(120), String(5 + upTo(20))));
            old.id = id;
          } else if (rebates.length) {
            const old = rebates[upTo(rebates.length)]!;
            const { id } = await correctPlain(b.q, "Rebate", old.id, { ...rebate, docDate: old.docDate }, postRebate);
            old.id = id;
          }
        }
        const month = await b.month(code);
        const held = async (day: string) =>
          money((await b.q<{ v: string }>(
            `select coalesce(sum(case direction when 'Inflow' then amount else -amount end), 0)::text as v from treasury_ledger
              where wallet = 'Vault' and doc_date <= $1`, [day]))[0]!.v);
        const evening = upTo(4) ? `${code}-28` : null;
        const counted = evening ? (await held(evening)) + BigInt(upTo(200_000) - 100_000) : 0n;
        if (evening) await b.count(evening, "Vault", formatCents(counted > 0n ? counted : 0n));
        if (upTo(4)) {
          const [lot] = await b.q<{ n: string }>(`select sum(bags_remaining)::text as n from charcoal_lots where cancelled_on is null`);
          await countCharcoal(b.q, {
            docDate: month.to, gradeId: b.grade, bagWeightKg: "1", counted: String(Math.max(0, Number(lot!.n) + upTo(60) - 30)), userId: "test", role: "Admin",
          });
        }

        const shown = await trial(b, async () => {
          await bookMonthEnd(b.q, month, { docDate: month.to, createdBy: "test" });
          return monthFigures(b.q, month);
        });
        const f = await b.close(code);
        assert.deepEqual(f, shown);
        assert.ok(money(f.found!) >= 0n && money(f.missed!) >= 0n);
        nets.push({ year: code.slice(0, 4), net: Number(f.netProfit) });
        // The vault holds what he counted, and what came since.
        if (evening && counted > 0n) assert.equal(await held(month.to), counted + (await sinceThen(b, evening, month.to)));
        const same = nets.filter((n) => n.year === code.slice(0, 4)).reduce((sum, n) => sum + n.net, 0);
        assert.equal(f.year.netProfit, same.toFixed(2));
        // The tax he owes for this year is the percent of everything, or nothing after a loss.
        const year = await companyPnl(b.q, { from: f.year.from, to: f.to });
        const [tax] = await b.q<{ v: string }>(
          `select coalesce(sum(l.credit - l.debit), 0)::text as v from journal_lines l join journal_entries e on e.id = l.entry_id
            where l.account_code = '${A.IncomeTaxPayable}' and e.doc_date >= $1`, [f.year.from]);
        const before = year.netProfit + money(tax!.v);
        assert.equal(money(tax!.v), before > 0n ? percentOf(before, "20") : 0n);
        await assertReportsAgree(b.q);
      }
      await assertBooksSurviveBackup(b.q);
    });
  }
});

/** What the vault got and gave after an evening, without what the close of the month wrote. */
async function sinceThen(b: Books, evening: string, to: string): Promise<bigint> {
  const [row] = await b.q<{ v: string }>(
    `select coalesce(sum(case direction when 'Inflow' then amount else -amount end), 0)::text as v from treasury_ledger
      where wallet = 'Vault' and doc_date > $1 and doc_date <= $2 and source_type <> 'CashDifference'`,
    [evening, to],
  );
  return money(row!.v);
}
