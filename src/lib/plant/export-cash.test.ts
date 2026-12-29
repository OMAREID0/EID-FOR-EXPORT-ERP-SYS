import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { centerPnl } from "./center-pnl.ts";
import { companyPnl } from "./company-pnl.ts";
import { containerFigures } from "./container-books.ts";
import { dashboardViews } from "./dashboard.ts";
import { customerBalanceCents, customerMoves, supplierBalanceCents } from "./party-balance.ts";
import { closeChecks } from "./close-checks.ts";
import { closePeriod, openMonths } from "./periods.ts";
import {
  type AssetArgs,
  accountBalance,
  buyPacking,
  cancelDocument,
  correctAsset,
  correctBankFee,
  correctCharcoalPurchase,
  correctExportInvoice,
  correctPacking,
  correctPlain,
  createContainer,
  daysToOffer,
  depreciationOf,
  disposeAsset,
  monthShare,
  packContainerBags,
  postAsset,
  postCharcoalPurchase,
  postContainerCost,
  postDepreciation,
  postExpense,
  postExportInvoice,
  postExportPayment,
  postLaborLog,
  postOpening,
  postRebate,
  postSupplierPayment,
  postTransfer,
  replacePackLines,
  savePackingItem,
  shipContainer,
  undoDisposal,
  unshipContainer,
  updateContainerHeader,
  voidContainer,
  walletBalance,
} from "./posting.ts";
import { assertBooksSurviveBackup, assertRefused, makeTestDb } from "./test-db.ts";
import { ACCOUNTS as A, type Currency, WALLETS, walletAccount } from "./types.ts";

const by = { createdBy: "test", notes: "" };
const month = (m: string) => ({ from: `${m}-01`, to: `${m}-${m === "2026-04" ? "30" : "31"}` });
const all = { from: null, to: null };

/** 5,000 kg of lump charcoal at 10 EGP, and 100,000 EGP in every cash box and bank. */
async function books() {
  const { q } = await makeTestDb();
  const id = async (sql: string) => (await q<{ id: number }>(sql))[0]!.id;
  for (const wallet of WALLETS) {
    await postOpening(q, {
      partyType: wallet, partyId: null, accountCode: walletAccount(wallet), docDate: "2026-03-01",
      amount: 100_000_00n, direction: "Debit", createdBy: "test",
    });
  }
  const supplier = await id(`insert into suppliers (name) values ('Broker') returning id`);
  const buyer = await id(`insert into customers (name, customer_type) values ('EU Buyer', 'Export') returning id`);
  const grade = await id(`select id from charcoal_grades where code = 'natural'`);
  const goods = {
    ...by, docDate: "2026-03-02", supplierId: supplier, gradeId: grade, bagWeightKg: "1", bags: 5000,
    pricePerBag: "10", paymentMethod: "CreditOnAccount" as const,
  };
  const bought = await postCharcoalPurchase(q, goods);
  /** 200 bags of 5 kg at 5 of the currency: 1,000 kg that cost 10,000 EGP. */
  const container = async (currency: Currency = "USD", bags = 200) =>
    (await createContainer(q, {
      ...by, customerId: buyer, docDate: "2026-03-05", containerNo: "", containerType: "20'", sealNo: "", booking: "",
      vesselBl: "", loadingPort: "", dischargePort: "", incoterm: "CIF", laborNotes: "", currency,
      lines: [{ packSizeKg: "5", bags, unitPrice: "5" }],
    })).id;
  const cost = (shipmentId: number, docDate: string, amount: string, kind = "Freight") =>
    postContainerCost(q, { ...by, shipmentId, docDate, amount, kind, paymentMethod: "CashVault" });
  const ship = (shipmentId: number, shipDate = "2026-03-10") => shipContainer(q, { shipmentId, shipDate, createdBy: "test" });
  const invoice = (shipmentId: number, docDate = "2026-03-12", fxRate = "50") =>
    postExportInvoice(q, { shipmentId, docDate, fxRate, createdBy: "test" });
  const pay = (shipmentId: number, docDate: string, amount: string, received: string) =>
    postExportPayment(q, { ...by, shipmentId, docDate, amount, received, wallet: "Bank" });
  const close = async (code: string) => {
    const period = await id(`select id from fiscal_periods where code = '${code}'`);
    await closePeriod(q, { periodId: period, closedBy: "test" });
  };
  const waiting = () => accountBalance(q, A.ContainersNotInvoiced);
  const figures = async (shipmentId: number) => (await containerFigures(q, [shipmentId])).get(shipmentId)!;
  return { q, supplier, buyer, goods, bought: bought.id, container, cost, ship, invoice, pay, close, waiting, figures };
}

