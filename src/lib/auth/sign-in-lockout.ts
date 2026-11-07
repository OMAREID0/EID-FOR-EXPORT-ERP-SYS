/** Small delay lock after repeated failed sign-ins. In memory, per process. */

const WINDOW_MS = 15 * 60 * 1000;
const LOCK_STEP_MS = 2_000;
const LIMIT = 5;

type Row = { n: number; last: number; lockedUntil: number };

const rows = new Map<string, Row>();

export function signInRetryMs(key: string, now = Date.now()): number {
  const row = rows.get(key);
  if (!row) return 0;
  if (now - row.last > WINDOW_MS) return 0;
  return Math.max(0, row.lockedUntil - now);
}

export function noteSignInFailure(key: string, now = Date.now()): void {
  const prev = rows.get(key);
  const fresh = !prev || now - prev.last > WINDOW_MS;
  const n = fresh ? 1 : prev.n + 1;
  const extra = n >= LIMIT ? LOCK_STEP_MS * (n - LIMIT + 1) : 0;
  rows.set(key, { n, last: now, lockedUntil: extra ? now + extra : 0 });
}

export function noteSignInSuccess(key: string): void {
  rows.delete(key);
}
