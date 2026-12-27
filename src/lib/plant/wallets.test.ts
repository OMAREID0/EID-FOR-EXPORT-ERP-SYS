import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { companyPnl } from "./company-pnl.ts";
import { PlantError } from "./errors.ts";
import {
  accountBalance,
  createContainer,
  voidContainer,
  postExportInvoice,
  postCharcoalPurchase,
  postContainerCost,
  postCustomerPayment,
  postExpense,
  postExportPayment,
  postLaborLog,
  postOpening,
  postOwnerMove,
  postPayroll,
  postReconciliation,
  postSale,
  postSalePayment,
  postSupplierPayment,
  postWoodDelivery,
  type Q,
  shipContainer,
  walletBalance,
} from "./posting.ts";
import { assertBooksSurviveBackup, makeTestDb, noBankFee } from "./test-db.ts";
import { ACCOUNTS as A, CASH_METHODS, paymentWallet, type Wallet, WALLETS, walletAccount } from "./types.ts";

const by = { createdBy: "test", notes: "" };

async function books() {
  const { q } = await makeTestDb();
  await noBankFee(q);
  for (const wallet of WALLETS) {
    await postOpening(q, {
      partyType: wallet, partyId: null, accountCode: walletAccount(wallet), docDate: "2026-03-01",
      amount: 10_000_00n, direction: "Debit", createdBy: "test",
    });
  }
  const id = async (sql: string) => (await q<{ id: number }>(sql))[0]!.id;
  return {
    q,
    supplier: await id(`insert into suppliers (name) values ('S') returning id`),
    buyer: await id(`insert into customers (name, customer_type) values ('Shop buyer', 'Local') returning id`),
    exporter: await id(`insert into customers (name, customer_type) values ('Export buyer', 'Export') returning id`),
    worker: await id(`insert into workers (name, base_daily_rate) values ('W', 100) returning id`),
    grade: await id(`select id from charcoal_grades where code = 'lemon'`),
    sorted: await id(`select id from charcoal_grades where code = 'natural'`),
    wood: await id(`select id from wood_types order by id limit 1`),
    category: await id(`select id from expense_categories where code = 'Fuel'`),
  };
}

/** What each wallet holds, from its own rows and from the ledger. The two must agree. */
async function held(q: Q) {
  const out: Record<string, string> = {};
  for (const wallet of WALLETS) {
    const rows = await walletBalance(q, wallet);
    assert.equal(rows, await accountBalance(q, walletAccount(wallet)), wallet);
    out[wallet] = (Number(rows) / 100).toFixed(2);
  }
  return out;
}