describe("a container and its cost", () => {
  it("puts the sale and every cost in the month of the invoice", async () => {
    const b = await books();
    const box = await b.container();
    await b.cost(box, "2026-03-06", "700", "LocalShipping");
    await b.ship(box, "2026-03-20");
    await b.cost(box, "2026-03-25", "2000");
    assert.equal(await b.waiting(), 12_700_00n);
    assert.equal((await companyPnl(b.q, month("2026-03"))).totalCost, 0n);
    await assertBooksSurviveBackup(b.q);

    await b.invoice(box, "2026-04-02", "50");
    // The broker's bill came after the invoice.
    await b.cost(box, "2026-04-20", "300", "Broker");
    const april = await companyPnl(b.q, month("2026-04"));
    assert.deepEqual([april.revenue, april.cogs, april.expenses], [50_000_00n, 10_000_00n, 3_000_00n]);
    assert.equal((await companyPnl(b.q, month("2026-03"))).totalCost, 0n);
    assert.equal(await b.waiting(), 0n);
    assert.equal((await b.figures(box)).profit, 37_000_00n);
    await assertBooksSurviveBackup(b.q);
  });

  it("is on the list before closing until its costs are there", async () => {
    const b = await books();
    const box = await b.container();
    const march = (await openMonths(b.q))[0]!;
    const open = async () => (await closeChecks(b.q, march)).find((c) => c.item === "containers")!.missing.map((m) => [m.name!.en, m.word]);
    assert.deepEqual(await open(), []);
    // A cost that waits on a container that never leaves would be in no profit.
    const paper = await b.cost(box, "2026-03-06", "100", "Broker");
    assert.deepEqual(await open(), [[`#${box}`, "notShippedYet"]]);
    await cancelDocument(b.q, { kind: "ContainerCost", id: paper.id, reason: "test", createdBy: "test" });
    await b.ship(box);
    assert.deepEqual(await open(), [[`#${box}`, "noInvoiceYet"]]);
    await b.invoice(box);
    // Its empty bags are written by the program, so they do not answer the question.
    const { id: sack } = await savePackingItem(b.q, { name: "5 kg", bagTypeId: null });
    await buyPacking(b.q, { ...by, docDate: "2026-03-02", itemId: sack, quantity: 200, totalAmount: "400", paymentMethod: "CashVault", supplierId: b.supplier });
    await packContainerBags(b.q, { shipmentId: box, docDate: "2026-03-12", uses: [{ itemId: sack, quantity: 200 }], ...by });
    assert.deepEqual(await open(), [[`#${box}`, "noCostsYet"]]);
    await b.cost(box, "2026-03-14", "700", "LocalShipping");
    assert.deepEqual(await open(), [[`#${box}`, "noFreightYet"]]);
    // A bill that comes in the next month counts there, and ends the question.
    await b.cost(box, "2026-04-14", "2000");
    assert.deepEqual(await open(), []);
  });

  it("gives the same months whatever is typed first", async () => {
    const monthsOf = async (steps: ("costs" | "invoice" | "advance")[]) => {
      const b = await books();
      const box = await b.container();
      await b.ship(box, "2026-03-20");
      for (const step of steps) {
        if (step === "invoice") await b.invoice(box, "2026-03-30", "50");
        if (step === "advance") await b.pay(box, "2026-03-15", "300", "14400");
        if (step === "costs") {
          await b.cost(box, "2026-03-08", "700");
          await b.cost(box, "2026-04-03", "90");
        }
      }
      await assertBooksSurviveBackup(b.q);
      const pnl = async (m: string) => {
        const p = await companyPnl(b.q, month(m));
        return [p.revenue, p.cogs, p.expenses];
      };
      return { march: await pnl("2026-03"), april: await pnl("2026-04") };
    };
    const wanted = {
      // 1,000 USD at 50, and 600 EGP lost on 300 USD that the bank took at 48.
      march: [49_400_00n, 10_000_00n, 700_00n],
      april: [0n, 0n, 90_00n],
    };
    for (const steps of [["costs", "invoice", "advance"], ["advance", "invoice", "costs"], ["advance", "costs", "invoice"]] as const) {
      assert.deepEqual(await monthsOf([...steps]), wanted, steps.join());
    }
  });

  it("follows a purchase price that is put right while it waits, and after its invoice", async () => {
    const b = await books();
    const box = await b.container();
    await b.ship(box);
    const second = await correctCharcoalPurchase(b.q, b.bought, { ...b.goods, pricePerBag: "11" });
    // 1,000 of the 5,000 kg are in the container.
    assert.equal(await b.waiting(), 11_000_00n);
    assert.equal(await accountBalance(b.q, A.CharcoalInventory), 44_000_00n);
    await b.invoice(box);
    assert.equal(await accountBalance(b.q, A.SalesCOGS), 11_000_00n);
    await correctCharcoalPurchase(b.q, second.id, { ...b.goods, pricePerBag: "12" });
    assert.equal(await accountBalance(b.q, A.SalesCOGS), 12_000_00n);
    assert.equal((await b.figures(box)).goods, 12_000_00n);
    await assertBooksSurviveBackup(b.q);
    await unshipContainer(b.q, { shipmentId: box, createdBy: "test" });
    assert.equal(await accountBalance(b.q, A.SalesCOGS), 0n);
    assert.equal(await accountBalance(b.q, A.CharcoalInventory), 60_000_00n);
    await assertBooksSurviveBackup(b.q);
  });

  it("carries wages before and after its invoice, and gives them back to Trading when it is cancelled", async () => {
    const b = await books();
    const worker = (await b.q<{ id: number }>(`insert into workers (name, base_daily_rate) values ('W', 200) returning id`))[0]!.id;
    const box = await b.container();
    const day = (docDate: string, attendance: "Full" | "Half", id: number | null) =>
      postLaborLog(b.q, {
        ...by, docDate, workerId: worker, attendance,
        targets: id ? [{ kind: "Container", id }] : [{ kind: "General" }],
      });
    await day("2026-03-06", "Full", box);
    await b.ship(box);
    await b.invoice(box);
    await day("2026-03-13", "Full", box);
    assert.equal(await accountBalance(b.q, A.ShippingExport), 400_00n);
    // Half a day only, and the other day was for the factory.
    await day("2026-03-06", "Half", box);
    await day("2026-03-13", "Full", null);
    assert.equal(await accountBalance(b.q, A.ShippingExport), 100_00n);
    await assertBooksSurviveBackup(b.q);
    await voidContainer(b.q, { shipmentId: box, docDate: "2026-03-20", createdBy: "test", keepCosts: true });
    assert.equal(await accountBalance(b.q, A.ShippingExport), 0n);
    const pnl = await companyPnl(b.q, all);
    assert.deepEqual(pnl.expensesByCenter, { Factory: 200_00n, Trading: 100_00n, Admin: 0n });
    await assertBooksSurviveBackup(b.q);
  });

  it("can have each cost corrected or cancelled, in every state", async () => {
    const b = await books();
    const box = await b.container();
    const one = await b.cost(box, "2026-03-06", "700");
    const two = await b.cost(box, "2026-03-06", "100");
    const again = (amount: string) => ({
      ...by, shipmentId: box, docDate: "2026-03-06", amount, kind: "Freight", paymentMethod: "CreditOnAccount" as const,
      supplierId: b.supplier,
    });
    const first = await correctPlain(b.q, "ContainerCost", one.id, again("750"), postContainerCost);
    assert.equal(await b.waiting(), 850_00n);
    await b.ship(box);
    await cancelDocument(b.q, { kind: "ContainerCost", id: two.id, createdBy: "test", reason: "" });
    assert.equal(await b.waiting(), 10_750_00n);
    await b.invoice(box);
    await correctPlain(b.q, "ContainerCost", first.id, again("800"), postContainerCost);
    assert.equal(await accountBalance(b.q, A.ShippingExport), 800_00n);
    assert.equal(await walletBalance(b.q, "Vault"), 100_000_00n);
    assert.equal(await supplierBalanceCents(b.q, b.supplier), 50_800_00n);
    assert.equal(await b.waiting(), 0n);
    await assertBooksSurviveBackup(b.q);
  });
});

