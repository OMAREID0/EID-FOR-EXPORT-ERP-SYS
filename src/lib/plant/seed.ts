import { DEMO, formatCents, parseCents } from "./decimal.ts";
import { removeAllContainerFiles } from "./container-files.ts";
import {
  type Q,
  addBatchDirectCost,
  closeBatch,
  postOpening,
  postSale,
  postSupplierPayment,
  postWoodDelivery,
  setBatchOutput,
  setBatchStatus,
  startBatch,
} from "./posting.ts";
import { isPlantDemo, isPlantGoLive } from "./persist.ts";
import { ACCOUNTS } from "./types.ts";

const SEED_USER = "seed-system";

/** The March demo loads only in demo mode. Real books start empty, whatever starts them. */
export async function seedDemoIfNeeded(q: Q): Promise<boolean> {
  if (!isPlantDemo() || isPlantGoLive()) {
    await q(`update company_settings set demo_seeded = true where id = 1 and demo_seeded = false`);
    return false;
  }
  const row = await q<{ demo_seeded: boolean }>(
    `select demo_seeded from company_settings where id = 1`,
  );
  if (row[0]?.demo_seeded) return false;
  await seedDemo(q);
  await q(`update company_settings set demo_seeded = true where id = 1`);
  return true;
}

export async function seedDemo(q: Q) {
  await q(
    `insert into suppliers (name, phone, notes) values ('Green Wood Co', '', 'Demo supplier')`,
  );
  const supplier = (await q<{ id: number }>(`select id from suppliers where name = 'Green Wood Co'`))[0]!;
  await q(
    `insert into customers (name, customer_type, phone, notes)
     values ('Cairo Grill', 'Local', '', 'Demo local customer')`,
  );
  await q(
    `insert into customers (name, customer_type, phone, notes)
     values ('Alexandria Export', 'Export', '', 'Demo export customer')`,
  );
  const customer = (await q<{ id: number }>(`select id from customers where name = 'Cairo Grill'`))[0]!;
  await q(
    `insert into workers (name, job_title, base_daily_rate) values
      ('Hassan Ali', 'Kiln hand', 400.00),
      ('Mona Saeed', 'Packing', 350.00),
      ('Youssef Nabil', 'Supervisor', 600.00)`,
  );

  const lemon = (await q<{ id: number }>(`select id from wood_types where code = 'lemon'`))[0]!;
  const casuarina = (await q<{ id: number }>(`select id from charcoal_grades where code = 'casuarina'`))[0]!;
  const fuel = (await q<{ id: number }>(`select id from expense_categories where code = 'Fuel'`))[0]!;
  const covers = (await q<{ id: number }>(`select id from expense_categories where code = 'Covers'`))[0]!;

  await postOpening(q, {
    partyType: "Vault",
    partyId: null,
    accountCode: ACCOUNTS.CashVault,
    docDate: "2026-03-01",
    amount: DEMO.vaultOpening,
    direction: "Debit",
    createdBy: SEED_USER,
  });
  await postOpening(q, {
    partyType: "Supplier",
    partyId: supplier.id,
    accountCode: ACCOUNTS.AP,
    docDate: "2026-03-01",
    amount: parseCents("0.00"),
    direction: "Credit",
    createdBy: SEED_USER,
  });

  await postWoodDelivery(q, {
    docDate: "2026-03-02",
    supplierId: supplier.id,
    woodTypeId: lemon.id,
    weightTons: "10.0000",
    pricePerTon: "2000.00",
    notes: "Demo lemon delivery",
    createdBy: SEED_USER,
    clientNonce: "demo-wood-1",
    ageUnit: "NOW",
    ageValue: 0,
  });

  await postSupplierPayment(q, {
    docDate: "2026-03-03",
    supplierId: supplier.id,
    amount: "8000.00",
    paymentMethod: "CashVault",
    notes: "Partial payment",
    createdBy: SEED_USER,
    clientNonce: "demo-pay-1",
  });

  const batch = await startBatch(q, {
    chamberId: 1,
    woodTypeId: lemon.id,
    woodConsumedTons: "10.0000",
    startDocDate: "2026-03-04",
    createdBy: SEED_USER,
  });

  await setBatchStatus(q, { batchId: batch.id, status: "InProgress", userId: SEED_USER });

  await addBatchDirectCost(q, {
    batchId: batch.id,
    categoryId: fuel.id,
    amount: "2000.00",
    paymentMethod: "CashVault",
    docDate: "2026-03-05",
    description: "Fuel",
    createdBy: SEED_USER,
  });
  await addBatchDirectCost(q, {
    batchId: batch.id,
    categoryId: covers.id,
    amount: "1000.00",
    paymentMethod: "CashVault",
    docDate: "2026-03-05",
    description: "Covers",
    createdBy: SEED_USER,
  });

  await setBatchStatus(q, { batchId: batch.id, status: "Cooling", userId: SEED_USER });
  await setBatchStatus(q, { batchId: batch.id, status: "Unloading", userId: SEED_USER });
  await setBatchOutput(q, {
    batchId: batch.id,
    totalBags: 150,
    bagWeightKg: "20.000",
    charcoalGradeId: casuarina.id,
    endDocDate: "2026-03-08",
  });
  await closeBatch(q, {
    batchId: batch.id,
    closedBy: SEED_USER,
    acceptAbnormalYield: false,
    endDocDate: "2026-03-08",
  });

  await postSale(q, {
    docDate: "2026-03-10",
    customerId: customer.id,
    gradeId: casuarina.id,
    bagWeightKg: "20.000",
    quantityBags: 100,
    unitPrice: "250.00",
    amountPaid: "15000.00",
    paymentMethod: "Mixed",
    notes: "Demo local sale",
    createdBy: SEED_USER,
    clientNonce: "demo-sale-1",
  });

  void formatCents;
}

