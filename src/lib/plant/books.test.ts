import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { formatCents, parseCents } from "./decimal.ts";
import { PlantError } from "./errors.ts";
import type { Q } from "./posting.ts";
import { ACCOUNTS } from "./types.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");

async function makeDb() {
  const pg = new PGlite();
  await pg.waitReady;
  for (const file of [
    "migrations/0002_plant_schema.sql",
    "migrations/0003_plant_lookups.sql",
    "migrations/0004_erp_units_categories.sql",
    "migrations/0005_staff_wood_bag_purchases.sql",
    "migrations/0006_v3_persist_rbac.sql",
    "migrations/0007_sale_payments_sift.sql",
    "migrations/0008_auto_sift_export.sql",
    "migrations/0009_pack_kg.sql",
    "migrations/0010_dust_cut_files.sql",
    "migrations/0011_wood_cut_age.sql",
    "migrations/0012_lot_value.sql",
    "migrations/0013_visibility.sql",
    "migrations/0014_fiscal_periods.sql",
    "migrations/0015_journal_immutability.sql",
    "migrations/0016_foundation.sql",
  ]) {
    await pg.exec(readFileSync(join(root, file), "utf8"));
  }
  const q: Q = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => {
    const r = await pg.query(text, params);
    return r.rows as T[];
  };
  return { pg, q };
}

async function books() {
  const { q } = await makeDb();
  const {
    postOpening,
    postWoodDelivery,
    walletBalance,
    accountBalance,
  } = await import("./posting.ts");
  const supplier = (
    await q<{ id: number }>(`insert into suppliers (name) values ('QA Wood') returning id`)
  )[0]!;
  const other = (
    await q<{ id: number }>(`insert into suppliers (name) values ('QA Other') returning id`)
  )[0]!;
  const lemon = (await q<{ id: number }>(`select id from wood_types where code = 'lemon'`))[0]!;
  await postOpening(q, {
    partyType: "Vault",
    partyId: null,
    accountCode: ACCOUNTS.CashVault,
    docDate: "2026-04-01",
    amount: 1_000_000n,
    direction: "Debit",
    createdBy: "test",
  });
  await postOpening(q, {
    partyType: "Bank",
    partyId: null,
    accountCode: ACCOUNTS.Bank,
    docDate: "2026-04-01",
    amount: 500n,
    direction: "Debit",
    createdBy: "test",
  });
  await postWoodDelivery(q, {
    docDate: "2026-04-02",
    supplierId: supplier.id,
    woodTypeId: lemon.id,
    weightTons: "1.0000",
    pricePerTon: "5.00",
    notes: "",
    createdBy: "test",
    ageUnit: "NOW",
    ageValue: 0,
  });
  return { q, supplierId: supplier.id, otherId: other.id, lemonId: lemon.id, walletBalance, accountBalance };
}

function sumCsv(csv: string): bigint {
  const lines = csv.trim().split("\n").slice(1);
  return lines.reduce((s, line) => {
    const amount = line.split(",").at(-1) ?? "0";
    return s + parseCents(amount);
  }, 0n);
}

describe("one party balance", () => {
  it("supplier screen, CSV, and account 2100 match after a container broker credit", async () => {
    const { q, supplierId, accountBalance } = await books();
    const { createContainer, postContainerCost } = await import("./posting.ts");
    const { supplierBalances, supplierLedgerCsv, supplierMoves } = await import("./party-balance.ts");
    const cust = (
      await q<{ id: number }>(
        `insert into customers (name, customer_type) values ('QA Buyer', 'Export') returning id`,
      )
    )[0]!;
    const ship = await createContainer(q, {
      customerId: cust.id,
      docDate: "2026-04-05",
      containerNo: "QA-BROKER",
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
      lines: [{ packSizeKg: "5.000", bags: 1 }],
      createdBy: "test",
    });
    await postContainerCost(q, {
      shipmentId: ship.id,
      kind: "Broker",
      docDate: "2026-04-05",
      amount: "13.00",
      paymentMethod: "CreditOnAccount",
      supplierId,
      notes: "",
      createdBy: "test",
    });
    const screen = (await supplierBalances(q)).find((s) => s.id === supplierId)!;
    const csv = supplierLedgerCsv(await supplierMoves(q, supplierId));
    const moves = await supplierMoves(q, supplierId);
    const moveSum = moves.reduce((s, m) => s + parseCents(m.amount), 0n);
    const ap = -1n * (await accountBalance(q, ACCOUNTS.AP));
    assert.equal(screen.balance, "18.00");
    assert.equal(formatCents(sumCsv(csv)), "18.00");
    assert.equal(formatCents(moveSum), "18.00");
    assert.equal(formatCents(ap), "18.00");
    assert.equal(screen.balance, formatCents(ap));
    assert.ok(moves.some((m) => m.kind.includes("Broker")));
  });

  it("customer screen, movements, CSV, and account 1200 match after an export invoice", async () => {
    const { q, supplierId, accountBalance } = await books();
    const {
      postCharcoalPurchase,
      postOpening,
      createContainer,
      shipContainer,
      invoiceContainer,
      postExportPayment,
    } = await import("./posting.ts");
    const { customerBalances, customerMoves, customerLedgerCsv } = await import("./party-balance.ts");
    const grade = (await q<{ id: number }>(`select id from charcoal_grades where code = 'casuarina'`))[0]!;
    await postCharcoalPurchase(q, {
      docDate: "2026-04-03",
      supplierId,
      gradeId: grade.id,
      bagWeightKg: "20.000",
      bags: 1,
      pricePerBag: "2.00",
      paymentMethod: "CashVault",
      notes: "",
      createdBy: "test",
    });
    const cust = (
      await q<{ id: number }>(
        `insert into customers (name, customer_type, phone) values ('QA Export', 'Export', '010') returning id`,
      )
    )[0]!;
    await postOpening(q, {
      partyType: "Customer",
      partyId: cust.id,
      accountCode: ACCOUNTS.AR,
      docDate: "2026-04-03",
      amount: 1n,
      direction: "Debit",
      createdBy: "test",
    });
    const ship = await createContainer(q, {
      customerId: cust.id,
      docDate: "2026-04-04",
      containerNo: "QA-INV",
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
      lines: [{ packSizeKg: "5.000", bags: 1, unitPrice: "10.00" }],
      createdBy: "test",
    });
    await shipContainer(q, { shipmentId: ship.id, shipDate: "2026-04-06", createdBy: "test" });
    await invoiceContainer(q, {
      shipmentId: ship.id,
      invoiceDate: "2026-04-06",
      createdBy: "test",
    });
    await postExportPayment(q, {
      shipmentId: ship.id,
      docDate: "2026-04-07",
      amount: "1.00",
      wallet: "Bank",
      notes: "",
      createdBy: "test",
    });
    const screen = (await customerBalances(q)).find((c) => c.id === cust.id)!;
    const moves = await customerMoves(q, cust.id);
    const moveSum = moves.reduce((s, m) => s + parseCents(m.amount), 0n);
    const csv = customerLedgerCsv(moves);
    const ar = await accountBalance(q, ACCOUNTS.AR);
    assert.equal(screen.balance, "9.01");
    assert.equal(formatCents(moveSum), screen.balance);
    assert.equal(formatCents(sumCsv(csv)), screen.balance);
    assert.equal(formatCents(ar), screen.balance);
    assert.ok(moves.some((m) => m.kind === "Export"));
    assert.ok(moves.some((m) => m.kind === "Opening"));
  });
});

