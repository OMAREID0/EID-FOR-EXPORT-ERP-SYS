import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { PlantError } from "./errors.ts";
import { runRestoreChecks } from "./invariants.ts";
import type { Json } from "./posting-core.ts";
import { containerFilesRoot } from "./container-files.ts";

type Q = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

/** Bump when the backup shape changes. Checksum covers table rows only. */
export const BACKUP_SCHEMA_VERSION = 3;

/**
 * One list for backup and restore, parents before children.
 * Container scan bytes stay on disk. This list keeps the file row only.
 */
export const MOVEMENT_TABLES = [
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

/**
 * Lists the owner can add to, and the month locks. Version 2 backups left these out, so a
 * restore on a new PC lost added wood species and reopened closed months.
 */
export const CATALOG_TABLES = [
  "wood_types",
  "charcoal_grades",
  "bag_weights",
  "expense_categories",
  "export_pack_sizes",
  "chambers",
  "fiscal_years",
  "fiscal_periods",
] as const;

export const BOOK_TABLES = [...CATALOG_TABLES, ...MOVEMENT_TABLES] as const;

/** The tables a given backup file actually holds. Older files keep restoring. */
function tablesIn(dump: Record<string, unknown>): readonly string[] {
  return Number(dump.schemaVersion ?? 2) >= 3 ? BOOK_TABLES : MOVEMENT_TABLES;
}

export function backupChecksum(dump: Record<string, unknown>): string {
  const body: Record<string, unknown> = {};
  for (const table of tablesIn(dump)) body[table] = dump[table] ?? [];
  return createHash("sha256").update(JSON.stringify(body)).digest("hex");
}

export function assertBackupChecksum(dump: Record<string, unknown>): void {
  if (dump.checksum == null && dump.schemaVersion == null) return;
  if (dump.checksum !== backupChecksum(dump)) {
    throw new PlantError("BACKUP_CHECKSUM", "Backup checksum does not match. Restore refused.");
  }
}

async function containerFileWarnings(q: Q): Promise<string[]> {
  let rows: { shipment_id: number; stored_name: string }[] = [];
  try {
    rows = await q(`select shipment_id, stored_name from export_container_files`);
  } catch {
    return [];
  }
  const root = containerFilesRoot();
  const missing: string[] = [];
  for (const row of rows) {
    const path = join(root, String(row.shipment_id), row.stored_name);
    if (!existsSync(path)) missing.push(`${row.shipment_id}/${row.stored_name}`);
  }
  return missing;
}

export async function backupBooks(q: Q): Promise<{ [key: string]: Json }> {
  const dump: { [key: string]: Json } = {
    at: new Date().toISOString(),
    schemaVersion: BACKUP_SCHEMA_VERSION,
  };
  for (const table of BOOK_TABLES) {
    dump[table] = (await q(`select * from ${table}`)) as Json;
  }
  dump.containerFileWarnings = (await containerFileWarnings(q)) as Json;
  dump.checksum = backupChecksum(dump);
  return dump;
}

export async function restoreBooks(q: Q, dump: Record<string, unknown>): Promise<void> {
  if (Number(dump.schemaVersion ?? 0) > BACKUP_SCHEMA_VERSION) {
    throw new PlantError(
      "BACKUP_VERSION",
      "This backup was made by a newer version of the program. Update the program first.",
    );
  }
  assertBackupChecksum(dump);
  const tables = tablesIn(dump);
  await q(`select set_config('app.maintenance', 'on', false)`);
  let replica = false;
  try {
    await q(`set session_replication_role = replica`);
    replica = true;
  } catch {
    replica = false;
  }
  try {
    for (const table of [...tables].reverse()) {
      await q(`delete from ${table}`);
    }
    for (const table of tables) {
      await insertTable(q, table, dump[table]);
    }
    for (const table of tables) {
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
    await q(`select set_config('app.maintenance', 'off', false)`);
  }
  const checks = await runRestoreChecks(q);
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