/** Delete only the named March demo masters, and only when they have no movements. */
export async function removeDemoMasters(q: Q): Promise<void> {
  await q(
    `delete from workers w
     where w.name in ('Hassan Ali', 'Mona Saeed', 'Youssef Nabil')
       and not exists (select 1 from daily_labor_logs l where l.worker_id = w.id)`,
  );
  await q(
    `delete from suppliers s
     where s.name = 'Green Wood Co' and s.notes = 'Demo supplier'
       and not exists (select 1 from wood_deliveries d where d.supplier_id = s.id)`,
  );
  await q(
    `delete from customers c
     where c.name in ('Cairo Grill', 'Alexandria Export') and c.notes like 'Demo%'
       and not exists (select 1 from sales_transactions s where s.customer_id = c.id)
       and not exists (select 1 from export_shipments e where e.customer_id = c.id)`,
  );
}
const ZERO_TABLES = [
  "preparation_inputs",
  "preparation_outputs",
  "preparation_costs",
  "labor_allocations",
  "purchase_costs",
  "preparation_batches",
  "journal_lines",
  "sale_lines_consumed",
  "sale_payments",
  "sift_lines_consumed",
  "shipment_load_consumed",
  "batch_wood_layers",
  "batch_direct_costs",
  "batch_reopens",
  "shipping_costs",
  "export_pack_lines",
  "export_container_costs",
  "export_container_files",
  "export_payments",
  "auto_sift_events",
  "inventory_adjustments",
  "sift_documents",
  "sales_transactions",
  "customer_payments",
  "charcoal_lots",
  "charcoal_purchases",
  "shipment_loads",
  "export_shipments",
  "daily_labor_logs",
  "payroll_payouts",
  "expenses_ledger",
  "wood_lots",
  "wood_deliveries",
  "supplier_payments",
  "production_batches",
  "treasury_ledger",
  "journal_entries",
  "opening_balances",
  "daily_reconciliation",
  "audit_log",
] as const;

export async function zeroPlantBooks(q: Q): Promise<void> {
  await q(`select set_config('app.maintenance', 'on', false)`);
  let replica = false;
  try {
    await q(`set session_replication_role = replica`);
    replica = true;
  } catch {
    replica = false;
  }
  try {
    for (const t of ZERO_TABLES) {
      await q(`delete from ${t}`);
    }
  } finally {
    if (replica) {
      try {
        await q(`set session_replication_role = origin`);
      } catch {
        /* PGLite */
      }
    }
    await q(`select set_config('app.maintenance', 'off', false)`);
  }
  await q(`update chambers set status = 'Available'`);
  await q(`update company_settings set demo_seeded = true where id = 1`);
  if (isPlantGoLive()) await removeDemoMasters(q);
  removeAllContainerFiles();
}

