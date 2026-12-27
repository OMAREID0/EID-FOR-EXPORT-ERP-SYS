import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { companyPnl } from "./company-pnl.ts";
import { markNoWork } from "./daily.ts";
import { formatCents } from "./decimal.ts";
import {
  bookMonthEnd,
  bookOpenMonths,
  type CloseItem,
  closeChecks,
  closedMonths,
  closeMonth,
  type Month,
  monthFigures,
  openMonths,
} from "./month-close.ts";
import { ensureFiscalYear } from "./periods.ts";
import {
  accountBalance,
  correctSale,
  postAsset,
  postCharcoalPurchase,
  postExpense,
  postOpening,
  postOwnerMove,
  postSale,
  postWoodDelivery,
  settleWoodPile,
  walletBalance,
} from "./posting.ts";
import { saveRate } from "./rates.ts";
import { assertBooksSurviveBackup, assertRefused, assertReportsAgree, makeTestDb } from "./test-db.ts";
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
  const reasons: Partial<Record<CloseItem, string>> = { days: "test", runs: "They match", rates: "test" };
  const close = async (code: string) =>
    closeMonth(q, { periodId: (await month(code)).id, reasons, createdBy: "test", appVersion: "11.0.0" });
  const books = async () => (await q<{ v: string }>(
    `select (select count(*) from journal_entries) || '/' || (select count(*) from asset_depreciation) as v`))[0]!.v;
  return { q, id, supplier, buyer, grade, overhead, sale, sell, spend, month, close, reasons, books };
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
    // The 1st holds only opening balances and the machine.
    assert.equal(first.days!.length, 31 - 6);
    assert.deepEqual(first.wood, [{ name: { en: "Lemon", ar: "ليمون" }, day: "2026-03-12" }]);
    assert.deepEqual(first.rates, [{ word: "overheadRate" }]);
    assert.deepEqual([first.assets!.length, first.runs!.length, first.drafts!.length, first.checks!.length], [0, 1, 0, 0]);
    await assertRefused(b.q, () => b.close("2026-03"), "REASON_REQUIRED");

    await settleWoodPile(b.q, { docDate: "2026-03-31", woodTypeId: lemon, tonsCounted: "20", createdBy: "test" });
    await markNoWork(b.q, { days: daysOf("2026-03"), noWork: true, createdBy: "test" });
    await b.overhead();
    const then = await look();
    assert.deepEqual(Object.entries(then).filter(([, missing]) => missing.length).map(([item]) => item), ["runs"]);
    await b.close("2026-03");
    const [log] = await b.q<{ after_json: string }>(`select after_json from audit_log where entity = 'Month'`);
    assert.deepEqual(JSON.parse(log!.after_json).reasons, { runs: "They match" });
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
    assert.deepEqual(f.markup, { afterTax: "20.00", beforeTax: "25.00", state: "OnTarget", alert: false });
    assert.deepEqual([f.year.from, f.year.netProfit, f.year.markup.afterTax], ["2026-03-01", "2400.00", "20.00"]);
    assert.equal(await accountBalance(b.q, A.IncomeTaxPayable), -600_00n);
    const total = (rows: { amount: string }[]) => rows.reduce((sum, r) => sum + Number(r.amount), 0);
    assert.equal(total(f.has), total(f.owes));

    const [kept] = await closedMonths(b.q);
    assert.deepEqual([kept!.code, kept!.appVersion, kept!.figures], ["2026-03", "11.0.0", f]);
    await assertRefused(b.q, () => b.spend("2026-03-20", "10"), "PERIOD_HARD_CLOSED");
    // The empty months before the first one are locked with it.
    await assertRefused(b.q, () => b.spend("2026-02-20", "10"), "PERIOD_HARD_CLOSED");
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
    await postOwnerMove(b.q, { ...by, docDate: "2026-04-05", direction: "Tax", wallet: "Vault", amount: "600" });
    assert.equal(await accountBalance(b.q, A.IncomeTaxPayable), 0n);
    assert.equal(await walletBalance(b.q, "Vault"), 100_000_00n - 1_000_00n - 600_00n);
    assert.equal((await companyPnl(b.q, { from: "2026-04-01", to: "2026-04-30" })).netProfit, 0n);
    const { REPORT_RUN } = await import("./report-queries.ts");
    const flow = await REPORT_RUN.cashFlow(b.q, { from: "2026-04-01", to: "2026-04-30", partyId: null, wallet: null });
    assert.deepEqual(flow.rows[1], [{ en: "Income tax paid", ar: "ضريبة دخل مدفوعة" }, "0.00", "600.00"]);
    await assertBooksSurviveBackup(b.q);
  });
});
