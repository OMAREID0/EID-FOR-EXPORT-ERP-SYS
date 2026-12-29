import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { companyPnl } from "./company-pnl.ts";
import { closeDraft, dayFigures, dayLists, dayStatuses, markNoWork, postDay, saveDraft } from "./daily.ts";
import { answered, type DayBody, type DayRow, type DaySection } from "./day-rows.ts";
import { customerBalanceCents, supplierBalanceCents } from "./party-balance.ts";
import { closePeriod } from "./periods.ts";
import {
  accountBalance,
  correctPlain,
  createContainer,
  postExpense,
  postOpening,
  postSupplierPayment,
  type Q,
  savePackingItem,
  walletBalance,
  workerWagesAccrued,
} from "./posting.ts";
import { assertBooksSurviveBackup, assertRefused, giveRates, makeTestDb, noBankFee } from "./test-db.ts";
import { type Books, inOnePiece, unlessRefused } from "./tx-core.ts";
import { ACCOUNTS as A, type Wallet, walletAccount } from "./types.ts";

const all = { from: null, to: null };

/** The factory on the evening of 10 March: kiln 5 is full since the 2nd, and the shop box holds 100. */
async function factory() {
  const { q } = await makeTestDb();
  await giveRates(q, "150");
  await noBankFee(q);
  await q(`update company_settings set sift_percent = 0 where id = 1`);
  const id = async (sql: string) => String((await q<{ id: number }>(sql))[0]!.id);
  for (const [wallet, amount] of [["Vault", 100_000_00n], ["Shop", 100_00n], ["Bank", 1_000_00n]] as [Wallet, bigint][]) {
    await postOpening(q, {
      partyType: wallet, partyId: null, accountCode: walletAccount(wallet), docDate: "2026-03-01", amount, direction: "Debit",
      createdBy: "test",
    });
  }
  const f = {
    q,
    supplier: await id(`insert into suppliers (name) values ('Wood man') returning id`),
    shopBuyer: await id(`insert into customers (name, customer_type) values ('Shop', 'Local') returning id`),
    buyer: await id(`insert into customers (name, customer_type) values ('Hamburg', 'Export') returning id`),
    ali: await id(`insert into workers (name, base_daily_rate) values ('Ali', 200) returning id`),
    omar: await id(`insert into workers (name, base_daily_rate) values ('Omar', 300) returning id`),
    lemon: await id(`select id from wood_types where code = 'lemon'`),
    raw: await id(`select id from charcoal_grades where code = 'lemon'`),
    natural: await id(`select id from charcoal_grades where code = 'natural'`),
    bag: await id(`select id from bag_types where weight_kg = 20 order by id limit 1`),
    fuel: await id(`select id from expense_categories where code = 'Fuel'`),
    sack: String((await savePackingItem(q, { name: "sack", bagTypeId: null })).id),
  };
  const post = (rows: Partial<Record<DaySection, Record<string, string>[]>>, docDate = "2026-03-10") => {
    const body: DayBody = {};
    for (const [section, list] of Object.entries(rows)) {
      const lines = list.map((row, i): DayRow => ({ key: `${section}${i + 1}`, ...row }));
      body[section as DaySection] = { rows: lines, book: `${section} book`, page: "7" };
    }
    return run(q, body, docDate);
  };
  return { ...f, post };
}

/** As the program does it: a day with a problem is rolled back. */
async function run(q: Q, body: DayBody, docDate: string) {
  await q("begin");
  const done = await postDay(q, { docDate, createdBy: "test", body });
  await q(done.problems.length ? "rollback" : "commit");
  return done;
}

