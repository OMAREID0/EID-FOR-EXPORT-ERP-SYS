import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assertBackupChecksum, backupChecksum, BOOK_TABLES } from "./backup-tables.ts";
import { PlantError } from "./errors.ts";

describe("backup checksum", () => {
  it("accepts a matching seal and refuses a changed row", () => {
    const dump: Record<string, unknown> = { schemaVersion: 2 };
    for (const table of BOOK_TABLES) dump[table] = [];
    dump.suppliers = [{ id: 1, name: "Green Wood Co" }];
    dump.checksum = backupChecksum(dump);
    assertBackupChecksum(dump);
    dump.suppliers = [{ id: 1, name: "Tampered" }];
    assert.throws(
      () => assertBackupChecksum(dump),
      (err: unknown) => err instanceof PlantError && err.code === "BACKUP_CHECKSUM",
    );
  });

  it("still accepts a legacy dump with no seal, and nothing that is not a dump", () => {
    assertBackupChecksum({ suppliers: [], company_settings: [], journal_entries: [] });
    assert.throws(() => assertBackupChecksum({ suppliers: [] }), /not a backup file/);
  });
});
