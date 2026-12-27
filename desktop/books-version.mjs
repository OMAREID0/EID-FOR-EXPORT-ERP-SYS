/**
 * Which version of the program opened the books last. A new version changes the tables when it
 * starts, and the one before it cannot read them after that. So the books folder is copied first.
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Inside the books folder, so a copy that is put back brings its own version with it. */
const VERSION_FILE = "program-version.txt";
const COPIES = "before-upgrade";
const KEEP = 2;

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

function stamp(now) {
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
    // Half a copy, from a time the power went.
    for (const name of readdirSync(place)) if (name.endsWith(".part")) rmSync(join(place, name), { recursive: true, force: true });
    copy = join(place, `${stamp(now)}-${before ?? "older"}-to-${version}`);
    cpSync(plant, `${copy}.part`, { recursive: true });
    renameSync(`${copy}.part`, copy);
    for (const name of readdirSync(place).sort().slice(0, -KEEP)) rmSync(join(place, name), { recursive: true, force: true });
  }
  mkdirSync(plant, { recursive: true });
  writeFileSync(join(plant, VERSION_FILE), `${version}\n`, "utf8");
  return copy;
}
