/** A power cut: only the files that the engine asked for are on the disk, and nothing else it wrote. And a disk that fails. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs, { copyFileSync, cpSync, mkdtempSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

/** Called with every file that is asked for, by its number. */
let asked: (file: number) => void = () => {};
const { fsyncSync } = fs;
fs.fsyncSync = (file) => {
  fsyncSync(file);
  asked(file);
};
syncBuiltinESMExports();
const { openBooks } = await import("./open-books.ts");

describe("books on the disk", () => {
  it("still hold every posted line after a power cut", { skip: !fs.existsSync("/proc/self/fd") }, async () => {
    const root = mkdtempSync(join(tmpdir(), "plant-cut-"));
    const [folder, disk] = [join(root, "books"), join(root, "disk")];
    const books = await openBooks(folder);
    await books.exec("create table lines (n int primary key, words text); checkpoint");
    cpSync(folder, disk, { recursive: true });
    const names: string[] = [];
    asked = (file) => {
      const name = fs.readlinkSync(`/proc/self/fd/${file}`).slice(folder.length + 1);
      names.push(name);
      copyFileSync(join(folder, name), join(disk, name));
    };
    const post = (n: number) => books.query("insert into lines select g, repeat('charcoal ', 100) from generate_series($1::int, $1::int + 99) g", [n * 100]);
    for (let n = 0; n < 5; n += 1) await post(n);
    assert.ok(names.length >= 5 && names.every((name) => name.startsWith("pg_wal")), "each posting waits for the journal");
    await books.exec("update lines set words = 'x'; checkpoint");
    for (let n = 5; n < 8; n += 1) await post(n);
    asked = () => {};
    // Cut here: the books were not closed.
    const after = await openBooks(disk);
    const { rows } = await after.query("select count(*)::int as lines, count(*) filter (where words = 'x')::int as changed from lines");
    assert.deepEqual(rows, [{ lines: 800, changed: 500 }]);
    await after.close();
    await books.close();
  });

  it("end the program when the disk refuses, and are whole at the next start", async () => {
    const folder = join(mkdtempSync(join(tmpdir(), "plant-disk-")), "books");
    const books = await openBooks(folder);
    await books.exec("create table lines (n int)");
    await books.close();
    // An engine that goes on after this turns in a circle for ever.
    const program = `
      import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module";
      const { fsyncSync } = fs; let broken = false;
      fs.fsyncSync = (file) => { if (broken) throw Object.assign(new Error("i/o error"), { code: "EIO" }); fsyncSync(file); };
      syncBuiltinESMExports();
      const { openBooks } = await import(${JSON.stringify(new URL("./open-books.ts", import.meta.url).href)});
      const books = await openBooks(${JSON.stringify(folder)});
      await books.exec("insert into lines values (1)");
      broken = true;
      await books.exec("insert into lines values (2)").catch(() => undefined);
      await books.query("select 1");
      process.exit(0);`;
    const ran = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "--input-type=module", "-e", program], { encoding: "utf8", timeout: 60_000 });
    assert.equal(ran.status, 1, ran.stderr);
    assert.match(ran.stderr, /the disk refused .*pg_wal/);
    const again = await openBooks(folder);
    const { rows } = await again.query<{ n: number }>("select min(n) as n from lines");
    assert.deepEqual(rows, [{ n: 1 }]);
    await again.close();
  });
});