describe("month report is the general ledger", () => {
  it("all-time net equals revenue minus 4100, 5100, 5200, and 5300 after a reversed cost", async () => {
    const { q, accountBalance } = await books();
    const { postExpense, postJournal } = await import("./posting.ts");
    const { dashboardViews } = await import("./dashboard.ts");
    const fuel = (await q<{ id: number }>(`select id from expense_categories where code = 'Fuel'`))[0]!;
    await postExpense(q, {
      docDate: "2026-04-08",
      categoryId: fuel.id,
      amount: "1.00",
      paymentMethod: "CashVault",
      description: "Fuel",
      chamberId: null,
      batchId: null,
      createdBy: "test",
    });
    await postJournal(q, {
      sourceType: "ExpenseReverse",
      sourceId: 1,
      docDate: "2026-04-09",
      createdBy: "test",
      memo: "Reverse fuel",
      lines: [
        { account: ACCOUNTS.FactoryExpenses, debit: 0n, credit: 100n },
        { account: ACCOUNTS.CashVault, debit: 100n, credit: 0n },
      ],
    });
    await postJournal(q, {
      sourceType: "CogsMark",
      sourceId: 1,
      docDate: "2026-04-10",
      createdBy: "test",
      memo: "COGS only",
      lines: [
        { account: ACCOUNTS.SalesCOGS, debit: 500n, credit: 0n },
        { account: ACCOUNTS.CharcoalInventory, debit: 0n, credit: 500n },
      ],
    });
    const dash = await dashboardViews(q, { year: 2026, month: null }, 2026);
    const revenue = parseCents(dash.viewB.revenue);
    const cogs = await accountBalance(q, ACCOUNTS.SalesCOGS);
    const labor = await accountBalance(q, ACCOUNTS.LaborPeriod);
    const factory = await accountBalance(q, ACCOUNTS.FactoryExpenses);
    const shipping = await accountBalance(q, ACCOUNTS.ShippingExport);
    const glNet = revenue - cogs - labor - factory - shipping;
    assert.equal(dash.viewB.cogs, formatCents(cogs));
    assert.equal(dash.viewB.net, formatCents(glNet));
    assert.equal(dash.viewB.net, "-5.00");
    assert.equal(dash.performance?.allTime.spend, "5.00");
    assert.equal(dash.performance?.allTime.net, dash.viewB.net);
    assert.equal(dash.performance?.months[3]?.spend, "5.00");
  });

  it("March on a fresh company prints 8,216.67 on Reports and the same net on home", async () => {
    const { q } = await makeDb();
    const { seedDemo } = await import("./seed.ts");
    const { DEMO } = await import("./decimal.ts");
    const { dashboardViews } = await import("./dashboard.ts");
    await seedDemo(q);
    const dash = await dashboardViews(q, { year: 2026, month: 3 }, 2026);
    assert.equal(dash.viewB.revenue, formatCents(DEMO.viewBRevenue));
    assert.equal(dash.viewB.cogs, formatCents(DEMO.viewBCogs));
    assert.equal(dash.viewB.net, "8216.67");
    const march = dash.performance?.months[2];
    assert.equal(march?.revenue, formatCents(DEMO.viewBRevenue));
    assert.equal(march?.spend, formatCents(DEMO.viewBCogs));
    assert.equal(march?.net, "8216.67");
  });
});

describe("container ship, not a preparing shipment", () => {
  it("legacy postExportShipment fails before any journal", async () => {
    const { q } = await books();
    const { postExportShipment } = await import("./posting.ts");
    const grade = (await q<{ id: number }>(`select id from charcoal_grades where code = 'casuarina'`))[0]!;
    const cust = (
      await q<{ id: number }>(
        `insert into customers (name, customer_type) values ('Legacy', 'Export') returning id`,
      )
    )[0]!;
    const beforeShips = (await q<{ n: number }>(`select count(*)::int as n from export_shipments`))[0]!.n;
    const beforeJ = (await q<{ n: number }>(`select count(*)::int as n from journal_entries`))[0]!.n;
    await assert.rejects(
      () =>
        postExportShipment(q, {
          customerId: cust.id,
          docDate: "2026-04-04",
          containerType: "20'",
          containerNumber: "LEGACY",
          loadingPort: "",
          dischargePort: "",
          bookingRef: "",
          incoterm: "FOB",
          currencyUsd: "1.50",
          revenueEgp: "1.00",
          notes: "",
          loads: [{ gradeId: grade.id, bagWeightKg: "20.000", bags: 1 }],
          costs: [{ kind: "Inland", amount: "0.01", paymentMethod: "CashVault", docDate: "2026-04-04" }],
          createdBy: "test",
        }),
      (e: unknown) => e instanceof PlantError && e.code === "RETIRED",
    );
    const ships = (await q<{ n: number }>(`select count(*)::int as n from export_shipments`))[0]!.n;
    const journals = (await q<{ n: number }>(`select count(*)::int as n from journal_entries`))[0]!.n;
    assert.equal(ships, beforeShips);
    assert.equal(journals, beforeJ);
  });

  it("a container cost journal does not reuse the ShippingCost key", async () => {
    const { q, supplierId } = await books();
    const { postJournal, createContainer, postContainerCost } = await import("./posting.ts");
    await postJournal(q, {
      sourceType: "ShippingCost",
      sourceId: 1,
      docDate: "2026-04-04",
      createdBy: "test",
      memo: "Old inland key",
      lines: [
        { account: ACCOUNTS.ShippingExport, debit: 1n, credit: 0n },
        { account: ACCOUNTS.CashVault, debit: 0n, credit: 1n },
      ],
    });
    const cust = (
      await q<{ id: number }>(
        `insert into customers (name, customer_type) values ('Cost', 'Export') returning id`,
      )
    )[0]!;
    const ship = await createContainer(q, {
      customerId: cust.id,
      docDate: "2026-04-04",
      containerNo: "QA-COST",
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
      lines: [{ packSizeKg: "5.000", bags: 1 }],
      createdBy: "test",
    });
    const cost = await postContainerCost(q, {
      shipmentId: ship.id,
      kind: "Broker",
      docDate: "2026-04-04",
      amount: "13.00",
      paymentMethod: "CreditOnAccount",
      supplierId,
      notes: "",
      createdBy: "test",
    });
    const row = (
      await q<{ source_type: string }>(
        `select source_type from journal_entries where source_type = 'ContainerCost' and source_id = $1`,
        [cost.id],
      )
    )[0]!;
    assert.equal(row.source_type, "ContainerCost");
  });

  it("ships in the same transaction as the ship journal, and that month shows the revenue", async () => {
    const { pg, q } = await makeDb();
    const { postOpening, postCharcoalPurchase, createContainer, shipContainer, invoiceContainer } =
      await import("./posting.ts");
    const { dashboardViews } = await import("./dashboard.ts");
    const supplier = (await q<{ id: number }>(`insert into suppliers (name) values ('Ship Wood') returning id`))[0]!;
    await postOpening(q, {
      partyType: "Vault",
      partyId: null,
      accountCode: ACCOUNTS.CashVault,
      docDate: "2026-04-01",
      amount: 10_000n,
      direction: "Debit",
      createdBy: "test",
    });
    const grade = (await q<{ id: number }>(`select id from charcoal_grades where code = 'casuarina'`))[0]!;
    await postCharcoalPurchase(q, {
      docDate: "2026-04-02",
      supplierId: supplier.id,
      gradeId: grade.id,
      bagWeightKg: "20.000",
      bags: 1,
      pricePerBag: "2.00",
      paymentMethod: "CashVault",
      notes: "",
      createdBy: "test",
    });
    const cust = (
      await q<{ id: number }>(
        `insert into customers (name, customer_type) values ('Ship Buyer', 'Export') returning id`,
      )
    )[0]!;
    const ship = await createContainer(q, {
      customerId: cust.id,
      docDate: "2026-04-03",
      containerNo: "QA-SHIP",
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
      lines: [{ packSizeKg: "5.000", bags: 1, unitPrice: "10.00" }],
      createdBy: "test",
    });
    await assert.rejects(
      () =>
        pg.transaction(async (tx) => {
          const tq: Q = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => {
            const r = await tx.query(text, params);
            return r.rows as T[];
          };
          await shipContainer(tq, { shipmentId: ship.id, shipDate: "2026-04-06", createdBy: "test" });
          const status = (
            await tq<{ status: string }>(`select status from export_shipments where id = $1`, [ship.id])
          )[0]!;
          const journal = (
            await tq<{ n: number }>(
              `select count(*)::int as n from journal_entries where source_type = 'Shipment' and source_id = $1`,
              [ship.id],
            )
          )[0]!;
          assert.equal(status.status, "Shipped");
          assert.equal(journal.n, 1);
          throw new Error("rollback-ship");
        }),
      (e: unknown) => e instanceof Error && e.message === "rollback-ship",
    );
    const status = (
      await q<{ status: string }>(`select status from export_shipments where id = $1`, [ship.id])
    )[0]!;
    const journal = (
      await q<{ n: number }>(
        `select count(*)::int as n from journal_entries where source_type = 'Shipment' and source_id = $1`,
        [ship.id],
      )
    )[0]!;
    assert.equal(status.status, "Preparing");
    assert.equal(journal.n, 0);
    await shipContainer(q, { shipmentId: ship.id, shipDate: "2026-04-06", createdBy: "test" });
    const shipped = (
      await q<{ status: string }>(`select status from export_shipments where id = $1`, [ship.id])
    )[0]!;
    assert.equal(shipped.status, "Shipped");
    await invoiceContainer(q, { shipmentId: ship.id, invoiceDate: "2026-04-06", createdBy: "test" });
    const april = await dashboardViews(q, { year: 2026, month: 4 });
    assert.equal(april.viewB.revenue, "10.00");
  });
});

