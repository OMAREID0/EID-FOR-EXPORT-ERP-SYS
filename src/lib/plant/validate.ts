import { PlantError } from "./errors.ts";
import { parseKg } from "./decimal.ts";
import type { Q } from "./posting-core.ts";

/** Bag catalog: at least two unicode letters. */
export function assertBagName(name: string) {
  const letters = String(name ?? "")
    .normalize("NFKC")
    .replace(/[^\p{L}]/gu, "");
  if (letters.length < 2) {
    throw new PlantError("VALIDATION", "Bag name must contain at least two letters.", 400);
  }
}

export function assertBagWeightKg(weightKg: string) {
  const kg = parseKg(weightKg);
  if (kg < parseKg("1")) {
    throw new PlantError("VALIDATION", "Bag weight must be at least 1 kg.", 400);
  }
}

export async function assertCanChangeRole(q: Q, userId: string, newRole: string) {
  if (newRole === "Admin") return;
  const target = (await q<{ role: string }>(`select role from plant_staff where user_id = $1`, [userId]))[0];
  if (target?.role !== "Admin") return;
  const admins = (await q<{ n: number }>(
    `select count(*)::int as n from plant_staff where role = 'Admin' and is_active`,
  ))[0];
  if ((admins?.n ?? 0) <= 1) {
    throw new PlantError("FORBIDDEN", "Cannot demote the last Admin.", 403);
  }
}