describe("an invoice in foreign currency", () => {
  it("clears the customer at its own rate, and shows the bank's rate as profit or loss", async () => {
    const b = await books();
    const box = await b.container();
    await b.ship(box);
    await b.invoice(box, "2026-03-12", "50.123456");
    assert.equal(await customerBalanceCents(b.q, b.buyer), 50_123_46n);
    // At the rate of the invoice, below it, and above it.
    await b.pay(box, "2026-03-14", "100", "5012.35");
    await b.pay(box, "2026-03-15", "400", "19600");
    await b.pay(box, "2026-03-20", "500", "25500");
    assert.equal(await customerBalanceCents(b.q, b.buyer), 0n);
    // 50,112.35 arrived for an invoice of 50,123.46.
    assert.equal(await accountBalance(b.q, A.FxRealised), 11_11n);
    assert.equal(await walletBalance(b.q, "Bank"), 150_112_35n);
    assert.equal((await b.figures(box)).profit, 50_112_35n - 10_000_00n);
    await assertRefused(b.q, () => b.pay(box, "2026-03-21", "0.01", "0.50"), "OVERPAY", "0.00 USD");
    await assertBooksSurviveBackup(b.q);
  });

  it("takes money before the invoice as an advance", async () => {
    const b = await books();
    const box = await b.container();
    await b.pay(box, "2026-03-05", "300", "14400");
    assert.equal(await customerBalanceCents(b.q, b.buyer), -14_400_00n);
    await assertRefused(
      b.q, () => updateContainerHeader(b.q, { shipmentId: box, currency: "EUR" }), "IMMUTABLE", "currency",
    );
    await b.ship(box);
    await b.invoice(box);
    assert.equal(await customerBalanceCents(b.q, b.buyer), 35_000_00n);
    assert.equal(await accountBalance(b.q, A.FxRealised), 600_00n);
    // Taken back for a wrong bag count: the advance is what arrived in the bank again.
    await unshipContainer(b.q, { shipmentId: box, createdBy: "test" });
    assert.equal(await customerBalanceCents(b.q, b.buyer), -14_400_00n);
    assert.equal(await accountBalance(b.q, A.FxRealised), 0n);
    await assertBooksSurviveBackup(b.q);
    await b.ship(box);
    await b.invoice(box, "2026-03-12", "48");
    assert.equal(await customerBalanceCents(b.q, b.buyer), 33_600_00n);
    assert.equal(await accountBalance(b.q, A.FxRealised), 0n);
    await assertBooksSurviveBackup(b.q);
  });

  it("can be corrected: prices, rate and day, with its payments", async () => {
    const b = await books();
    const box = await b.container();
    await b.cost(box, "2026-03-06", "700");
    await b.ship(box);
    const { id } = await b.invoice(box);
    const paid = await b.pay(box, "2026-03-14", "1000", "49000");
    const args = { shipmentId: box, docDate: "2026-03-13", fxRate: "49", pricePerTon: "1200", createdBy: "test" };
    const next = await correctExportInvoice(b.q, id, args);
    assert.deepEqual([next.total, next.revenue], ["1200.00", "58800.00"]);
    assert.equal(await customerBalanceCents(b.q, b.buyer), 9_800_00n);
    assert.equal(await accountBalance(b.q, A.FxRealised), 0n);
    assert.equal(await accountBalance(b.q, A.ShippingExport), 700_00n);
    await assertRefused(
      b.q, () => correctExportInvoice(b.q, next.id, { ...args, pricePerTon: "900" }), "OVERPAY", "already paid 1000.00 USD",
    );
    await correctPlain(b.q, "ExportPayment", paid.id, {
      ...by, shipmentId: box, docDate: "2026-03-14", amount: "1100", received: "55000", wallet: "Bank" as const,
    }, postExportPayment);
    assert.equal(await customerBalanceCents(b.q, b.buyer), 4_900_00n);
    assert.equal(await accountBalance(b.q, A.FxRealised), -1_100_00n);
    await assertBooksSurviveBackup(b.q);
    // The statement still tells the whole story.
    const kinds = (await customerMoves(b.q, b.buyer)).map((m) => `${m.docDate} ${m.kind} ${m.amount}`);
    assert.deepEqual(kinds, [
      "2026-03-12 Export 50000.00",
      "2026-03-12 Export taken back -50000.00",
      "2026-03-13 Export 58800.00",
      "2026-03-14 Exchange difference -1000.00",
      "2026-03-14 Exchange difference 1100.00",
      "2026-03-14 Exchange difference taken back 1000.00",
      "2026-03-14 Export receipt -49000.00",
      "2026-03-14 Export receipt -55000.00",
      "2026-03-14 Export receipt taken back 49000.00",
    ]);
  });

  it("keeps its number when the container is taken back and shipped again", async () => {
    const b = await books();
    const first = await b.container();
    await b.ship(first);
    const { id } = await b.invoice(first);
    const second = await b.container();
    await b.ship(second);
    await b.invoice(second);
    await unshipContainer(b.q, { shipmentId: first, createdBy: "test" });
    await b.ship(first, "2026-03-15");
    const again = await b.invoice(first, "2026-03-16");
    assert.notEqual(again.id, id);
    const [paper] = await b.q<{ n: number }>(`select plant_paper_number('ExportInvoice', $1) as n`, [again.id]);
    assert.equal(paper!.n, id);
    await assertBooksSurviveBackup(b.q);
  });

  it("refuses amounts that cannot be right", async () => {
    const b = await books();
    const box = await b.container();
    await assertRefused(b.q, () => b.invoice(box), "IMMUTABLE", "Ship the container first");
    await b.ship(box);
    await assertRefused(b.q, () => b.invoice(box, "2026-03-09"), "VALIDATION", "older than the shipping day");
    await assertRefused(b.q, () => b.invoice(box, "2026-03-12", "0.02"), "INVALID_AMOUNT", "how many EGP one USD");
    await b.invoice(box);
    await assertRefused(b.q, () => b.invoice(box), "IMMUTABLE", "invoice already");
    // Dollars typed where the pounds belong.
    await assertRefused(b.q, () => b.pay(box, "2026-03-14", "1000", "1000"), "INVALID_AMOUNT", "one USD worth 1.00 EGP");
    const free = await b.container("EGP");
    await b.q(`update export_pack_lines set unit_price = 0 where shipment_id = $1`, [free]);
    await b.ship(free);
    await assertRefused(b.q, () => b.invoice(free), "PRICE_NEEDED");
  });
});

