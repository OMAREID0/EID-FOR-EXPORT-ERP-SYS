/**
 * Two months typed by hand, and what each report must show for them. The totals of every report
 * are also compared with the ledger at the end of every other test: see assertReportsAgree.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createContainer,
  finishBatch,
  postAsset,
  postCustomerPayment,
  postExpense,
  postExportInvoice,
  postLaborLog,
  postOpening,
  postPayroll,
  postSale,
  postSalePayment,
  postSortingOrder,
  postTransfer,
  postWoodDelivery,
  shipContainer,
  startLine,
  updateContainerHeader,
} from "./posting.ts";
import type { ReportId } from "./report-list.ts";
import { type Cell, REPORT_RUN } from "./report-queries.ts";
import { saveRate } from "./rates.ts";
import { assertBooksSurviveBackup, makeTestDb } from "./test-db.ts";
import { WALLETS, walletAccount } from "./types.ts";
import { xlsxFile } from "./xlsx.ts";

const by = { createdBy: "test", notes: "" };

/**
 * Lemon wood, 10 tons at 1,000, cut 45 days before it came on 2 March. Mango, 10 tons at 800, cut that day.
 * Kiln 1 burns the lemon for 100 bags of 20 kg, kiln 5 the mango for 50 bags. A bag is worth 150 on the market.
 */
async function twoMonths() {
  const { q } = await makeTestDb();
  await q(`update company_settings set sift_percent = 0 where id = 1`);
  await q(`update dated_rates set value = 0 where kind = 'BankFee'`);
  const id = async (sql: string) => (await q<{ id: number }>(sql))[0]!.id;
  for (const wallet of WALLETS) {
    await postOpening(q, {
      partyType: wallet, partyId: null, accountCode: walletAccount(wallet), docDate: "2026-03-01",
      amount: 50_000_00n, direction: "Debit", createdBy: "test",
    });
  }
  const wood = async (code: string) => id(`select id from wood_types where code = '${code}'`);
  const grade = async (code: string) => id(`select id from charcoal_grades where code = '${code}'`);
  const supplier = await id(`insert into suppliers (name) values ('Hassan') returning id`);
  const nour = await id(`insert into customers (name, customer_type) values ('Nour', 'Local') returning id`);
  const euro = await id(`insert into customers (name, customer_type) values ('Euro Grill', 'Export') returning id`);
  const worker = await id(`insert into workers (name, base_daily_rate, night_rate) values ('Ali', 200, 50) returning id`);
  const bag = await id(`select id from bag_types where weight_kg = 20 order by id limit 1`);
  for (const key of ["lemon:20.000", "mango:20.000"]) {
    await saveRate(q, { kind: "MarketPrice", key, fromDate: "2026-01-01", value: "150", createdBy: "test" });
  }
  await saveRate(q, { kind: "Overhead", key: "", fromDate: "2026-01-01", value: "0", createdBy: "test" });

  const truck = { ...by, docDate: "2026-03-02", supplierId: supplier, weightTons: "10", ageUnit: "DAYS" };
  await postWoodDelivery(q, { ...truck, woodTypeId: await wood("lemon"), pricePerTon: "1000", ageValue: 45, unloadingCost: "500", unloadingMethod: "CashVault" });
  await postWoodDelivery(q, { ...truck, woodTypeId: await wood("mango"), pricePerTon: "800", ageUnit: "NOW", ageValue: 0 });
  const burn = async (kiln: number, code: string, totalBags: number, startDocDate: string, endDocDate: string) => {
    const { ids } = await startLine(q, {
      chamberIds: [kiln], startDocDate, createdBy: "test", species: [{ woodTypeId: await wood(code), tons: "10" }],
    });
    await finishBatch(q, { batchId: ids[0]!, totalBags, bagTypeId: bag, endDocDate, closedBy: "test" });
  };
  await postExpense(q, {
    docDate: "2026-03-04", categoryId: await id(`select id from expense_categories where code = 'ChamberMaintenance'`),
    amount: "300", paymentMethod: "CashVault", description: "Door", chamberId: 5, batchId: null, createdBy: "test",
  });
  await burn(1, "lemon", 100, "2026-03-03", "2026-03-10");
  await burn(5, "mango", 50, "2026-03-05", "2026-03-15");

  const sale = async (docDate: string, code: string, bags: number, unitPrice: string, channel: "Shop" | "Local") =>
    (await postSale(q, {
      ...by, docDate, customerId: nour, gradeId: await grade(code), bagWeightKg: "20", quantityBags: bags, unitPrice, channel,
      amountPaid: "0", paymentMethod: "CreditOnAccount",
    })).id;
  // The lemon costs 105 a bag, the mango 160.
  const old = await sale("2026-03-12", "lemon", 20, "150", "Local");
  await sale("2026-03-20", "mango", 10, "200", "Shop");
  const last = await sale("2026-05-20", "lemon", 10, "150", "Shop");

  const report = async (reportId: ReportId, from: string, to: string, more: { partyId?: number; wallet?: "Bank" } = {}) => {
    const r = await REPORT_RUN[reportId](q, { from, to, partyId: more.partyId ?? null, wallet: more.wallet ?? null });
    const plain = (cell: Cell) => (cell != null && typeof cell === "object" ? ("word" in cell ? cell.word : cell.en) : cell);
    return { rows: r.rows.map((row) => row.map(plain)), total: r.total?.map(plain) };
  };
  return { q, supplier, nour, euro, worker, grade, old, last, report };
}