describe("payments the books cannot support", () => {
  it("rejects a supplier payment above that supplier's open payable and leaves the vault", async () => {
    const { q, supplierId, walletBalance, accountBalance } = await books();
    const { postSupplierPayment } = await import("./posting.ts");
    const vaultBefore = await walletBalance(q, "Vault");
    const apBefore = await accountBalance(q, ACCOUNTS.AP);
    await assert.rejects(
      () =>
        postSupplierPayment(q, {
          docDate: "2026-04-03",
          supplierId,
          amount: "999999.00",
          paymentMethod: "CashVault",
          notes: "",
          createdBy: "test",
          clientNonce: "sup-over",
        }),
      (e: unknown) => e instanceof PlantError && e.code === "INSUFFICIENT_PAYABLE",
    );
    assert.equal(await walletBalance(q, "Vault"), vaultBefore);
    assert.equal(await accountBalance(q, ACCOUNTS.AP), apBefore);
    const n = (await q<{ n: number }>(`select count(*)::int as n from supplier_payments`))[0]!;
    assert.equal(n.n, 0);
  });

  it("rejects a supplier payment above the wallet even when the payable is larger", async () => {
    const { q, supplierId } = await books();
    const { postSupplierPayment, postWoodDelivery, walletBalance } = await import("./posting.ts");
    await postWoodDelivery(q, {
      docDate: "2026-04-02",
      supplierId,
      woodTypeId: (await q<{ id: number }>(`select id from wood_types where code = 'mango'`))[0]!.id,
      weightTons: "10.0000",
      pricePerTon: "1000.00",
      notes: "",
      createdBy: "test",
      ageUnit: "NOW",
      ageValue: 0,
    });
    const vaultBefore = await walletBalance(q, "Vault");
    await assert.rejects(
      () =>
        postSupplierPayment(q, {
          docDate: "2026-04-03",
          supplierId,
          amount: "10000.01",
          paymentMethod: "CashVault",
          notes: "",
          createdBy: "test",
        }),
      (e: unknown) => e instanceof PlantError && e.code === "INSUFFICIENT_FUNDS",
    );
    assert.equal(await walletBalance(q, "Vault"), vaultBefore);
  });

  it("pays the open payable, including a credit expense, a direct cost, and a container broker credit", async () => {
    const { q, supplierId, lemonId, walletBalance, accountBalance } = await books();
    const {
      postSupplierPayment,
      postExpense,
      addBatchDirectCost,
      startBatch,
      createContainer,
      postContainerCost,
    } = await import("./posting.ts");
    const fuel = (await q<{ id: number }>(`select id from expense_categories where code = 'Fuel'`))[0]!;
    await postExpense(q, {
      docDate: "2026-04-03",
      categoryId: fuel.id,
      amount: "1.25",
      paymentMethod: "CreditOnAccount",
      description: "Fuel on account",
      chamberId: null,
      batchId: null,
      createdBy: "test",
      supplierId,
    });
    const batch = await startBatch(q, {
      chamberId: 2,
      woodTypeId: lemonId,
      woodConsumedTons: "1.0000",
      startDocDate: "2026-04-04",
      createdBy: "test",
    });
    await addBatchDirectCost(q, {
      batchId: batch.id,
      categoryId: fuel.id,
      amount: "2.00",
      paymentMethod: "CreditOnAccount",
      docDate: "2026-04-04",
      description: "Kiln credit",
      createdBy: "test",
      supplierId,
    });
    const cust = (
      await q<{ id: number }>(
        `insert into customers (name, customer_type) values ('QA Buyer', 'Export') returning id`,
      )
    )[0]!;
    const ship = await createContainer(q, {
      customerId: cust.id,
      docDate: "2026-04-05",
      containerNo: "QA-CONT",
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
      lines: [{ packSizeKg: "5.000", bags: 1, unitPrice: "1.00" }],
      createdBy: "test",
    });
    await postContainerCost(q, {
      shipmentId: ship.id,
      kind: "Broker",
      docDate: "2026-04-05",
      amount: "13.00",
      paymentMethod: "CreditOnAccount",
      supplierId,
      notes: "Broker",
      createdBy: "test",
    });
    // Delivery 5.00 + expense 1.25 + direct 2.00 + broker 13.00.
    const paid = await postSupplierPayment(q, {
      docDate: "2026-04-06",
      supplierId,
      amount: "21.25",
      paymentMethod: "CashVault",
      notes: "",
      createdBy: "test",
    });
    assert.ok(paid.id > 0);
    await assert.rejects(
      () =>
        postSupplierPayment(q, {
          docDate: "2026-04-06",
          supplierId,
          amount: "0.01",
          paymentMethod: "CashVault",
          notes: "",
          createdBy: "test",
        }),
      (e: unknown) => e instanceof PlantError && e.code === "INSUFFICIENT_PAYABLE",
    );
    const ap = await accountBalance(q, ACCOUNTS.AP);
    assert.equal(formatCents(ap), "0.00");
    assert.equal(formatCents(await walletBalance(q, "Vault")), "9978.75");
  });

  it("counts a supplier opening in the payable and does not let one supplier spend another's", async () => {
    const { q, otherId, walletBalance } = await books();
    const { postOpening, postSupplierPayment } = await import("./posting.ts");
    await postOpening(q, {
      partyType: "Supplier",
      partyId: otherId,
      accountCode: ACCOUNTS.AP,
      docDate: "2026-04-02",
      amount: 500n,
      direction: "Credit",
      createdBy: "test",
    });
    await postSupplierPayment(q, {
      docDate: "2026-04-03",
      supplierId: otherId,
      amount: "5.00",
      paymentMethod: "Bank",
      notes: "",
      createdBy: "test",
    });
    await assert.rejects(
      () =>
        postSupplierPayment(q, {
          docDate: "2026-04-03",
          supplierId: otherId,
          amount: "0.01",
          paymentMethod: "Bank",
          notes: "",
          createdBy: "test",
        }),
      (e: unknown) => e instanceof PlantError && e.code === "INSUFFICIENT_PAYABLE",
    );
    assert.equal(formatCents(await walletBalance(q, "Bank")), "0.00");
  });

  it("rejects payroll above that worker's accrued wages, and pays the exact accrual", async () => {
    const { q, walletBalance, accountBalance } = await books();
    const { postLaborLog, postPayroll } = await import("./posting.ts");
    const hassan = (
      await q<{ id: number }>(
        `insert into workers (name, base_daily_rate) values ('Hassan', 0.03) returning id`,
      )
    )[0]!;
    const other = (
      await q<{ id: number }>(
        `insert into workers (name, base_daily_rate) values ('Mona', 100.00) returning id`,
      )
    )[0]!;
    await postLaborLog(q, {
      docDate: "2026-04-07",
      workerId: hassan.id,
      attendance: "Full",
      bonus: "0",
      deduction: "0",
      chamberId: null,
      batchId: null,
      notes: "",
      createdBy: "test",
    });
    await postLaborLog(q, {
      docDate: "2026-04-07",
      workerId: other.id,
      attendance: "Full",
      bonus: "0",
      deduction: "0",
      chamberId: null,
      batchId: null,
      notes: "",
      createdBy: "test",
    });
    const vaultBefore = await walletBalance(q, "Vault");
    const wagesBefore = await accountBalance(q, ACCOUNTS.WagesPayable);
    await assert.rejects(
      () =>
        postPayroll(q, {
          periodFrom: "2026-04-01",
          periodTo: "2026-04-07",
          workerId: hassan.id,
          amount: "100.00",
          paymentMethod: "CashVault",
          docDate: "2026-04-08",
          createdBy: "test",
          clientNonce: "pay-over",
        }),
      (e: unknown) => e instanceof PlantError && e.code === "INSUFFICIENT_WAGES",
    );
    assert.equal(await walletBalance(q, "Vault"), vaultBefore);
    assert.equal(await accountBalance(q, ACCOUNTS.WagesPayable), wagesBefore);
    const paid = await postPayroll(q, {
      periodFrom: "2026-04-01",
      periodTo: "2026-04-07",
      workerId: hassan.id,
      amount: "0.03",
      paymentMethod: "CashVault",
      docDate: "2026-04-08",
      createdBy: "test",
      clientNonce: "pay-exact",
    });
    const replay = await postPayroll(q, {
      periodFrom: "2026-04-01",
      periodTo: "2026-04-07",
      workerId: hassan.id,
      amount: "0.03",
      paymentMethod: "CashVault",
      docDate: "2026-04-08",
      createdBy: "test",
      clientNonce: "pay-exact",
    });
    assert.equal(replay.id, paid.id);
    await assert.rejects(
      () =>
        postPayroll(q, {
          periodFrom: "2026-04-01",
          periodTo: "2026-04-07",
          workerId: hassan.id,
          amount: "0.01",
          paymentMethod: "CashVault",
          docDate: "2026-04-09",
          createdBy: "test",
        }),
      (e: unknown) => e instanceof PlantError && e.code === "INSUFFICIENT_WAGES",
    );
    const rows = (await q<{ n: number }>(`select count(*)::int as n from payroll_payouts`))[0]!;
    assert.equal(rows.n, 1);
  });

  it("rejects a cash purchase, an expense, and a container cost above the wallet", async () => {
    const { q, supplierId } = await makeDb().then(async ({ q: db }) => {
      const { postOpening } = await import("./posting.ts");
      const supplier = (
        await db<{ id: number }>(`insert into suppliers (name) values ('Thin') returning id`)
      )[0]!;
      await postOpening(db, {
        partyType: "Vault",
        partyId: null,
        accountCode: ACCOUNTS.CashVault,
        docDate: "2026-04-01",
        amount: 50n,
        direction: "Debit",
        createdBy: "test",
      });
      return { q: db, supplierId: supplier.id };
    });
    const { postCharcoalPurchase, postExpense, createContainer, postContainerCost, walletBalance } =
      await import("./posting.ts");
    const grade = (await q<{ id: number }>(`select id from charcoal_grades where code = 'casuarina'`))[0]!;
    const tools = (await q<{ id: number }>(`select id from expense_categories where code = 'Tools'`))[0]!;
    await assert.rejects(
      () =>
        postCharcoalPurchase(q, {
          docDate: "2026-04-02",
          supplierId,
          gradeId: grade.id,
          bagWeightKg: "10.000",
          bags: 1,
          pricePerBag: "1.00",
          paymentMethod: "CashVault",
          notes: "",
          createdBy: "test",
        }),
      (e: unknown) => e instanceof PlantError && e.code === "INSUFFICIENT_FUNDS",
    );
    await assert.rejects(
      () =>
        postExpense(q, {
          docDate: "2026-04-02",
          categoryId: tools.id,
          amount: "1.00",
          paymentMethod: "CashVault",
          description: "Tools",
          chamberId: null,
          batchId: null,
          createdBy: "test",
        }),
      (e: unknown) => e instanceof PlantError && e.code === "INSUFFICIENT_FUNDS",
    );
    const cust = (
      await q<{ id: number }>(
        `insert into customers (name, customer_type) values ('Thin Buyer', 'Export') returning id`,
      )
    )[0]!;
    const ship = await createContainer(q, {
      customerId: cust.id,
      docDate: "2026-04-02",
      containerNo: "QA-THIN",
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
      lines: [{ packSizeKg: "5.000", bags: 1 }],
      createdBy: "test",
    });
    await assert.rejects(
      () =>
        postContainerCost(q, {
          shipmentId: ship.id,
          kind: "THC",
          docDate: "2026-04-02",
          amount: "1.00",
          paymentMethod: "CashVault",
          notes: "",
          createdBy: "test",
        }),
      (e: unknown) => e instanceof PlantError && e.code === "INSUFFICIENT_FUNDS",
    );
    assert.equal(formatCents(await walletBalance(q, "Vault")), "0.50");
    const purchases = (await q<{ n: number }>(`select count(*)::int as n from charcoal_purchases`))[0]!;
    assert.equal(purchases.n, 0);
    const expenses = (await q<{ n: number }>(`select count(*)::int as n from expenses_ledger`))[0]!;
    assert.equal(expenses.n, 0);
    const costs = (await q<{ n: number }>(`select count(*)::int as n from export_container_costs`))[0]!;
    assert.equal(costs.n, 0);
  });

  it("settles a cash bag purchase against the payable it just created", async () => {
    const { q, supplierId, walletBalance, accountBalance } = await books();
    const { postCharcoalPurchase } = await import("./posting.ts");
    const grade = (await q<{ id: number }>(`select id from charcoal_grades where code = 'lemon'`))[0]!;
    await postCharcoalPurchase(q, {
      docDate: "2026-04-03",
      supplierId,
      gradeId: grade.id,
      bagWeightKg: "10.000",
      bags: 1,
      pricePerBag: "1.00",
      paymentMethod: "CashVault",
      notes: "",
      createdBy: "test",
    });
    // Delivery 5.00 remains. The 1.00 purchase was credited and paid in the same document.
    assert.equal(formatCents(await accountBalance(q, ACCOUNTS.AP)), "-5.00");
    assert.equal(formatCents(await walletBalance(q, "Vault")), "9999.00");
  });
});

