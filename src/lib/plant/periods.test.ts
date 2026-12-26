import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { assertPeriodOpen, closePeriod, reopenPeriod } from "./periods.ts";
import { PlantError } from "./errors.ts";

async function setup() {
  const db = new PGlite();
  await db.exec(`
    create table fiscal_years (
      id serial primary key,
      code text not null unique,
      start_date date not null,
      end_date date not null,
      status text not null default 'Open'
    );
    create table fiscal_periods (
      id serial primary key,
      fiscal_year_id integer not null,
      code text not null,
      start_date date not null,
      end_date date not null,
      status text not null default 'Open',
      closed_at_utc timestamptz,
      closed_by text,
      reopen_reason text
    );
    create table audit_log (
      id serial primary key,
      utc timestamptz not null default now(),
      user_id text not null,
      entity text not null,
      entity_id text not null,
      action text not null,
      before_json text,
      after_json text,
      reason text
    );
    insert into fiscal_years (code, start_date, end_date) values ('FY2026', '2026-01-01', '2026-12-31');
    insert into fiscal_periods (fiscal_year_id, code, start_date, end_date, status)
    values (1, '2026-03', '2026-03-01', '2026-03-31', 'Open');
  `);
  const q = async <T>(text: string, params?: unknown[]) => {
    const r = await db.query(text, params);
    return r.rows as T[];
  };
  return { q, db };
}

describe("fiscal periods", () => {
  it("allows posting in an open period", async () => {
    const { q } = await setup();
    await assertPeriodOpen(q, "2026-03-15");
  });

  it("rejects posting in a soft-closed period", async () => {
    const { q } = await setup();
    await closePeriod(q, { periodId: 1, mode: "SoftClosed", closedBy: "admin" });
    await assert.rejects(
      () => assertPeriodOpen(q, "2026-03-15"),
      (err: unknown) => err instanceof PlantError && err.code === "PERIOD_SOFT_CLOSED",
    );
  });

  it("rejects posting in a hard-closed period", async () => {
    const { q } = await setup();
    await closePeriod(q, { periodId: 1, mode: "HardClosed", closedBy: "admin" });
    await assert.rejects(
      () => assertPeriodOpen(q, "2026-03-15"),
      (err: unknown) => err instanceof PlantError && err.code === "PERIOD_HARD_CLOSED",
    );
  });

  it("refuses a date before the first month, such as a mistyped year", async () => {
    const { q } = await setup();
    await assert.rejects(
      () => assertPeriodOpen(q, "2025-12-31"),
      (err: unknown) => err instanceof PlantError && err.code === "BEFORE_FIRST_MONTH",
    );
  });

  it("creates the months that follow the last ones", async () => {
    const { q } = await setup();
    await assertPeriodOpen(q, "2027-02-01");
    const n = await q<{ n: number }>(`select count(*)::int as n from fiscal_periods where code like '2027-%'`);
    assert.equal(n[0]!.n, 12);
  });

  it("reopen restores posting", async () => {
    const { q } = await setup();
    await closePeriod(q, { periodId: 1, mode: "SoftClosed", closedBy: "admin" });
    await reopenPeriod(q, { periodId: 1, reopenedBy: "admin", reason: "Correction needed" });
    await assertPeriodOpen(q, "2026-03-15");
  });
});
