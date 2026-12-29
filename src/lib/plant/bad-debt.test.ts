import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { giveUpDebt } from "./bad-debt.ts";
import { companyPnl } from "./company-pnl.ts";
import { customerBalanceCents } from "./party-balance.ts";
import {
  cancelDocument,
  correctPlain,
  createContainer,
  postCharcoalPurchase,
  postCustomerPayment,
  postExportInvoice,
  postExportPayment,
  postOpening,
  postSale,
  shipContainer,
  walletBalance,
} from "./posting.ts";
import { assertBooksSurviveBackup, assertRefused, assertReportsAgree, makeTestDb } from "./test-db.ts";
import { ACCOUNTS } from "./types.ts";

const by = { createdBy: "test", notes: "" };
const all = { from: null, to: null };

/** 5,000 kg of lump charcoal at 10 EGP, a customer in the town and one in Hamburg. */
async function books() {
  const { q } = await makeTestDb();
  await q(`update company_settings set sift_percent = 0 where id = 1`);
  const id = async (sql: string) => (await q<{ id: number }>(sql))[0]!.id;
  const supplier = await id(`insert into suppliers (name) values ('S') returning id`);
  const grade = await id(`select id from charcoal_grades where code = 'natural'`);
  await postCharcoalPurchase(q, {
    ...by, docDate: "2026-03-02", supplierId: supplier, gradeId: grade, bagWeightKg: "1", bags: 5000, pricePerBag: "10", paymentMethod: "CreditOnAccount",
  });
  const buyers = {
    local: await id(`insert into customers (name, customer_type) values ('Shop', 'Local') returning id`),
    abroad: await id(`insert into customers (name, customer_type) values ('Hamburg', 'Export') returning id`),
  };
  const sell = (customerId: number, kilos: number) =>
    postSale(q, {
      ...by, docDate: "2026-03-05", customerId, gradeId: grade, bagWeightKg: "1", quantityBags: kilos, unitPrice: "20", amountPaid: "0",
      paymentMethod: "CreditOnAccount",
    });
  const receive = (customerId: number, amount: string, more?: "advance" | "forOldDebt") =>
    postCustomerPayment(q, { ...by, docDate: "2026-03-08", customerId, amount, paymentMethod: "CashVault", ...(more ? { [more]: true } : {}) });
  const giveUp = (customerId: number) => giveUpDebt(q, { customerId, docDate: "2026-04-10", notes: "given up", createdBy: "test" });
  /** 1,000 kg for 5,000 USD, at 50 EGP. */
  const preparing = async (docDate: string) =>
    (await createContainer(q, {
      ...by, customerId: buyers.abroad, docDate, containerNo: "", containerType: "20'", sealNo: "", booking: "", vesselBl: "", loadingPort: "",
      dischargePort: "", incoterm: "FOB", laborNotes: "", currency: "USD", lines: [{ packSizeKg: "5", bags: 200, unitPrice: "25" }],
    })).id;
  const container = async (docDate: string) => {
    const shipmentId = await preparing(docDate);
    await shipContainer(q, { shipmentId, shipDate: docDate, createdBy: "test" });
    await postExportInvoice(q, { shipmentId, docDate, fxRate: "50", createdBy: "test" });
    return shipmentId;
  };
  return { q, buyers, sell, receive, giveUp, preparing, container };
}

describe("a customer who will never pay", () => {
  it("costs the month of that day what he still owes, and the vault stays as it was", async () => {
    const b = await books();
    await b.sell(b.buyers.local, 100);
    await b.receive(b.buyers.local, "700");
    assert.deepEqual(await b.giveUp(b.buyers.local), { lost: "1300.00" });
    assert.deepEqual([await customerBalanceCents(b.q, b.buyers.local), await walletBalance(b.q, "Vault")], [0n, 700_00n]);
    const april = await companyPnl(b.q, { from: "2026-04-01", to: "2026-04-30" });
    assert.deepEqual([april.revenue, april.netProfit], [0n, -1_300_00n]);
    await assertRefused(b.q, () => b.giveUp(b.buyers.local), "NOT_FOUND", "owes nothing");

    // He pays after all: without the two papers his debt is there again.
    const last = async (table: string) => (await b.q<{ id: number }>(`select max(id) as id from ${table} where reversed_on is null`))[0]!.id;
    await cancelDocument(b.q, { kind: "Expense", id: await last("expenses_ledger"), reason: "He pays", createdBy: "test" });
    await cancelDocument(b.q, { kind: "CustomerPayment", id: await last("customer_payments"), reason: "He pays", createdBy: "test" });
    assert.equal(await customerBalanceCents(b.q, b.buyers.local), 1_300_00n);
    await assertReportsAgree(b.q);
    await assertBooksSurviveBackup(b.q);
  });

  it("gives up his containers in their own money, without an exchange difference", async () => {
    const b = await books();
    const box = await b.container("2026-03-10");
    const paid = await b.container("2026-03-11");
    const pay = (shipmentId: number, amount: string, received: string) =>
      postExportPayment(b.q, { ...by, shipmentId, docDate: "2026-03-20", amount, received, wallet: "Bank" });
    await pay(paid, "5000", "250000");
    // 1,000 USD came at 49: a loss of 1,000 on the exchange, long before.
    await pay(box, "1000", "49000");
    await b.sell(b.buyers.abroad, 50);
    assert.equal(await customerBalanceCents(b.q, b.buyers.abroad), 201_000_00n);
    const before = (await companyPnl(b.q, all)).netProfit;
    assert.deepEqual(await b.giveUp(b.buyers.abroad), { lost: "201000.00" });
    assert.equal(await customerBalanceCents(b.q, b.buyers.abroad), 0n);
    assert.equal((await companyPnl(b.q, all)).netProfit, before - 201_000_00n);
    assert.equal(await walletBalance(b.q, "Vault"), 0n);
    await assertReportsAgree(b.q);
    await assertBooksSurviveBackup(b.q);
  });
});