describe("charcoal on hand ties to 1400", () => {
  it("a fractional export leaves stored lot value equal to account 1400", async () => {
    const { q } = await makeDb();
    const {
      postOpening,
      postCharcoalPurchase,
      createContainer,
      shipContainer,
      reverseContainer,
      accountBalance,
    } = await import("./posting.ts");
    const { bagsTimesCostPerBag, parseRate6 } = await import("./decimal.ts");
    const supplier = (await q<{ id: number }>(`insert into suppliers (name) values ('Lot Wood') returning id`))[0]!;
    await postOpening(q, {
      partyType: "Vault",
      partyId: null,
      accountCode: ACCOUNTS.CashVault,
      docDate: "2026-04-01",
      amount: 10_000n,
      direction: "Debit",
      createdBy: "test",
    });
    const grade = (await q<{ id: number }>(`select id from charcoal_grades where code = 'lemon'`))[0]!;
    await postCharcoalPurchase(q, {
      docDate: "2026-04-02",
      supplierId: supplier.id,
      gradeId: grade.id,
      bagWeightKg: "20.000",
      bags: 2,
      pricePerBag: "5.00",
      paymentMethod: "CashVault",
      notes: "",
      createdBy: "test",
    });
    const cust = (
      await q<{ id: number }>(
        `insert into customers (name, customer_type) values ('Lot Buyer', 'Export') returning id`,
      )
    )[0]!;
    const ship = await createContainer(q, {
      customerId: cust.id,
      docDate: "2026-04-03",
      containerNo: "QA-LOT",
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
      lines: [{ packSizeKg: "1.000", bags: 1, unitPrice: "10.00" }],
      createdBy: "test",
    });
    await shipContainer(q, { shipmentId: ship.id, shipDate: "2026-04-06", createdBy: "test" });
    const lots = await q<{ bags: string; value: string; cost_per_bag: string }>(
      `select bags_remaining::text as bags, value_piastres::text as value, cost_per_bag
         from charcoal_lots where bags_remaining > 0`,
    );
    let stored = 0n;
    let naive = 0n;
    for (const lot of lots) {
      stored += BigInt(lot.value);
      naive += bagsTimesCostPerBag(Number(lot.bags), parseRate6(lot.cost_per_bag));
    }
    const book = await accountBalance(q, ACCOUNTS.CharcoalInventory);
    assert.equal(stored, book);
    assert.equal(formatCents(book), "9.75");
    assert.notEqual(naive, book);
    await reverseContainer(q, {
      shipmentId: ship.id,
      docDate: "2026-04-07",
      userId: "test",
      role: "Admin",
    });
    const after = await q<{ v: string }>(
      `select coalesce(sum(value_piastres),0)::text as v from charcoal_lots where bags_remaining > 0`,
    );
    const bookAfter = await accountBalance(q, ACCOUNTS.CharcoalInventory);
    assert.equal(BigInt(after[0]!.v), bookAfter);
    assert.equal(formatCents(bookAfter), "10.00");
  });
});

