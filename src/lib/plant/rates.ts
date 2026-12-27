/** Prices and rates that change over time. Each has the first day it counts from. */
import { type Cents, divAway, formatKg, formatRate6, parseKg, parseRate6 } from "./decimal.ts";
import { assertDocumentDate } from "./dates.ts";
import { PlantError } from "./errors.ts";
import { type Q, audit, one } from "./posting-core.ts";

export const RATE_KINDS = ["MarketPrice", "Overhead", "AdminShare", "Tax", "GradeValue", "BankFee"] as const;
export type RateKind = (typeof RATE_KINDS)[number];

const PERCENTS: readonly RateKind[] = ["AdminShare", "Tax", "BankFee"];

/** The market price of one bag depends on the species and the listed bag size. */
export function marketKey(speciesCode: string, bagKg: string): string {
  return `${speciesCode}:${formatKg(parseKg(bagKg))}`;
}

/** The rate in force on a day, or null when none was set yet. */
export async function rateOn(q: Q, kind: RateKind, key: string, date: string): Promise<string | null> {
  const rows = await q<{ value: string }>(
    `select value::text as value from dated_rates
      where kind = $1 and key = $2 and from_date <= $3::date
      order by from_date desc limit 1`,
    [kind, key, date],
  );
  return rows[0]?.value ?? null;
}

/** Set a rate from a day on. Typing the same day again replaces it. */
export async function saveRate(
  q: Q,
  args: { kind: RateKind; key: string; fromDate: string; value: string; createdBy: string },
) {
  assertDocumentDate(args.fromDate);
  if (!RATE_KINDS.includes(args.kind)) throw new PlantError("VALIDATION", "Unknown rate.");
  const value = parseRate6(args.value.trim());
  if (value < 0n) throw new PlantError("INVALID_AMOUNT", "A rate cannot be negative.");
  if (args.kind === "MarketPrice" && value === 0n) {
    throw new PlantError("INVALID_AMOUNT", "A market price must be above zero.");
  }
  if (PERCENTS.includes(args.kind) && value > 100_000_000n) {
    throw new PlantError("INVALID_AMOUNT", "A percent cannot be above 100.");
  }
  const row = await one<{ id: number }>(
    q,
    `insert into dated_rates (kind, key, from_date, value, created_by) values ($1,$2,$3,$4,$5)
     on conflict (kind, key, from_date) do update set value = excluded.value, created_by = excluded.created_by
     returning id`,
    [args.kind, args.key, args.fromDate, formatRate6(value), args.createdBy],
  );
  await audit(q, args.createdBy, "Rate", row.id, "Save", null, {
    kind: args.kind,
    key: args.key,
    fromDate: args.fromDate,
    value: formatRate6(value),
  });
  return { id: row.id };
}

/** Closed runs keep the rates they used, so removing one never changes them. */
export async function deleteRate(q: Q, args: { id: number; createdBy: string }) {
  const last = await q<{ key: string }>(
    `select r.key from dated_rates r where r.id = $1 and r.kind = 'GradeValue'
        and not exists (select 1 from dated_rates o where o.kind = r.kind and o.key = r.key and o.id <> r.id)`,
    [args.id],
  );
  if (last[0]) {
    throw new PlantError("VALIDATION", "Every grade needs a value to share the cost of sorting. Change it instead.");
  }
  const row = await one<{ kind: string; key: string; from_date: string; value: string }>(
    q,
    `delete from dated_rates where id = $1 returning kind, key, from_date::text as from_date, value::text as value`,
    [args.id],
  );
  await audit(q, args.createdBy, "Rate", args.id, "Delete", row, null);
}

/** amount × percent, half away from zero. */
export function percentOf(amount: Cents, percent: string): Cents {
  return divAway(amount * parseRate6(percent), 100_000_000n);
}

/** Tons (4 decimals) or bags (3 decimals) times a rate in EGP. */
export function timesRate(quantity: bigint, decimals: number, rate: string): Cents {
  return divAway(quantity * parseRate6(rate), 10n ** BigInt(decimals + 4));
}