describe("posting a whole day", () => {
  it("puts every document in an order that works, whatever the notebooks say", async () => {
    const f = await factory();
    const truck = { supplier: f.supplier, wood: f.lemon, kg: "20,000", price: "1", ageUnit: "NOW", unloading: "100", unloadingPaid: "CashVault" };
    assert.deepEqual((await f.post({ wood: [truck], loads: [{ kiln: "5", wood: f.lemon, kg: "10000" }] }, "2026-03-02")).problems, []);
    const box = await createContainer(f.q, {
      customerId: Number(f.buyer), docDate: "2026-03-05", containerNo: "MSKU1", containerType: "20'", sealNo: "", booking: "", vesselBl: "",
      loadingPort: "", dischargePort: "", incoterm: "FOB", laborNotes: "", createdBy: "test", notes: "",
      lines: [{ packSizeKg: "5", bags: 100, unitPrice: "150" }],
    });
    const day = await f.post({
      // Counted tonight: of 20 + 10 tons, 10 + 10 are burned. 8.5 are really left, so 1.5 are missing.
      counts: [{ what: `wood:${f.lemon}`, counted: "8500" }, { what: "cash:Shop", counted: "7000" }],
      cash: [
        { what: "supplier", who: f.supplier, amount: "5,000", box: "CashVault" },
        { what: "wages", who: f.ali, amount: "400", box: "Shop" },
        { what: "move", box: "Shop", toBox: "Bank", amount: "80" },
        { what: "took", box: "CashVault", amount: "1000", note: "home" },
      ],
      boxes: [
        { what: "invoice", box: String(box.id), perTon: "30000" },
        { what: "ship", box: String(box.id) },
        { what: "cost", box: String(box.id), kind: "Broker", amount: "250", paid: "CashVault" },
        { what: "paid", box: String(box.id), amount: "6000", paid: "Bank" },
      ],
      shop: [{
        customer: f.shopBuyer, grade: f.natural, bag: f.bag, bags: "15", average: "20", price: "25", how: "full", box: "Shop",
      }],
      sorted: [{ raw: `${f.raw}:20.000`, bags: "100", natural: "1,600", dars: "200", sinn: "100", turaab: "100" }],
      finished: [{ kiln: "5", bags: "100", bag: f.bag, item: f.sack, sacks: "100" }],
      labor: [
        { worker: f.ali, attendance: "Full", work: "Chamber:5" },
        { worker: f.omar, attendance: "Full", night: "1", bonus: "50", work: "Sorting" },
      ],
      spent: [
        { category: f.fuel, amount: "300", paid: "CashVault", kiln: "run:5", note: "Diesel" },
        { category: f.fuel, amount: "90", paid: "CreditOnAccount", supplier: f.supplier },
      ],
      // Emptied and filled again on the same day.
      loads: [{ kiln: "5", wood: f.lemon, kg: "10000" }],
      wood: [{ ...truck, kg: "10000", price: "1.2", ageUnit: "DAYS", age: "30" }],
      sacks: [{ supplier: f.supplier, item: f.sack, quantity: "500", total: "6000", paid: "CreditOnAccount" }],
    });
    assert.deepEqual(day.problems, []);
    assert.deepEqual(day.empty, ["charcoal", "steps", "sales"]);
    assert.deepEqual(day.warnings.map((w) => [w.key, w.what, w.text]), [
      // 200 are owed to Ali for this day. 120 are missing in the shop box.
      ["cash2", "advance", undefined], ["counts1", "woodGap", "-1.5"], ["counts2", "cashGap", "-120.00"],
    ]);

    // Kiln 5: 10 tons at 1,005 with the unloading, 200 wages, 300 fuel and 100 empty bags at 12.
    const [run5] = await f.q(`select total_batch_cost::text as cost from production_batches where status = 'Closed'`);
    assert.deepEqual(run5, { cost: "11750.00" });
    assert.equal((await f.q(`select 1 from production_batches where status = 'Loading'`)).length, 1);
    // The shop box may go through zero during the day: 100 + 7,500 − 400 − 80.
    assert.equal(await walletBalance(f.q, "Shop"), 7_120_00n);
    assert.equal(await walletBalance(f.q, "Bank"), 1_000_00n + 80_00n + 6_000_00n);
    assert.equal(await workerWagesAccrued(f.q, Number(f.ali)), -200_00n);
    // The new wood was cut a month ago, so it burns before the old one: 1,200 a ton and its unloading.
    assert.equal(await accountBalance(f.q, A.WIP), 12_000_00n + 100_00n);
    const figures = day.figures!;
    assert.deepEqual(figures.boxes.find((b) => b.wallet === "Shop"), { wallet: "Shop", came: "7500.00", went: "480.00", end: "7120.00" });
    assert.deepEqual(
      [figures.woodInKg, figures.woodLoadedKg, figures.bagsMade, figures.sortedKg, figures.sales, figures.wages, figures.spent],
      ["10000.000", "10000.000", "100", "2000.000", "7500.00", "550.00", "390.00"],
    );
    const pnl = await companyPnl(f.q, all);
    assert.equal(pnl.revenue, 7_500_00n + 15_000_00n);
    // Every document keeps its notebook.
    const [sale] = await f.q(`select source_note as note from sales_transactions`);
    assert.deepEqual(sale, { note: "shop book · 7" });
    assert.deepEqual(await f.q(`select distinct source_note as note from daily_labor_logs`), [{ note: "labor book · 7" }]);
    await assertBooksSurviveBackup(f.q);
  });

  it("shares a line's pay over a kiln that is emptied and the ones that are filled on the same day", async () => {
    const f = await factory();
    await f.post({
      wood: [{ supplier: f.supplier, wood: f.lemon, kg: "60000", price: "1", ageUnit: "NOW" }],
      loads: [{ kiln: "5", wood: f.lemon, kg: "10000" }],
    }, "2026-03-02");
    const said = String((await f.q<{ id: number }>(`insert into workers (name, base_daily_rate) values ('Said', 90) returning id`))[0]!.id);
    const day = await f.post({
      finished: [{ kiln: "5", bags: "100", bag: f.bag }],
      loads: [{ kiln: "L2", wood: f.lemon, kg: "10000" }],
      // It is the new wood that burns.
      steps: [{ kiln: "5", step: "InProgress" }],
      labor: [
        { worker: f.ali, attendance: "Full", work: "Line:2" }, { worker: f.omar, attendance: "Full", work: "Line:2" },
        { worker: said, attendance: "Full", work: "Chamber:6" },
      ],
    });
    assert.deepEqual(day.problems, []);
    // 500 over the old run of kiln 5 and the four new ones. Said only worked on kiln 6.
    assert.deepEqual(
      await f.q(`select chamber_id as kiln, status, total_direct_cost::text as wages from production_batches order by chamber_id, id`),
      [
        { kiln: 5, status: "Closed", wages: "100.00" }, { kiln: 5, status: "InProgress", wages: "100.00" },
        { kiln: 6, status: "Loading", wages: "190.00" }, { kiln: 7, status: "Loading", wages: "100.00" },
        { kiln: 8, status: "Loading", wages: "100.00" },
      ],
    );
    assert.equal((await companyPnl(f.q, all)).expenses, 0n);
    await assertBooksSurviveBackup(f.q);
  });

  it("asks for the rest of a line that was begun, whatever was typed first", async () => {
    const f = await factory();
    const typed = await f.post({
      labor: [
        { worker: f.ali, attendance: "", night: "1", work: "General" }, { worker: f.omar, attendance: "", bonus: "100", work: "General" },
      ],
      spent: [{ category: f.fuel, amount: "", paid: "CashVault", note: "diesel for the loader" }],
      wood: [{ supplier: f.supplier, wood: f.lemon, kg: "", price: "", ageUnit: "NOW", unloading: "300", unloadingPaid: "CashVault" }],
    });
    assert.deepEqual(typed.problems.map((p) => [p.key, p.field, p.what]), [
      ["wood1", "kg", "missing"], ["wood1", "price", "missing"], ["labor1", "attendance", "missing"], ["labor2", "attendance", "missing"],
      ["spent1", "amount", "missing"],
    ]);
  });

  it("names every line that cannot be posted, and saves nothing", async () => {
    const f = await factory();
    const before = await f.q(`select count(*)::int as n from journal_entries`);
    const typed = await f.post({
      wood: [
        { supplier: f.supplier, wood: f.lemon, kg: "", price: "1", ageUnit: "NOW" },
        { supplier: "", wood: f.lemon, kg: "5000", price: "1,5", ageUnit: "WEEKS", age: "" },
        // Only its choices are filled in, so nothing was typed.
        { supplier: f.supplier, wood: f.lemon, kg: "", price: "" },
      ],
      finished: [{ kiln: "5", bags: "10.5", bag: f.bag }],
    });
    assert.deepEqual(typed.problems.map((p) => [p.key, p.field, p.what]), [
      ["wood1", "kg", "missing"], ["wood2", "supplier", "missing"], ["wood2", "price", "notNumber"], ["wood2", "age", "missing"],
      ["finished1", "bags", "notWhole"],
    ]);

    const refused = await f.post({
      loads: [{ kiln: "1", wood: f.lemon, kg: "5000" }],
      spent: [{ category: f.fuel, amount: "10", paid: "CashVault" }],
      steps: [{ kiln: "3", step: "Cooling" }],
      cash: [{ what: "took", box: "Shop", amount: "50" }],
    });
    assert.deepEqual(refused.problems.map((p) => [p.key, p.what]), [["loads1", "refused"], ["steps1", "refused"]]);
    assert.match(refused.problems[1]!.text!, /Kiln 3 had no wood in it on 2026-03-10/);
    assert.equal(refused.figures, null);
    assert.deepEqual(await f.q(`select count(*)::int as n from journal_entries`), before);
  });

  it("takes money above the debt as an advance, from both sides, and says so", async () => {
    const f = await factory();
    const day = await f.post({
      cash: [
        { what: "supplier", who: f.supplier, amount: "5000", box: "CashVault" },
        { what: "customer", who: f.shopBuyer, amount: "700", box: "Shop" },
      ],
    });
    assert.deepEqual([day.problems, day.warnings.map((w) => [w.key, w.what])], [[], [["cash1", "advance"], ["cash2", "paidAhead"]]]);
    assert.deepEqual([await supplierBalanceCents(f.q, Number(f.supplier)), await customerBalanceCents(f.q, Number(f.shopBuyer))], [-5_000_00n, -700_00n]);
    // What he brings and takes later is taken off it. What is paid at once has nothing to do with it.
    const charcoal = { supplier: f.supplier, grade: f.raw, bag: f.bag, quantity: "10", price: "100", paid: "CashVault" };
    const sacks = { supplier: f.supplier, item: f.sack, quantity: "100", total: "300", paid: "CashVault" };
    assert.deepEqual((await f.post({ charcoal: [charcoal], sacks: [sacks] })).problems, []);
    assert.equal(await supplierBalanceCents(f.q, Number(f.supplier)), -5_000_00n);
    await f.post({
      wood: [{ supplier: f.supplier, wood: f.lemon, kg: "8000", price: "1", ageUnit: "NOW" }],
      cash: [{ what: "supplier", who: f.supplier, amount: "3000", box: "CashVault" }],
    }, "2026-03-11");
    assert.equal(await supplierBalanceCents(f.q, Number(f.supplier)), 0n);
    assert.equal((await companyPnl(f.q, all)).netProfit, 0n);
    // On its own page he has to say that it is an advance.
    const pay = { docDate: "2026-03-12", supplierId: Number(f.supplier), amount: "1", paymentMethod: "CashVault" as const, notes: "", createdBy: "test" };
    await assertRefused(f.q, () => postSupplierPayment(f.q, pay), "INSUFFICIENT_PAYABLE", "Mark it as an advance");
    await postSupplierPayment(f.q, { ...pay, advance: true });
    await assertBooksSurviveBackup(f.q);
  });

  it("takes no money of a container as a receipt, or it would turn into profit", async () => {
    const f = await factory();
    await postOpening(f.q, {
      partyType: "Customer", partyId: Number(f.buyer), accountCode: A.AR, docDate: "2026-03-01", amount: 10_000_00n, direction: "Debit", createdBy: "test",
    });
    const paid = (amount: string) => f.post({ cash: [{ what: "customer", who: f.buyer, amount, box: "Bank" }] });
    for (const [amount, says] of [["250000", /on his container/], ["10001", /tick that/]] as const) {
      const { problems } = await paid(amount);
      assert.deepEqual(problems.map((p) => [p.key, p.what]), [["cash1", "refused"]]);
      assert.match(problems[0]!.text!, says);
    }
    const day = await paid("10000");
    assert.deepEqual([day.problems, day.warnings], [[], []]);
    assert.deepEqual([await customerBalanceCents(f.q, Number(f.buyer)), (await companyPnl(f.q, all)).netProfit], [0n, 0n]);
  });

  it("says when a count is far from the books, because a loss is booked at once", async () => {
    const f = await factory();
    const charcoal = { supplier: f.supplier, bag: f.bag, price: "100", paid: "CreditOnAccount" };
    const bought = await f.post({
      charcoal: [{ ...charcoal, grade: f.raw, quantity: "120" }],
      sacks: [{ supplier: f.supplier, item: f.sack, quantity: "500", total: "6000", paid: "CreditOnAccount" }],
    });
    assert.deepEqual(bought.problems, []);
    const count = async (docDate: string, bags: string, sacks: string) => {
      const day = await f.post({ counts: [{ what: `store:${f.raw}:20.000`, counted: bags }, { what: `sacks:${f.sack}`, counted: sacks }] }, docDate);
      assert.deepEqual(day.problems, []);
      return day.warnings.map((w) => [w.key, w.what, w.text]);
    };
    // Up to 5% is normal. A zero that was forgotten is not.
    assert.deepEqual(await count("2026-03-11", "114", "475"), []);
    assert.deepEqual(await count("2026-03-12", "12", "4750"), [["counts1", "countGap", "-102"], ["counts2", "countGap", "4275"]]);
  });

  it("asks the cash boxes once, at the end of the day", async () => {
    const f = await factory();
    const cash = [{ what: "took", box: "Shop", amount: "150" }];
    const short = await f.post({ cash });
    assert.match(short.problems[0]!.text!, /The shop cash box would end 50\.00 EGP below zero/);
    const fine = await f.post({ cash: [...cash, { what: "move", box: "CashVault", toBox: "Shop", amount: "50" }] });
    assert.deepEqual(fine.problems, []);
    assert.equal(await walletBalance(f.q, "Shop"), 0n);
  });

  it("says when a box was short on a day that is typed late", async () => {
    const f = await factory();
    // He put money in on the 10th. On the 5th he took more than the vault held then.
    assert.deepEqual((await f.post({ cash: [{ what: "putIn", amount: "50000", box: "CashVault" }] }, "2026-03-10")).warnings, []);
    const late = await f.post({ cash: [{ what: "took", amount: "120000", box: "CashVault" }] }, "2026-03-05");
    assert.deepEqual(late.problems, []);
    assert.deepEqual(late.warnings, [{ section: "cash", key: "", what: "boxBelowZero", box: "Vault", text: "-20000.00" }]);
  });

  it("does not count money that was typed wrong and taken back the same day", async () => {
    const f = await factory();
    const diesel = (amount: string) => ({
      docDate: "2026-03-10", categoryId: Number(f.fuel), amount, paymentMethod: "CashVault" as const, description: "", chamberId: null,
      batchId: null, createdBy: "test",
    });
    const { id } = await postExpense(f.q, diesel("4000"));
    await correctPlain(f.q, "Expense", id, diesel("3600"), postExpense);
    const vault = (await dayFigures(f.q, "2026-03-10")).boxes.find((b) => b.wallet === "Vault")!;
    assert.deepEqual([vault.came, vault.went, vault.end], ["0.00", "3600.00", "96400.00"]);
  });

  it("finds wood the books did not know before the kilns take it", async () => {
    const f = await factory();
    await f.post({ wood: [{ supplier: f.supplier, wood: f.lemon, kg: "8000", price: "1", ageUnit: "NOW" }] }, "2026-03-09");
    // 10 tons went into a whole line, 2.5 in each kiln, and half a ton is left: 2.5 more than the books had.
    const day = await f.post({
      loads: [{ kiln: "L1", wood: f.lemon, kg: "2500" }],
      counts: [{ what: `wood:${f.lemon}`, counted: "500" }],
    });
    assert.deepEqual(day.problems, []);
    assert.equal((await f.q(`select 1 from production_batches`)).length, 4);
    assert.equal(await accountBalance(f.q, A.WoodVariance), -2_500_00n);
    assert.equal(await accountBalance(f.q, A.WoodInventory), 500_00n);
    // Two woods in one kiln are two lines with the same kiln.
    const mango = String((await f.q<{ id: number }>(`select id from wood_types where code = 'mango'`))[0]!.id);
    await f.post({ wood: [f.lemon, mango].map((wood) => ({ supplier: f.supplier, wood, kg: "3000", price: "1", ageUnit: "NOW" })) }, "2026-03-11");
    const mix = await f.post({ loads: [f.lemon, mango].map((wood) => ({ kiln: "6", wood, kg: "1000" })) }, "2026-03-11");
    assert.deepEqual(mix.problems, []);
    assert.equal((await f.q(`select 1 from batch_species s join production_batches b on b.id = s.batch_id where b.chamber_id = 6`)).length, 2);
    await assertBooksSurviveBackup(f.q);
  });

  it("is refused in a closed month, and does not stop at a check that failed before", async () => {
    const f = await factory();
    const spent = [{ category: f.fuel, amount: "10", paid: "CashVault" }];
    // Somebody changed a cash row by hand, long ago.
    await f.q(`update treasury_ledger set amount = amount + 1 where wallet = 'Bank'`);
    assert.deepEqual((await f.post({ spent })).problems, []);
    const [month] = await f.q<{ id: number }>(`select id from fiscal_periods where code = '2026-03'`);
    await closePeriod(f.q, { periodId: month!.id, closedBy: "test" });
    await assertRefused(f.q, () => postDay(f.q, { docDate: "2026-03-11", createdBy: "test", body: {} }), "PERIOD_HARD_CLOSED");
  });
});

