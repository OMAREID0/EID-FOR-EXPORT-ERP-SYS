import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assertPeriodOpen, closePeriod } from "./periods.ts";
import { assertRefused, makeTestDb } from "./test-db.ts";

async function march() {
  const { q } = await makeTestDb();
  const [period] = await q<{ id: number }>(`select id from fiscal_periods where code = '2026-03'`);
  return { q, id: period!.id };
}

describe("fiscal periods", () => {
  it("allows posting in an open period", async () => {
    const { q } = await march();
    await assertPeriodOpen(q, "2026-03-15");
  });

  it("rejects posting in a closed month, and closing it again", async () => {
    const { q, id } = await march();
    await closePeriod(q, { periodId: id, closedBy: "admin" });
    await assertRefused(q, () => assertPeriodOpen(q, "2026-03-15"), "PERIOD_HARD_CLOSED");
    await assertRefused(q, () => closePeriod(q, { periodId: id, closedBy: "admin" }), "ALREADY_CLOSED");
  });

  it("refuses a date before the first month, such as a mistyped year", async () => {
    const { q } = await march();
    const [first] = await q<{ day: string }>(`select (min(start_date) - 1)::text as day from fiscal_periods`);
    await assertRefused(q, () => assertPeriodOpen(q, first!.day.slice(0, 10)), "BEFORE_FIRST_MONTH");
  });

  it("creates the months that follow the last ones", async () => {
    const { q } = await march();
    const [last] = await q<{ year: number }>(`select extract(year from max(end_date))::int as year from fiscal_periods`);
    await assertPeriodOpen(q, `${last!.year + 1}-02-01`);
    const n = await q<{ n: number }>(`select count(*)::int as n from fiscal_periods where code like $1`, [`${last!.year + 1}-%`]);
    assert.equal(n[0]!.n, 12);
  });
});
