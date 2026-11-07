import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { noteSignInFailure, noteSignInSuccess, signInRetryMs } from "./sign-in-lockout.ts";

describe("sign-in lockout", () => {
  it("locks after five failures and clears on success", () => {
    const key = "lock-test";
    const start = 1_700_000_000_000;
    for (let i = 0; i < 4; i++) noteSignInFailure(key, start + i);
    assert.equal(signInRetryMs(key, start + 4), 0);
    noteSignInFailure(key, start + 5);
    assert.ok(signInRetryMs(key, start + 5) > 0);
    noteSignInSuccess(key);
    assert.equal(signInRetryMs(key, start + 6), 0);
  });
});
