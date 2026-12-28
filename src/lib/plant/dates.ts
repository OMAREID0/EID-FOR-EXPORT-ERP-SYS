import { PlantError } from "./errors.ts";

/** Local calendar day. Not UTC. */
export function localTodayISO(now = new Date()): string {
  const z = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${z(now.getMonth() + 1)}-${z(now.getDate())}`;
}

export function daysBefore(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

export const laterOf = (a: string, b: string) => (a > b ? a : b);

export function addYearsISO(iso: string, years: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const targetY = (y ?? 0) + years;
  const last = new Date(targetY, m ?? 1, 0).getDate();
  const day = Math.min(d ?? 1, last);
  const z = (n: number) => String(n).padStart(2, "0");
  return `${targetY}-${z(m ?? 1)}-${z(day)}`;
}

/** Reject a document date after local today, and a date more than one year ahead. */
export function assertDocumentDate(docDate: string, today = localTodayISO()): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(docDate)) {
    throw new PlantError("FUTURE_DATE", "Document date is not a calendar day.");
  }
  const [y, m, d] = docDate.split("-").map(Number);
  const probe = new Date(y!, (m ?? 1) - 1, d);
  if (probe.getFullYear() !== y || probe.getMonth() !== (m ?? 1) - 1 || probe.getDate() !== d) {
    throw new PlantError("FUTURE_DATE", "Document date is not a calendar day.");
  }
  if (docDate > addYearsISO(today, 1)) {
    throw new PlantError("FUTURE_DATE", "Document date is more than one year ahead.");
  }
  if (docDate > today) {
    throw new PlantError("FUTURE_DATE", "Document date is after today.");
  }
}
