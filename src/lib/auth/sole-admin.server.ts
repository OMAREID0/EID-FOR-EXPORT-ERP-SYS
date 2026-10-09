/**
 * Server-only. Creates the single admin and retires every other login.
 * An existing credential keeps its hash. The first password is read from the environment.
 */
import { getSql } from "../db";
import { syncSoleAdmin } from "./sole-admin-credential.ts";

let pending: Promise<void> | null = null;

export function ensureSoleAdmin(): Promise<void> {
  pending ??= run().catch((err) => {
    pending = null;
    throw err;
  });
  return pending;
}

async function run(): Promise<void> {
  const sql = await getSql();
  await syncSoleAdmin(sql, process.env.PLANT_ADMIN_PASSWORD);
}
