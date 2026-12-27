import { randomUUID } from "node:crypto";
import { hashPassword, verifyPassword } from "better-auth/crypto";
import { PlantError } from "../plant/errors.ts";
import { SOLE_ADMIN_EMAIL, SOLE_ADMIN_USERNAME } from "./sole-admin.ts";

type Sql = {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
};

/**
 * Create the sole admin once. An existing credential keeps its password hash.
 * The initial password is the PLANT_ADMIN_PASSWORD environment value. It is not logged.
 */
export async function syncSoleAdmin(sql: Sql, password: string | undefined): Promise<void> {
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

  const account = await sql.query<{ id: string; password: string | null }>(
    `select id, password from "account" where "userId" = $1 and "providerId" = 'credential'`,
    [id],
  );
  if (!account[0]) {
    if (!password) {
      throw new Error("PLANT_ADMIN_PASSWORD is required before the first admin is created.");
    }
    const hash = await hashPassword(password);
    await sql.query(
      `insert into "account" (id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt")
       values ($1, $2, 'credential', $3, $4, now(), now())`,
      [randomUUID(), SOLE_ADMIN_EMAIL, id, hash],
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

const OWN_LOGIN = `"providerId" = 'credential' and "userId" = (select id from "user" where lower(email) = $1)`;

/** A new password for the one account. */
export async function setPassword(sql: Sql, password: string): Promise<void> {
  if (password.length < 8) throw new PlantError("VALIDATION", "Choose a password of 8 letters or digits at least.");
  await sql.query(`update "account" set password = $2, "updatedAt" = now() where ${OWN_LOGIN}`, [
    SOLE_ADMIN_EMAIL,
    await hashPassword(password),
  ]);
}

export async function isPassword(sql: Sql, password: string): Promise<boolean> {
  const [login] = await sql.query<{ password: string | null }>(`select password from "account" where ${OWN_LOGIN}`, [SOLE_ADMIN_EMAIL]);
  return login?.password != null && (await verifyPassword({ hash: login.password, password }));
}
