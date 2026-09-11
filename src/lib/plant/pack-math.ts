/**
 * Single pack-math module for export preview AND post.
 * Consume by kilograms. Fractional yard bags (3 d.p.) are allowed.
 * Pack lines = GOOD kg in the container. Yard pull = good / (1 − dust%).
 * Store rule: charcoal_lots.bags_remaining is numeric(18,3).
 * kg on hand = bags_remaining × bag_weight_kg.
 */
import {
  type Kg3,
  formatKg,
  formatScaled,
  parseKg,
  parseScaled,
  yardPullFromGoodKg,
} from "./decimal.ts";
import { PlantError } from "./errors.ts";

export type PackLineIn = { packSizeKg: string; bags: number };

export type PackPlan = {
  packBags: number;
  netKg: Kg3;
  netKgText: string;
  goodKg: Kg3;
  goodKgText: string;
  sourceKg: Kg3;
  sourceKgText: string;
  yardBags3: bigint;
  yardBags: number;
  yardBagsText: string;
  yardKg: Kg3;
  yardKgText: string;
  dustBags: number;
  dustKg: Kg3;
  dustKgText: string;
  siftPercent: string;
  /** @deprecated alias of siftPercent */
  siftPer10: string;
};

export function bags3FromNetKg(netKg: Kg3, sourceKg: Kg3): bigint {
  if (sourceKg <= 0n) {
    throw new PlantError("INVALID_SOURCE_KG", "Source bag weight must be greater than zero.");
  }
  if (netKg <= 0n) {
    throw new PlantError("INVALID_QTY", "Pack net kilograms must be greater than zero.");
  }
  return (netKg * 1000n) / sourceKg;
}

/** Exact bags as a JS number (2.5, 150, 1.5). No even-divide throw. */
export function yardBagsFromNetKg(netKg: Kg3, sourceKg: Kg3): number {
  return Number(formatScaled(bags3FromNetKg(netKg, sourceKg), 3));
}

export function planPack(args: {
  lines: PackLineIn[];
  sourceBagWeightKg: string;
  siftPercent?: string;
  /** @deprecated use siftPercent */
  siftPer10?: string;
}): PackPlan {
  const sourceKg = parseKg(args.sourceBagWeightKg);
  if (sourceKg <= 0n) {
    throw new PlantError("INVALID_SOURCE_KG", "Source bag weight must be greater than zero.");
  }
  if (!args.lines.length) {
    throw new PlantError("NO_LOADS", "Container needs at least one pack line.");
  }
  let netKg = 0n as Kg3;
  let packBags = 0;
  for (const l of args.lines) {
    if (!Number.isFinite(l.bags) || l.bags < 1 || !Number.isInteger(l.bags)) {
      throw new PlantError("INVALID_QTY", "Pack bags must be at least 1.");
    }
    const pk = parseKg(l.packSizeKg);
    if (pk <= 0n) throw new PlantError("INVALID_QTY", "Pack size must be greater than zero.");
    netKg += pk * BigInt(l.bags);
    packBags += l.bags;
  }
  if (netKg <= 0n || packBags < 1) {
    throw new PlantError("NO_LOADS", "Container needs at least one pack line.");
  }
  const rate = args.siftPercent ?? args.siftPer10 ?? "15.00";
  const pull = yardPullFromGoodKg(netKg, sourceKg, rate);
  const yardBags = Number(formatScaled(pull.yardBags3, 3));
  const dustBagsFromKg = Number(formatScaled((pull.dustKg * 1000n) / sourceKg, 3));
  return {
    packBags,
    netKg,
    netKgText: formatKg(netKg),
    goodKg: netKg,
    goodKgText: formatKg(netKg),
    sourceKg,
    sourceKgText: formatKg(sourceKg),
    yardBags3: pull.yardBags3,
    yardBags,
    yardBagsText: formatScaled(pull.yardBags3, 3),
    yardKg: pull.yardKg,
    yardKgText: formatKg(pull.yardKg),
    dustBags: dustBagsFromKg,
    dustKg: pull.dustKg,
    dustKgText: formatKg(pull.dustKg),
    siftPercent: rate,
    siftPer10: rate,
  };
}

export function parseBags3(v: string | number): bigint {
  return parseScaled(String(v), 3);
}

export function formatBags3(n: bigint): string {
  return formatScaled(n, 3);
}
