/**
 * Server-only. Creates the single admin and retires every other login.
 * An existing credential keeps its hash. The first password is the environment
 * value, or the plant default when that was not set on this boot.
 */
import { getSql } from "../db";
import { syncSoleAdmin } from "./sole-admin-credential.ts";

/** Used only when PLANT_ADMIN_PASSWORD is unset and no credential exists yet. */
const PLANT_DEFAULT_ADMIN_SECRET = "818088";

let pending: Promise<void> | null = null;

export function ensureSoleAdmin(): Promise<void> {
  pending ??= run().catch((err) => {
    pending = null;
    throw err;
  });
  return pending;
}

function firstAdminSecret(): string {
  const fromEnv = process.env.PLANT_ADMIN_PASSWORD?.trim();
  return fromEnv || PLANT_DEFAULT_ADMIN_SECRET;
}

async function run(): Promise<void> {
  const sql = await getSql();
  await syncSoleAdmin(sql, firstAdminSecret());
}