describe("a container of a closed month", () => {
  it("is corrected in the open month, outside its markup", async () => {
    const b = await books();
    const box = await b.container();
    await b.cost(box, "2026-03-06", "700");
    await b.ship(box);
    const { id } = await b.invoice(box);
    await b.pay(box, "2026-04-05", "400", "20400");
    await b.close("2026-03");
    const march = await centerPnl(b.q, month("2026-03"));
    const april = await companyPnl(b.q, month("2026-04"));
    assert.equal(april.operatingProfit, 400_00n);

    const second = await correctExportInvoice(b.q, id, { shipmentId: box, docDate: "2026-03-12", fxRate: "52", createdBy: "test" });
    // And once more: it is still an invoice of March.
    await correctExportInvoice(b.q, second.id, { shipmentId: box, docDate: "2026-04-01", fxRate: "51", createdBy: "test" });
    const after = await companyPnl(b.q, month("2026-04"));
    assert.equal(after.corrections, 1_000_00n);
    // 400 USD of April at 51 instead of 50: the exchange profit of April itself is gone.
    assert.equal(after.operatingProfit, 0n);
    assert.equal(after.totalCost, 0n);
    assert.deepEqual(await centerPnl(b.q, month("2026-03")), march);
    await assertBooksSurviveBackup(b.q);

    // A wrong bag count found in April.
    await unshipContainer(b.q, { shipmentId: box, createdBy: "test" });
    await b.ship(box, "2026-03-10");
    await b.invoice(box, "2026-03-12", "50");
    const last = await companyPnl(b.q, month("2026-04"));
    assert.equal(last.corrections, 0n);
    assert.equal(last.operatingProfit, 400_00n);
    assert.deepEqual(await centerPnl(b.q, month("2026-03")), march);
    await assertBooksSurviveBackup(b.q);
  });
});

