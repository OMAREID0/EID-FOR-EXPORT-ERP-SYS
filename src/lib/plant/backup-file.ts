/**
 * Backup files. The books are written to the backups folder of this PC. With a second folder,
 * the file and the scanned papers are copied there too, then read back and checked. A cloud
 * program can watch that folder, or it can be a USB disk.
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { assertBackupChecksum, MOVEMENT_TABLES } from "./backup-tables.ts";
import { PlantError } from "./errors.ts";

type Dump = Record<string, unknown>;

export type BackupState = {
  /** When the books were last saved on this PC. */
  goodAt: string | null;
  /** Why the last try failed. */
  error: string | null;
  /** The same for the second folder. A disk that is not there today does not stop the copy on this PC. */
  secondAt?: string | null;
  secondError?: string | null;
  checksum: string | null;
  file: string | null;
};

const STATE_FILE = "last-backup.json";
/** Scans sit in the second folder under the same names as on this PC. */
const SCANS = "container-files";
/** erp-20260311-210000-to-20260310.json.gz: when it was saved, and the last day in the books. */
const NAME =
  /^erp-(\d{4})(\d{2})(\d{2})-?(\d{2})(\d{2})(\d{2})(-\d+)?(?:-to-(\d{4})(\d{2})(\d{2})|(-typed)|(-empty))?(-before-restore)?\.json(\.gz)?$/;
/** Every file of this many days is kept, and after that the last one of each month. */
const KEEP_DAYS = 30;

export function backupState(folder: string): BackupState {
  try {
    return JSON.parse(readFileSync(join(folder, STATE_FILE), "utf8")) as BackupState;
  } catch {
    return { goodAt: null, error: null, checksum: null, file: null };
  }
}

function keepState(folder: string, state: BackupState): BackupState {
  try {
    writeFileSync(join(folder, STATE_FILE), JSON.stringify(state, null, 2), "utf8");
  } catch (e) {
    // A full disk: the answer still says so.
    console.error("[plant] backup state:", e);
  }
  return state;
}

