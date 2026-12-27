/** What a container needs: bags, net weight, and the kilograms of each sorted grade. */
import { type Kg3, parseKg } from "./decimal.ts";
import { PlantError } from "./errors.ts";

export type PackLineIn = { packSizeKg: string; bags: number; gradeId: number };

export type ContainerPlan = {
  packBags: number;
  netKg: Kg3;
  byGrade: { gradeId: number; kg: Kg3 }[];
};

export function planContainer(lines: PackLineIn[]): ContainerPlan {
  if (!lines.length) throw new PlantError("NO_LOADS", "Container needs at least one pack line.");
  const byGrade = new Map<number, Kg3>();
  let packBags = 0;
  let netKg: Kg3 = 0n;
  for (const line of lines) {
    if (!Number.isInteger(line.bags) || line.bags < 1) {
      throw new PlantError("INVALID_QTY", "Pack bags must be at least 1.");
    }
    const size = parseKg(line.packSizeKg);
    if (size <= 0n) throw new PlantError("INVALID_QTY", "Pack size must be greater than zero.");
    const kg = size * BigInt(line.bags);
    byGrade.set(line.gradeId, (byGrade.get(line.gradeId) ?? 0n) + kg);
    packBags += line.bags;
    netKg += kg;
  }
  return { packBags, netKg, byGrade: [...byGrade].map(([gradeId, kg]) => ({ gradeId, kg })) };
}
