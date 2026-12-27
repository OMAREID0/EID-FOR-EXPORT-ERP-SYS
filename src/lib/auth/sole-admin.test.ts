import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { closedAuthDecision, loginToEmail, SOLE_ADMIN_EMAIL, SOLE_ADMIN_USERNAME } from "./sole-admin.ts";
import { isPassword, setPassword, syncSoleAdmin } from "./sole-admin-credential.ts";

describe("sole admin login", () => {
  it("accepts the username and the internal address", () => {
    assert.equal(loginToEmail("0m-ar"), SOLE_ADMIN_EMAIL);
    assert.equal(loginToEmail(" 0M-AR "), SOLE_ADMIN_EMAIL);
    assert.equal(loginToEmail(SOLE_ADMIN_EMAIL), SOLE_ADMIN_EMAIL);
    assert.equal(loginToEmail("someone@else.com"), null);
    assert.equal(SOLE_ADMIN_USERNAME, "0m-ar");
  });

  it("closes sign-up, oauth, and every other account", () => {
    assert.equal(closedAuthDecision("/api/auth/sign-up/email", null)?.status, 403);
    assert.equal(closedAuthDecision("/api/auth/sign-in/oauth2", null)?.status, 403);
    assert.equal(closedAuthDecision("/api/auth/callback/google", null)?.status, 403);
    assert.equal(closedAuthDecision("/api/auth/request-password-reset", null)?.status, 403);
    assert.equal(
      closedAuthDecision("/api/auth/sign-in/email", { email: "sales@plant.local" })?.status,
      403,
    );
    assert.equal(closedAuthDecision("/api/auth/sign-in/email", { email: "0m-ar" }), null);
    assert.equal(closedAuthDecision("/api/auth/sign-in/email", { email: SOLE_ADMIN_EMAIL }), null);
    assert.equal(closedAuthDecision("/api/auth/get-session", null), null);
  });

  it("keeps an existing password hash and reads the initial password from the environment", async () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
    const pg = new PGlite();
    await pg.waitReady;
    await pg.exec(readFileSync(join(root, "migrations/0001_auth.sql"), "utf8"));
    await pg.exec(readFileSync(join(root, "migrations/0002_plant_schema.sql"), "utf8"));
    const sql = {
      query: async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => {
        const r = await pg.query(text, params);
        return r.rows as T[];
      },
    };
    await assert.rejects(() => syncSoleAdmin(sql, undefined), /PLANT_ADMIN_PASSWORD/);
    await syncSoleAdmin(sql, "first-secret");
    const first = (
      await sql.query<{ password: string }>(`select password from "account" where "providerId" = 'credential'`)
    )[0]!;
    await syncSoleAdmin(sql, "second-secret");
    const second = (
      await sql.query<{ password: string }>(`select password from "account" where "providerId" = 'credential'`)
    )[0]!;
    assert.equal(second.password, first.password);
    assert.ok(first.password);
    assert.equal(first.password.includes("first-secret"), false);
    const src = readFileSync(join(root, "src/lib/auth/sole-admin.server.ts"), "utf8");
    assert.equal(src.includes("password ="), false);
    for (const file of ["src/lib/auth/sole-admin.server.ts", "startup.sh"]) {
      assert.equal(readFileSync(join(root, file), "utf8").includes("818088"), false, file);
    }

    // The owner's own password takes the place of the first one, and a restart leaves it alone.
    assert.deepEqual([await isPassword(sql, "first-secret"), await isPassword(sql, "wrong-secret")], [true, false]);
    await assert.rejects(() => setPassword(sql, "short"), /8 letters or digits/);
    await setPassword(sql, "my own words");
    await syncSoleAdmin(sql, "second-secret");
    assert.deepEqual([await isPassword(sql, "first-secret"), await isPassword(sql, "my own words")], [false, true]);
  });
});
