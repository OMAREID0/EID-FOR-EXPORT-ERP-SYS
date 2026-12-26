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
import { DEMO, bagsTimesCostPerBag, dustBagsFor, formatCents, parseCents, splitYardAndDust } from "./decimal.ts";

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
  const v8 = readFileSync(join(root, "migrations/0008_auto_sift_export.sql"), "utf8");
  const v9 = readFileSync(join(root, "migrations/0009_pack_kg.sql"), "utf8");
  const v10 = readFileSync(join(root, "migrations/0010_dust_cut_files.sql"), "utf8");
  const v11 = readFileSync(join(root, "migrations/0011_wood_cut_age.sql"), "utf8");
  const v12 = readFileSync(join(root, "migrations/0012_lot_value.sql"), "utf8");
  const v13 = readFileSync(join(root, "migrations/0013_visibility.sql"), "utf8");
  const v14 = readFileSync(join(root, "migrations/0014_fiscal_periods.sql"), "utf8");
  const v15 = readFileSync(join(root, "migrations/0015_journal_immutability.sql"), "utf8");
  await pg.exec(schema);
  await pg.exec(lookups);
  await pg.exec(erp);
  await pg.exec(staffWoodBags);
  await pg.exec(v3);
  await pg.exec(v7);
  await pg.exec(v8);
  await pg.exec(v9);
  await pg.exec(v10);
  await pg.exec(v11);
  await pg.exec(v12);
  await pg.exec(v13);
  await pg.exec(v14);
  await pg.exec(v15);
  await pg.exec(readFileSync(join(root, "migrations/0016_foundation.sql"), "utf8"));
  const q: Q = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => {
    const r = await pg.query(text, params);
    return r.rows as T[];
  };
  return { pg, q };
}

async function yardBags(q: Q) {
  const row = (
    await q<{ n: string }>(
      `select coalesce(sum(l.bags_remaining),0)::text as n from charcoal_lots l
       join charcoal_grades g on g.id = l.grade_id where g.code <> 'fines'`,
    )
  )[0]!;
  return Number(row.n);
}

