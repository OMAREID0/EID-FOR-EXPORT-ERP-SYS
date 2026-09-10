import { mkdirSync } from "node:fs";
import { join } from "node:path";

/** PLANT_DEMO=1 → in-memory PGLite and reseed on empty books. */
export function isPlantDemo(): boolean {
  return (process.env.PLANT_DEMO ?? "").trim() === "1";
}

/**
 * File store for the plant books. Undefined means in-memory (demo).
 * Default: {cwd}/Data/plant  (Windows plant PC: next to the app).
 */
export function plantDataDir(): string | undefined {
  if (isPlantDemo()) return undefined;
  const custom = process.env.PLANT_DATA_DIR?.trim();
  if (custom) return custom;
  return join(process.cwd(), "Data", "plant");
}

export function ensurePlantDataDir(): string | undefined {
  const dir = plantDataDir();
  if (dir) mkdirSync(dir, { recursive: true });
  return dir;
}