describe("an opening hits the control account", () => {
  it("rejects a customer opening on the vault", async () => {
    const { q } = await makeDb();
    const { postOpening, accountBalance } = await import("./posting.ts");
    const cust = (
      await q<{ id: number }>(
        `insert into customers (name, customer_type) values ('Open Buyer', 'Local') returning id`,
      )
    )[0]!;
    await assert.rejects(
      () =>
        postOpening(q, {
          partyType: "Customer",
          partyId: cust.id,
          accountCode: ACCOUNTS.CashVault,
          docDate: "2026-04-01",
          amount: 1n,
          direction: "Debit",
          createdBy: "test",
        }),
      (e: unknown) => e instanceof PlantError && e.code === "OPENING_ACCOUNT",
    );
    assert.equal(await accountBalance(q, ACCOUNTS.CashVault), 0n);
    assert.equal(await accountBalance(q, ACCOUNTS.AR), 0n);
    const rows = (await q<{ n: number }>(`select count(*)::int as n from opening_balances`))[0]!;
    assert.equal(rows.n, 0);
    await assert.rejects(
      () =>
        postOpening(q, {
          partyType: "Yard",
          partyId: null,
          accountCode: ACCOUNTS.CashVault,
          docDate: "2026-04-01",
          amount: 1n,
          direction: "Debit",
          createdBy: "test",
        }),
      (e: unknown) => e instanceof PlantError && e.code === "OPENING_ACCOUNT",
    );
  });
});

function plusDays(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(y!, m! - 1, d! + days);
  const z = (n: number) => String(n).padStart(2, "0");
  return `${dt.getFullYear()}-${z(dt.getMonth() + 1)}-${z(dt.getDate())}`;
}

