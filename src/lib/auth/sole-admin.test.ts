import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { closedAuthDecision, loginToEmail, SOLE_ADMIN_EMAIL, SOLE_ADMIN_USERNAME } from "./sole-admin.ts";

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
});
