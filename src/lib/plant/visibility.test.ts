import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { makeTestDb } from "./test-db.ts";
import { PlantError } from "./errors.ts";
import { ACCOUNTS } from "./types.ts";
import type { Q } from "./posting.ts";

const makeDb = makeTestDb;

async function charcoal1400(q: Q) {
  const { accountBalance } = await import("./posting.ts");
  return accountBalance(q, ACCOUNTS.CharcoalInventory);
}

describe("purchase labor and wood stage", () => {
  it("expenses unattached hours and adds purchase labor onto the lot", async () => {
    const { q } = await makeDb();
    const { postCharcoalPurchase, postStageLabor, accountBalance } = await import("./posting.ts");
    const worker = (
      await q<{ id: number }>(`insert into workers (name, base_daily_rate) values ('Day Hand', 400) returning id`)
    )[0]!;
    await postStageLabor(q, {
      docDate: "2026-03-22",
      workerId: worker.id,
      stage: "General",
      hours: "8",
      createdBy: "test",
    });
    assert.equal(await accountBalance(q, ACCOUNTS.LaborPeriod), 40000n);
    const grade = (await q<{ id: number }>(`select id from charcoal_grades where code = 'lemon'`))[0]!;
    const sup = (await q<{ id: number }>(`insert into suppliers (name) values ('Bags') returning id`))[0]!;
    const bought = await postCharcoalPurchase(q, {
      docDate: "2026-03-22",
      supplierId: sup.id,
      gradeId: grade.id,
      bagWeightKg: "20.000",
      bags: 2,
      pricePerBag: "50.00",
      paymentMethod: "CreditOnAccount",
      notes: "",
      createdBy: "test",
      clientNonce: "buy-3",
    });
    const before = await charcoal1400(q);
    await postStageLabor(q, {
      docDate: "2026-03-22",
      workerId: worker.id,
      stage: "Packing",
      hours: "4",
      purchaseId: bought.id,
      createdBy: "test",
    });
    const after = await charcoal1400(q);
    assert.equal(after - before, 20000n);
    const lot = (
      await q<{ value: string; origin: string }>(
        `select value_piastres::text as value, origin from charcoal_lots where purchase_id = $1`,
        [bought.id],
      )
    )[0]!;
    assert.equal(lot.origin, "Purchase");
    assert.equal(lot.value, "30000");
  });

  it("does not burn wood that is still drying", async () => {
    const { q } = await makeDb();
    const { postWoodDelivery, startBatch, moveWoodStage } = await import("./posting.ts");
    const wood = (await q<{ id: number }>(`select id from wood_types where code = 'lemon'`))[0]!;
    const sup = (await q<{ id: number }>(`insert into suppliers (name) values ('Green') returning id`))[0]!;
    await postWoodDelivery(q, {
      docDate: "2026-03-02",
      supplierId: sup.id,
      woodTypeId: wood.id,
      weightTons: "1.0000",
      pricePerTon: "100.00",
      notes: "",
      createdBy: "test",
      clientNonce: "dry-wood",
      stage: "Drying",
      ageUnit: "NOW",
      ageValue: 0,
    });
    await assert.rejects(
      () =>
        startBatch(q, {
          chamberId: 1,
          woodTypeId: wood.id,
          woodConsumedTons: "1.0000",
          startDocDate: "2026-03-04",
          createdBy: "test",
        }),
      (e: unknown) => e instanceof PlantError && e.code === "INSUFFICIENT_WOOD",
    );
    const lot = (await q<{ id: number }>(`select id from wood_lots`))[0]!;
    await moveWoodStage(q, { lotId: lot.id, stage: "Ready", docDate: "2026-03-05", createdBy: "test" });
    const started = await startBatch(q, {
      chamberId: 1,
      woodTypeId: wood.id,
      woodConsumedTons: "1.0000",
      startDocDate: "2026-03-06",
      createdBy: "test",
    });
    assert.ok(started.id > 0);
  });
});
