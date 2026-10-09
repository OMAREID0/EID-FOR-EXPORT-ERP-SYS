import assert from "node:assert/strict";
import { closeSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { acquirePlantLock } from "../desktop/file-lock.mjs";

describe("plant.lock", () => {
  it("replaces a dead pid and refuses a live one", () => {
    const dir = mkdtempSync(join(tmpdir(), "plant-lock-"));
    const lock = join(dir, "plant.lock");
    try {
      const first = acquirePlantLock(lock);
      assert.ok(first != null);
      assert.equal(readFileSync(lock, "utf8").trim(), String(process.pid));
      assert.equal(acquirePlantLock(lock), null);
      assert.equal(readFileSync(lock, "utf8").trim(), String(process.pid));
      closeSync(first);
      writeFileSync(lock, "2147483646");
      const replaced = acquirePlantLock(lock);
      assert.ok(replaced != null);
      assert.equal(readFileSync(lock, "utf8").trim(), String(process.pid));
      closeSync(replaced);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
