import { PlantError } from "./errors.ts";
import type { Q } from "./posting-core.ts";

export type PeriodStatus = "Open" | "SoftClosed" | "HardClosed";

export type FiscalPeriod = {
  id: number;
  code: string;
  start_date: string;
  end_date: string;
  status: PeriodStatus;
};

export async function findPeriodForDate(q: Q, docDate: string): Promise<FiscalPeriod | null> {
  const rows = await q<FiscalPeriod>(
    `select id, code, start_date::text, end_date::text, status
     from fiscal_periods
     where $1::date between start_date and end_date
     limit 1`,
    [docDate],
  );
  return rows[0] ?? null;
}

/** Create the twelve months of a year when they are missing. New months start open. */
export async function ensureFiscalYear(q: Q, year: number): Promise<void> {
  if (!Number.isInteger(year) || year < 2000 || year > 2100) return;
  const code = `FY${year}`;
  await q(
    `insert into fiscal_years (code, start_date, end_date)
     select $1::text, make_date($2::int, 1, 1), make_date($2::int, 12, 31)
     where not exists (select 1 from fiscal_years where code = $1::text)`,
    [code, year],
  );
  await q(
    `insert into fiscal_periods (fiscal_year_id, code, start_date, end_date)
     select fy.id, to_char(m, 'YYYY-MM'), m::date, (m + interval '1 month - 1 day')::date
       from fiscal_years fy,
            generate_series(make_date($2::int, 1, 1)::timestamp, make_date($2::int, 12, 1)::timestamp, interval '1 month') m
      where fy.code = $1::text
        and not exists (select 1 from fiscal_periods p where p.start_date = m::date)`,
    [code, year],
  );
}

/** Months always follow on from the last year there is, with no gap. */
async function openYearsThrough(q: Q, year: number): Promise<void> {
  const last = await q<{ y: number | null }>(
    `select extract(year from max(end_date))::int as y from fiscal_periods`,
  );
  for (let y = (last[0]?.y ?? year - 1) + 1; y <= year; y += 1) await ensureFiscalYear(q, y);
}

/** Make sure today's month exists, so it can be closed later. */
export async function ensureCurrentMonths(q: Q, today = new Date()): Promise<void> {
  await openYearsThrough(q, today.getFullYear());
}

/** Reject postings into a closed month, and into a year before the books began. */
export async function assertPeriodOpen(q: Q, docDate: string): Promise<void> {
  const period = await findPeriodForDate(q, docDate);
  if (!period) {
    const first = await q<{ d: string | null }>(
      `select min(start_date)::text as d from fiscal_periods`,
    );
    if (first[0]?.d && docDate < first[0].d) {
      throw new PlantError(
        "BEFORE_FIRST_MONTH",
        `${docDate} is before the first month of these books (${first[0].d.slice(0, 7)}). Check the year.`,
      );
    }
    const year = Number(docDate.slice(0, 4));
    await openYearsThrough(q, year);
    await ensureFiscalYear(q, year);
    return;
  }
  if (period.status === "HardClosed") {
    throw new PlantError(
      "PERIOD_HARD_CLOSED",
      `Period ${period.code} is hard-closed. Posting is not allowed.`,
    );
  }
  if (period.status === "SoftClosed") {
    throw new PlantError(
      "PERIOD_SOFT_CLOSED",
      `Period ${period.code} is soft-closed. Posting requires a period reopen.`,
    );
  }
}

/**
 * The day a correction is posted. The date of the document itself while its month is open.
 * After that, the first day of the oldest open month, and the entry remembers which date it corrects.
 */
export async function correctionDay(
  q: Q,
  docDate: string,
): Promise<{ date: string; correctsOn: string | null }> {
  const period = await findPeriodForDate(q, docDate);
  if (!period || period.status === "Open") return { date: docDate, correctsOn: null };
  const open = await q<{ d: string }>(
    `select start_date::text as d from fiscal_periods
      where status = 'Open' and start_date > $1::date order by start_date limit 1`,
    [period.end_date],
  );
  if (!open[0]) throw new PlantError("PERIOD_HARD_CLOSED", "There is no open month to post the correction in.");
  return { date: open[0].d.slice(0, 10), correctsOn: docDate };
}

export async function closePeriod(
  q: Q,
  args: { periodId: number; mode: "SoftClosed" | "HardClosed"; closedBy: string },
): Promise<void> {
  const rows = await q<{ id: number; status: string }>(
    `select id, status from fiscal_periods where id = $1`,
    [args.periodId],
  );
  if (!rows[0]) throw new PlantError("NOT_FOUND", "Period not found.", 404);
  if (rows[0].status === "HardClosed") {
    throw new PlantError("ALREADY_CLOSED", "Period is already hard-closed.");
  }
  await q(
    `update fiscal_periods
     set status = $2, closed_at_utc = now(), closed_by = $3
     where id = $1`,
    [args.periodId, args.mode, args.closedBy],
  );
  await q(
    `insert into audit_log (user_id, entity, entity_id, action, after_json)
     values ($1, 'FiscalPeriod', $2, 'Close', $3)`,
    [args.closedBy, String(args.periodId), JSON.stringify({ mode: args.mode })],
  );
}

export async function reopenPeriod(
  q: Q,
  args: { periodId: number; reopenedBy: string; reason: string },
): Promise<void> {
  if (!args.reason.trim()) {
    throw new PlantError("REASON_REQUIRED", "A reason is required to reopen a period.");
  }
  const rows = await q<{ id: number; status: string }>(
    `select id, status from fiscal_periods where id = $1`,
    [args.periodId],
  );
  if (!rows[0]) throw new PlantError("NOT_FOUND", "Period not found.", 404);
  if (rows[0].status === "Open") {
    throw new PlantError("ALREADY_OPEN", "Period is already open.");
  }
  await q(
    `update fiscal_periods
     set status = 'Open', reopen_reason = $2, closed_at_utc = null, closed_by = null
     where id = $1`,
    [args.periodId, args.reason],
  );
  await q(
    `insert into audit_log (user_id, entity, entity_id, action, reason, after_json)
     values ($1, 'FiscalPeriod', $2, 'Reopen', $3, $4)`,
    [args.reopenedBy, String(args.periodId), args.reason, JSON.stringify({ status: "Open" })],
  );
}