describe("reports", () => {
  it("shows the kilns, their yield and the wood prices", async () => {
    const b = await twoMonths();
    const runs = await b.report("kilnRuns", "2026-03-01", "2026-03-31");
    assert.deepEqual(runs.rows, [
      [1, 1, "Lemon", "2026-03-03", "2026-03-10", 7, "10.0000", 100, "2.0000", "20.0", "10500.00", "105.00", "15000.00", "4500.00"],
      [2, 5, "Mango", "2026-03-05", "2026-03-15", 10, "10.0000", 50, "1.0000", "10.0", "8000.00", "160.00", "7500.00", "-500.00"],
    ]);
    assert.deepEqual(runs.total?.slice(6), ["20.0000", "150.000", "3.0000", "15.0", "18500.00", "123.33", "22500.00", "4000.00"]);
    assert.deepEqual((await b.report("yields", "2026-03-01", "2026-03-31")).rows, [
      ["Lemon", "days60", 1, "10.0000", "2.0000", "20.0"],
      ["Mango", "days30", 1, "10.0000", "1.0000", "10.0"],
    ]);
    const kilns = (await b.report("kilns", "2026-03-01", "2026-03-31")).rows;
    assert.equal(kilns.length, 8);
    assert.deepEqual(kilns[4]!.slice(1), [1, 10, "10.0000", 50, "1.0000", "10.0", "8000.00", "160.00", "300.00"]);
    assert.deepEqual((await b.report("woodPrices", "2026-03-01", "2026-03-31")).rows, [
      ["Lemon", "2026-03", "Hassan", "10.0000", "10000.00", "500.00", "1000.00", "1050.00"],
      ["Mango", "2026-03", "Hassan", "10.0000", "8000.00", "0.00", "800.00", "800.00"],
    ]);
    await assertBooksSurviveBackup(b.q);
  });

  it("shows what each customer, charcoal and place earned", async () => {
    const b = await twoMonths();
    const march = ["2026-03-01", "2026-03-31"] as const;
    assert.deepEqual((await b.report("salesByInvoice", ...march)).rows, [
      ["2026-03-12", b.old, "Nour", "channelLocal", "Lemon", "0.4000", "3000.00", "2100.00", "0.00", "900.00", "42.9"],
      ["2026-03-20", b.old + 1, "Nour", "channelShop", "Mango", "0.2000", "2000.00", "1600.00", "0.00", "400.00", "25.0"],
    ]);
    // The best first.
    assert.deepEqual((await b.report("salesByGrade", ...march)).rows.map((r) => [r[0], r[5]]), [["Lemon", "900.00"], ["Mango", "400.00"]]);
    const byPlace = await b.report("salesByChannel", "2026-03-01", "2026-05-31");
    assert.deepEqual(byPlace.rows.map((r) => [r[0], r[2], r[5]]), [["channelLocal", "3000.00", "900.00"], ["channelShop", "3500.00", "850.00"]]);
    assert.deepEqual([byPlace.total?.[5], byPlace.total?.[6]], ["1750.00", "36.8"]);
    await assertBooksSurviveBackup(b.q);
  });

  it("shows how old each debt is", async () => {
    const b = await twoMonths();
    // 1,000 on the newest invoice, and 500 on account, which goes to the oldest one.
    await postSalePayment(b.q, { ...by, saleId: b.last, docDate: "2026-05-25", amount: "1000", wallet: "Shop" });
    await postCustomerPayment(b.q, { ...by, customerId: b.nour, docDate: "2026-05-26", amount: "500", paymentMethod: "Bank" });
    const at = async (day: string) => (await b.report("customers", "2026-01-01", day)).rows;
    // 12 March is 80 days old and has 2,500 left. 20 March is 72 days old and has 2,000.
    assert.deepEqual(await at("2026-05-31"), [["Nour", "500.00", "0.00", "4500.00", "0.00", "0.00", "5000.00"]]);
    assert.deepEqual(await at("2026-03-25"), [["Nour", "5000.00", "0.00", "0.00", "0.00", "0.00", "5000.00"]]);
    await postCustomerPayment(b.q, { ...by, customerId: b.nour, docDate: "2026-06-01", amount: "4600", paymentMethod: "Bank" });
    // 100 more than the old ones: it goes to the next.
    assert.deepEqual(await at("2026-06-02"), [["Nour", "400.00", "0.00", "0.00", "0.00", "0.00", "400.00"]]);
    const lines = (await b.report("customerStatement", "2026-05-01", "2026-05-31", { partyId: b.nour })).rows;
    assert.deepEqual(lines, [
      ["2026-05-01", "balanceBefore", null, null, null, "5000.00"],
      ["2026-05-20", "Sale", b.last, "1500.00", null, "6500.00"],
      ["2026-05-25", "Paid on an invoice", 1, null, "1000.00", "5500.00"],
      ["2026-05-26", "Paid on account", 1, null, "500.00", "5000.00"],
    ]);
    await assertBooksSurviveBackup(b.q);
  });

  it("shows wages, sorting and a container", async () => {
    const b = await twoMonths();
    const day = (docDate: string, attendance: "Full" | "Half", nightShift: boolean, kind: "Sorting" | "General") =>
      postLaborLog(b.q, { ...by, docDate, workerId: b.worker, attendance, nightShift, targets: [{ kind }] });
    await day("2026-03-16", "Full", true, "Sorting");
    await day("2026-03-17", "Half", false, "General");
    await postPayroll(b.q, {
      periodFrom: "2026-03-16", periodTo: "2026-03-17", workerId: b.worker, amount: "500", advance: true, paymentMethod: "CashVault",
      docDate: "2026-03-18", createdBy: "test",
    });
    assert.deepEqual((await b.report("paySheet", "2026-03-01", "2026-03-31")).rows, [
      ["Ali", "1.5", 1, "350.00", "0.00", "0.00", "350.00", "500.00", "0.00", "150.00"],
    ]);
    assert.deepEqual((await b.report("laborByWork", "2026-03-01", "2026-03-31")).rows, [
      ["sorting", "250.00", "71.4"], ["workGeneral", "100.00", "28.6"],
    ]);

    const lot = (await b.q<{ id: number }>(`select l.id from charcoal_lots l join charcoal_grades g on g.id = l.grade_id where g.code = 'lemon'`))[0]!;
    await postSortingOrder(b.q, {
      ...by, docDate: "2026-03-16", inputs: [{ lotId: lot.id, bags: 50 }], kilos: { natural: "800", dars: "100", sinn: "60", turaab: "20" },
    });
    assert.deepEqual((await b.report("sortingRatios", "2026-03-01", "2026-03-31")).rows, [
      ["Lemon", "ownKilns", 1, "1000.000", "980.000", "81.6", "10.2", "6.1", "2.0"],
    ]);

    const box = (await createContainer(b.q, {
      ...by, customerId: b.euro, docDate: "2026-04-02", containerNo: "EU-1", containerType: "", sealNo: "", booking: "", vesselBl: "",
      loadingPort: "", dischargePort: "", incoterm: "FOB", laborNotes: "", currency: "USD", expectedRebate: "700",
      lines: [{ packSizeKg: "5", bags: 100, unitPrice: "3" }],
    })).id;
    await shipContainer(b.q, { shipmentId: box, shipDate: "2026-04-05", createdBy: "test" });
    await postExportInvoice(b.q, { shipmentId: box, docDate: "2026-04-10", fxRate: "50", createdBy: "test" });
    const [row] = (await b.report("containers", "2026-04-01", "2026-04-30")).rows;
    assert.deepEqual(row!.slice(0, 7), ["EU-1", "Euro Grill", "2026-04-10", "500.000", "15000.00", "0.00", "0.00"]);
    assert.equal(Number(row![9]), 15_000 - Number(row![7]));
    await updateContainerHeader(b.q, { shipmentId: box, expectedRebate: "650" });
    assert.deepEqual((await b.report("rebates", "2026-04-01", "2026-04-30")).rows, [
      ["EU-1", "Euro Grill", "2026-04-05", "650.00", "0.00", "650.00"],
    ]);
    await assertBooksSurviveBackup(b.q);
  });

  it("shows the cash, the costs and the assets", async () => {
    const b = await twoMonths();
    await postTransfer(b.q, { ...by, docDate: "2026-03-22", fromWallet: "Bank", toWallet: "Vault", amount: "4000" });
    await postAsset(b.q, {
      ...by, docDate: "2026-03-23", name: "Scale", center: "Trading", value: "2400", startMonth: "2026-04", lifeMonths: 24, paymentMethod: "Bank",
    });
    const flow = (await b.report("cashFlow", "2026-03-02", "2026-03-31")).rows;
    assert.deepEqual(flow, [
      ["cashAtStart", "200000.00", null],
      ["Asset bought", "0.00", "2400.00"],
      ["Truck unloading", "0.00", "500.00"],
      ["Expense", "0.00", "300.00"],
      ["cashAtEnd", "196800.00", null],
    ]);
    const bank = (await b.report("cashBook", "2026-03-20", "2026-03-31", { wallet: "Bank" })).rows;
    assert.deepEqual(bank.map((r) => [r[1], r[3], r[4], r[5]]), [
      ["cashAtStart", null, null, "50000.00"],
      ["Moved between boxes", null, "4000.00", "46000.00"],
      ["Asset bought", null, "2400.00", "43600.00"],
    ]);
    assert.deepEqual((await b.report("spending", "2026-03-01", "2026-03-31")).rows, [
      ["theFactory", "Chamber maintenance", "300.00", "7.5"],
      ["theTrading", "Charcoal sold, at its cost", "3700.00", "92.5"],
    ]);
    assert.deepEqual((await b.report("assets", "2026-01-01", "2026-03-31")).rows, [
      ["Scale", "theTrading", "2026-03-23", 24, "2400.00", "0.00", "2400.00"],
    ]);
    await assertBooksSurviveBackup(b.q);
  });

  it("writes an Excel file that is a whole zip", () => {
    const file = xlsxFile({ name: "Profit", rtl: true, bold: [0], rows: [["الشهر", "A & B"], ["2026-03", 12.5]] });
    const text = new TextDecoder().decode(file);
    assert.equal(text.slice(0, 2), "PK");
    assert.match(text, /rightToLeft="1"/);
    assert.match(text, /A &amp; B/);
    assert.match(text, /<c r="B2" s="2"><v>12.5<\/v>/);
    const view = new DataView(file.buffer);
    const end = file.length - 22;
    assert.equal(view.getUint32(end, true), 0x06054b50);
    assert.equal(view.getUint16(end + 10, true), 6);
    // The directory starts where the end record says it does.
    assert.equal(view.getUint32(view.getUint32(end + 16, true), true), 0x02014b50);
  });
});