describe("the lists of the page", () => {
  it("offer the kilns with their wood, the store, and each man's last work", async () => {
    const f = await factory();
    await f.post({
      wood: [{ supplier: f.supplier, wood: f.lemon, kg: "9000", price: "1", ageUnit: "NOW" }],
      loads: [{ kiln: "5", wood: f.lemon, kg: "9000" }],
      labor: [{ worker: f.ali, attendance: "Full", work: "Chamber:5,Sorting" }],
      charcoal: [{ supplier: f.supplier, grade: f.raw, bag: f.bag, quantity: "7", price: "90", paid: "CreditOnAccount" }],
    }, "2026-03-09");
    const lists = await dayLists(f.q, "2026-03-10");
    assert.deepEqual(lists.kilns.find((k) => k.id === 5)!.woods, [Number(f.lemon)]);
    assert.equal(lists.kilns.find((k) => k.id === 4)!.run, null);
    assert.deepEqual(lists.stock, [{ grade_id: Number(f.raw), kg: "20.000", bags: 7 }]);
    assert.deepEqual(lists.workers.map((w) => [w.id, w.work, w.typed]), [[Number(f.ali), "Chamber:5,Sorting", false], [Number(f.omar), null, false]]);

    // A page that is typed late shows the kilns as they were on its day.
    assert.deepEqual((await f.post({ finished: [{ kiln: "5", bags: "80", bag: f.bag }] }, "2026-03-12")).problems, []);
    const kiln5 = async (day: string) => {
      const { run, open } = (await dayLists(f.q, day)).kilns.find((k) => k.id === 5)!;
      return [run != null, open];
    };
    assert.deepEqual([await kiln5("2026-03-08"), await kiln5("2026-03-10"), await kiln5("2026-03-13")], [[false, false], [true, false], [false, false]]);
  });
});

