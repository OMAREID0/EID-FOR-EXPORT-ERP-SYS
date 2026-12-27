import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { copyBeforeUpgrade, isOlderThanBooks, versionOfBooks } from "../desktop/books-version.mjs";

function folder() {
  const root = mkdtempSync(join(tmpdir(), "plant-version-"));
  const plant = join(root, "plant");
  return { root, plant, books: (text) => { mkdirSync(join(plant, "base"), { recursive: true }); writeFileSync(join(plant, "PG_VERSION"), "17"); writeFileSync(join(plant, "base", "1"), text); } };
}
const at = (day) => new Date(2026, 11, day, 20, 0, 0);

describe("a new version of the program", () => {
  it("copies the books once, before it opens them", () => {
    const { root, plant, books } = folder();
    // Books of the program before 11, which did not write its version down.
    books("old tables");
    const copy = copyBeforeUpgrade({ root, plant, version: "11.0.0", now: at(27) });
    assert.equal(copy, join(root, "before-upgrade", "20261227-200000-older-to-11.0.0"));
    assert.equal(readFileSync(join(copy, "base", "1"), "utf8"), "old tables");
    assert.equal(versionOfBooks(plant), "11.0.0");
    // The copy can be put back: it has no version, as before.
    assert.equal(versionOfBooks(copy), null);
    books("new tables");
    assert.equal(copyBeforeUpgrade({ root, plant, version: "11.0.0", now: at(28) }), null);
    assert.equal(readFileSync(join(copy, "base", "1"), "utf8"), "old tables");
  });

  it("copies nothing on a new PC, and remembers its version", () => {
    const { root, plant } = folder();
    assert.equal(copyBeforeUpgrade({ root, plant, version: "11.0.0" }), null);
    assert.equal(existsSync(join(root, "before-upgrade")), false);
    assert.equal(versionOfBooks(plant), "11.0.0");
  });

  it("keeps the last two copies, and clears half a copy away", () => {
    const { root, plant, books } = folder();
    books("tables");
    for (const [n, version] of ["11.0.0", "11.1.0", "11.2.0"].entries()) {
      copyBeforeUpgrade({ root, plant, version, now: at(10 + n) });
      mkdirSync(join(root, "before-upgrade", "20991231-half"));
    }
    copyBeforeUpgrade({ root, plant, version: "12.0.0", now: at(20) });
    assert.deepEqual(readdirSync(join(root, "before-upgrade")), ["20261212-200000-11.1.0-to-11.2.0", "20261220-200000-11.2.0-to-12.0.0"]);
  });

  it("knows when it is older than the books", () => {
    const { root, plant, books } = folder();
    books("tables");
    assert.equal(isOlderThanBooks(plant, "10.1.0"), false);
    copyBeforeUpgrade({ root, plant, version: "11.2.0" });
    assert.deepEqual(["10.9.9", "11.1.9", "11.2.0", "11.10.0", "12.0.0"].map((v) => isOlderThanBooks(plant, v)), [true, true, false, false, false]);
  });
});