describe("screen promise", () => {
  it("posts earned plus bonus minus deduction and a later edit gets its own journal", async () => {
    const { q } = await makeDb();
    const { postLaborLog } = await import("./posting.ts");
    const worker = (
      await q<{ id: number }>(
        `insert into workers (name, base_daily_rate) values ('QA Hand', '100.00') returning id`,
      )
    )[0]!;
    const first = await postLaborLog(q, {
      docDate: "2026-04-02",
      workerId: worker.id,
      attendance: "Full",
      bonus: "10.00",
      deduction: "25.00",
      chamberId: null,
      batchId: null,
      notes: "",
      createdBy: "test",
    });
    assert.equal(first.computedPay, "85.00");
    await assert.rejects(
      () =>
        postLaborLog(q, {
          docDate: "2026-04-02",
          workerId: worker.id,
          attendance: "Full",
          bonus: "10.00",
          deduction: "200.00",
          chamberId: null,
          batchId: null,
          notes: "",
          createdBy: "test",
        }),
      (e: unknown) => e instanceof PlantError && e.code === "NEGATIVE_PAY",
    );
    const still = (
      await q<{ pay: string }>(`select computed_pay::text as pay from daily_labor_logs where id = $1`, [
        first.id,
      ])
    )[0]!;
    assert.equal(still.pay, "85.00");
    await postLaborLog(q, {
      docDate: "2026-04-02",
      workerId: worker.id,
      attendance: "Full",
      bonus: "20.00",
      deduction: "25.00",
      chamberId: null,
      batchId: null,
      notes: "",
      createdBy: "test",
    });
    await postLaborLog(q, {
      docDate: "2026-04-02",
      workerId: worker.id,
      attendance: "Half",
      bonus: "0.00",
      deduction: "0.00",
      chamberId: null,
      batchId: null,
      notes: "",
      createdBy: "test",
    });
    const journals = await q<{ source_type: string; source_id: number }>(
      `select source_type, source_id from journal_entries
        where source_type in ('LaborAccrual', 'LaborAdjust')
        order by id`,
    );
    assert.equal(journals.length, 3);
    const ids = new Set(journals.map((j) => `${j.source_type}:${j.source_id}`));
    assert.equal(ids.size, 3);
    const { accountBalance } = await import("./posting.ts");
    const pay = (
      await q<{ pay: string }>(`select computed_pay::text as pay from daily_labor_logs where worker_id = $1`, [
        worker.id,
      ])
    )[0]!;
    assert.equal(pay.pay, "50.00");
    assert.equal(await accountBalance(q, ACCOUNTS.WagesPayable), -5000n);
  });

  it("rejects a labor edit after the linked batch is closed", async () => {
    const { q } = await makeDb();
    const { postLaborLog } = await import("./posting.ts");
    const worker = (
      await q<{ id: number }>(
        `insert into workers (name, base_daily_rate) values ('QA Kiln', '40.00') returning id`,
      )
    )[0]!;
    const wood = (await q<{ id: number }>(`select id from wood_types limit 1`))[0]!;
    const batch = (
      await q<{ id: number }>(
        `insert into production_batches
          (chamber_id, status, wood_type_id, start_doc_date, created_by)
         values (1, 'Closed', $1, '2026-03-01', 'test') returning id`,
        [wood.id],
      )
    )[0]!;
    const first = await postLaborLog(q, {
      docDate: "2026-04-03",
      workerId: worker.id,
      attendance: "Full",
      bonus: "0",
      deduction: "0",
      chamberId: 1,
      batchId: batch.id,
      notes: "",
      createdBy: "test",
    });
    await assert.rejects(
      () =>
        postLaborLog(q, {
          docDate: "2026-04-03",
          workerId: worker.id,
          attendance: "Half",
          bonus: "0",
          deduction: "0",
          chamberId: 1,
          batchId: batch.id,
          notes: "late",
          createdBy: "test",
        }),
      (e: unknown) => e instanceof PlantError && e.code === "IMMUTABLE",
    );
    const row = (
      await q<{ pay: string; attendance: string }>(
        `select computed_pay::text as pay, attendance from daily_labor_logs where id = $1`,
        [first.id],
      )
    )[0]!;
    assert.equal(row.pay, "40.00");
    assert.equal(row.attendance, "Full");
  });

  it("keeps a container number unique unless the other row is void", async () => {
    const { q } = await makeDb();
    const { createContainer, updateContainerHeader } = await import("./posting.ts");
    const cust = (
      await q<{ id: number }>(
        `insert into customers (name, customer_type) values ('Box Buyer', 'Export') returning id`,
      )
    )[0]!;
    const args = {
      customerId: cust.id,
      docDate: "2026-04-04",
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
      lines: [{ packSizeKg: "1.000", bags: 1, unitPrice: "0.00" }],
      createdBy: "test",
    };
    const first = await createContainer(q, { ...args, containerNo: "QA-BOX" });
    await assert.rejects(
      () => createContainer(q, { ...args, containerNo: "QA-BOX" }),
      (e: unknown) => e instanceof PlantError && e.code === "DUPLICATE_CONTAINER",
    );
    const blankA = await createContainer(q, { ...args, containerNo: "" });
    const blankB = await createContainer(q, { ...args, containerNo: "" });
    assert.notEqual(blankA.id, blankB.id);
    await q(`update export_shipments set status = 'Void' where id = $1`, [first.id]);
    const reused = await createContainer(q, { ...args, containerNo: "QA-BOX" });
    await assert.rejects(
      () =>
        updateContainerHeader(q, {
          shipmentId: blankA.id,
          containerNo: "QA-BOX",
          role: "Admin",
        }),
      (e: unknown) => e instanceof PlantError && e.code === "DUPLICATE_CONTAINER",
    );
    assert.ok(reused.id);
  });

  it("rejects a wood date after today or more than a year ahead, and keeps a past month", async () => {
    const { q } = await makeDb();
    const { postWoodDelivery } = await import("./posting.ts");
    const { localTodayISO } = await import("./dates.ts");
    const supplier = (
      await q<{ id: number }>(`insert into suppliers (name) values ('QA Date') returning id`)
    )[0]!;
    const lemon = (await q<{ id: number }>(`select id from wood_types where code = 'lemon'`))[0]!;
    const wood = {
      supplierId: supplier.id,
      woodTypeId: lemon.id,
      weightTons: "0.0010",
      pricePerTon: "1.00",
      notes: "",
      createdBy: "test",
      ageUnit: "NOW" as const,
    };
    await assert.rejects(
      () => postWoodDelivery(q, { ...wood, docDate: "2099-01-01" }),
      (e: unknown) => e instanceof PlantError && e.code === "FUTURE_DATE",
    );
    const none = (await q<{ n: number }>(`select count(*)::int as n from wood_deliveries`))[0]!;
    assert.equal(none.n, 0);
    await assert.rejects(
      () => postWoodDelivery(q, { ...wood, docDate: plusDays(localTodayISO(), 1) }),
      (e: unknown) => e instanceof PlantError && e.code === "FUTURE_DATE",
    );
    const past = await postWoodDelivery(q, { ...wood, docDate: "2020-01-15" });
    assert.ok(past.id);
    const openMonth = await postWoodDelivery(q, { ...wood, docDate: "2026-03-15" });
    assert.ok(openMonth.id);
  });

  it("does not overwrite sift per 10 when the save omits it", async () => {
    const { q } = await makeDb();
    const { patchCompanySettings } = await import("./company-settings.ts");
    await q(`update company_settings set sift_percent = '18.00', sift_per_10 = '1.80' where id = 1`);
    await patchCompanySettings(q, { legalName: "EID FOR EXPORT" });
    await patchCompanySettings(q, { siftPercent: "12.50" });
    const row = (
      await q<{ sift: string; per: string; name: string }>(
        `select sift_percent::text as sift, sift_per_10::text as per, legal_name as name
           from company_settings where id = 1`,
      )
    )[0]!;
    assert.equal(row.per, "1.80");
    assert.equal(row.sift, "12.50");
    assert.equal(row.name, "EID FOR EXPORT");
    const src = readFileSync(join(root, "src/lib/plant/api-reports.ts"), "utf8");
    assert.equal(src.includes('?? "1.50"'), false);
    assert.equal(src.includes("?? '1.50'"), false);
  });

  it("stores a count memo and posts no journal", async () => {
    const { q } = await makeDb();
    const { postOpening, postReconciliation, walletOpeningBook } = await import("./posting.ts");
    await postOpening(q, {
      partyType: "Vault",
      partyId: null,
      accountCode: ACCOUNTS.CashVault,
      docDate: "2026-04-01",
      amount: 2500n,
      direction: "Debit",
      createdBy: "test",
    });
    const before = (await q<{ n: number }>(`select count(*)::int as n from journal_entries`))[0]!;
    const memo = await postReconciliation(q, {
      docDate: "2026-04-02",
      wallet: "Vault",
      countedCash: "20.00",
      notes: "count",
      createdBy: "test",
    });
    const after = (await q<{ n: number }>(`select count(*)::int as n from journal_entries`))[0]!;
    assert.equal(after.n, before.n);
    const book = await walletOpeningBook(q, "Vault", "2026-04-02");
    assert.equal(memo.openingBook, formatCents(book));
    assert.equal(memo.variance, formatCents(2000n - book));
    const { localTodayISO } = await import("./dates.ts");
    const src = readFileSync(join(root, "src/lib/plant/api-lists.ts"), "utf8");
    const fn = src.slice(src.indexOf("export const listTreasury"), src.indexOf("export const listInventory"));
    assert.equal(fn.includes("toISOString"), false);
    assert.match(fn, /localTodayISO/);
    const screen = readFileSync(join(root, "src/routes/treasury.tsx"), "utf8");
    assert.match(screen, /countMemo/);
    assert.match(screen, /todayISO\(\)/);
    assert.equal(localTodayISO(new Date(2026, 0, 1, 0, 30)), "2026-01-01");
  });

  it("requires a phone when the customer name already exists", async () => {
    const { q } = await makeDb();
    const { insertCustomer } = await import("./parties.ts");
    const first = await insertCustomer(q, { name: "Same Buyer", customerType: "Local", phone: "" });
    assert.equal(first.warning, null);
    await assert.rejects(
      () => insertCustomer(q, { name: " same buyer ", customerType: "Export", phone: "  " }),
      (e: unknown) => e instanceof PlantError && e.code === "DUPLICATE_NAME",
    );
    const second = await insertCustomer(q, {
      name: "Same Buyer",
      customerType: "Local",
      phone: "0100",
    });
    assert.notEqual(second.id, first.id);
    assert.ok(second.warning);
    const n = (await q<{ n: number }>(`select count(*)::int as n from customers`))[0]!;
    assert.equal(n.n, 2);
  });

  it("restores one table list, resets serials, and rolls back a failed structural check", async () => {
    const { pg, q } = await makeDb();
    const { backupBooks, restoreBooks, BOOK_TABLES, backupChecksum } = await import("./backup-tables.ts");
    const cust = (
      await q<{ id: number }>(
        `insert into customers (name, customer_type) values ('Backup Buyer', 'Export') returning id`,
      )
    )[0]!;
    const wood = (await q<{ id: number }>(`select id from wood_types limit 1`))[0]!;
    const grade = (await q<{ id: number }>(`select id from charcoal_grades limit 1`))[0]!;
    const supplier = (
      await q<{ id: number }>(`insert into suppliers (name) values ('Backup Yard') returning id`)
    )[0]!;
    const delivery = (
      await q<{ id: number }>(
        `insert into wood_deliveries
          (doc_date, supplier_id, wood_type_id, weight_tons, price_per_ton, total_amount, created_by)
         values ('2026-03-01', $1, $2, 1, 0, 0, 'test') returning id`,
        [supplier.id, wood.id],
      )
    )[0]!;
    const woodLot = (
      await q<{ id: number }>(
        `insert into wood_lots
          (delivery_id, wood_type_id, unit_cost, tons_original, tons_remaining, doc_date, cut_date)
         values ($1, $2, 0, 1, 1, '2026-03-01', '2026-03-01') returning id`,
        [delivery.id, wood.id],
      )
    )[0]!;
    const batch = (
      await q<{ id: number }>(
        `insert into production_batches
          (chamber_id, status, wood_type_id, start_doc_date, created_by, fifo_wood_cost)
         values (1, 'InProgress', $1, '2026-03-01', 'test', 0) returning id`,
        [wood.id],
      )
    )[0]!;
    await q(
      `insert into batch_wood_layers (batch_id, wood_lot_id, take_tons, unit_cost, layer_cost)
       values ($1, $2, 0, 0, 0)`,
      [batch.id, woodLot.id],
    );
    const lot = (
      await q<{ id: number }>(
        `insert into charcoal_lots
          (batch_id, grade_id, bag_weight_kg, bags_original, bags_remaining,
           tons_original, tons_remaining, cost_per_bag, closed_doc_date)
         values ($1,$2,20,1,1,0.0200,0.0200,1,'2026-03-02') returning id`,
        [batch.id, grade.id],
      )
    )[0]!;
    const ship = (
      await q<{ id: number }>(
        `insert into export_shipments (customer_id, doc_date, revenue_egp, created_by)
         values ($1, '2026-04-01', 0, 'test') returning id`,
        [cust.id],
      )
    )[0]!;
    await q(
      `insert into shipment_load_consumed (shipment_id, charcoal_lot_id, bags, cogs_amount)
       values ($1,$2,1,1.00)`,
      [ship.id, lot.id],
    );
    await q(
      `insert into inventory_adjustments (doc_date, lot_id, bags_delta, reason, cogs_amount, user_id)
       values ('2026-04-02', $1, 1, 'count', 1.00, 'test')`,
      [lot.id],
    );
    await q(
      `insert into export_container_files
        (shipment_id, file_type, original_name, stored_name, mime, size_bytes, uploaded_by)
       values ($1, 'Other', 'scan.pdf', 'kept-on-disk.pdf', 'application/pdf', 12, 'test')`,
      [ship.id],
    );
    await q(
      `insert into batch_reopens (batch_id, reason, user_id) values ($1, 'check', 'test')`,
      [batch.id],
    );
    await q(
      `insert into daily_reconciliation
        (doc_date, wallet, opening_book, counted_cash, variance, created_by)
       values ('2026-04-02', 'Vault', 0, 0, 0, 'test')`,
    );
    await q(
      `insert into audit_log (id, user_id, entity, entity_id, action) values (40, 'test', 'Lot', '1', 'Note')`,
    );
    const dump = JSON.parse(JSON.stringify(await backupBooks(q))) as Record<string, unknown>;
    for (const table of [
      "shipment_load_consumed",
      "inventory_adjustments",
      "export_container_files",
      "batch_reopens",
      "daily_reconciliation",
      "audit_log",
    ]) {
      assert.ok(BOOK_TABLES.includes(table as (typeof BOOK_TABLES)[number]));
      assert.equal((dump[table] as unknown[]).length, 1);
    }
    const stored = (dump.export_container_files as { stored_name: string }[])[0]!.stored_name;
    assert.equal(stored, "kept-on-disk.pdf");
    await q(`select set_config('app.maintenance', 'on', false)`);
    await q(`delete from audit_log`);
    await q(`delete from export_container_files`);
    await q(`select set_config('app.maintenance', 'off', false)`);
    await restoreBooks(q, dump);
    const audit = (await q<{ id: number }>(`select id from audit_log`))[0]!;
    assert.equal(Number(audit.id), 40);
    const file = (await q<{ stored_name: string }>(`select stored_name from export_container_files`))[0]!;
    assert.equal(file.stored_name, "kept-on-disk.pdf");
    const next = (
      await q<{ id: number }>(
        `insert into audit_log (user_id, entity, entity_id, action) values ('test', 'Lot', '2', 'Again') returning id`,
      )
    )[0]!;
    assert.equal(Number(next.id), 41);
    const bad = structuredClone(dump);
    bad.workers = [{ name: "Broken", base_daily_rate: "10.00" }];
    bad.daily_labor_logs = [
      {
        doc_date: "2026-04-01",
        worker_id: 1,
        attendance: "Full",
        earned_rate: "10.00",
        bonus: "0.00",
        deduction: "0.00",
        computed_pay: "1.00",
        created_by: "test",
      },
    ];
    bad.checksum = backupChecksum(bad);
    await assert.rejects(
      () =>
        pg.transaction(async (tx) => {
          const tq: Q = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => {
            const r = await tx.query(text, params);
            return r.rows as T[];
          };
          await restoreBooks(tq, bad);
        }),
      (e: unknown) => e instanceof PlantError && e.code === "RESTORE_CHECK",
    );
    const still = (await q<{ id: number }>(`select id from audit_log where action = 'Note'`))[0]!;
    assert.equal(Number(still.id), 40);
    const labor = (await q<{ n: number }>(`select count(*)::int as n from daily_labor_logs`))[0]!;
    assert.equal(labor.n, 0);
  });

  it("saveLabor keeps the deduction the caller sent", () => {
    const src = readFileSync(join(root, "src/lib/plant/api-write.ts"), "utf8");
    const fn = src.slice(src.indexOf("export const saveLabor"), src.indexOf("export const savePayroll"));
    assert.equal(fn.includes('deduction: "0"'), false);
    assert.match(fn, /deduction: data\.deduction/);
  });
});