describe("a container that is taken back after its month closed", () => {
  const own = async (b: Awaited<ReturnType<typeof books>>, m: string) => {
    const p = await companyPnl(b.q, month(m));
    return [p.operatingProfit, p.corrections];
  };

  it("is this month's own work when its invoice is of this month, also on the first day", async () => {
    for (const invoiced of ["", "2026-04-01"]) {
      for (const left of ["2026-03-28", "2026-04-10"]) {
        const b = await books();
        const box = await b.container();
        await b.cost(box, "2026-03-20", "2000");
        await b.ship(box, "2026-03-28");
        await b.close("2026-03");
        if (invoiced) await b.invoice(box, invoiced, "18");
        await unshipContainer(b.q, { shipmentId: box, createdBy: "test" });
        // It keeps its day, because the counts since then saw that it was gone. An invoice of a closed month would be new.
        assert.deepEqual(await daysToOffer(b.q, box), { ship: "2026-03-28", invoice: "2026-04-01" });
        await replacePackLines(b.q, box, [{ packSizeKg: "5", bags: 220, unitPrice: "5" }]);
        await b.ship(box, left);
        const offer = await daysToOffer(b.q, box);
        assert.deepEqual(offer, { ship: left, invoice: left < "2026-04-01" ? "2026-04-01" : left });
        if (!invoiced) await assertRefused(b.q, () => b.invoice(box, "2026-03-29", "18"), "PERIOD_HARD_CLOSED");
        await b.invoice(box, offer.invoice!, "18");
        // 1,100 kg: 19,800 − 11,000 of charcoal − 2,000 of freight.
        assert.deepEqual(await own(b, "2026-04"), [6_800_00n, 0n], `${invoiced} ${left}`);
        assert.deepEqual(await own(b, "2026-03"), [0n, 0n]);
        await assertBooksSurviveBackup(b.q);
      }
    }
  });

  it("stays the work of its old month with the days the forms offer, and moves with other days", async () => {
    for (const sold of ["then", "now"]) {
      const b = await books();
      const box = await b.container();
      await b.ship(box, "2026-03-20");
      await b.invoice(box, "2026-03-22", "18");
      await b.close("2026-03");
      await unshipContainer(b.q, { shipmentId: box, createdBy: "test" });
      assert.deepEqual(await own(b, "2026-04"), [0n, -8_000_00n]);
      const offer = await daysToOffer(b.q, box);
      assert.deepEqual(offer, { ship: "2026-03-20", invoice: "2026-03-22" });
      await b.ship(box, sold === "then" ? offer.ship! : "2026-04-10");
      const next = await daysToOffer(b.q, box);
      assert.equal(next.invoice, sold === "then" ? "2026-03-22" : "2026-04-10");
      await b.invoice(box, sold === "then" ? next.invoice! : "2026-04-12", "18");
      assert.deepEqual(await own(b, "2026-04"), sold === "then" ? [0n, 0n] : [8_000_00n, -8_000_00n]);
      await assertBooksSurviveBackup(b.q);
    }
  });

  it("does not charge its bills a second time when it is cancelled", async () => {
    // By hand: invoice 18,000, charcoal 10,000, freight 2,000, a wage of 200.
    for (const [invoiced, keepCosts, april] of [
      [true, true, [0n, -8_000_00n]],
      [true, false, [0n, -6_000_00n]],
      // The wage belongs to the 9th of March, as if the worker had done other work that day.
      [false, true, [-2_000_00n, -200_00n]],
      [false, false, [0n, -200_00n]],
    ] as const) {
      const b = await books();
      const box = await b.container();
      const worker = (await b.q<{ id: number }>(`insert into workers (name, base_daily_rate) values ('W', 200) returning id`))[0]!.id;
      await b.cost(box, "2026-03-08", "2000");
      await postLaborLog(b.q, { ...by, docDate: "2026-03-09", workerId: worker, attendance: "Full", targets: [{ kind: "Container", id: box }] });
      await b.ship(box);
      if (invoiced) await b.invoice(box, "2026-03-12", "18");
      await b.close("2026-03");
      assert.deepEqual(await own(b, "2026-03"), [invoiced ? 5_800_00n : 0n, 0n]);
      await voidContainer(b.q, { shipmentId: box, docDate: "2026-04-20", createdBy: "test", keepCosts });
      assert.deepEqual(await own(b, "2026-04"), april, `${invoiced} ${keepCosts}`);
      await assertBooksSurviveBackup(b.q);
    }
  });

  it("keeps what happened on the first day of the next month in that month", async () => {
    for (const day of ["2026-04-01", "2026-04-02"]) {
      const b = await books();
      const box = await b.container();
      await b.ship(box);
      const { id } = await b.invoice(box, "2026-03-20", "50");
      await b.close("2026-03");
      await b.pay(box, day, "1000", "53000");
      await b.cost(box, day, "700", "Broker");
      assert.deepEqual(await own(b, "2026-04"), [2_300_00n, 0n]);
      // The same total, typed by the ton.
      await correctExportInvoice(b.q, id, { shipmentId: box, docDate: "2026-03-20", fxRate: "50", pricePerTon: "1000", createdBy: "test" });
      assert.deepEqual(await own(b, "2026-04"), [2_300_00n, 0n], day);
      await assertBooksSurviveBackup(b.q);
    }
  });
});

