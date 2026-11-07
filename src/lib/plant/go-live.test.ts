import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { seedDemoIfNeeded } from "./seed.ts";

describe("go-live flag", () => {
  it("skips the March demo when PLANT_GO_LIVE=1", async () => {
    const prev = process.env.PLANT_GO_LIVE;
    process.env.PLANT_GO_LIVE = "1";
    try {
      const pg = new PGlite();
      await pg.waitReady;
      await pg.exec(`create table company_settings (id int primary key, demo_seeded boolean not null default false)`);
      await pg.exec(`insert into company_settings (id, demo_seeded) values (1, false)`);
      const q = async <T>(text: string, params: unknown[] = []) => {
        const r = await pg.query(text, params);
        return r.rows as T[];
      };
      assert.equal(await seedDemoIfNeeded(q), false);
      const row = (await q<{ demo_seeded: boolean }>(`select demo_seeded from company_settings`))[0]!;
      assert.equal(row.demo_seeded, true);
    } finally {
      if (prev === undefined) delete process.env.PLANT_GO_LIVE;
      else process.env.PLANT_GO_LIVE = prev;
    }
  });
});