describe("QA-AUTO receipt and shipped customer", () => {
  it("rejects a local receipt above open AR and posts a receipt equal to it", async () => {
    const { q } = await makeDb();
    await q(`update company_settings set legal_name = 'QA-AUTO' where id = 1`);
    const { postOpening, postCustomerPayment, accountBalance, walletBalance } = await import("./posting.ts");
    const { customerBalanceCents, customerBalances, customerMoves, customerLedgerCsv } = await import(
      "./party-balance.ts"
    );
    const buyer = (
      await q<{ id: number }>(
        `insert into customers (name, customer_type, phone) values ('QA-AUTO Buyer', 'Local', '0100') returning id`,
      )
    )[0]!;
    await postOpening(q, {
      partyType: "Vault",
      partyId: null,
      accountCode: ACCOUNTS.CashVault,
      docDate: "2026-04-01",
      amount: 50_000n,
      direction: "Debit",
      createdBy: "qa",
    });
    await postOpening(q, {
      partyType: "Customer",
      partyId: buyer.id,
      accountCode: ACCOUNTS.AR,
      docDate: "2026-04-02",
      amount: 18_000n,
      direction: "Debit",
      createdBy: "qa",
    });
    assert.equal(formatCents(await customerBalanceCents(q, buyer.id)), "180.00");
    const journals = async () =>
      (await q<{ n: number }>(`select count(*)::int as n from journal_entries`))[0]!.n;
    const treasury = async () =>
      (await q<{ n: number }>(`select count(*)::int as n from treasury_ledger`))[0]!.n;
    const beforeJ = await journals();
    const beforeT = await treasury();
    const vault = await walletBalance(q, "Vault");
    const ar = await accountBalance(q, ACCOUNTS.AR);
    await assert.rejects(
      () =>
        postCustomerPayment(q, {
          docDate: "2026-04-03",
          customerId: buyer.id,
          amount: "180.01",
          paymentMethod: "CashVault",
          notes: "too much",
          createdBy: "qa",
        }),
      (e: unknown) => e instanceof PlantError && e.code === "OVERPAY",
    );
    assert.equal(await journals(), beforeJ);
    assert.equal(await treasury(), beforeT);
    assert.equal(await walletBalance(q, "Vault"), vault);
    assert.equal(await accountBalance(q, ACCOUNTS.AR), ar);
    assert.equal(formatCents(await customerBalanceCents(q, buyer.id)), "180.00");
    const pays = (await q<{ n: number }>(`select count(*)::int as n from customer_payments`))[0]!.n;
    assert.equal(pays, 0);

    await postCustomerPayment(q, {
      docDate: "2026-04-03",
      customerId: buyer.id,
      amount: "180.00",
      paymentMethod: "CashVault",
      notes: "settle",
      createdBy: "qa",
    });
    const screen = (await customerBalances(q)).reduce((s, row) => s + parseCents(row.balance), 0n);
    const moves = await customerMoves(q);
    const moveSum = moves.reduce((s, row) => s + parseCents(row.amount), 0n);
    const csvSum = customerLedgerCsv(moves)
      .trim()
      .split("\n")
      .slice(1)
      .reduce((s, line) => s + parseCents(line.split(",").at(-1) ?? "0"), 0n);
    const book = await accountBalance(q, ACCOUNTS.AR);
    assert.equal(formatCents(screen), "0.00");
    assert.equal(moveSum, screen);
    assert.equal(csvSum, screen);
    assert.equal(book, screen);
  });

  it("rejects a customer change on a shipped container and still saves a note", async () => {
    const { q } = await makeDb();
    await q(`update company_settings set legal_name = 'QA-AUTO' where id = 1`);
    const {
      postOpening,
      postCharcoalPurchase,
      createContainer,
      updateContainerHeader,
      shipContainer,
      invoiceContainer,
      replacePackLines,
      accountBalance,
    } = await import("./posting.ts");
    const { customerBalances } = await import("./party-balance.ts");
    const supplier = (await q<{ id: number }>(`insert into suppliers (name) values ('QA-AUTO Yard') returning id`))[0]!;
    await postOpening(q, {
      partyType: "Vault",
      partyId: null,
      accountCode: ACCOUNTS.CashVault,
      docDate: "2026-04-01",
      amount: 10_000n,
      direction: "Debit",
      createdBy: "qa",
    });
    const grade = (await q<{ id: number }>(`select id from charcoal_grades where code = 'casuarina'`))[0]!;
    await postCharcoalPurchase(q, {
      docDate: "2026-04-02",
      supplierId: supplier.id,
      gradeId: grade.id,
      bagWeightKg: "20.000",
      bags: 1,
      pricePerBag: "2.00",
      paymentMethod: "CashVault",
      notes: "",
      createdBy: "qa",
    });
    const stored = (
      await q<{ kg: string }>(`select bag_weight_kg::text as kg from charcoal_lots order by id desc limit 1`)
    )[0]!;
    assert.equal(stored.kg, "20.000");
    const first = (
      await q<{ id: number }>(
        `insert into customers (name, customer_type, phone) values ('QA-AUTO Export', 'Export', '0101') returning id`,
      )
    )[0]!;
    const other = (
      await q<{ id: number }>(
        `insert into customers (name, customer_type, phone) values ('QA-AUTO Other', 'Export', '0102') returning id`,
      )
    )[0]!;
    const ship = await createContainer(q, {
      customerId: first.id,
      docDate: "2026-04-03",
      containerNo: "QA-AUTO-1",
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
      lines: [{ packSizeKg: "5.000", bags: 1, unitPrice: "10.00" }],
      createdBy: "qa",
    });
    await updateContainerHeader(q, { shipmentId: ship.id, customerId: other.id, role: "Admin" });
    const preparing = (
      await q<{ customer_id: number }>(`select customer_id from export_shipments where id = $1`, [ship.id])
    )[0]!;
    assert.equal(Number(preparing.customer_id), other.id);
    await updateContainerHeader(q, { shipmentId: ship.id, customerId: first.id, role: "Admin" });
    await shipContainer(q, { shipmentId: ship.id, shipDate: "2026-04-06", createdBy: "qa" });
    await invoiceContainer(q, { shipmentId: ship.id, invoiceDate: "2026-04-06", createdBy: "qa" });
    const balances = async () => {
      const rows = await customerBalances(q);
      return rows
        .map((row) => `${row.name}:${row.balance}`)
        .sort()
        .join("|");
    };
    const before = await balances();
    const ar = await accountBalance(q, ACCOUNTS.AR);
    await assert.rejects(
      () => updateContainerHeader(q, { shipmentId: ship.id, customerId: other.id, notes: "nope", role: "Admin" }),
      (e: unknown) => e instanceof PlantError && e.code === "IMMUTABLE",
    );
    assert.equal(await balances(), before);
    assert.equal(await accountBalance(q, ACCOUNTS.AR), ar);
    const untouched = (
      await q<{ customer_id: number; notes: string }>(
        `select customer_id, notes from export_shipments where id = $1`,
        [ship.id],
      )
    )[0]!;
    assert.equal(Number(untouched.customer_id), first.id);
    assert.equal(untouched.notes, "");
    await updateContainerHeader(q, { shipmentId: ship.id, notes: "yard note", role: "Admin" });
    const noted = (
      await q<{ customer_id: number; notes: string }>(
        `select customer_id, notes from export_shipments where id = $1`,
        [ship.id],
      )
    )[0]!;
    assert.equal(noted.notes, "yard note");
    assert.equal(Number(noted.customer_id), first.id);
    assert.equal(await balances(), before);
    assert.equal(await accountBalance(q, ACCOUNTS.AR), ar);
    const packs = (await q<{ n: number }>(`select count(*)::int as n from export_pack_lines where shipment_id = $1`, [ship.id]))[0]!.n;
    await assert.rejects(
      () => replacePackLines(q, ship.id, [{ packSizeKg: "5.000", bags: 2, unitPrice: "99.00" }]),
      (e: unknown) => e instanceof PlantError && e.code === "IMMUTABLE",
    );
    const packsAfter = (
      await q<{ n: number; price: string }>(
        `select count(*)::int as n, coalesce(max(unit_price),0)::text as price from export_pack_lines where shipment_id = $1`,
        [ship.id],
      )
    )[0]!;
    assert.equal(packsAfter.n, packs);
    assert.equal(packsAfter.price, "10.00");
    assert.equal(await accountBalance(q, ACCOUNTS.AR), ar);
  });
});
