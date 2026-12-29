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
export const VERSION_2_TABLES = [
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

/** Documents, stock and journals. Add a new table here; never change VERSION_2_TABLES. */
export const MOVEMENT_TABLES = [
  ...VERSION_2_TABLES,
  "wood_settlements",
  "wood_settlement_lines",
  "labor_shares",
  "owner_moves",
  "batch_species",
  "batch_steps",
  "internal_moves",
  "sale_costs",
  "packing_items",
  "packing_purchases",
  "packing_moves",
  "late_costs",
  "export_invoices",
  "export_rebates",
  "cash_transfers",
  "bank_fees",
  "fixed_assets",
  "asset_depreciation",
  "day_drafts",
  "month_snapshots",
  "opening_items",
  "stock_counts",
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
  "dated_rates",
  "fiscal_years",
  "fiscal_periods",
] as const;

export const BOOK_TABLES = [...CATALOG_TABLES, ...MOVEMENT_TABLES] as const;

/**
 * The tables a backup file was sealed with. Since version 3 the file names its own tables,
 * so adding a table to the program later does not break files made before it.
 */
function tablesIn(dump: Record<string, unknown>): readonly string[] {
  if (Number(dump.schemaVersion ?? 2) < 3) return VERSION_2_TABLES;
  if (!Array.isArray(dump.tables)) {
    throw new PlantError("BACKUP_CHECKSUM", "Backup does not list its tables. Restore refused.");
  }
  const known: readonly string[] = BOOK_TABLES;
  const names = dump.tables.map(String);
  const unknown = names.filter((name) => !known.includes(name));
  if (unknown.length) {
    throw new PlantError("BACKUP_VERSION", `This program does not know ${unknown.join(", ")}. Update it first.`);
  }
  return names;
}

export function backupChecksum(dump: Record<string, unknown>): string {
  const body: Record<string, unknown> = {};
  for (const table of tablesIn(dump)) body[table] = dump[table] ?? [];
  return createHash("sha256").update(JSON.stringify(body)).digest("hex");
}

export function assertBackupChecksum(dump: Record<string, unknown>): void {
  // Any other file would leave the books empty: a table that a file does not hold is emptied.
  if (!Array.isArray(dump.journal_entries) || !Array.isArray(dump.company_settings)) {
    throw new PlantError("BACKUP_FILE", "This is not a backup file of the program.");
  }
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
    tables: [...BOOK_TABLES],
  };
  for (const table of BOOK_TABLES) {
    dump[table] = (await q(`select * from ${table} order by 1`)) as Json;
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
  // Keep the parents-first order of the live list. Movements the file does not know are
  // emptied, so nothing of the current books is left mixed in with the restored ones.
  const held = tablesIn(dump);
  const tables = BOOK_TABLES.filter((table) => held.includes(table));
  const emptied = BOOK_TABLES.filter(
    (table) => held.includes(table) || (MOVEMENT_TABLES as readonly string[]).includes(table),
  );
  const builtIn: [string, Record<string, unknown>[]][] = [];
  for (const table of CODED_LISTS) {
    if (held.includes(table)) builtIn.push([table, await q(`select * from ${table} order by id`)]);
  }
  await q(`select set_config('app.maintenance', 'on', false)`);
  let replica = false;
  try {
    await q(`set session_replication_role = replica`);
    replica = true;
  } catch {
    replica = false;
  }
  try {
    for (const table of [...emptied].reverse()) {
      await q(`delete from ${table}`);
    }
    for (const table of tables) {
      await insertTable(q, table, dump[table]);
    }
    for (const table of tables) {
      await resetSerial(q, table);
    }
    await addMissingEntries(q, builtIn);
    // What an older file does not know, filled by the rule of the migration that added it.
    for (const fill of BACKFILLS) await q(`select ${fill}()`);
    await matchKilnsToRuns(q, held.includes("chambers"));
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

/** One row at a time, the books of three years take minutes. */
const ROWS_AT_ONCE = 500;

async function insertTable(q: Q, table: string, rows: unknown) {
  if (!Array.isArray(rows)) return;
  // An older file has fewer columns. The ones it does not name keep what the table gives them.
  const alike = new Map<string, object[]>();
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const keys = Object.entries(row).flatMap(([key, value]) => (value === undefined ? [] : [key]));
    if (!keys.length) continue;
    if (keys.some((key) => !/^[a-z_][a-z0-9_]*$/.test(key))) throw new PlantError("VALIDATION", "Unexpected backup column.");
    const columns = keys.map((key) => `"${key}"`).join(", ");
    const group = alike.get(columns);
    if (group) group.push(row);
    else alike.set(columns, [row]);
  }
  for (const [columns, group] of alike) {
    for (let from = 0; from < group.length; from += ROWS_AT_ONCE) {
      await q(
        `insert into ${table} (${columns}) select ${columns} from jsonb_populate_recordset(null::${table}, $1::text::jsonb)`,
        [JSON.stringify(group.slice(from, from + ROWS_AT_ONCE))],
      );
    }
  }
}

const BACKFILLS = [
  "plant_backfill_0018",
  "plant_backfill_0019",
  "plant_backfill_0020",
  "plant_backfill_0021",
  "plant_backfill_0022",
  "plant_backfill_0024",
  "plant_backfill_0025",
] as const;

/** Lists with a code. The program needs its own entries, such as a grade a later update added. */
const CODED_LISTS = ["wood_types", "charcoal_grades", "expense_categories"] as const;

/** An older file does not know entries added since. Put back the ones that are missing. */
async function addMissingEntries(q: Q, lists: [string, Record<string, unknown>[]][]) {
  for (const [table, rows] of lists) {
    const have = new Set((await q<{ code: string }>(`select code from ${table}`)).map((row) => row.code));
    const missing = rows
      .filter((row) => !have.has(String(row.code)))
      .map(({ id: _id, ...rest }) => rest);
    await insertTable(q, table, missing);
  }
}

/** A kiln is busy only when the restored books hold an open run in it. */
async function matchKilnsToRuns(q: Q, fileHasKilns: boolean) {
  await q(
    `update chambers c set status = coalesce(
        (select b.status from production_batches b where b.chamber_id = c.id and b.status <> 'Closed' and not b.reopened limit 1),
        case when $1::boolean and c.status = 'Maintenance' then 'Maintenance' else 'Available' end)`,
    [fileHasKilns],
  );
}

/**
 * Rows of these tables can be deleted while their ledger entries stay. A number that was used
 * must not be given out again, or the ledger refuses the new document as a double posting.
 */
const NUMBERS_IN_LEDGER: Record<string, string[]> = {
  production_batches: ["BatchWoodConsume", "BatchLoadBack"],
  batch_direct_costs: ["BatchDirectCost"],
  export_shipments: ["Shipment", "ShipmentInvoice", "ShipmentReverse"],
  export_container_costs: ["ContainerCost", "ContainerCostReverse"],
  export_payments: ["ExportPayment", "ExportPaymentReverse"],
};

/** The books are empty, so invoice 1 is the next one. */
export async function restartNumbers(q: Q) {
  for (const table of MOVEMENT_TABLES) await resetSerial(q, table);
}

async function resetSerial(q: Q, table: string) {
  const hasId = await q(
    `select 1 from information_schema.columns
      where table_schema = current_schema() and table_name = $1 and column_name = 'id'`,
    [table],
  );
  if (!hasId.length) return;
  const seqRows = await q<{ s: string | null }>(`select pg_get_serial_sequence('${table}', 'id') as s`);
  const seq = seqRows[0]?.s;
  if (!seq || !/^[a-z0-9_.]+$/.test(seq)) return;
  const maxRows = await q<{ n: string | null }>(
    `select greatest((select max(id) from ${table}),
                     (select max(source_id) from journal_entries where source_type = any($1::text[])))::text as n`,
    [NUMBERS_IN_LEDGER[table] ?? []],
  );
  const n = maxRows[0]?.n;
  if (n == null) await q(`select setval('${seq}', 1, false)`);
  else await q(`select setval('${seq}', $1::bigint, true)`, [n]);
}
