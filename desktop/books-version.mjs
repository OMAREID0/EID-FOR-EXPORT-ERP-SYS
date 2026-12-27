/**
 * Which version of the program opened the books last. A new version changes the tables when it
 * starts, and the one before it cannot read them after that. So the books folder is copied first.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Inside the books folder, so a copy that is put back brings its own version with it. */
const VERSION_FILE = "program-version.txt";
const COPIES = "before-upgrade";
const KEEP = 2;
/** Written last, so a copy without it is half a copy. Windows may refuse to rename a folder that a virus scanner reads. */
const WHOLE = "copy-is-whole.txt";

/** @param {string} plant the books folder */
export function versionOfBooks(plant) {
  try {
    return readFileSync(join(plant, VERSION_FILE), "utf8").trim() || null;
  } catch {
    return null;
  }
}

const parts = (version) => version.split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0);

/** True when the books were opened by a later program than this one. */
export function isOlderThanBooks(plant, version) {
  const books = parts(versionOfBooks(plant) ?? "0");
  const program = parts(version);
  for (let i = 0; i < 3; i += 1) {
    const step = (books[i] ?? 0) - (program[i] ?? 0);
    if (step !== 0) return step > 0;
  }
  return false;
}

function remove(folder) {
  try {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    /* it is tried again before the next version */
  }
}

/**
 * Not with cpSync: on Windows it reads the name of a folder in an old alphabet, and the program of a
 * user with an Arabic name ended there without a word.
 */
function copyFolder(from, to) {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const copy = entry.isDirectory() ? copyFolder : copyFileSync;
    copy(join(from, entry.name), join(to, entry.name));
  }
}

/** 20261227-200000, in the time of this PC. */
export function stamp(now) {
  const z = (n) => String(n).padStart(2, "0");
  return `${now.getFullYear()}${z(now.getMonth() + 1)}${z(now.getDate())}-${z(now.getHours())}${z(now.getMinutes())}${z(now.getSeconds())}`;
}

/**
 * Copies the books before this version opens them for the first time, and keeps the last two copies.
 * The books must not be open. Returns the folder of the copy, or null when there was nothing to copy.
 * @param {{ root: string, plant: string, version: string, now?: Date }} opts
 */
export function copyBeforeUpgrade({ root, plant, version, now = new Date() }) {
  const before = versionOfBooks(plant);
  if (before === version) return null;
  let copy = null;
  if (existsSync(join(plant, "PG_VERSION"))) {
    const place = join(root, COPIES);
    mkdirSync(place, { recursive: true });
    for (const name of readdirSync(place)) if (!existsSync(join(place, name, WHOLE))) remove(join(place, name));
    copy = join(place, `${stamp(now)}-${before ?? "older"}-to-${version}`);
    copyFolder(plant, copy);
    writeFileSync(join(copy, WHOLE), "");
    for (const name of readdirSync(place).sort().slice(0, -KEEP)) remove(join(place, name));
  }
  mkdirSync(plant, { recursive: true });
  writeFileSync(join(plant, VERSION_FILE), `${version}\n`, "utf8");
  return copy;
}
