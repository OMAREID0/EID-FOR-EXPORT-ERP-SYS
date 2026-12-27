/** Makes the backups of the running program, one at a time. */
import { existsSync } from "node:fs";
import {
  type BackupFile,
  bringScansBack,
  type BackupPlace,
  type BackupState,
  backupState,
  listBackupFiles,
  newestBooks,
  readBackupFile,
  saveBackup,
  type SaveOptions,
  saveBeforeRestore,
} from "./backup-file";
import { backupBooks, restoreBooks } from "./backup-tables";
import { PlantError } from "./errors";
import { runStructuralChecks } from "./invariants";
import { emptyBooks } from "./opening-stock";
import { isPlantDemo, plantBackupsDir, plantFilesDir } from "./persist";
import { ensureCurrentMonths } from "./periods";
import type { Q } from "./posting-core";
import { getQ, withTx } from "./tx";
import { tidyBooks } from "@/lib/db";

let last: Promise<unknown> = Promise.resolve();

let faults: Promise<string[]> | null = null;
/** The checks that fail, looked at once after each start. A disk can lose something in a power cut although the program asks it not to. */
export function booksFaults(): Promise<string[]> {
  faults ??= getQ()
    .then(async (q) => (await runStructuralChecks(q)).filter((check) => !check.ok).map((check) => check.id))
    .catch((e) => {
      faults = null;
      throw e;
    });
  return faults;
}

async function secondFolder(q: Q): Promise<string> {
  const rows = await q<{ f: string }>(`select backup_folder_2 as f from company_settings where id = 1`);
  return rows[0]?.f.trim() ?? "";
}

export function runBackup(options: SaveOptions = {}): Promise<BackupState> {
  const next = last.then(async () => {
    const { dump, second } = await withTx(async (q) => ({ dump: await backupBooks(q), second: await secondFolder(q) }));
    const state = saveBackup(dump, { folder: plantBackupsDir(), second, scans: plantFilesDir() }, options);
    await tidyBooks();
    return state;
  });
  last = next.catch(() => undefined);
  return next;
}

/** After a posted day and a closed month. The owner does not wait for it, and Home shows how it went. */
export function backupSoon() {
  if (isPlantDemo()) return;
  void runBackup({ onlyIfChanged: true }).catch((e) => console.error("[plant] backup", e));
}

export async function currentBackup(): Promise<{ state: BackupState; place: BackupPlace }> {
  const second = await secondFolder(await getQ());
  const folder = plantBackupsDir();
  return { state: backupState(folder), place: { folder, second, scans: plantFilesDir() } };
}

/**
 * Put the books of a backup file in place of the ones here, which are saved first. The second
 * folder chosen on this PC stays: the file may come from another one. The books that are back get
 * their own copy at once, here and in the second folder. Returns lost scans.
 */
export async function restoreFrom(dump: Record<string, unknown>, folder: string | null): Promise<string[]> {
  await last;
  const { place } = await currentBackup();
  let { second } = place;
  await withTx(async (q) => {
    saveBeforeRestore(await backupBooks(q), place.folder);
    await restoreBooks(q, dump);
    // New books have none yet. Then it is the one of the file, when that folder is here.
    const inFile = await secondFolder(q);
    if (!second && existsSync(inFile)) second = inFile;
    await q(`update company_settings set backup_folder_2 = $1 where id = 1`, [second]);
    // An older file does not have the months since.
    await ensureCurrentMonths(q);
  });
  faults = null;
  const lost = bringScansBack(dump, [folder ?? "", second].filter(Boolean), place.scans);
  await runBackup({ onlyIfChanged: true, putBack: true }).catch((e) => console.error("[plant] backup", e));
  return lost;
}

/**
 * Empty the books after a test. They are saved first, and the file is kept for good. Their scanned
 * papers stay where they are, for the day that file is put back. Returns its name.
 */
export async function emptyAfterBackup(userId: string): Promise<string> {
  await last;
  const { place } = await currentBackup();
  const file = await withTx(async (q) => {
    const saved = saveBeforeRestore(await backupBooks(q), place.folder);
    await emptyBooks(q, userId);
    return saved;
  });
  faults = null;
  await tidyBooks();
  return file;
}

/** What can be put in the place of books that do not open. */
export const lastBooks = (): BackupFile | null => newestBooks(plantBackupsDir());

/** Books that a power cut damaged: the last backup, or the one before it when that is refused. Returns the one it was. */
export async function putLastBack(): Promise<BackupFile> {
  const { place } = await currentBackup();
  let why: unknown = new PlantError("NOT_FOUND", "There is no backup on this PC.", 404);
  for (const file of listBackupFiles(place.folder)) {
    if (file.until === null) continue;
    try {
      await restoreFrom(readBackupFile(place.folder, file.name), place.folder);
      return file;
    } catch (e) {
      console.error(`[plant] backup ${file.name}:`, e);
      why = e;
    }
  }
  throw why;
}

export function openBackup(place: BackupPlace, where: "first" | "second", name: string) {
  const folder = where === "first" ? place.folder : place.second;
  return { dump: readBackupFile(folder, name), folder };
}
