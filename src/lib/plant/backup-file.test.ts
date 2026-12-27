import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { bringScansBack, backupState, listBackupFiles, readBackupFile, saveBackup, saveBeforeRestore } from "./backup-file.ts";
import { backupBooks, restoreBooks } from "./backup-tables.ts";
import { makeTestDb } from "./test-db.ts";

function folders() {
  const root = mkdtempSync(join(tmpdir(), "plant-backup-"));
  const place = { folder: join(root, "backups"), second: join(root, "usb"), scans: join(root, "scans") };
  mkdirSync(place.second);
  mkdirSync(join(place.scans, "7"), { recursive: true });
  writeFileSync(join(place.scans, "7", "3"), "a scanned invoice");
  return { root, place };
}

async function books() {
  const { q } = await makeTestDb();
  await q(`insert into suppliers (name) values ('Kept supplier')`);
  const dump = (await backupBooks(q)) as Record<string, unknown>;
  // One scanned paper, as the export screen stores it.
  const withScan = { ...dump, export_container_files: [{ shipment_id: 7, stored_name: "3" }] };
  return { q, dump, withScan };
}
const seal = async (dump: Record<string, unknown>) => {
  const { backupChecksum } = await import("./backup-tables.ts");
  return { ...dump, checksum: backupChecksum(dump) };
};

describe("backup files", () => {
  it("saves books and scans in both folders, and brings them back on another PC", async () => {
    const { place, root } = folders();
    const { withScan } = await books();
    const dump = await seal(withScan);
    const state = saveBackup(dump, place, { now: new Date(2026, 11, 27, 16, 5, 9) });
    assert.equal(state.error, null);
    assert.equal(state.file, "erp-20261227-160509.json.gz");
    assert.deepEqual(listBackupFiles(place.second).map((f) => f.at), ["2026-12-27 16:05:09"]);
    assert.equal(readFileSync(join(place.second, "container-files", "7", "3"), "utf8"), "a scanned invoice");

    const other = await makeTestDb();
    const file = readBackupFile(place.second, state.file!);
    const scans = join(root, "new-pc-scans");
    assert.deepEqual(bringScansBack(file, place.second, scans), []);
    assert.equal(readFileSync(join(scans, "7", "3"), "utf8"), "a scanned invoice");
    // The books of the test hold no container, so the paper stays out of the restore itself.
    await restoreBooks(other.q, await seal({ ...file, export_container_files: [] }));
    const names = await other.q<{ name: string }>(`select name from suppliers`);
    assert.ok(names.some((s) => s.name === "Kept supplier"));
  });

  it("writes nothing new when the books did not change, and says it is a backup of today", async () => {
    const { place } = folders();
    const { dump } = await books();
    const first = saveBackup(dump, place, { now: new Date(2026, 0, 1, 20, 0, 0) });
    const second = saveBackup(dump, place, { now: new Date(2026, 0, 3, 20, 0, 0), onlyIfChanged: true });
    assert.equal(second.file, first.file);
    assert.equal(second.goodAt, new Date(2026, 0, 3, 20, 0, 0).toISOString());
    assert.equal(listBackupFiles(place.folder).length, 1);
    // A disk that was changed for an empty one gets the file.
    rmSync(join(place.second, first.file!));
    const third = saveBackup(dump, place, { now: new Date(2026, 0, 4, 20, 0, 0), onlyIfChanged: true });
    assert.equal(third.error, null);
    assert.equal(listBackupFiles(place.second).length, 1);
  });

  it("says when the second folder is not there, and keeps the date of the last good backup", async () => {
    const { place, root } = folders();
    const { dump } = await books();
    const good = saveBackup(dump, place, { now: new Date(2026, 0, 1, 20, 0, 0) });
    renameSync(place.second, join(root, "unplugged"));
    const failed = saveBackup({ ...dump }, place, { now: new Date(2026, 0, 2, 20, 0, 0), onlyIfChanged: true });
    assert.match(failed.error!, /second backup folder is not there/);
    assert.equal(failed.goodAt, good.goodAt);
    assert.deepEqual(backupState(place.folder), failed);
    // Plugged in again, the next one is good.
    renameSync(join(root, "unplugged"), place.second);
    assert.equal(saveBackup(dump, place, { now: new Date(2026, 0, 3, 20, 0, 0) }).error, null);
  });

  it("says when a scanned paper is lost", async () => {
    const { place } = folders();
    const { withScan } = await books();
    rmSync(join(place.scans, "7", "3"));
    const state = saveBackup(await seal(withScan), place);
    assert.match(state.error!, /missing on this PC: 7\/3/);
  });

  it("never replaces a paper that is already in the second folder", async () => {
    const { place } = folders();
    const { withScan } = await books();
    const dump = await seal(withScan);
    mkdirSync(join(place.second, "container-files", "7"), { recursive: true });
    writeFileSync(join(place.second, "container-files", "7", "3"), "another paper");
    assert.equal(saveBackup(dump, place).error, null);
    const kept = readdirSync(join(place.second, "container-files", "7")).sort();
    assert.equal(kept.length, 2);
    assert.equal(readFileSync(join(place.second, "container-files", "7", "3"), "utf8"), "a scanned invoice");
    assert.equal(readFileSync(join(place.second, "container-files", "7", kept[1]!), "utf8"), "another paper");
  });

  it("refuses a damaged file and a file that is not a backup", async () => {
    const { place } = folders();
    const { dump } = await books();
    const { file } = saveBackup(dump, place);
    const path = join(place.folder, file!);
    writeFileSync(path, readFileSync(path).subarray(0, 400));
    assert.throws(() => readBackupFile(place.folder, file!), /damaged/);
    assert.throws(() => readBackupFile(place.folder, "../../etc/passwd"), /not a backup file/);
    const changed = { ...dump, suppliers: [] };
    writeFileSync(join(place.folder, "erp-20260101-000000.json"), JSON.stringify(changed));
    assert.throws(() => readBackupFile(place.folder, "erp-20260101-000000.json"), /checksum/);
  });

  it("keeps 30 days, the last file of each month, and what a restore replaced", async () => {
    const { place } = folders();
    const { dump } = await books();
    const on = (m: number, d: number) => new Date(2026, m - 1, d, 20, 0, 0);
    saveBeforeRestore(dump, place.folder, on(1, 5));
    for (const [m, d] of [[1, 10], [1, 20], [2, 3], [2, 25], [3, 1], [3, 2]] as const) saveBackup(dump, place, { now: on(m, d) });
    saveBackup(dump, place, { now: on(3, 30) });
    const left = (folder: string) => listBackupFiles(folder).map((f) => f.at.slice(5, 10));
    assert.deepEqual(left(place.second), ["03-30", "03-02", "03-01", "02-25", "01-20"]);
    assert.deepEqual(left(place.folder), ["03-30", "03-02", "03-01", "02-25", "01-20", "01-05"]);
    assert.ok(existsSync(join(place.folder, "erp-20260105-200000-before-restore.json.gz")));
  });
});
