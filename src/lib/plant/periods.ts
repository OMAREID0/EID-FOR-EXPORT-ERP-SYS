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

/** Reject postings into a period that exists and is closed.
 * A date with no period row is allowed: historical plant dates predate the period table. */
export async function assertPeriodOpen(q: Q, docDate: string): Promise<void> {
  const period = await findPeriodForDate(q, docDate);
  if (!period) return;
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
