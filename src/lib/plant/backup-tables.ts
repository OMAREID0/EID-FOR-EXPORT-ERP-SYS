import { PlantError } from "./errors.ts";
import { runStructuralChecks } from "./invariants.ts";
import type { Json } from "./posting-core.ts";

type Q = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

/**
 * One list for backup and restore, parents before children.
 * Container scan bytes stay on disk. This list keeps the file row only.
 */
export const BOOK_TABLES = [
  "company_settings",
  "suppliers",
  "customers",
  "workers",
  "bag_types",
  "opening_balances",
  "wood_deliveries",
  "wood_lots",
  "supplier_payments",
  "production_batches",
  "batch_wood_layers",
  "batch_direct_costs",
  "batch_reopens",
  "charcoal_purchases",
  "charcoal_lots",
  "purchase_costs",
  "preparation_batches",
  "preparation_inputs",
  "preparation_outputs",
  "preparation_costs",
  "inventory_adjustments",
  "sift_documents",
  "sift_lines_consumed",
  "sales_transactions",
  "sale_payments",
  "sale_lines_consumed",
  "customer_payments",
  "daily_labor_logs",
  "payroll_payouts",
  "expenses_ledger",
  "export_shipments",
  "labor_allocations",
  "shipment_loads",
  "shipment_load_consumed",
  "shipping_costs",
  "export_pack_lines",
  "export_container_costs",
  "export_container_files",
  "export_payments",
  "auto_sift_events",
  "treasury_ledger",
  "daily_reconciliation",
  "journal_entries",
  "journal_lines",
  "audit_log",
] as const;

export async function backupBooks(q: Q): Promise<{ [key: string]: Json }> {
  const dump: { [key: string]: Json } = { at: new Date().toISOString() };
  for (const table of BOOK_TABLES) {
    dump[table] = (await q(`select * from ${table}`)) as Json;
  }
  return dump;
}

export async function restoreBooks(q: Q, dump: Record<string, unknown>): Promise<void> {
  let replica = false;
  try {
    await q(`set session_replication_role = replica`);
    replica = true;
  } catch {
    replica = false;
  }
  try {
    for (const table of [...BOOK_TABLES].reverse()) {
      await q(`delete from ${table}`);
    }
    for (const table of BOOK_TABLES) {
      await insertTable(q, table, dump[table]);
    }
    for (const table of BOOK_TABLES) {
      await resetSerial(q, table);
    }
  } finally {
    if (replica) {
      try {
        await q(`set session_replication_role = origin`);
      } catch {
        /* PGLite */
      }
    }
  }
  const checks = await runStructuralChecks(q);
  const bad = checks.filter((check) => !check.ok);
  if (bad.length) {
    throw new PlantError("RESTORE_CHECK", `Restore failed ${bad.map((check) => check.id).join(", ")}.`);
  }
}

async function insertTable(q: Q, table: string, rows: unknown) {
  if (!Array.isArray(rows)) return;
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const obj = row as Record<string, unknown>;
    const keys = Object.keys(obj).filter((key) => obj[key] !== undefined);
    if (!keys.length) continue;
    for (const key of keys) {
      if (!/^[a-z_][a-z0-9_]*$/.test(key)) {
        throw new PlantError("VALIDATION", "Unexpected backup column.");
      }
    }
    const cols = keys.map((key) => `"${key}"`).join(", ");
    const params = keys.map((_, i) => `$${i + 1}`).join(", ");
    await q(
      `insert into ${table} (${cols}) values (${params})`,
      keys.map((key) => obj[key]),
    );
  }
}

async function resetSerial(q: Q, table: string) {
  const seqRows = await q<{ s: string | null }>(`select pg_get_serial_sequence('${table}', 'id') as s`);
  const seq = seqRows[0]?.s;
  if (!seq || !/^[a-z0-9_.]+$/.test(seq)) return;
  const maxRows = await q<{ n: string | null }>(`select max(id)::text as n from ${table}`);
  const n = maxRows[0]?.n;
  if (n == null) await q(`select setval('${seq}', 1, false)`);
  else await q(`select setval('${seq}', $1::bigint, true)`, [n]);
}
