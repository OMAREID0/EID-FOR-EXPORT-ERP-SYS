/**
 * Backup files. The books are written to the backups folder of this PC. With a second folder,
 * the file and the scanned papers are copied there too, then read back and checked. A cloud
 * program can watch that folder, or it can be a USB disk.
 */
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { assertBackupChecksum } from "./backup-tables.ts";
import { PlantError } from "./errors.ts";

type Dump = Record<string, unknown>;

export type BackupState = {
  /** When everything was last saved in every folder. */
  goodAt: string | null;
  /** Why the last try failed. */
  error: string | null;
  checksum: string | null;
  file: string | null;
};

const STATE_FILE = "last-backup.json";
/** Scans sit in the second folder under the same names as on this PC. */
const SCANS = "container-files";
const NAME = /^erp-(\d{4})(\d{2})(\d{2})-?(\d{2})(\d{2})(\d{2})(-\d+)?(-before-restore)?\.json(\.gz)?$/;
/** Every file of this many days is kept, and after that the last one of each month. */
const KEEP_DAYS = 30;

const hashOf = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");

export function backupState(folder: string): BackupState {
  try {
    return JSON.parse(readFileSync(join(folder, STATE_FILE), "utf8")) as BackupState;
  } catch {
    return { goodAt: null, error: null, checksum: null, file: null };
  }
}

function keepState(folder: string, state: BackupState): BackupState {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, STATE_FILE), JSON.stringify(state, null, 2), "utf8");
  return state;
}

function stampOf(d: Date): string {
  const z = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`;
}

/** Written under another name first, so a power cut never leaves half a file that looks whole. */
function writeWhole(file: string, bytes: Buffer) {
  writeFileSync(`${file}.part`, bytes);
  renameSync(`${file}.part`, file);
}

function parseBackup(bytes: Buffer): Dump {
  const zipped = bytes[0] === 0x1f && bytes[1] === 0x8b;
  const dump = JSON.parse((zipped ? gunzipSync(bytes) : bytes).toString("utf8")) as Dump;
  assertBackupChecksum(dump);
  return dump;
}

export type BackupFile = { name: string; at: string; size: number };

const timeOf = (name: string) => {
  const m = NAME.exec(name)!;
  return `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6]}`;
};

/** The files in a folder, the newest first. */
export function listBackupFiles(folder: string): BackupFile[] {
  if (!folder || !existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((name) => NAME.test(name))
    .map((name) => ({ name, at: timeOf(name), size: statSync(join(folder, name)).size }))
    .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.name < b.name ? 1 : -1));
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

/** Copy one file and make sure the copy is the same. Another file under that name is kept aside. */
function copyScan(from: string, to: string, stamp: string) {
  if (existsSync(to)) {
    if (statSync(to).size === statSync(from).size && hashOf(to) === hashOf(from)) return;
    renameSync(to, `${to}.${stamp}`);
  }
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(from, to);
  if (hashOf(to) !== hashOf(from)) throw new PlantError("BACKUP_COPY", `The copy of ${from} is not the same as the paper.`);
}

type ScanRow = { shipment_id: number; stored_name: string };
const scansOf = (dump: Dump) => (dump.export_container_files ?? []) as ScanRow[];

/** Scans are never changed after they are saved, so the ones already copied are only looked at. */
function copyNewScans(dump: Dump, from: string, to: string, stamp: string): string[] {
  const lost: string[] = [];
  for (const row of scansOf(dump)) {
    const place = [String(row.shipment_id), row.stored_name] as const;
    const source = join(from, ...place);
    const target = join(to, ...place);
    if (!existsSync(source)) {
      if (!existsSync(target)) lost.push(place.join("/"));
    } else if (!existsSync(target) || statSync(target).size !== statSync(source).size) {
      copyScan(source, target, stamp);
    }
  }
  return lost;
}

export type BackupPlace = {
  /** The backups folder of this PC. */
  folder: string;
  /** Empty when the owner did not choose one. */
  second: string;
  scans: string;
};

/** Write the books into each folder, and read every copy back. Returns the name of the file. */
function writeBooks(dump: Dump, folders: string[], stamp: string, ending = ""): string {
  const taken = (name: string) => folders.some((folder) => existsSync(join(folder, name)));
  let name = `erp-${stamp}${ending}.json.gz`;
  for (let n = 1; taken(name); n += 1) name = `erp-${stamp}-${n}${ending}.json.gz`;
  const bytes = gzipSync(JSON.stringify(dump));
  for (const folder of folders) {
    writeWhole(join(folder, name), bytes);
    if (readBackupFile(folder, name).checksum !== dump.checksum) {
      throw new PlantError("BACKUP_COPY", `The backup in ${folder} is not the same as the books.`);
    }
  }
  return name;
}

/**
 * Save the books. The answer says how it went, and Home shows it. When the books did not change
 * since the last good backup, that file is still the backup of today.
 */
export function saveBackup(
  dump: Dump,
  place: BackupPlace,
  options: { now?: Date; onlyIfChanged?: boolean } = {},
): BackupState {
  const now = options.now ?? new Date();
  const old = backupState(place.folder);
  const folders = [place.folder, place.second].filter(Boolean);
  try {
    mkdirSync(place.folder, { recursive: true });
    if (place.second && !existsSync(place.second)) {
      throw new PlantError("BACKUP_FOLDER", `The second backup folder is not there: ${place.second}`);
    }
    const same = old.file != null && old.checksum === dump.checksum && folders.every((f) => existsSync(join(f, old.file!)));
    const file = options.onlyIfChanged && same ? old.file! : writeBooks(dump, folders, stampOf(now));
    if (place.second) {
      const lost = copyNewScans(dump, place.scans, join(place.second, SCANS), stampOf(now));
      if (lost.length) throw new PlantError("BACKUP_SCANS", `Scanned papers are missing on this PC: ${lost.join(", ")}`);
    }
    for (const folder of folders) removeOldFiles(folder, now);
    return keepState(place.folder, { goodAt: now.toISOString(), error: null, checksum: String(dump.checksum), file });
  } catch (e) {
    return keepState(place.folder, { ...old, error: e instanceof Error ? e.message : String(e) });
  }
}

/** The books that a restore is about to replace. Kept on this PC for good. */
export function saveBeforeRestore(dump: Dump, folder: string, now = new Date()): string {
  mkdirSync(folder, { recursive: true });
  return writeBooks(dump, [folder], stampOf(now), "-before-restore");
}

/** The scans of a restored file, from the folder it was in. Returns the ones that are nowhere. */
export function bringScansBack(dump: Dump, folder: string, scans: string, now = new Date()): string[] {
  const lost: string[] = [];
  for (const row of scansOf(dump)) {
    const place = [String(row.shipment_id), row.stored_name] as const;
    const source = join(folder, SCANS, ...place);
    if (existsSync(source)) copyScan(source, join(scans, ...place), stampOf(now));
    else if (!existsSync(join(scans, ...place))) lost.push(place.join("/"));
  }
  return lost;
}