describe("two banks, the vault and the shop box", () => {
  for (const method of CASH_METHODS) {
    const wallet = paymentWallet(method) as Wallet;
    it(`moves only ${wallet} for every kind of payment made with ${method}`, async () => {
      const b = await books();
      const { q } = b;
      const at = { ...by, docDate: "2026-03-02" };
      const others = WALLETS.filter((w) => w !== wallet);
      const expect = async (amount: string) => {
        const now = await held(q);
        assert.equal(now[wallet], amount);
        for (const other of others) assert.equal(now[other], "10000.00", other);
      };
      await postCharcoalPurchase(q, {
        ...at, supplierId: b.supplier, gradeId: b.grade, bagWeightKg: "20.000", bags: 100, pricePerBag: "50",
        paymentMethod: method,
      });
      await expect("5000.00");
      await postWoodDelivery(q, {
        ...at, supplierId: b.supplier, woodTypeId: b.wood, weightTons: "1", pricePerTon: "1000",
        unloadingCost: "100", unloadingMethod: method,
      });
      await expect("4900.00");
      await postSupplierPayment(q, { ...at, supplierId: b.supplier, amount: "1000", paymentMethod: method });
      await expect("3900.00");
      await postExpense(q, {
        docDate: "2026-03-02", createdBy: "test", categoryId: b.category, amount: "50", paymentMethod: method,
        description: "", chamberId: null, batchId: null,
      });
      await expect("3850.00");
      await postLaborLog(q, { ...at, workerId: b.worker, attendance: "Full" });
      await postPayroll(q, {
        periodFrom: "2026-03-01", periodTo: "2026-03-02", workerId: b.worker, amount: "100", paymentMethod: method,
        docDate: "2026-03-02", createdBy: "test",
      });
      await expect("3750.00");
      const sale = { ...at, customerId: b.buyer, gradeId: b.grade, bagWeightKg: "20.000", quantityBags: 1, unitPrice: "80" };
      await postSale(q, { ...sale, amountPaid: "80", paymentMethod: method });
      await expect("3830.00");
      const part = await postSale(q, { ...sale, amountPaid: "30", paymentMethod: "Mixed", paidWallet: wallet });
      await expect("3860.00");
      await postSalePayment(q, { ...at, saleId: part.id, amount: "20", wallet });
      await expect("3880.00");
      await postCustomerPayment(q, { ...at, customerId: b.buyer, amount: "30", paymentMethod: method });
      await expect("3910.00");
      await postOwnerMove(q, { ...at, direction: "Took", wallet, amount: "910" });
      await expect("3000.00");
      await postOwnerMove(q, { ...at, direction: "PutIn", wallet, amount: "500" });
      await expect("3500.00");
      const count = await postReconciliation(q, { ...at, docDate: "2026-03-03", wallet, countedCash: "3490" });
      assert.equal(count.variance, "-10.00");
      await assertBooksSurviveBackup(q);
    });

    it(`moves only ${wallet} for a container paid with ${method}, also when it is written off`, async () => {
      const b = await books();
      const { q } = b;
      const at = { ...by, docDate: "2026-03-02" };
      await postCharcoalPurchase(q, {
        ...at, supplierId: b.supplier, gradeId: b.sorted, bagWeightKg: "1.000", bags: 2000, pricePerBag: "2.50",
        paymentMethod: "CreditOnAccount",
      });
      const { id } = await createContainer(q, {
        ...at, customerId: b.exporter, containerNo: "C1", containerType: "20'", sealNo: "", booking: "", vesselBl: "",
        loadingPort: "", dischargePort: "", incoterm: "FOB", laborNotes: "",
        lines: [{ packSizeKg: "5.000", bags: 4, unitPrice: "100" }],
      });
      await postContainerCost(q, { ...at, shipmentId: id, kind: "Broker", amount: "200", paymentMethod: method });
      assert.equal((await held(q))[wallet], "9800.00");
      await shipContainer(q, { shipmentId: id, shipDate: "2026-03-03", createdBy: "test" });
      const billed = await q<{ v: string }>(`select revenue_egp::text as v from export_shipments where id = $1`, [id]);
      if (Number(billed[0]!.v) === 0) {
        await postExportInvoice(q, { shipmentId: id, docDate: "2026-03-03", createdBy: "test" });
      }
      await postExportPayment(q, { ...at, docDate: "2026-03-04", shipmentId: id, amount: "150", wallet });
      assert.equal((await held(q))[wallet], "9950.00");
      await assertBooksSurviveBackup(q);
      await voidContainer(q, {
        shipmentId: id, docDate: "2026-03-05", createdBy: "test", keepCosts: false, refund: true,
      });
      const end = await held(q);
      for (const w of WALLETS) assert.equal(end[w], "10000.00", w);
      await assertBooksSurviveBackup(q);
    });
  }

  it("never counts the owner's own money as profit or loss", async () => {
    const { q } = await books();
    await postOwnerMove(q, { ...by, docDate: "2026-03-02", direction: "Took", wallet: "Shop", amount: "4000" });
    await postOwnerMove(q, { ...by, docDate: "2026-03-02", direction: "PutIn", wallet: "Bank2", amount: "7000" });
    const pnl = await companyPnl(q, { from: null, to: null });
    assert.equal(pnl.netProfit, 0n);
    assert.equal(await accountBalance(q, A.OwnerDrawings), 4_000_00n);
    assert.equal(await accountBalance(q, A.OwnerCapital), -7_000_00n);
  });

  it("refuses to take more than the box holds, and refuses a wallet it does not know", async () => {
    const { q } = await books();
    const took = { ...by, docDate: "2026-03-02", direction: "Took" as const, amount: "10000.01" };
    await assert.rejects(
      () => postOwnerMove(q, { ...took, wallet: "Shop" }),
      (e: unknown) => e instanceof PlantError && e.code === "INSUFFICIENT_FUNDS",
    );
    assert.throws(() => walletAccount("Safe" as Wallet), /Unknown wallet/);
    assert.equal(paymentWallet("CreditOnAccount"), null);
  });
});
