import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { giveRates, makeTestDb } from "./test-db.ts";
import { companyPnl } from "./company-pnl.ts";
import { runStructuralChecks } from "./invariants.ts";
import {
  accountBalance, closeBatch, createContainer, invoiceContainer, postJournal, postSortingOrder, postWoodDelivery,
  reopenBatch, reverseContainer, setBatchOutput, setBatchStatus, shipContainer, startBatch, type Q,
} from "./posting.ts";
import { ACCOUNTS as A } from "./types.ts";

async function yard() {
  const { q } = await makeTestDb();
  await giveRates(q);
  await q(`insert into suppliers (name) values ('S')`);
  const buyer = (await q<{ id: number }>(
    `insert into customers (name, customer_type) values ('Buyer', 'Export') returning id`,
  ))[0]!.id;
  await postWoodDelivery(q, {
    docDate: "2026-04-01", supplierId: 1, woodTypeId: 1, weightTons: "10", pricePerTon: "2000",
    notes: "", createdBy: "test",
  });
  const run = (await startBatch(q, {
    chamberId: 1, species: [{ woodTypeId: 1, tons: "10" }], startDocDate: "2026-04-02", createdBy: "test",
  })).id;
  for (const status of ["InProgress", "Cooling", "Unloading"] as const) {
    await setBatchStatus(q, { batchId: run, status, userId: "test" });
  }
  const close = async (bags: number) => {
    await setBatchOutput(q, {
      batchId: run, totalBags: bags, bagWeightKg: "20.000", endDocDate: "2026-04-15",
    });
    await closeBatch(q, { batchId: run, closedBy: "test", acceptAbnormalYield: true, endDocDate: "2026-04-15" });
  };
  return { q, run, close, buyer };
}

async function assertBooksAgree(q: Q) {
  assert.deepEqual((await runStructuralChecks(q)).filter((c) => !c.ok), []);
}

describe("steps that can happen again", () => {
  it("closes a kiln run again after reopening it, twice", async () => {
    const { q, run, close } = await yard();
    await close(150);
    for (const bags of [160, 155]) {
      await reopenBatch(q, { batchId: run, reason: "recount", userId: "test" });
      assert.equal(await accountBalance(q, A.WIP), 2_000_000n);
      await close(bags);
    }
    const lot = await q<{ bags: string }>(
      `select bags_remaining::int::text as bags from charcoal_lots where cancelled_on is null`,
    );
    assert.deepEqual(lot, [{ bags: "155" }]);
    assert.equal(await accountBalance(q, A.WIP), 0n);
    assert.equal(await accountBalance(q, A.CharcoalInventory), 2_000_000n);
    await assertBooksAgree(q);
  });

  it("ships and invoices a container again after unshipping it", async () => {
    const { q, close, buyer } = await yard();
    await close(150);
    const lot = (await q<{ id: number }>(`select id from charcoal_lots`))[0]!.id;
    await postSortingOrder(q, {
      docDate: "2026-04-16", inputs: [{ lotId: lot, bags: 150 }], notes: "", createdBy: "test",
      kilos: { natural: "2700", dars: "150", sinn: "90", turaab: "60" },
    });
    const box = await createContainer(q, {
      customerId: buyer, docDate: "2026-04-16", containerNo: "ABCU1234567", containerType: "40HC",
      sealNo: "", booking: "", vesselBl: "", loadingPort: "", dischargePort: "", incoterm: "FOB",
      laborNotes: "", notes: "", createdBy: "test",
      lines: [{ packSizeKg: "20", bags: 50, unitPrice: "300" }],
    });
    const once = async () => {
      await shipContainer(q, { shipmentId: box.id, shipDate: "2026-04-17", createdBy: "test" });
      await invoiceContainer(q, { shipmentId: box.id, invoiceDate: "2026-04-18", createdBy: "test" });
      return companyPnl(q, { from: null, to: null });
    };
    const first = await once();
    await reverseContainer(q, { shipmentId: box.id, docDate: "2026-04-19", userId: "test", role: "Admin" });
    assert.equal((await companyPnl(q, { from: null, to: null })).netProfit, 0n);
    const second = await once();
    assert.ok(first.revenue > 0n && first.cogs > 0n);
    assert.equal(second.netProfit, first.netProfit);
    await assertBooksAgree(q);
  });

  it("still refuses to post any other document twice", async () => {
    const { q } = await yard();
    const post = () => postJournal(q, {
      sourceType: "Expense", sourceId: 77, docDate: "2026-04-20", createdBy: "test", memo: "x",
      lines: [{ account: A.FactoryExpenses, debit: 1n, credit: 0n }, { account: A.AP, debit: 0n, credit: 1n }],
    });
    await post();
    await assert.rejects(post);
  });
});
