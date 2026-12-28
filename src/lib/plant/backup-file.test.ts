import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { bringScansBack, backupState, listBackupFiles, newestBooks, newestFirst, readBackupFile, saveBackup, saveBeforeRestore } from "./backup-file.ts";
import { backupBooks, restoreBooks } from "./backup-tables.ts";
import { postOpening } from "./posting.ts";
import { makeTestDb } from "./test-db.ts";
import { ACCOUNTS } from "./types.ts";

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
  await postOpening(q, {
    partyType: "Vault", partyId: null, accountCode: ACCOUNTS.CashVault, docDate: "2026-01-01", amount: 5_000_00n, direction: "Debit",
    createdBy: "test",
  });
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
    assert.equal(state.file, "erp-20261227-160509-to-20260101.json.gz");
    assert.deepEqual(listBackupFiles(place.second).map((f) => f.at), ["2026-12-27 16:05:09"]);
    assert.equal(readFileSync(join(place.second, "container-files", "7", "3"), "utf8"), "a scanned invoice");

    const other = await makeTestDb();
    const file = readBackupFile(place.second, state.file!);
    const scans = join(root, "new-pc-scans");
    assert.deepEqual(bringScansBack(file, [place.second], scans), []);
    assert.equal(readFileSync(join(scans, "7", "3"), "utf8"), "a scanned invoice");
    // The books of the test hold no container, so the paper stays out of the restore itself.
    await restoreBooks(other.q, await seal({ ...file, export_container_files: [] }));
    const names = await other.q<{ name: string }>(`select name from suppliers`);
    assert.ok(names.some((s) => s.name === "Kept supplier"));
  });

  it("leaves the files on the disk alone on a new PC, and brings the scans when the books are back", async () => {
    const { place, root } = folders();
    const { withScan } = await books();
    const dump = await seal(withScan);
    saveBackup(dump, place, { now: new Date(2026, 2, 10, 20, 0, 0) });
    // The new PC has empty books. The owner chooses the disk of the old one.
    const here = { folder: join(root, "new", "backups"), second: place.second, scans: join(root, "new", "scans") };
    const empty = (await backupBooks((await makeTestDb()).q)) as Record<string, unknown>;
    const first = saveBackup(empty, here, { now: new Date(2026, 2, 11, 9, 0, 0) });
    assert.equal(first.error, null);
    assert.match(first.secondError!, /still empty, so the files in .*usb were left/);
    assert.deepEqual(listBackupFiles(place.second).map((f) => f.at.slice(5, 10)), ["03-10"]);
    // What he looks for is on top, although the empty books were saved after it.
    const all = [...listBackupFiles(here.folder), ...listBackupFiles(here.second)].sort(newestFirst);
    assert.deepEqual(all.map((f) => [f.at.slice(5, 10), f.until]), [["03-10", "2026-01-01"], ["03-11", null]]);
    // He picks the file itself, so the program did not know where its scans are. The next backup finds them.
    const next = saveBackup(dump, here, { now: new Date(2026, 2, 11, 21, 0, 0) });
    assert.equal(next.secondError, null);
    assert.equal(readFileSync(join(here.scans, "7", "3"), "utf8"), "a scanned invoice");
    // He empties the books on purpose, to start again. That is no new PC, and never the last file of a month.
    const emptied = saveBackup(empty, here, { now: new Date(2026, 2, 12, 9, 0, 0) });
    assert.deepEqual([emptied.error, emptied.secondError], [null, null]);
    saveBackup(dump, here, { now: new Date(2026, 4, 20, 9, 0, 0) });
    assert.deepEqual(listBackupFiles(place.second).map((f) => f.at.slice(5, 10)), ["05-20", "03-11"]);
  });

  it("does not call books empty that somebody typed in, also before anything was posted", async () => {
    const { place, root } = folders();
    const { q } = await makeTestDb();
    const at = (d: number) => ({ now: new Date(2026, 2, d, 20, 0, 0) });
    const dump = async () => (await backupBooks(q)) as Record<string, unknown>;
    saveBackup(await dump(), place, at(1));
    // An evening of names and of the first page. Nothing is posted.
    await q(`insert into workers (name, base_daily_rate) values ('Ali', 200)`);
    const evening = await dump();
    saveBackup(evening, place, at(2));
    assert.deepEqual(listBackupFiles(place.folder).map((f) => f.until), ["", null]);
    assert.equal(newestBooks(place.folder)!.name, "erp-20260302-200000-typed.json.gz");
    for (const typed of [`update company_settings set opening_page = '{"draft": null}'`, `update dated_rates set from_date = '2026-03-01' where id = 1`]) {
      const other = await makeTestDb();
      await other.q(typed);
      assert.match(saveBackup((await backupBooks(other.q)) as Record<string, unknown>, { ...place, folder: join(root, "b"), second: "" }).file!, /typed/);
    }
    // A new PC where he adds a name before he looks at the stick. His evening stays the newest file on it.
    const here = { folder: join(root, "new", "backups"), second: place.second, scans: join(root, "new", "scans") };
    for (const d of [3, 4]) assert.match(saveBackup(evening, here, at(d)).secondError!, /still empty/);
    // The books come back from the stick, and go on there.
    assert.equal(saveBackup(evening, here, { ...at(5), putBack: true }).secondError, null);
    assert.equal(saveBackup(evening, here, at(6)).secondError, null);
  });

  it("finds the newest file that can be read", async () => {
    const { place } = folders();
    const { dump } = await books();
    const [older, newer] = [20, 28].map((d) => saveBackup(dump, place, { now: new Date(2026, 2, d, 20, 0, 0) }).file!);
    assert.equal(newestBooks(place.folder)!.name, newer);
    const path = join(place.folder, newer!);
    writeFileSync(path, readFileSync(path).subarray(0, 400));
    assert.equal(newestBooks(place.folder)!.name, older);
  });

  it("does not take another file for the books", async () => {
    const { place } = folders();
    const { q, dump } = await books();
    saveBackup(dump, place);
    for (const file of [JSON.parse(readFileSync(join(place.folder, "last-backup.json"), "utf8")), { goodAt: null }, []]) {
      await assert.rejects(() => restoreBooks(q, file), /not a backup file/);
    }
    assert.equal((await q(`select 1 from journal_entries`)).length, 1);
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

  it("still saves on this PC when the second folder is not there, and says so", async () => {
    const { place, root } = folders();
    const { q, dump } = await books();
    const good = saveBackup(dump, place, { now: new Date(2026, 0, 1, 20, 0, 0) });
    assert.equal(good.secondAt, good.goodAt);
    renameSync(place.second, join(root, "unplugged"));
    // The books go on without the USB disk.
    await q(`insert into suppliers (name) values ('Came later')`);
    const later = (await backupBooks(q)) as Record<string, unknown>;
    const alone = saveBackup(later, place, { now: new Date(2026, 0, 2, 20, 0, 0), onlyIfChanged: true });
    assert.equal(alone.error, null);
    assert.equal(alone.goodAt, new Date(2026, 0, 2, 20, 0, 0).toISOString());
    assert.match(alone.secondError!, /second backup folder is not there/);
    assert.equal(alone.secondAt, good.goodAt);
    assert.deepEqual(backupState(place.folder), alone);
    assert.equal(listBackupFiles(place.folder).length, 2);
    // Plugged in again: the file goes there too, although the books did not change since.
    renameSync(join(root, "unplugged"), place.second);
    const back = saveBackup(later, place, { now: new Date(2026, 0, 3, 20, 0, 0), onlyIfChanged: true });
    assert.deepEqual([back.error, back.secondError, back.file], [null, null, alone.file]);
    assert.equal(listBackupFiles(place.folder).length, 2);
    assert.equal(readBackupFile(place.second, listBackupFiles(place.second)[0]!.name).checksum, later.checksum);
  });

  it("still saves in the second folder when this PC cannot take the file", async () => {
    const { place, root } = folders();
    const { dump } = await books();
    // A file stands where the backups folder should be.
    writeFileSync(join(root, "blocked"), "");
    const state = saveBackup(dump, { ...place, folder: join(root, "blocked", "backups") });
    assert.ok(state.error);
    assert.equal(state.secondError, null);
    assert.equal(listBackupFiles(place.second).length, 1);
  });

  it("says when a scanned paper is lost, and goes on with the books", async () => {
    const { place } = folders();
    const { withScan } = await books();
    rmSync(join(place.scans, "7", "3"));
    const dump = await seal(withScan);
    for (const [month, day] of [[1, 5], [1, 6], [3, 20]] as const) saveBackup(dump, place, { now: new Date(2026, month - 1, day, 20, 0, 0) });
    const state = backupState(place.folder);
    assert.equal(state.error, null);
    assert.match(state.secondError!, /missing on this PC: 7\/3/);
    assert.equal(state.secondAt, state.goodAt);
    // The old files are still cleared away.
    assert.deepEqual(listBackupFiles(place.second).map((f) => f.at.slice(5, 10)), ["03-20", "01-06"]);
  });

  it("knows which of two files of the same second is the later one", async () => {
    const { place } = folders();
    const { q, dump } = await books();
    const now = new Date(2026, 2, 10, 21, 0, 0);
    saveBackup(dump, place, { now });
    await q(`insert into suppliers (name) values ('Came later')`);
    const later = (await backupBooks(q)) as Record<string, unknown>;
    const { file } = saveBackup(later, place, { now });
    assert.equal(listBackupFiles(place.folder)[0]!.name, file);
    // Of an old month only the last file stays, and that is the later one.
    saveBackup(dump, place, { now: new Date(2026, 4, 1, 21, 0, 0) });
    assert.deepEqual(listBackupFiles(place.folder).map((f) => f.name), ["erp-20260501-210000-to-20260101.json.gz", file]);
  });

  it("says in plain words that the disk is full, and leaves no half file", { skip: !existsSync("/dev/full") }, async () => {
    const { place } = folders();
    const { dump } = await books();
    // Whatever is written to this name does not fit.
    symlinkSync("/dev/full", join(place.second, "erp-20260310-210000-to-20260101.json.gz.part"));
    const state = saveBackup(dump, place, { now: new Date(2026, 2, 10, 21, 0, 0) });
    assert.equal(state.error, null);
    assert.match(state.secondError!, /There is no room left in .*usb/);
    assert.deepEqual(readdirSync(place.second), []);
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

  it("goes on with the books and the other papers when one paper cannot be read", async () => {
    const { place, root } = folders();
    const { withScan } = await books();
    writeFileSync(join(place.scans, "7", "4"), "a packing list");
    const dump = await seal({ ...withScan, export_container_files: [{ shipment_id: 7, stored_name: "3" }, { shipment_id: 7, stored_name: "4" }] });
    // A folder stands where the paper should be: it is there, and cannot be read.
    const bad = join(place.second, "container-files", "7", "3");
    mkdirSync(bad, { recursive: true });
    const state = saveBackup(dump, place, { now: new Date(2026, 2, 10, 20, 0, 0) });
    // It could be put aside here, so the stick holds both papers now.
    assert.equal(state.secondError, null);
    rmSync(bad);
    mkdirSync(bad);
    assert.deepEqual(bringScansBack(dump, [place.second], place.scans), []);
    assert.equal(readFileSync(join(place.scans, "7", "3"), "utf8"), "a scanned invoice");
    // On a new PC that paper is named, and the other one comes.
    const scans = join(root, "new-pc");
    assert.deepEqual(bringScansBack(dump, [place.second], scans), ["7/3"]);
    assert.equal(readFileSync(join(scans, "7", "4"), "utf8"), "a packing list");
    // The paper on this PC cannot be read: the books and the other paper are saved all the same.
    rmSync(place.second, { recursive: true });
    mkdirSync(place.second);
    rmSync(join(place.scans, "7", "3"));
    mkdirSync(join(place.scans, "7", "3"));
    const next = saveBackup(dump, place, { now: new Date(2026, 2, 11, 20, 0, 0) });
    assert.match(next.secondError!, /could not be copied: 7\/3$/);
    assert.equal(next.secondAt, next.goodAt);
    assert.ok(existsSync(join(place.second, "container-files", "7", "4")));
  });

  it("keeps the good paper of this PC when its copy is damaged, and brings the one that is damaged here", async () => {
    const { place } = folders();
    const { withScan } = await books();
    const names = ["8-0a1b2c3d", "9-0a1b2c3d"];
    const dump = await seal({ ...withScan, export_container_files: names.map((stored_name) => ({ shipment_id: 7, stored_name })) });
    for (const [folder, texts] of [[place.scans, ["an invoice", ""]], [join(place.second, "container-files"), ["AN INVOICE", "a list"]]] as const) {
      mkdirSync(join(folder, "7"), { recursive: true });
      names.forEach((name, i) => writeFileSync(join(folder, "7", name), texts[i]!));
    }
    assert.deepEqual(bringScansBack(dump, [place.second], place.scans), []);
    assert.deepEqual(names.map((name) => readFileSync(join(place.scans, "7", name), "utf8")), ["an invoice", "a list"]);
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
    assert.ok(existsSync(join(place.folder, "erp-20260105-200000-to-20260101-before-restore.json.gz")));
  });
});
