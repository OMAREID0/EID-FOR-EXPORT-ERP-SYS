/**
 * eid erp data-dir resolution (desktop + persist.ts).
 * Live books never live inside the .exe.
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const APP_FOLDER = "PlantLedger";
export const APP_ID = "com.plantledger.app";
export const PRODUCT_NAME = "eid erp";
export const DESKTOP_PORT = 17321;

/** @param {NodeJS.ProcessEnv} [env] */
export function isDesktopMode(env = process.env) {
  return (env.PLANT_DESKTOP ?? "").trim() === "1" || Boolean(process.versions?.electron);
}

/**
 * @param {string} dir
 * @param {(p: string) => boolean} [exists]
 */
export function isPortableLock(dir, exists = (p) => existsSync(String(p))) {
  if (!dir) return false;
  // Windows hides the .txt that a new text file has behind its name.
  return ["portable.lock", "portable.lock.txt", "PlantLedger.portable", "FactoryERP.portable"].some((name) => exists(join(dir, name)));
}

export function exeDir(env = process.env) {
  const portable = env.PORTABLE_EXECUTABLE_DIR?.trim();
  if (portable) return portable;
  const set = env.PLANT_EXE_DIR?.trim();
  if (set) return set;
  if (env.ELECTRON_RUN_AS_NODE === "1" && process.execPath) {
    return dirname(process.execPath);
  }
  return process.cwd();
}

/**
 * Root that holds plant/ (PGLite), container-files/, backups/, logs/.
 * Default install: %AppData%\\PlantLedger
 * Portable: <exeDir>\\data  when portable.lock sits next to the exe.
 * Dev/preview (not desktop): {cwd}/Data — unchanged.
 * @param {{
 *   env?: NodeJS.ProcessEnv,
 *   cwd?: string,
 *   home?: string,
 *   platform?: NodeJS.Platform,
 *   exists?: (p: string) => boolean,
 *   packaged?: boolean,
 * }} [opts]
 */
export function resolvePlantRoot({
  env = process.env,
  cwd = process.cwd(),
  home = homedir(),
  platform = process.platform,
  exists = (p) => existsSync(String(p)),
  packaged = false,
} = {}) {
  const override = env.PLANT_ROOT?.trim();
  if (override) return override;

  const exe = exeDir(env);
  if (isPortableLock(exe, exists) || env.PLANT_PORTABLE?.trim() === "1") {
    return join(exe, "data");
  }

  if (isDesktopMode(env) || packaged) {
    if (platform === "win32") {
      const roaming = env.APPDATA?.trim() || join(home, "AppData", "Roaming");
      return join(roaming, APP_FOLDER);
    }
    if (platform === "darwin") {
      return join(home, "Library", "Application Support", APP_FOLDER);
    }
    const xdg = env.XDG_DATA_HOME?.trim() || join(home, ".local", "share");
    return join(xdg, APP_FOLDER);
  }

  return join(cwd, "Data");
}

/** @param {Parameters<typeof resolvePlantRoot>[0]} [opts] */
export function plantPaths(opts) {
  const root = resolvePlantRoot(opts);
  return {
    root,
    plant: join(root, "plant"),
    files: join(root, "container-files"),
    backups: join(root, "backups"),
    logs: join(root, "logs"),
    lock: join(root, "plant.lock"),
    config: join(root, "config.json"),
  };
}