describe("a line whose type changes", () => {
  it("does not keep an answer that was about the old type", () => {
    const debt = answered("hadDebts", { key: "a", what: "customer", side: "owesUs", name: "Hassan" }, "what", "supplier");
    assert.deepEqual([debt.side, debt.name], ["weOwe", "Hassan"]);
    assert.equal(answered("hadDebts", debt, "what", "customer").side, "owesUs");
    // Hassan got money before his wood came.
    const paidBefore = answered("hadDebts", debt, "side", "owesUs");
    assert.deepEqual([paidBefore.what, paidBefore.side], ["supplier", "owesUs"]);
    const paid = answered("cash", { key: "b", what: "supplier", who: "3", amount: "50" }, "what", "customer");
    assert.deepEqual([paid.who, paid.amount], ["", "50"]);
  });
});

describe("one piece of work on the books", () => {
  it("gives its numbers back when it is undone, so invoices have no gaps", async () => {
    const { pg, q } = await makeTestDb();
    const add = (name: string) => async (tx: Q) => (await tx<{ id: number }>(`insert into suppliers (name) values ($1) returning id`, [name]))[0]!.id;
    const run = <T>(work: (tx: Q) => Promise<T>) => inOnePiece(pg as unknown as Books, work);
    const first = await run(add("one"));
    await assert.rejects(() => run(async (tx) => { await add("two")(tx); throw new Error("no"); }), /no/);
    // Also after a mistake of the database itself, which stops the whole transaction.
    await assert.rejects(() => run(async (tx) => { await add("two")(tx); await tx(`select 1/0`); }));
    assert.equal(await unlessRefused(run, add("two"), () => false), first + 1);
    assert.equal(await run(add("two")), first + 1);
    assert.deepEqual(await q(`select name from suppliers order by id`), [{ name: "one" }, { name: "two" }]);
  });
});

