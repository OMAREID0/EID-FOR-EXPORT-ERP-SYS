import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { isDesktopMode, plantPaths } from "../../../desktop/data-dir.mjs";

/** PLANT_DEMO=1 → in-memory PGLite and reseed on empty books. */
export function isPlantDemo(): boolean {
  return (process.env.PLANT_DEMO ?? "").trim() === "1";
}

/** PLANT_GO_LIVE=1 → do not load the March 2026 demo on an empty plant folder. */
export function isPlantGoLive(): boolean {
  return (process.env.PLANT_GO_LIVE ?? "").trim() === "1";
}

/** The version of the program: from the desktop window, or from npm. */
export function appVersion(): string {
  return process.env.PLANT_VERSION ?? process.env.npm_package_version ?? "";
}

export function isPlantDesktop(): boolean {
  return isDesktopMode();
}

export function plantRootDir(): string {
  return plantPaths().root;
}

/**
 * File store for the plant books. Undefined means in-memory (demo).
 * Dev/preview: {cwd}/Data/plant
 * Desktop: %AppData%/PlantLedger/plant  (or ./data/plant when portable.lock sits next to the exe)
 * Override: PLANT_DATA_DIR (the plant/ folder itself) or PLANT_ROOT.
 */
export function plantDataDir(): string | undefined {
  if (isPlantDemo()) return undefined;
  const custom = process.env.PLANT_DATA_DIR?.trim();
  if (custom) return custom;
  return plantPaths().plant;
}

/** Demo mode gets its own scans folder. "Zero all books" deletes that folder, so it must
 * never be the real one, even when the desktop program passes the real path. */
export function plantFilesDir(): string {
  if (isPlantDemo()) return join(tmpdir(), `plant-demo-files-${process.pid}`);
  const custom = process.env.PLANT_FILES_DIR?.trim();
  if (custom) return custom;
  const plant = process.env.PLANT_DATA_DIR?.trim();
  if (plant) return join(dirname(plant), "container-files");
  return plantPaths().files;
}

export function plantBackupsDir(): string {
  return plantPaths().backups;
}

export function ensurePlantDataDir(): string | undefined {
  const dir = plantDataDir();
  if (dir) mkdirSync(dir, { recursive: true });
  const files = plantFilesDir();
  mkdirSync(files, { recursive: true });
  if (isPlantDesktop()) {
    mkdirSync(plantBackupsDir(), { recursive: true });
    mkdirSync(plantPaths().logs, { recursive: true });
  }
  return dir;
}

/**
 * The desktop window started this server. When the window is gone, however it ended, the server
 * ends too: left alone it would keep the books open, and the next window could not open them.
 */
export function endWithWindow(): void {
  const window = Number(process.env.PLANT_WINDOW_PID);
  if (!window) return;
  setInterval(() => {
    try {
      process.kill(window, 0);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ESRCH") process.exit(0);
    }
  }, 1000).unref();
}