async function finesBags(q: Q) {
  const row = (
    await q<{ n: string }>(
      `select coalesce(sum(l.bags_remaining),0)::text as n from charcoal_lots l
       join charcoal_grades g on g.id = l.grade_id where g.code = 'fines'`,
    )
  )[0]!;
  return Number(row.n);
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

  it("settings health is green on a company that is not the March demo", async () => {
    const { q } = await makeDb();
    const { postOpening } = await import("./posting.ts");
    const { ACCOUNTS } = await import("./types.ts");
    await postOpening(q, {
      partyType: "Vault",
      partyId: null,
      accountCode: ACCOUNTS.CashVault,
      docDate: "2026-04-01",
      amount: 100n,
      direction: "Debit",
      createdBy: "test",
    });
    const { runStructuralChecks } = await import("./invariants.ts");
    const checks = await runStructuralChecks(q);
    assert.deepEqual(
      checks.map((c) => c.id),
      ["T1", "T2", "T3", "T8", "T9", "T12", "T13", "T14", "T15", "T18", "T19", "T20", "T21"],
    );
    const failed = checks.filter((c) => !c.ok);
    assert.equal(failed.length, 0, failed.map((f) => `${f.id}: ${f.detail}`).join("\n"));
    const full = await runInvariantChecks(q);
    assert.ok(full.some((c) => c.id === "T17" && !c.ok));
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
    await q(`insert into suppliers (name) values ('X')`);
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
    const before = await yardBags(q);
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
    const after = await yardBags(q);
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

  it("seed sale #1 invoices 85 good bags, remaining 6,250", async () => {
    const { q } = await makeDb();
    await seedDemo(q);
    const sale = (
      await q<{ id: number; revenue: string; paid: string }>(
        `select id, revenue::text as revenue, amount_paid::text as paid from sales_transactions order by id limit 1`,
      )
    )[0]!;
    assert.equal(sale.revenue, "21250.00");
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
    const remaining = parseCents("21250.00") - parseCents(row.paid);
    assert.equal(formatCents(remaining), "2250.00");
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

  it("auto-sift on seed sale: 100 yard → dust +15, COGS + dust = FIFO consumed", async () => {
    const { q } = await makeDb();
    await seedDemo(q);
    const { accountBalance } = await import("./posting.ts");
    const { ACCOUNTS } = await import("./types.ts");
    assert.equal(dustBagsFor(100, "15.00"), 15);
    assert.equal(dustBagsFor(10, "15.00"), 2);
    const split = splitYardAndDust(DEMO.saleCogs, 100, 15);
    assert.equal(formatCents(split.yardCogs), formatCents(DEMO.saleCogsSifted));
    assert.equal(formatCents(split.dustValue), formatCents(DEMO.dustValue));
    assert.equal(split.yardCogs + split.dustValue, DEMO.saleCogs);
    assert.equal(await finesBags(q), 15);
    assert.equal(await yardBags(q), 50);
    const cogs = (
      await q<{ v: string }>(`select coalesce(sum(cogs_amount),0)::text as v from sale_lines_consumed`)
    )[0]!.v;
    assert.equal(cogs, formatCents(DEMO.saleCogsSifted));
    const inv = await accountBalance(q, ACCOUNTS.CharcoalInventory);
    assert.equal(formatCents(inv), formatCents(DEMO.charcoalAfterSaleSift));
  });

  it("sell 10 more yard bags books dust +2", async () => {
    const { q } = await makeDb();
    await seedDemo(q);
    const casuarina = (await q<{ id: number }>(`select id from charcoal_grades where code='casuarina'`))[0]!;
    const cust = (await q<{ id: number }>(`select id from customers where name='Cairo Grill'`))[0]!;
    const dustBefore = await finesBags(q);
    await postSale(q, {
      docDate: "2026-03-12",
      customerId: cust.id,
      gradeId: casuarina.id,
      bagWeightKg: "20.000",
      quantityBags: 10,
      unitPrice: "250.00",
      amountPaid: "0.00",
      paymentMethod: "CreditOnAccount",
      notes: "",
      createdBy: "test",
      clientNonce: "sift-10",
    });
    assert.equal(await finesBags(q), dustBefore + 2);
    assert.equal(await yardBags(q), 40);
  });

  it("lemon and casuarina sales book the same dust SKU", async () => {
    const { q } = await makeDb();
    await seedDemo(q);
    const lemonG = (await q<{ id: number }>(`select id from charcoal_grades where code='lemon'`))[0]!;
    const { postCharcoalPurchase, postSale } = await import("./posting.ts");
    const sup = (await q<{ id: number }>(`select id from suppliers limit 1`))[0]!;
    const cust = (await q<{ id: number }>(`select id from customers where name='Cairo Grill'`))[0]!;
    await postCharcoalPurchase(q, {
      docDate: "2026-03-20",
      supplierId: sup.id,
      gradeId: lemonG.id,
      bagWeightKg: "20.000",
      bags: 10,
      pricePerBag: "100.00",
      paymentMethod: "CreditOnAccount",
      notes: "",
      createdBy: "test",
      clientNonce: "lemon-bags",
    });
    await postSale(q, {
      docDate: "2026-03-21",
      customerId: cust.id,
      gradeId: lemonG.id,
      bagWeightKg: "20.000",
      quantityBags: 10,
      unitPrice: "250.00",
      amountPaid: "0.00",
      paymentMethod: "CreditOnAccount",
      notes: "",
      createdBy: "test",
      clientNonce: "lemon-sale",
    });
    const dustLots = await q<{ n: number; grades: number }>(
      `select coalesce(sum(bags_remaining),0)::int as n, count(distinct grade_id)::int as grades
         from charcoal_lots l
         join charcoal_grades g on g.id = l.grade_id
        where g.code = 'fines'`,
    );
    assert.equal(dustLots[0]!.grades, 1);
    assert.ok((dustLots[0]!.n ?? 0) >= 15 + 2);
  });

  it("selling dust does not generate more dust; COGS is lot cost not selling price", async () => {
    const { q } = await makeDb();
    await seedDemo(q);
    const fines = (await q<{ id: number }>(`select id from charcoal_grades where code='fines'`))[0]!;
    const cust = (await q<{ id: number }>(`select id from customers where name='Cairo Grill'`))[0]!;
    const dustBefore = await finesBags(q);
    const lot = (
      await q<{ cost_per_bag: string }>(
        `select l.cost_per_bag from charcoal_lots l
         join charcoal_grades g on g.id = l.grade_id
         where g.code = 'fines' and l.bags_remaining > 0 order by l.id limit 1`,
      )
    )[0]!;
    const r = await postSale(q, {
      docDate: "2026-03-12",
      customerId: cust.id,
      gradeId: fines.id,
      bagWeightKg: "20.000",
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
    const { parseRate6 } = await import("./decimal.ts");
    assert.equal(r.cogs, formatCents(bagsTimesCostPerBag(2, parseRate6(lot.cost_per_bag))));
    assert.equal(await finesBags(q), dustBefore - 2);
  });

  it("sift rate 0 keeps full FIFO COGS and books no dust", async () => {
    const { q } = await makeDb();
    await q(`update company_settings set sift_percent = 0, sift_per_10 = 0 where id = 1`);
    await seedDemo(q);
    assert.equal(await finesBags(q), 0);
    const cogs = (
      await q<{ v: string }>(`select coalesce(sum(cogs_amount),0)::text as v from sale_lines_consumed`)
    )[0]!.v;
    assert.equal(cogs, formatCents(DEMO.saleCogs));
  });

  it("container 400×5kg + 50×20kg consumes 176.471 × 20 kg and books dust", async () => {
    const { q } = await makeDb();
    await seedDemo(q);
    const { postCharcoalPurchase, createContainer, shipContainer, planPack } = await import(
      "./posting.ts"
    );
    const packed = planPack({
      lines: [
        { packSizeKg: "5.000", bags: 400 },
        { packSizeKg: "20.000", bags: 50 },
      ],
      sourceBagWeightKg: "20.000",
      siftPercent: "15.00",
    });
    assert.equal(packed.yardBags, 176.471);
    const grade = (await q<{ id: number }>(`select id from charcoal_grades where code='casuarina'`))[0]!;
    const sup = (await q<{ id: number }>(`select id from suppliers limit 1`))[0]!;
    await postCharcoalPurchase(q, {
      docDate: "2026-03-20",
      supplierId: sup.id,
      gradeId: grade.id,
      bagWeightKg: "20.000",
      bags: 130,
      pricePerBag: "150.00",
      paymentMethod: "CreditOnAccount",
      notes: "",
      createdBy: "test",
      clientNonce: "extra-yard",
    });
    const cust = (
      await q<{ id: number }>(
        `insert into customers (name, customer_type) values ('EU Buyer', 'Export') returning id`,
      )
    )[0]!;
    const created = await createContainer(q, {
      customerId: cust.id,
      docDate: "2026-03-22",
      containerNo: "MSCU123",
      containerType: "20'",
      sealNo: "SEAL1",
      booking: "BK-1",
      vesselBl: "",
      loadingPort: "Alexandria",
      dischargePort: "Rotterdam",
      incoterm: "FOB",
      sourceBagWeightKg: "20.000",
      laborNotes: "",
      notes: "",
      lines: [
        { packSizeKg: "5.000", bags: 400 },
        { packSizeKg: "20.000", bags: 50 },
      ],
      createdBy: "test",
      clientNonce: "ctr-1",
    });
    const yardBefore = await yardBags(q);
    const dustBefore = await finesBags(q);
    const shipped = await shipContainer(q, {
      shipmentId: created.id,
      shipDate: "2026-03-25",
      createdBy: "test",
    });
    assert.equal(shipped.yardBags, 176.471);
    assert.equal(shipped.dustBags, packed.dustBags);
    assert.equal(Number((await yardBags(q)).toFixed(3)), Number((yardBefore - 176.471).toFixed(3)));
    assert.equal(Number((await finesBags(q)).toFixed(3)), Number((dustBefore + shipped.dustBags).toFixed(3)));
  });

  it("ship posts product + logistics in the ship month; remaining works on export invoice", async () => {
    const { q } = await makeDb();
    await seedDemo(q);
    const {
      createContainer,
      postContainerCost,
      shipContainer,
      invoiceContainer,
      postExportPayment,
      accountBalance,
    } = await import("./posting.ts");
    const { ACCOUNTS } = await import("./types.ts");
    const grade = (await q<{ id: number }>(`select id from charcoal_grades where code='casuarina'`))[0]!;
    void grade;
    const cust = (
      await q<{ id: number }>(
        `insert into customers (name, customer_type) values ('EU Buyer', 'Export') returning id`,
      )
    )[0]!;
    const created = await createContainer(q, {
      customerId: cust.id,
      docDate: "2026-03-22",
      containerNo: "MSCU9",
      containerType: "20'",
      sealNo: "",
      booking: "",
      vesselBl: "",
      loadingPort: "",
      dischargePort: "",
      incoterm: "FOB",
      sourceBagWeightKg: "20.000",
      laborNotes: "4 packers",
      notes: "",
      lines: [{ packSizeKg: "20.000", bags: 10, unitPrice: "300.00" }],
      createdBy: "test",
      clientNonce: "ctr-pay",
    });
    await postContainerCost(q, {
      shipmentId: created.id,
      kind: "THC",
      docDate: "2026-03-22",
      amount: "500.00",
      paymentMethod: "CashVault",
      notes: "",
      createdBy: "test",
      clientNonce: "thc-1",
    });
    const wipBeforeShip = await accountBalance(q, ACCOUNTS.WIP);
    assert.equal(formatCents(wipBeforeShip), "500.00");
    const shipped = await shipContainer(q, {
      shipmentId: created.id,
      shipDate: "2026-03-25",
      createdBy: "test",
    });
    assert.equal(shipped.logistics, "500.00");
    const wipAfter = await accountBalance(q, ACCOUNTS.WIP);
    assert.equal(wipAfter, 0n);
    const inv = await invoiceContainer(q, {
      shipmentId: created.id,
      invoiceDate: "2026-03-25",
      createdBy: "test",
    });
    assert.equal(inv.revenue, "3000.00");
    const pay = await postExportPayment(q, {
      shipmentId: created.id,
      docDate: "2026-03-26",
      amount: "1000.00",
      wallet: "Vault",
      notes: "",
      createdBy: "test",
      clientNonce: "exp-pay-1",
    });
    assert.equal(pay.remaining, "2000.00");
    await assert.rejects(
      () =>
        postExportPayment(q, {
          shipmentId: created.id,
          docDate: "2026-03-27",
          amount: "2500.00",
          wallet: "Vault",
          notes: "",
          createdBy: "test",
          clientNonce: "exp-over",
        }),
      (e: unknown) => e instanceof PlantError && e.code === "OVERPAY",
    );
    await assert.rejects(
      () => shipContainer(q, { shipmentId: created.id, shipDate: "2026-03-28", createdBy: "test" }),
      (e: unknown) => e instanceof PlantError && e.code === "IMMUTABLE",
    );
  });

  it("createContainer accepts a Local customer", async () => {
    const { q } = await makeDb();
    await seedDemo(q);
    const { createContainer } = await import("./posting.ts");
    const local = (await q<{ id: number }>(`select id from customers where name='Cairo Grill'`))[0]!;
    const created = await createContainer(q, {
      customerId: local.id,
      docDate: "2026-03-22",
      containerNo: "LOCAL1",
      containerType: "20'",
      sealNo: "",
      booking: "",
      vesselBl: "",
      loadingPort: "",
      dischargePort: "",
      incoterm: "FOB",
      sourceBagWeightKg: "20.000",
      laborNotes: "",
      notes: "",
      lines: [{ packSizeKg: "20.000", bags: 1, unitPrice: "0.00" }],
      createdBy: "test",
      clientNonce: "ctr-local",
    });
    assert.ok(created.id > 0);
  });

  it("zeroPlantBooks clears movements and keeps catalog, login masters, and demo_seeded", async () => {
    const { q } = await makeDb();
    await seedDemo(q);
    const { zeroPlantBooks, seedDemoIfNeeded } = await import("./seed.ts");
    const { walletBalance, accountBalance } = await import("./posting.ts");
    const { ACCOUNTS } = await import("./types.ts");
    const nameBefore = (await q<{ legal_name: string }>(`select legal_name from company_settings where id=1`))[0]!;
    await zeroPlantBooks(q);
    assert.equal(formatCents(await walletBalance(q, "Vault")), "0.00");
    assert.equal(formatCents(await walletBalance(q, "Bank")), "0.00");
    assert.equal(formatCents(await accountBalance(q, ACCOUNTS.AR)), "0.00");
    const wood = (await q<{ n: string }>(`select coalesce(sum(tons_remaining),0)::text as n from wood_lots`))[0]!;
    assert.equal(Number(wood.n), 0);
    const bags = (await q<{ n: number }>(`select coalesce(sum(bags_remaining),0)::int as n from charcoal_lots`))[0]!;
    assert.equal(bags.n, 0);
    const sales = (await q<{ n: number }>(`select count(*)::int as n from sales_transactions`))[0]!;
    assert.equal(sales.n, 0);
    const ships = (await q<{ n: number }>(`select count(*)::int as n from export_shipments`))[0]!;
    assert.equal(ships.n, 0);
    const journals = (await q<{ n: number }>(`select count(*)::int as n from journal_entries`))[0]!;
    assert.equal(journals.n, 0);
    const chambers = await q<{ status: string }>(`select status from chambers`);
    assert.ok(chambers.length >= 8);
    assert.ok(chambers.every((c) => c.status === "Available"));
    const types = (await q<{ n: number }>(`select count(*)::int as n from wood_types`))[0]!;
    assert.ok(types.n >= 4);
    const bagsCatalog = (await q<{ n: number }>(`select count(*)::int as n from bag_types`))[0]!;
    assert.ok(bagsCatalog.n >= 1);
    const cust = (await q<{ n: number }>(`select count(*)::int as n from customers`))[0]!;
    assert.ok(cust.n >= 1);
    const workers = (await q<{ n: number }>(`select count(*)::int as n from workers`))[0]!;
    assert.ok(workers.n >= 1);
    const nameAfter = (await q<{ legal_name: string; demo_seeded: boolean }>(
      `select legal_name, demo_seeded from company_settings where id=1`,
    ))[0]!;
    assert.equal(nameAfter.legal_name, nameBefore.legal_name);
    assert.equal(nameAfter.demo_seeded, true);
    assert.equal(await seedDemoIfNeeded(q), false);
  });
});
