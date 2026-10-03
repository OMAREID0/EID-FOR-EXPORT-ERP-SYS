/**
 * Server-only. Creates the single admin and retires every other login.
 * The password lives here so the sign-in screen never ships it.
 */
import { randomUUID } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { getSql } from "../db";
import { SOLE_ADMIN_EMAIL, SOLE_ADMIN_USERNAME } from "./sole-admin";

const SOLE_ADMIN_PASSWORD = "818088";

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
  const hash = await hashPassword(SOLE_ADMIN_PASSWORD);
  const existing = await sql.query<{ id: string }>(
    `select id from "user" where lower(email) = $1`,
    [SOLE_ADMIN_EMAIL],
  );
  let id = existing[0]?.id;
  if (!id) {
    id = randomUUID();
    await sql.query(
      `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
       values ($1, $2, $3, true, now(), now())`,
      [id, SOLE_ADMIN_USERNAME, SOLE_ADMIN_EMAIL],
    );
  } else {
    await sql.query(
      `update "user" set name = $2, "emailVerified" = true, "updatedAt" = now() where id = $1`,
      [id, SOLE_ADMIN_USERNAME],
    );
  }

  const account = await sql.query<{ id: string }>(
    `select id from "account" where "userId" = $1 and "providerId" = 'credential'`,
    [id],
  );
  if (!account[0]) {
    await sql.query(
      `insert into "account" (id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt")
       values ($1, $2, 'credential', $3, $4, now(), now())`,
      [randomUUID(), SOLE_ADMIN_EMAIL, id, hash],
    );
  } else {
    await sql.query(
      `update "account" set password = $2, "accountId" = $3, "updatedAt" = now() where id = $1`,
      [account[0].id, hash, SOLE_ADMIN_EMAIL],
    );
  }

  await sql.query(
    `insert into plant_staff (user_id, display_name, email, role, language, is_active)
     values ($1, $2, $3, 'Admin', 'en', true)
     on conflict (user_id) do update set
       display_name = excluded.display_name,
       email = excluded.email,
       role = 'Admin',
       is_active = true`,
    [id, SOLE_ADMIN_USERNAME, SOLE_ADMIN_EMAIL],
  );
  await sql.query(`update plant_staff set is_active = false where user_id <> $1`, [id]);
  await sql.query(`delete from "session" where "userId" <> $1`, [id]);
}
