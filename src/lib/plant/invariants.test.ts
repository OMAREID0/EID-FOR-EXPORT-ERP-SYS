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
  const v3 = readFileSync(join(root, "migrations/0006_v3_persist_rbac.sql"), "utf8");
  const v7 = readFileSync(join(root, "migrations/0007_sale_payments_sift.sql"), "utf8");
  await pg.exec(schema);
  await pg.exec(lookups);
  await pg.exec(erp);
  await pg.exec(staffWoodBags);
  await pg.exec(v3);
  await pg.exec(v7);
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

  it("finishBatch takes explicit grade and does not write bag price", async () => {
    const { q } = await makeDb();
    const { postWoodDelivery, startBatch, finishBatch } = await import("./posting.ts");
    await q(`insert into suppliers (name) values ('X')`);
    const sup = (await q<{ id: number }>(`select id from suppliers`))[0]!;
    const lemon = (await q<{ id: number }>(`select id from wood_types where code='lemon'`))[0]!;
    const mango = (await q<{ id: number }>(`select id from charcoal_grades where code='mango'`))[0]!;
    const bag = (await q<{ id: number; unit_price: string }>(
      `select id, unit_price from bag_types where weight_kg::numeric = 20 order by id limit 1`,
    ))[0]!;
    const beforePrice = String(bag.unit_price);
    await postWoodDelivery(q, {
      docDate: "2026-03-02",
      supplierId: sup.id,
      woodTypeId: lemon.id,
      weightTons: "5.0000",
      pricePerTon: "2000.00",
      notes: "",
      createdBy: "test",
      clientNonce: "fin-wood-1",
    });
    const started = await startBatch(q, {
      chamberId: 1,
      woodTypeId: lemon.id,
      woodConsumedTons: "5.0000",
      startDocDate: "2026-03-04",
      createdBy: "test",
    });
    const closed = await finishBatch(q, {
      batchId: started.id,
      totalBags: 20,
      bagTypeId: bag.id,
      charcoalGradeId: mango.id,
      endDocDate: "2026-03-08",
      closedBy: "test",
    });
    assert.ok(closed.totalBatchCost);
    const lot = (await q<{ grade_id: number }>(
      `select grade_id from charcoal_lots where batch_id = $1`,
      [started.id],
    ))[0]!;
    assert.equal(lot.grade_id, mango.id);
    const after = (await q<{ unit_price: string }>(`select unit_price from bag_types where id = $1`, [bag.id]))[0]!;
    assert.equal(String(after.unit_price), beforePrice);
  });

  it("credit on account requires a supplier", async () => {
    const { q } = await makeDb();
    const { postWoodDelivery, startBatch, addBatchDirectCost, postExpense } = await import("./posting.ts");
    await q(`insert into suppliers (name) values ('X')`);
    const sup = (await q<{ id: number }>(`select id from suppliers`))[0]!;
    const lemon = (await q<{ id: number }>(`select id from wood_types where code='lemon'`))[0]!;
    const fuel = (await q<{ id: number }>(`select id from expense_categories where code='Fuel'`))[0]!;
    await postWoodDelivery(q, {
      docDate: "2026-03-02",
      supplierId: sup.id,
      woodTypeId: lemon.id,
      weightTons: "5.0000",
      pricePerTon: "2000.00",
      notes: "",
      createdBy: "test",
      clientNonce: "cr-wood-1",
    });
    const started = await startBatch(q, {
      chamberId: 1,
      woodTypeId: lemon.id,
      woodConsumedTons: "2.0000",
      startDocDate: "2026-03-04",
      createdBy: "test",
    });
    await assert.rejects(
      () =>
        addBatchDirectCost(q, {
          batchId: started.id,
          categoryId: fuel.id,
          amount: "10.00",
          paymentMethod: "CreditOnAccount",
          docDate: "2026-03-05",
          description: "no supplier",
          createdBy: "test",
        }),
      (e: unknown) => e instanceof PlantError && e.code === "VALIDATION",
    );
    await assert.rejects(
      () =>
        postExpense(q, {
          docDate: "2026-03-05",
          categoryId: fuel.id,
          amount: "10.00",
          paymentMethod: "CreditOnAccount",
          description: "no supplier",
          chamberId: null,
          batchId: null,
          createdBy: "test",
          clientNonce: "exp-1",
        }),
      (e: unknown) => e instanceof PlantError && e.code === "VALIDATION",
    );
  });

  it("sale nonce replay returns the original id without double consume", async () => {
    const { q } = await makeDb();
    await seedDemo(q);
    const casuarina = (await q<{ id: number }>(`select id from charcoal_grades where code='casuarina'`))[0]!;
    const cust = (await q<{ id: number }>(`select id from customers where name='Cairo Grill'`))[0]!;
    const before = (await q<{ b: number }>(
      `select coalesce(sum(bags_remaining),0)::int as b from charcoal_lots`,
    ))[0]!.b;
    const { postSale } = await import("./posting.ts");
    const args = {
      docDate: "2026-03-12",
      customerId: cust.id,
      gradeId: casuarina.id,
      bagWeightKg: "20.000",
      quantityBags: 10,
      unitPrice: "250.00",
      amountPaid: "0.00",
      paymentMethod: "CreditOnAccount" as const,
      notes: "",
      createdBy: "test",
      clientNonce: "sale-replay-1",
    };
    const a = await postSale(q, args);
    const b = await postSale(q, args);
    assert.equal(a.id, b.id);
    const after = (await q<{ n: number }>(
      `select coalesce(sum(bags_remaining),0)::int as n from charcoal_lots`,
    ))[0]!.n;
    assert.equal(after, before - 10);
  });

  it("cannot demote the last Admin", async () => {
    const { q } = await makeDb();
    const { assertCanChangeRole } = await import("./validate.ts");
    await q(
      `insert into plant_staff (user_id, display_name, email, role) values ('u1','One','a@x','Admin')`,
    );
    await assert.rejects(
      () => assertCanChangeRole(q, "u1", "Accountant"),
      (e: unknown) => e instanceof PlantError && e.code === "FORBIDDEN",
    );
    await q(
      `insert into plant_staff (user_id, display_name, email, role) values ('u2','Two','b@x','Admin')`,
    );
    await assertCanChangeRole(q, "u1", "Accountant");
  });

  it("rejects bag names shorter than two letters", async () => {
    const { assertBagName } = await import("./validate.ts");
    assert.throws(
      () => assertBagName("d"),
      (e: unknown) => e instanceof PlantError && e.code === "VALIDATION",
    );
    assert.doesNotThrow(() => assertBagName("20 kg sack"));
  });

  it("seed sale #1 has 15,000 payment, remaining 10,000", async () => {
    const { q } = await makeDb();
    await seedDemo(q);
    const sale = (
      await q<{ id: number; revenue: string; paid: string }>(
        `select id, revenue::text as revenue, amount_paid::text as paid from sales_transactions order by id limit 1`,
      )
    )[0]!;
    assert.equal(sale.revenue, "25000.00");
    assert.equal(sale.paid, "15000.00");
    const pays = await q<{ doc_date: string; amount: string }>(
      `select doc_date::text as doc_date, amount::text as amount from sale_payments where sale_id = $1 order by id`,
      [sale.id],
    );
    assert.equal(pays.length, 1);
    assert.equal(String(pays[0]!.doc_date).slice(0, 10), "2026-03-10");
    assert.equal(pays[0]!.amount, "15000.00");
  });

  it("second sale payment 4,000 reduces remaining and AR, increases vault", async () => {
    const { q } = await makeDb();
    await seedDemo(q);
    const { accountBalance, postSalePayment, walletBalance } = await import("./posting.ts");
    const { ACCOUNTS } = await import("./types.ts");
    const { parseCents, formatCents } = await import("./decimal.ts");
    const sale = (await q<{ id: number }>(`select id from sales_transactions order by id limit 1`))[0]!;
    const vaultBefore = await walletBalance(q, "Vault");
    const arBefore = await accountBalance(q, ACCOUNTS.AR);
    await postSalePayment(q, {
      saleId: sale.id,
      docDate: "2026-03-12",
      amount: "4000.00",
      wallet: "Vault",
      notes: "Installment",
      createdBy: "test",
      clientNonce: "sale-pay-2",
    });
    const vaultAfter = await walletBalance(q, "Vault");
    const arAfter = await accountBalance(q, ACCOUNTS.AR);
    assert.equal(formatCents(vaultAfter - vaultBefore), "4000.00");
    assert.equal(formatCents(arBefore - arAfter), "4000.00");
    const row = (
      await q<{ paid: string }>(`select amount_paid::text as paid from sales_transactions where id = $1`, [sale.id])
    )[0]!;
    assert.equal(row.paid, "19000.00");
    const remaining = parseCents("25000.00") - parseCents(row.paid);
    assert.equal(formatCents(remaining), "6000.00");
    await assert.rejects(
      () =>
        postSalePayment(q, {
          saleId: sale.id,
          docDate: "2026-03-13",
          amount: "7000.00",
          wallet: "Vault",
          notes: "",
          createdBy: "test",
          clientNonce: "sale-pay-over",
        }),
      (e: unknown) => e instanceof PlantError && e.code === "OVERPAY",
    );
  });

  it("sift 10 standard to 8 good + 2 fines conserves inventory value", async () => {
    const { q } = await makeDb();
    await seedDemo(q);
    const { accountBalance, postSift } = await import("./posting.ts");
    const { ACCOUNTS } = await import("./types.ts");
    const casuarina = (await q<{ id: number }>(`select id from charcoal_grades where code='casuarina'`))[0]!;
    const fines = (await q<{ id: number }>(`select id from charcoal_grades where code='fines'`))[0]!;
    const before = await accountBalance(q, ACCOUNTS.CharcoalInventory);
    const stdBefore = (
      await q<{ n: number }>(
        `select coalesce(sum(bags_remaining),0)::int as n from charcoal_lots
         where grade_id = $1 and bag_weight_kg = 20`,
        [casuarina.id],
      )
    )[0]!.n;
    await postSift(q, {
      docDate: "2026-03-11",
      sourceGradeId: casuarina.id,
      sourceBagWeightKg: "20.000",
      bagsIn: 10,
      bagsGood: 8,
      bagsFines: 2,
      notes: "yard sift",
      createdBy: "test",
      clientNonce: "sift-1",
    });
    const after = await accountBalance(q, ACCOUNTS.CharcoalInventory);
    assert.equal(after, before);
    const stdAfter = (
      await q<{ n: number }>(
        `select coalesce(sum(bags_remaining),0)::int as n from charcoal_lots
         where grade_id = $1 and bag_weight_kg = 20`,
        [casuarina.id],
      )
    )[0]!.n;
    const finesBags = (
      await q<{ n: number }>(
        `select coalesce(sum(bags_remaining),0)::int as n from charcoal_lots where grade_id = $1`,
        [fines.id],
      )
    )[0]!.n;
    assert.equal(stdAfter, stdBefore - 2);
    assert.equal(finesBags, 2);
  });

  it("sell 2 fines at 80.00: revenue 160, COGS is lot cost not selling price", async () => {
    const { q } = await makeDb();
    await seedDemo(q);
    const { postSale, postSift } = await import("./posting.ts");
    const { parseCents, formatCents, bagsTimesCostPerBag } = await import("./decimal.ts");
    const { DEMO } = await import("./decimal.ts");
    const casuarina = (await q<{ id: number }>(`select id from charcoal_grades where code='casuarina'`))[0]!;
    const fines = (await q<{ id: number }>(`select id from charcoal_grades where code='fines'`))[0]!;
    const cust = (await q<{ id: number }>(`select id from customers where name='Cairo Grill'`))[0]!;
    await postSift(q, {
      docDate: "2026-03-11",
      sourceGradeId: casuarina.id,
      sourceBagWeightKg: "20.000",
      bagsIn: 10,
      bagsGood: 8,
      bagsFines: 2,
      notes: "",
      createdBy: "test",
      clientNonce: "sift-sell",
    });
    const r = await postSale(q, {
      docDate: "2026-03-12",
      customerId: cust.id,
      gradeId: fines.id,
      bagWeightKg: "10.000",
      quantityBags: 2,
      unitPrice: "80.00",
      amountPaid: "0.00",
      paymentMethod: "CreditOnAccount",
      notes: "",
      createdBy: "test",
      clientNonce: "fines-sale",
    });
    assert.equal(r.revenue, "160.00");
    assert.notEqual(r.cogs, "160.00");
    assert.equal(r.cogs, formatCents(bagsTimesCostPerBag(2, DEMO.costPerBag)));
    void parseCents;
  });
});

