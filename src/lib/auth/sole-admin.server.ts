/**
 * Server-only. Creates the single admin and retires every other login.
 * An existing credential keeps its hash. The first secret is PLANT_ADMIN_PASSWORD
 * or a random value written once into the data folder (admin.secret). It is not in source.
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dbSource, getSql } from "../db";
import { PlantError } from "../plant/errors";
import { isPlantDemo, plantDataDir } from "../plant/persist";
import { isPassword, setPassword, syncSoleAdmin } from "./sole-admin-credential.ts";

let pending: Promise<void> | null = null;

export function ensureSoleAdmin(): Promise<void> {
  pending ??= run().catch((err) => {
    pending = null;
    throw err;
  });
  return pending;
}

function secretPath(): string {
  const dir = plantDataDir() ?? join(process.cwd(), "Data");
  mkdirSync(dir, { recursive: true });
  return join(dir, "admin.secret");
}

function readSavedSecret(): string | undefined {
  const file = secretPath();
  if (!existsSync(file)) return undefined;
  const saved = readFileSync(file, "utf8").trim();
  return saved || undefined;
}

function writeSavedSecret(value: string): void {
  writeFileSync(secretPath(), `${value}\n`, { mode: 0o600 });
  console.info("[auth] first admin secret written to the data folder (admin.secret). It is not logged.");
}

async function run(): Promise<void> {
  const sql = await getSql();
  const fromEnv = process.env.PLANT_ADMIN_PASSWORD?.trim();
  const known = fromEnv || readSavedSecret();
  try {
    await syncSoleAdmin(sql, known);
  } catch (err) {
    if (known || !(err instanceof Error) || !err.message.includes("PLANT_ADMIN_PASSWORD")) throw err;
    const created = randomBytes(18).toString("base64url");
    writeSavedSecret(created);
    await syncSoleAdmin(sql, created);
  }
}

/**
 * The first secret was made by the program, and nobody knows it. While its file is in the data
 * folder, whoever opens the program on this PC chooses his own. That is also the way back after a
 * forgotten password: put an empty admin.secret in the folder.
 */
export async function needsFirstPassword(): Promise<boolean> {
  if (isPlantDemo() || dbSource !== "pglite" || process.env.PLANT_ADMIN_PASSWORD?.trim()) return false;
  await ensureSoleAdmin();
  return existsSync(secretPath());
}

export async function chooseFirstPassword(chosen: string): Promise<void> {
  if (!(await needsFirstPassword())) throw new PlantError("FORBIDDEN", "The password was chosen already. Sign in with it.", 403);
  await setPassword(await getSql(), chosen);
  rmSync(secretPath());
}

export async function changePassword(current: string, chosen: string): Promise<void> {
  const sql = await getSql();
  if (!(await isPassword(sql, current))) throw new PlantError("FORBIDDEN", "The password now is not right.", 403);
  await setPassword(sql, chosen);
  rmSync(secretPath(), { force: true });
}