describe("empty bags typed on a container after its invoice", () => {
  it("cost the month they were used in, also when their price is put right", async () => {
    for (const closed of [false, true]) {
      const b = await books();
      const { id: item } = await savePackingItem(b.q, { name: "sack", bagTypeId: null });
      const buy = (totalAmount: string) => ({
        ...by, docDate: "2026-03-02", itemId: item, quantity: 1000, totalAmount, paymentMethod: "CreditOnAccount" as const, supplierId: b.supplier,
      });
      const { id } = await buyPacking(b.q, buy("20000"));
      const box = await b.container();
      await b.ship(box);
      await b.invoice(box, "2026-03-20", "18");
      if (closed) await b.close("2026-03");
      await packContainerBags(b.q, { ...by, shipmentId: box, docDate: "2026-04-10", uses: [{ itemId: item, quantity: 1000 }] });
      await correctPacking(b.q, id, buy("2000"));
      const own = await Promise.all(["2026-03", "2026-04"].map((m) => companyPnl(b.q, month(m))));
      assert.deepEqual(own.map((p) => [p.operatingProfit, p.corrections]), [[8_000_00n, 0n], [-2_000_00n, 0n]], String(closed));
      await assertBooksSurviveBackup(b.q);
    }
  });
});

describe("cancelling a container", () => {
  it("keeps the money that was spent as a Trading expense, or takes it back", async () => {
    for (const keepCosts of [true, false]) {
      const b = await books();
      const box = await b.container();
      await b.cost(box, "2026-03-06", "700");
      await b.ship(box);
      await b.invoice(box);
      await b.pay(box, "2026-03-14", "200", "10000");
      const cancel = (refund: boolean) =>
        voidContainer(b.q, { shipmentId: box, docDate: "2026-03-20", createdBy: "test", keepCosts, refund });
      await assertRefused(b.q, () => cancel(false), "HAS_PAYMENTS", "10000.00 EGP");
      await cancel(true);
      const pnl = await companyPnl(b.q, all);
      assert.equal(pnl.netProfit, keepCosts ? -700_00n : 0n);
      assert.equal(await walletBalance(b.q, "Vault"), keepCosts ? 99_300_00n : 100_000_00n);
      assert.equal(await walletBalance(b.q, "Bank"), 100_000_00n);
      assert.equal(await accountBalance(b.q, A.CharcoalInventory), 50_000_00n);
      assert.equal(await customerBalanceCents(b.q, b.buyer), 0n);
      assert.equal(await b.waiting(), 0n);
      await assertBooksSurviveBackup(b.q);
      await assertRefused(b.q, () => b.cost(box, "2026-03-21", "5"), "IMMUTABLE");
    }
  });
});