describe("money of an export customer", () => {
  it("is typed on his container, and only an old debt or a sale is paid on his account", async () => {
    const b = await books();
    for (const more of ["advance", "forOldDebt"] as const) {
      await assertRefused(b.q, () => b.receive(b.buyers.abroad, "100", more), "EXPORT_MONEY", "on his container");
    }
    const box = await b.container("2026-03-06");
    await b.sell(b.buyers.abroad, 5);
    await assertRefused(b.q, () => b.receive(b.buyers.abroad, "101", "forOldDebt"), "EXPORT_MONEY", "on his container");
    await b.receive(b.buyers.abroad, "100");
    assert.equal(await customerBalanceCents(b.q, b.buyers.abroad), 250_000_00n);
    // A customer in the town who once bought a container has the same rule.
    await b.q(`update export_shipments set customer_id = $2 where id = $1`, [box, b.buyers.local]);
    await assertRefused(b.q, () => b.receive(b.buyers.local, "1", "forOldDebt"), "EXPORT_MONEY", "on his container");
  });

  it("for dollars of the first day is taken on his account, with the rate of today", async () => {
    const b = await books();
    await postOpening(b.q, { partyType: "Customer", partyId: b.buyers.abroad, accountCode: ACCOUNTS.AR, docDate: "2026-03-01", amount: 250_000_00n, direction: "Debit", createdBy: "test" });
    // Without his word that all of it is for the old debt it could be money of a container.
    for (const more of [undefined, "advance"] as const) {
      await assertRefused(b.q, () => b.receive(b.buyers.abroad, "255000", more), "OVERPAY", "on that container");
    }
    const { id, exchange } = await b.receive(b.buyers.abroad, "255000", "forOldDebt");
    const now = async () => [await customerBalanceCents(b.q, b.buyers.abroad), await walletBalance(b.q, "Vault"), (await companyPnl(b.q, all)).netProfit];
    assert.deepEqual([exchange, ...(await now())], ["5000.00", 0n, 255_000_00n, 5_000_00n]);
    const typed = { ...by, docDate: "2026-03-08", customerId: b.buyers.abroad, amount: "240000", paymentMethod: "CashVault" as const };
    await correctPlain(b.q, "CustomerPayment", id, typed, postCustomerPayment);
    assert.deepEqual(await now(), [10_000_00n, 240_000_00n, 0n]);
    // The last dollars of it bring more than what is left in EGP.
    assert.equal((await b.receive(b.buyers.abroad, "25000", "forOldDebt")).exchange, "15000.00");
    assert.equal((await b.receive(b.buyers.abroad, "5000", "forOldDebt")).exchange, "5000.00");
    // More than double of the old debt in all is no exchange rate.
    await b.sell(b.buyers.abroad, 5);
    await assertRefused(b.q, () => b.receive(b.buyers.abroad, "230101", "forOldDebt"), "EXPORT_MONEY", "on his container");
    assert.equal((await b.receive(b.buyers.abroad, "100")).exchange, null);
    await assertReportsAgree(b.q);
    await assertBooksSurviveBackup(b.q);
  });

  it("for the old debt is taken whatever he paid ahead on a container, or owes for a sale", async () => {
    const b = await books();
    await postOpening(b.q, { partyType: "Customer", partyId: b.buyers.abroad, accountCode: ACCOUNTS.AR, docDate: "2026-03-01", amount: 250_000_00n, direction: "Debit", createdBy: "test" });
    const ahead = await b.preparing("2026-03-05");
    await postExportPayment(b.q, { ...by, shipmentId: ahead, docDate: "2026-03-06", amount: "4000", received: "200000", wallet: "Bank" });
    // 240,000 is more than his balance of 50,000, and less than his old debt.
    assert.equal((await b.receive(b.buyers.abroad, "240000")).exchange, null);
    // The sale stays open when he says that all of it is for the old debt.
    await b.sell(b.buyers.abroad, 100);
    assert.equal((await b.receive(b.buyers.abroad, "11000", "forOldDebt")).exchange, "1000.00");
    assert.equal(await customerBalanceCents(b.q, b.buyers.abroad), 2_000_00n - 200_000_00n);
    // The old debt is paid, so what still comes for it is exchange profit. His account does not go below the sale.
    assert.equal((await b.receive(b.buyers.abroad, "500", "forOldDebt")).exchange, "500.00");
    await assertReportsAgree(b.q);
  });

  it("does not stop a debt from being given up when he paid ahead on another container", async () => {
    const b = await books();
    await b.sell(b.buyers.abroad, 250);
    const ahead = await b.preparing("2026-03-10");
    await postExportPayment(b.q, { ...by, shipmentId: ahead, docDate: "2026-03-20", amount: "60", received: "3000", wallet: "Bank" });
    assert.deepEqual(await b.giveUp(b.buyers.abroad), { lost: "5000.00" });
    assert.equal(await customerBalanceCents(b.q, b.buyers.abroad), -3_000_00n);
  });

  it("that an older version took on his account is put right first", async () => {
    const b = await books();
    await b.container("2026-03-06");
    await b.q(`update customers set customer_type = 'Local' where id = $1`, [b.buyers.abroad]);
    await b.q(`update export_shipments set status = 'Void'`);
    await b.receive(b.buyers.abroad, "1000");
    await b.q(`update export_shipments set status = 'Shipped'`);
    await assertRefused(b.q, () => b.giveUp(b.buyers.abroad), "EXPORT_MONEY", "Cancel that receipt");
  });
});