describe("the draft of a day", () => {
  it("is kept until the day is posted, and a day is posted once", async () => {
    const { q, fuel } = await factory();
    const by = { docDate: "2026-03-10", createdBy: "test" };
    const body: DayBody = { spent: { book: "", page: "", rows: [{ key: "a", category: fuel, amount: "10", paid: "CashVault" }] } };
    await saveDraft(q, { ...by, body });
    await saveDraft(q, { ...by, body: { spent: { ...body.spent!, page: "3" } } });
    const drafts = () => q<{ status: string; body: DayBody }>(`select status, body from day_drafts order by id`);
    assert.deepEqual((await drafts()).map((d) => [d.status, d.body.spent?.page]), [["Draft", "3"]]);
    await closeDraft(q, by);
    await assertRefused(q, () => closeDraft(q, by), "ALREADY_POSTED");
    // Something that was forgotten is a second page for the same day.
    await saveDraft(q, { ...by, body });
    assert.deepEqual((await drafts()).map((d) => d.status), ["Posted", "Draft"]);
    // A page with nothing on it is no draft.
    await saveDraft(q, { ...by, body: { spent: { book: "", page: "", rows: [{ key: "a", category: fuel, amount: "", paid: "CashVault" }] } } });
    assert.deepEqual((await drafts()).map((d) => d.status), ["Posted"]);
    await assertBooksSurviveBackup(q);
  });

  it("shows which days are typed, whatever screen was used", async () => {
    const { q, fuel, supplier, lemon } = await factory();
    const by = { createdBy: "test" };
    await postExpense(q, {
      ...by, docDate: "2026-03-12", categoryId: Number(fuel), amount: "5", paymentMethod: "CashVault", description: "", chamberId: null, batchId: null,
    });
    await markNoWork(q, { ...by, days: ["2026-03-13", "2026-03-12"], noWork: true });
    await saveDraft(q, { ...by, docDate: "2026-03-14", body: { wood: { book: "", page: "", rows: [{ key: "a", supplier, wood: lemon, kg: "5" }] } } });
    const typed = async () => Object.fromEntries((await dayStatuses(q, "2026-03-11", "2026-03-14")).map((d) => [d.day.slice(8), d.status]));
    assert.deepEqual(await typed(), { 11: "Empty", 12: "Posted", 13: "NoWork", 14: "Draft" });
    await markNoWork(q, { ...by, days: ["2026-03-13"], noWork: false });
    assert.equal((await typed())[13], "Empty");
  });
});