describe("rebates, transfers and the bank's fee", () => {
  it("counts a rebate when its money arrives, on its container", async () => {
    const b = await books();
    const box = await b.container();
    await b.ship(box);
    await b.invoice(box);
    await updateContainerHeader(b.q, { shipmentId: box, expectedRebate: "900" });
    assert.equal((await companyPnl(b.q, all)).revenue, 50_000_00n);
    const rebate = { ...by, docDate: "2026-04-10", shipmentId: box, amount: "850", wallet: "Bank" as const };
    const { id } = await postRebate(b.q, rebate);
    const april = await companyPnl(b.q, month("2026-04"));
    assert.deepEqual([april.revenue, april.separate, april.netProfit], [0n, 850_00n, 850_00n]);
    assert.equal((await b.figures(box)).profit, 40_850_00n);
    await correctPlain(b.q, "Rebate", id, { ...rebate, amount: "800" }, postRebate);
    assert.equal(await walletBalance(b.q, "Bank"), 100_800_00n);
    await assertBooksSurviveBackup(b.q);
  });

  it("moves money between own boxes without calling it cash in or out", async () => {
    const b = await books();
    const { id } = await postTransfer(b.q, { ...by, docDate: "2026-03-05", fromWallet: "Shop", toWallet: "Vault", amount: "5000" });
    assert.deepEqual([await walletBalance(b.q, "Shop"), await walletBalance(b.q, "Vault")], [95_000_00n, 105_000_00n]);
    const view = (await dashboardViews(b.q, { year: 2026, month: 3 })).viewA;
    assert.deepEqual([view.cashIn, view.cashOut], ["0.00", "0.00"]);
    // Taking money out of the bank is free. Sending it to the other bank is not.
    await postTransfer(b.q, { ...by, docDate: "2026-03-05", fromWallet: "Bank", toWallet: "Vault", amount: "1000" });
    await postTransfer(b.q, { ...by, docDate: "2026-03-05", fromWallet: "Bank", toWallet: "Bank2", amount: "1000" });
    assert.deepEqual([await walletBalance(b.q, "Bank"), await walletBalance(b.q, "Bank2")], [97_990_00n, 101_000_00n]);
    await cancelDocument(b.q, { kind: "Transfer", id, createdBy: "test", reason: "" });
    assert.equal(await walletBalance(b.q, "Shop"), 100_000_00n);
    await assertRefused(
      b.q,
      () => postTransfer(b.q, { ...by, docDate: "2026-03-06", fromWallet: "Shop", toWallet: "Vault", amount: "100000.01" }),
      "INSUFFICIENT_FUNDS",
    );
    await assertBooksSurviveBackup(b.q);
  });

  it("adds the fee to every payment by transfer, and takes it back with the payment", async () => {
    const b = await books();
    const payment = { ...by, docDate: "2026-03-05", supplierId: b.supplier, amount: "1234.50", paymentMethod: "Bank" as const };
    const { id } = await postSupplierPayment(b.q, payment);
    // 1% of 1,234.50 is 12.345.
    assert.equal(await walletBalance(b.q, "Bank"), 98_753_15n);
    assert.equal((await companyPnl(b.q, all)).expensesByCenter.Admin, 12_35n);
    const fee = async () => (await b.q<{ id: number }>(`select id from bank_fees where reversed_on is null`))[0]!.id;
    await correctBankFee(b.q, await fee(), { docDate: "2026-03-05", amount: "20", createdBy: "test" });
    assert.equal(await walletBalance(b.q, "Bank"), 98_745_50n);
    // From the vault there is no fee, and the corrected one goes with the old payment.
    await correctPlain(b.q, "SupplierPayment", id, { ...payment, paymentMethod: "CashVault" as const }, postSupplierPayment);
    assert.equal(await walletBalance(b.q, "Bank"), 100_000_00n);
    assert.equal((await companyPnl(b.q, all)).expensesByCenter.Admin, 0n);
    // A charge of the bank itself has no fee on top.
    const category = (await b.q<{ id: number }>(`select id from expense_categories where code = 'BankFees'`))[0]!.id;
    await postExpense(b.q, {
      docDate: "2026-03-06", categoryId: category, amount: "50", paymentMethod: "Bank", description: "", chamberId: null,
      batchId: null, createdBy: "test",
    });
    assert.equal(await walletBalance(b.q, "Bank"), 99_950_00n);
    await assertBooksSurviveBackup(b.q);
  });
});

describe("a bank fee he put right", () => {
  const fees = (b: Awaited<ReturnType<typeof books>>) =>
    b.q<{ a: string }>(`select amount::text as a from bank_fees where reversed_on is null order by id`).then((rows) => rows.map((r) => r.a));

  it("stays when the payment is corrected with the same amount and bank", async () => {
    for (const real of ["20", null]) {
      const b = await books();
      const other = (await b.q<{ id: number }>(`insert into suppliers (name) values ('Second') returning id`))[0]!.id;
      await postCharcoalPurchase(b.q, { ...b.goods, supplierId: other });
      const pay = { ...by, docDate: "2026-03-05", supplierId: b.supplier, amount: "50000", paymentMethod: "Bank" as const };
      const { id } = await postSupplierPayment(b.q, pay);
      assert.deepEqual(await fees(b), ["500.00"]);
      const fee = (await b.q<{ id: number }>(`select id from bank_fees`))[0]!.id;
      if (real) await correctBankFee(b.q, fee, { docDate: "2026-03-05", amount: real, createdBy: "test" });
      else await cancelDocument(b.q, { kind: "BankFee", id: fee, createdBy: "test", reason: "" });
      const onStatement = await walletBalance(b.q, "Bank");
      const moved = await correctPlain(b.q, "SupplierPayment", id, { ...pay, supplierId: other }, postSupplierPayment);
      assert.deepEqual(await fees(b), real ? ["20.00"] : []);
      assert.equal(await walletBalance(b.q, "Bank"), onStatement);
      // Another amount is another transfer, with the usual part again.
      await correctPlain(b.q, "SupplierPayment", moved.id, { ...pay, amount: "40000" }, postSupplierPayment);
      assert.deepEqual(await fees(b), ["400.00"]);
      await assertBooksSurviveBackup(b.q);
    }
  });

  it("follows the amount of a purchase paid at once", async () => {
    const b = await books();
    const buy = (pricePerBag: string) => ({ ...b.goods, docDate: "2026-03-06", bags: 100, pricePerBag, paymentMethod: "Bank" as const });
    const { id } = await postCharcoalPurchase(b.q, buy("20"));
    await correctCharcoalPurchase(b.q, id, buy("30"));
    assert.deepEqual(await fees(b), ["30.00"]);
    assert.equal(await walletBalance(b.q, "Bank"), 96_970_00n);
    await assertBooksSurviveBackup(b.q);
  });
});

