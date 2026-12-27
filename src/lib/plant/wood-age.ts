import { PlantError } from "./errors.ts";
import type { Lang } from "./i18n.ts";

export const AGE_INPUT_UNITS = ["NOW", "DAYS", "WEEKS", "MONTHS"] as const;
export type AgeInputUnit = (typeof AGE_INPUT_UNITS)[number];

export type CutAgeIn = {
  receiptDate: string;
  unit: AgeInputUnit | string;
  value?: number | null;
  adminOverride?: boolean;
};

export type CutAge = {
  unit: AgeInputUnit;
  value: number;
  cutDate: string;
  ageDaysAtReceipt: number;
  coercedToNow: boolean;
};

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;
const MAX_MONTHS = 120;

export function parseIsoDate(iso: string): { y: number; m: number; d: number } {
  const m = ISO.exec((iso ?? "").slice(0, 10));
  if (!m) throw new PlantError("INVALID_DATE", "Date must be YYYY-MM-DD.");
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo)) {
    throw new PlantError("INVALID_DATE", "Date is not a valid calendar day.");
  }
  return { y, m: mo, d };
}

export function formatIsoDate(y: number, m: number, d: number): string {
  const sign = y < 0 ? "-" : "";
  const yy = String(Math.abs(y)).padStart(4, "0");
  return `${sign}${yy}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export function isLeap(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

export function daysInMonth(y: number, m: number): number {
  return [0, 31, isLeap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m] ?? 0;
}

function utcDay(iso: string): number {
  const { y, m, d } = parseIsoDate(iso);
  return Math.floor(Date.UTC(y, m - 1, d) / 86400000);
}

export function daysBetween(fromIso: string, toIso: string): number {
  return utcDay(toIso) - utcDay(fromIso);
}

export function addDaysIso(iso: string, delta: number): string {
  const t = utcDay(iso) + delta;
  return new Date(t * 86400000).toISOString().slice(0, 10);
}

/** Calendar months with last-day clamp. addMonthsIso("2026-03-31", -1) → 2026-02-28. */
export function addMonthsIso(iso: string, deltaMonths: number): string {
  const { y, m, d } = parseIsoDate(iso);
  const idx = y * 12 + (m - 1) + deltaMonths;
  // JS `%` keeps the sign of the dividend, so a negative idx must not use it.
  const ny = Math.floor(idx / 12);
  const nm = idx - ny * 12 + 1;
  const nd = Math.min(d, daysInMonth(ny, nm));
  return formatIsoDate(ny, nm, nd);
}

export function ageDaysNow(cutDate: string, today: string): number {
  return Math.max(0, daysBetween(cutDate, today));
}

export const AGE_BUCKETS = [
  { id: "0-7", min: 0, max: 7 },
  { id: "8-30", min: 8, max: 30 },
  { id: "31-90", min: 31, max: 90 },
  { id: "91-180", min: 91, max: 180 },
  { id: "181-365", min: 181, max: 365 },
  { id: ">365", min: 366, max: Number.POSITIVE_INFINITY },
] as const;

export function ageBucket(days: number): string {
  const d = Math.max(0, days);
  const b = AGE_BUCKETS.find((x) => d >= x.min && d <= x.max);
  return b?.id ?? ">365";
}

/** From the cut date to today, as "2 months 5 days" or "شهران و5 أيام". */
export function formatCalendarAge(cutDate: string, today: string, lang: Lang = "en"): string {
  const days = ageDaysNow(cutDate, today);
  if (days === 0) return lang === "ar" ? "اليوم" : "0 days";
  const { y, m, d } = parseIsoDate(today);
  const c = parseIsoDate(cutDate);
  let dd = d - c.d;
  let mm = m - c.m;
  let yy = y - c.y;
  if (dd < 0) {
    mm -= 1;
    const pm = m === 1 ? 12 : m - 1;
    const py = m === 1 ? y - 1 : y;
    dd += daysInMonth(py, pm);
  }
  if (mm < 0) {
    yy -= 1;
    mm += 12;
  }
  const parts = [
    { n: yy, en: "year", ar: ["سنة", "سنتان", "سنوات", "سنة"] },
    { n: mm, en: "month", ar: ["شهر", "شهران", "شهور", "شهرًا"] },
    { n: dd, en: "day", ar: ["يوم", "يومان", "أيام", "يومًا"] },
  ].filter((part) => part.n > 0);
  if (lang === "en") return parts.map(({ n, en }) => `${n} ${en}${n === 1 ? "" : "s"}`).join(" ");
  return parts.map(({ n, ar }) => (n === 1 ? ar[0] : n === 2 ? ar[1] : `${n} ${n <= 10 ? ar[2] : ar[3]}`)).join(" و");
}

export function normalizeCutAge(input: CutAgeIn): CutAge {
  const receiptDate = (input.receiptDate ?? "").slice(0, 10);
  parseIsoDate(receiptDate);
  const rawUnit = String(input.unit ?? "NOW").toUpperCase();
  if (!(AGE_INPUT_UNITS as readonly string[]).includes(rawUnit)) {
    throw new PlantError("INVALID_AGE", "Age unit must be Now, Days, Weeks, or Months.");
  }
  let unit = rawUnit as AgeInputUnit;
  const raw = input.value;
  if (raw != null && (!Number.isInteger(raw) || !Number.isFinite(raw))) {
    throw new PlantError("INVALID_AGE", "Age must be a whole number.");
  }
  if (raw != null && raw < 0) {
    throw new PlantError("INVALID_AGE", "Age cannot be negative.");
  }
  let value = raw == null || Number.isNaN(raw) ? 0 : raw;
  let coercedToNow = false;

  if (unit === "NOW") {
    value = 0;
  } else if (value === 0) {
    unit = "NOW";
    coercedToNow = true;
  }

  let cutDate: string;
  let ageDaysAtReceipt: number;
  if (unit === "NOW") {
    cutDate = receiptDate;
    ageDaysAtReceipt = 0;
  } else if (unit === "DAYS") {
    ageDaysAtReceipt = value;
    cutDate = addDaysIso(receiptDate, -value);
  } else if (unit === "WEEKS") {
    ageDaysAtReceipt = value * 7;
    cutDate = addDaysIso(receiptDate, -value * 7);
  } else {
    cutDate = addMonthsIso(receiptDate, -value);
    ageDaysAtReceipt = daysBetween(cutDate, receiptDate);
  }

  if (cutDate > receiptDate) {
    throw new PlantError("INVALID_AGE", "Cut date cannot be after the receipt date.");
  }
  const earliest = addMonthsIso(receiptDate, -MAX_MONTHS);
  if (cutDate < earliest && !input.adminOverride) {
    throw new PlantError("AGE_TOO_OLD", "Cut date is more than 10 years before receipt.");
  }
  return { unit, value, cutDate, ageDaysAtReceipt, coercedToNow };
}
