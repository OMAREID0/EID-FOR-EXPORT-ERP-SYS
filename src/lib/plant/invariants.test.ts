import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { runInvariantChecks } from "./invariants.ts";
import { closeBatch, postSale, startBatch, type Q } from "./posting.ts";
import { seedDemo } from "./seed.ts";
import { PlantError } from "./errors.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");

async function makeDb() {
  const pg = new PGlite();
  await pg.waitReady;
  const schema = readFileSync(join(root, "migrations/0002_plant_schema.sql"), "utf8");
  const lookups = readFileSync(join(root, "migrations/0003_plant_lookups.sql"), "utf8");
  const erp = readFileSync(join(root, "migrations/0004_erp_units_categories.sql"), "utf8");
  const staffWoodBags = readFileSync(join(root, "migrations/0005_staff_wood_bag_purchases.sql"), "utf8");
  await pg.exec(schema);
  await pg.exec(lookups);
  await pg.exec(erp);
  await pg.exec(staffWoodBags);
  const q: Q = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => {
    const r = await pg.query(text, params);
    return r.rows as T[];
  };
  return { pg, q };
}

describe("demo seed invariants T1-T17", () => {
  it("pins March 2026 to the piastre", async () => {
    const { q } = await makeDb();
    await seedDemo(q);
    const checks = await runInvariantChecks(q);
    const failed = checks.filter((c) => !c.ok);
    assert.equal(
      failed.length,
      0,
      failed.map((f) => `${f.id}: ${f.detail}`).join("\n"),
    );
  });

  it("T1 rejects over-consume wood", async () => {
    const { q } = await makeDb();
    await seedDemo(q);
    const lemon = (await q<{ id: number }>(`select id from wood_types where code='lemon'`))[0]!;
    await assert.rejects(
      () =>
        startBatch(q, {
          chamberId: 2,
          woodTypeId: lemon.id,
          woodConsumedTons: "1.0000",
          startDocDate: "2026-03-11",
          createdBy: "test",
        }),
      (e: unknown) => e instanceof PlantError && e.code === "INSUFFICIENT_WOOD",
    );
  });

  it("T3 rejects second open batch on same chamber", async () => {
    const { q } = await makeDb();
    await q(
      `insert into suppliers (name) values ('X')`,
    );
    const sup = (await q<{ id: number }>(`select id from suppliers`))[0]!;
    const lemon = (await q<{ id: number }>(`select id from wood_types where code='lemon'`))[0]!;
    const { postWoodDelivery } = await import("./posting.ts");
    await postWoodDelivery(q, {
      docDate: "2026-03-02",
      supplierId: sup.id,
      woodTypeId: lemon.id,
      weightTons: "20.0000",
      pricePerTon: "2000.00",
      notes: "",
      createdBy: "test",
    });
    await startBatch(q, {
      chamberId: 1,
      woodTypeId: lemon.id,
      woodConsumedTons: "5.0000",
      startDocDate: "2026-03-04",
      createdBy: "test",
    });
    await assert.rejects(
      () =>
        startBatch(q, {
          chamberId: 1,
          woodTypeId: lemon.id,
          woodConsumedTons: "5.0000",
          startDocDate: "2026-03-04",
          createdBy: "test",
        }),
      (e: unknown) =>
        e instanceof PlantError && (e.code === "CHAMBER_BUSY" || e.code === "UNBALANCED"),
    );
  });

  it("T2 rejects over-sale of bags", async () => {
    const { q } = await makeDb();
    await seedDemo(q);
    const casuarina = (await q<{ id: number }>(`select id from charcoal_grades where code='casuarina'`))[0]!;
    const cust = (await q<{ id: number }>(`select id from customers where name='Cairo Grill'`))[0]!;
    await assert.rejects(
      () =>
        postSale(q, {
          docDate: "2026-03-11",
          customerId: cust.id,
          gradeId: casuarina.id,
          bagWeightKg: "20.000",
          quantityBags: 80,
          unitPrice: "250.00",
          amountPaid: "0.00",
          paymentMethod: "CreditOnAccount",
          notes: "",
          createdBy: "test",
        }),
      (e: unknown) => e instanceof PlantError && e.code === "INSUFFICIENT_BAGS",
    );
  });

  it("T4 closed batch cannot take direct cost", async () => {
    const { q } = await makeDb();
    await seedDemo(q);
    const b = (await q<{ id: number }>(`select id from production_batches where status='Closed'`))[0]!;
    const { addBatchDirectCost } = await import("./posting.ts");
    const fuel = (await q<{ id: number }>(`select id from expense_categories where code='Fuel'`))[0]!;
    await assert.rejects(
      () =>
        addBatchDirectCost(q, {
          batchId: b.id,
          categoryId: fuel.id,
          amount: "10.00",
          paymentMethod: "CashVault",
          docDate: "2026-03-12",
          description: "nope",
          createdBy: "test",
        }),
      (e: unknown) => e instanceof PlantError && e.code === "IMMUTABLE",
    );
    void closeBatch;
  });

  it("purchased bags join existing charcoal inventory", async () => {
    const { q } = await makeDb();
    await seedDemo(q);
    const before = (await q<{ b: number }>(
      `select coalesce(sum(bags_remaining),0)::int as b from charcoal_lots`,
    ))[0]!.b;
    const { postCharcoalPurchase } = await import("./posting.ts");
    const grade = (await q<{ id: number }>(`select id from charcoal_grades where code='casuarina'`))[0]!;
    const sup = (await q<{ id: number }>(`select id from suppliers limit 1`))[0]!;
    await postCharcoalPurchase(q, {
      docDate: "2026-03-20",
      supplierId: sup.id,
      gradeId: grade.id,
      bagWeightKg: "20.000",
      bags: 10,
      pricePerBag: "100.00",
      paymentMethod: "CreditOnAccount",
      notes: "",
      createdBy: "test",
    });
    const after = (await q<{ b: number }>(
      `select coalesce(sum(bags_remaining),0)::int as b from charcoal_lots`,
    ))[0]!.b;
    assert.equal(after, before + 10);
    const purchased = (await q<{ n: number }>(
      `select count(*)::int as n from charcoal_lots where purchase_id is not null and bags_remaining = 10`,
    ))[0]!.n;
    assert.equal(purchased, 1);
  });

  it("new worker stores daily salary and default bonus", async () => {
    const { q } = await makeDb();
    await q(
      `insert into workers (name, job_title, base_daily_rate, default_bonus) values ('New hand','Loader','180.00','20.00')`,
    );
    const { postLaborLog } = await import("./posting.ts");
    const w = (await q<{ id: number }>(`select id from workers where name='New hand'`))[0]!;
    const r = await postLaborLog(q, {
      docDate: "2026-03-21",
      workerId: w.id,
      attendance: "Full",
      bonus: undefined,
      deduction: undefined,
      chamberId: null,
      batchId: null,
      notes: "",
      createdBy: "test",
    });
    assert.equal(r.computedPay, "200.00");
  });
});