describe("the asset list", () => {
  const truck: AssetArgs = {
    ...by, docDate: "2026-03-05", name: "Truck", center: "Trading", value: "1000", startMonth: "2026-03", lifeMonths: 3,
    paymentMethod: "Bank",
  };
  const closeMonth = (q: Awaited<ReturnType<typeof books>>["q"], m: string, periodId: number) =>
    postDepreciation(q, { month: `${m}-01`, periodId, docDate: `${m}-28`, createdBy: "test" });

  it("spreads the cost over the months, to the piastre", async () => {
    const taken: bigint[] = [];
    let left = 1000_00n;
    for (const m of ["2026-02", "2026-03", "2026-04", "2026-05", "2026-06"]) {
      const share = monthShare({ left, startMonth: "2026-03-01", lifeMonths: 3 }, `${m}-01`);
      left -= share;
      taken.push(share);
    }
    assert.deepEqual(taken, [0n, 333_33n, 333_34n, 333_33n, 0n]);
    assert.equal(monthShare({ left: 500n, startMonth: "2026-03-01", lifeMonths: null }, "2026-04-01"), 0n);
  });

  it("costs a month its share, and the rest when the asset is sold", async () => {
    const b = await books();
    const { id } = await postAsset(b.q, truck);
    await postAsset(b.q, { ...truck, name: "Land", center: "Factory", value: "900000", lifeMonths: null, paymentMethod: "Owned" });
    assert.equal(await walletBalance(b.q, "Bank"), 98_990_00n);
    await closeMonth(b.q, "2026-03", 1);
    assert.equal(await accountBalance(b.q, A.DepreciationTrading), 333_33n);
    // It cost 1,300, so the two months left carry 966.67.
    const right = await correctAsset(b.q, id, { ...truck, value: "1300" });
    assert.deepEqual((await depreciationOf(b.q, "2026-04-01")).map((d) => [d.name, d.amount]), [["Truck", 483_34n]]);
    await assertRefused(b.q, () => cancelDocument(b.q, { kind: "Asset", id: right.id, createdBy: "test", reason: "" }), "IMMUTABLE", "Closed months");
    const sell = () => disposeAsset(b.q, { id: right.id, docDate: "2026-04-10", amount: "700", wallet: "Vault", createdBy: "test" });
    assert.deepEqual(await sell(), { loss: "266.67" });
    assert.deepEqual(await depreciationOf(b.q, "2026-04-01"), []);
    await assertBooksSurviveBackup(b.q);
    await undoDisposal(b.q, { id: right.id, createdBy: "test" });
    assert.equal(await walletBalance(b.q, "Vault"), 100_000_00n);
    await sell();
    assert.equal(await accountBalance(b.q, A.FixedAssets), 900_000_00n);
    assert.equal(await accountBalance(b.q, A.AccumulatedDepreciation), 0n);
    // The money of the first sale does not go back twice.
    await undoDisposal(b.q, { id: right.id, createdBy: "test" });
    assert.equal(await walletBalance(b.q, "Vault"), 100_000_00n);
    await assertBooksSurviveBackup(b.q);
  });

  it("gives each month its share when the asset is sold before the month before is closed", async () => {
    const b = await books();
    const { id } = await postAsset(b.q, truck);
    await disposeAsset(b.q, { id, docDate: "2026-04-10", amount: "700", wallet: "Vault", createdBy: "test" });
    assert.equal(await accountBalance(b.q, A.DepreciationTrading), 300_00n);
    await closeMonth(b.q, "2026-03", 1);
    const cost = async (m: string) => (await companyPnl(b.q, month(m))).expensesByCenter.Trading;
    assert.deepEqual([await cost("2026-03"), await cost("2026-04")], [333_33n, -33_33n]);
    await assertBooksSurviveBackup(b.q);
    await undoDisposal(b.q, { id, createdBy: "test" });
    assert.deepEqual([await cost("2026-03"), await cost("2026-04")], [333_33n, 0n]);
    await assertBooksSurviveBackup(b.q);
  });
});