function stampOf(d: Date): string {
  const z = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`;
}

/** On Windows a virus scanner can hold a file for a moment after it was written. */
function renameWhenFree(from: string, to: string) {
  for (let tries = 1; ; tries += 1) {
    try {
      renameSync(from, to);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code ?? "";
      if (tries === 20 || !["EPERM", "EACCES", "EBUSY"].includes(code)) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
}

/** On the disk under another name first, so a power cut never leaves half a file that looks whole. */
function writeWhole(file: string, bytes: Buffer) {
  try {
    writeFileSync(`${file}.part`, bytes, { flush: true });
    renameWhenFree(`${file}.part`, file);
  } catch (e) {
    rmSync(`${file}.part`, { force: true });
    throw e;
  }
}

function parseBackup(bytes: Buffer): Dump {
  const zipped = bytes[0] === 0x1f && bytes[1] === 0x8b;
  const dump = JSON.parse((zipped ? gunzipSync(bytes) : bytes).toString("utf8")) as Dump;
  assertBackupChecksum(dump);
  return dump;
}

export type BackupFile = {
  name: string;
  at: string;
  size: number;
  /** The last day in the books. "" when nothing was posted yet, null when nobody typed anything, and left out by an older program. */
  until?: string | null;
};

function readName(name: string): Omit<BackupFile, "size"> {
  const m = NAME.exec(name)!;
  const until = m[8] ? `${m[8]}-${m[9]}-${m[10]}` : m[11] ? "" : m[12] ? null : undefined;
  return { name, at: `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6]}`, until };
}
/** Files of the same second are numbered: none, 1, 2. */
const turnOf = (name: string) => Number(NAME.exec(name)![7]?.slice(1) ?? 0);

/** The newest first, and empty books after all the others: nobody looks for those. */
export const newestFirst = (a: BackupFile, b: BackupFile) =>
  Number(a.until === null) - Number(b.until === null) || (a.at < b.at ? 1 : a.at > b.at ? -1 : turnOf(b.name) - turnOf(a.name));

/** The files in a folder. A folder that cannot be read has none. */
export function listBackupFiles(folder: string): BackupFile[] {
  if (!folder) return [];
  try {
    return readdirSync(folder)
      .filter((name) => NAME.test(name))
      .map((name) => ({ ...readName(name), size: statSync(join(folder, name)).size }))
      .sort(newestFirst);
  } catch {
    return [];
  }
}

/** The newest file that somebody typed something in, and that can be read. */
export function newestBooks(folder: string): BackupFile | null {
  const isWhole = (file: BackupFile) => {
    try {
      return Boolean(readBackupFile(folder, file.name));
    } catch {
      return false;
    }
  };
  return listBackupFiles(folder).find((file) => file.until !== null && isWhole(file)) ?? null;
}

/** Read a file of the backups folder and check its seal. */
export function readBackupFile(folder: string, name: string): Dump {
  if (!NAME.test(name)) throw new PlantError("VALIDATION", "This is not a backup file of the program.");
  try {
    return parseBackup(readFileSync(join(folder, name)));
  } catch (e) {
    if (e instanceof PlantError) throw e;
    throw new PlantError("BACKUP_CHECKSUM", "This backup file is damaged. Choose another one.");
  }
}

/** Only files this program wrote are touched, and never one made before a restore. */
function removeOldFiles(folder: string, now: Date) {
  const files = listBackupFiles(folder).filter((f) => !f.name.includes("before-restore"));
  const limit = new Date(now);
  limit.setDate(limit.getDate() - KEEP_DAYS);
  const oldest = `${stampOf(limit).slice(0, 4)}-${stampOf(limit).slice(4, 6)}-${stampOf(limit).slice(6, 8)}`;
  const months = new Set<string>();
  for (const { name, at } of files) {
    const lastOfMonth = !months.has(at.slice(0, 7));
    months.add(at.slice(0, 7));
    if (!lastOfMonth && at.slice(0, 10) < oldest) unlinkSync(join(folder, name));
  }
}

const holdsPaper = (file: string, paper: Buffer) => {
  try {
    return readFileSync(file).equals(paper);
  } catch {
    return false;
  }
};

/** Copy one paper and make sure the copy is the same. Another file under that name is kept aside. */
function copyScan(from: string, to: string, stamp: string) {
  const paper = readFileSync(from);
  if (existsSync(to)) {
    if (holdsPaper(to, paper)) return;
    renameWhenFree(to, `${to}.${stamp}`);
  }
  mkdirSync(dirname(to), { recursive: true });
  writeWhole(to, paper);
  if (!holdsPaper(to, paper)) throw new PlantError("BACKUP_COPY", `The copy of ${from} is not the same as the paper.`);
}

type ScanRow = { shipment_id: number; stored_name: string };
const scansOf = (dump: Dump) => (dump.export_container_files ?? []) as ScanRow[];

/**
 * Scans are never changed after they are saved, so the ones already copied are only looked at. One
 * that is only in the second folder comes back: the books were put back on a new PC without it.
 */
function copyNewScans(dump: Dump, from: string, to: string, stamp: string) {
  const lost: string[] = [];
  const failed: string[] = [];
  for (const row of scansOf(dump)) {
    const place = [String(row.shipment_id), row.stored_name] as const;
    const source = join(from, ...place);
    const target = join(to, ...place);
    try {
      if (!existsSync(source)) {
        if (existsSync(target)) copyScan(target, source, stamp);
        else lost.push(place.join("/"));
      } else if (!existsSync(target) || statSync(target).size !== statSync(source).size) {
        copyScan(source, target, stamp);
      }
    } catch (e) {
      // Without room the next one fails too.
      if ((e as NodeJS.ErrnoException).code === "ENOSPC") throw e;
      console.error("[plant] scanned paper:", e);
      failed.push(place.join("/"));
    }
  }
  return { lost, failed };
}

export type BackupPlace = {
  /** The backups folder of this PC. */
  folder: string;
  /** Empty when the owner did not choose one. */
  second: string;
  scans: string;
};

/** The last day with something posted, or nothing for empty books. */
function lastDay(dump: Dump): string {
  let last = "";
  for (const entry of dump.journal_entries as { doc_date: string }[]) if (entry.doc_date > last) last = entry.doc_date;
  return last;
}

/** A name, a price, a page that waits. New books hold only what the program brings. */
function isTyped(dump: Dump): boolean {
  const rows = (table: string) => (dump[table] ?? []) as Record<string, unknown>[];
  return (
    rows("company_settings").some((row) => row.opening_page != null) ||
    rows("dated_rates").some((row) => String(row.from_date) > "2000-01-01") ||
    MOVEMENT_TABLES.some((table) => table !== "company_settings" && table !== "bag_types" && rows(table).some((row) => !row.walk_in))
  );
}

/** Write the books into a folder, and read the file back. Returns its name. */
function writeBooks(dump: Dump, folder: string, stamp: string, ending = ""): string {
  const day = lastDay(dump);
  const turn = readdirSync(folder).filter((name) => NAME.test(name) && name.startsWith(`erp-${stamp}`)).length;
  const holds = day ? `-to-${day.replaceAll("-", "")}` : isTyped(dump) ? "-typed" : "-empty";
  const name = `erp-${stamp}${turn ? `-${turn}` : ""}${holds}${ending}.json.gz`;
  writeWhole(join(folder, name), gzipSync(JSON.stringify(dump)));
  if (readBackupFile(folder, name).checksum !== dump.checksum) {
    throw new PlantError("BACKUP_COPY", `The backup in ${folder} is not the same as the books.`);
  }
  return name;
}

/** What stopped a copy, in words he can act on. */
function whyNot(e: unknown, folder: string): string {
  const code = (e as NodeJS.ErrnoException | null)?.code ?? "";
  if (code === "ENOSPC") return new PlantError("BACKUP_FULL", `There is no room left in ${folder}. Make some room, then back up again.`).message;
  if (["EACCES", "EPERM", "EROFS"].includes(code)) {
    return new PlantError("BACKUP_FOLDER", `The program may not write in ${folder}. Choose another folder, or let it write there.`).message;
  }
  return e instanceof Error ? e.message : String(e);
}

/** Whether a folder already has these books in this file. */
function holds(folder: string, file: string | null, dump: Dump): boolean {
  if (!file || !existsSync(join(folder, file))) return false;
  try {
    return readBackupFile(folder, file).checksum === dump.checksum;
  } catch {
    return false;
  }
}

export type SaveOptions = {
  now?: Date;
  onlyIfChanged?: boolean;
  /** They were put back from a file a moment ago. */
  putBack?: boolean;
};

/**
 * Save the books on this PC, and then in the second folder. Each one is tried whatever happens
 * to the other. The answer says how it went, and Home shows it. When the books did not change
 * since the last good backup, that file is still the backup of today.
 */
export function saveBackup(
  dump: Dump,
  place: BackupPlace,
  options: SaveOptions = {},
): BackupState {
  const now = options.now ?? new Date();
  const old = backupState(place.folder);
  const saveIn = (folder: string) => {
    const file = options.onlyIfChanged && holds(folder, old.file, dump) ? old.file! : writeBooks(dump, folder, stampOf(now));
    removeOldFiles(folder, now);
    return file;
  };
  let state: BackupState = { ...old, error: null, secondAt: place.second ? (old.secondAt ?? null) : null, secondError: null };
  try {
    mkdirSync(place.folder, { recursive: true });
    state = { ...state, file: saveIn(place.folder), goodAt: now.toISOString(), checksum: String(dump.checksum) };
  } catch (e) {
    state.error = whyNot(e, place.folder);
  }
  if (place.second) {
    try {
      if (!existsSync(place.second)) throw new PlantError("BACKUP_FOLDER", `The second backup folder is not there: ${place.second}`);
      // A new PC: the books of the factory are in that folder, and nothing is posted here yet.
      if (!options.putBack && !old.secondAt && !lastDay(dump) && listBackupFiles(place.second).some((f) => f.until !== null)) {
        throw new PlantError("BACKUP_EMPTY", `The books here are still empty, so the files in ${place.second} were left as they are. To go on with them, restore one from the list.`);
      }
      saveIn(place.second);
      const { lost, failed } = copyNewScans(dump, place.scans, join(place.second, SCANS), stampOf(now));
      // The books are there. A paper that is lost for good must not look like a backup that never works.
      state.secondAt = now.toISOString();
      if (failed.length) throw new PlantError("BACKUP_SCANS", `Scanned papers could not be copied: ${failed.join(", ")}`);
      if (lost.length) throw new PlantError("BACKUP_SCANS", `Scanned papers are missing on this PC: ${lost.join(", ")}`);
    } catch (e) {
      state.secondError = whyNot(e, place.second);
    }
  }
  return keepState(place.folder, state);
}

/** The books that a restore is about to replace. Kept on this PC for good. */
export function saveBeforeRestore(dump: Dump, folder: string, now = new Date()): string {
  mkdirSync(folder, { recursive: true });
  return writeBooks(dump, folder, stampOf(now), "-before-restore");
}

/** Since version 11 every paper has a name that no other one gets. */
const isOwnName = (name: string) => /^\d+-[0-9a-f]{8}$/.test(name);
const isThere = (file: string) => existsSync(file) && statSync(file).size > 0;

/**
 * The scans of a restored file, from the folders that may have them. Returns the ones that are
 * nowhere. The books are back already, so a paper that cannot be read never stops this.
 */
export function bringScansBack(dump: Dump, folders: string[], scans: string, now = new Date()): string[] {
  const lost: string[] = [];
  for (const row of scansOf(dump)) {
    const place = [String(row.shipment_id), row.stored_name] as const;
    const target = join(scans, ...place);
    // The copy of a paper that is here can only be the same, or damaged.
    if (isOwnName(row.stored_name) && isThere(target)) continue;
    for (const source of folders.map((folder) => join(folder, SCANS, ...place)).filter((file) => existsSync(file))) {
      try {
        copyScan(source, target, stampOf(now));
        break;
      } catch (e) {
        console.error("[plant] scanned paper:", e);
      }
    }
    if (!existsSync(target)) lost.push(place.join("/"));
  }
  return lost;
}
