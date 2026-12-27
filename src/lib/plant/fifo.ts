import {
  type Cents,
  type Rate6,
  type Tons4,
  bagsTimesCostPerBag,
  formatTons,
  parseScaled,
  shareOfValue,
  woodLayerCost,
} from "./decimal.ts";
import { PlantError } from "./errors.ts";

export type WoodLotSnap = {
  id: number;
  tonsRemaining: Tons4;
  unitCostCents: Cents;
  /** Money left in the lot, unloading included. Without it, tons × unit cost is used. */
  valueCents?: Cents;
  docDate: string;
  /** Stored cut date. Falls back to docDate only for in-memory snaps. */
  cutDate?: string;
  receivedAt?: string;
};

export type CharcoalLotSnap = {
  id: number;
  bagsRemaining: number;
  costPerBag6: Rate6;
  /** Money left in the lot. Without it, bags × cost per bag is used. */
  valueCents?: Cents;
  closedDocDate: string;
};

export function woodAgeKey(lot: WoodLotSnap): string {
  const cut = (lot.cutDate ?? lot.docDate).slice(0, 10);
  const recv = (lot.receivedAt ?? lot.docDate).slice(0, 19);
  return `${cut}\t${recv}\t${String(lot.id).padStart(12, "0")}`;
}

/** Oldest cut first, then earlier receipt, then lot id. */
export function sortWoodLotsOldestCut<T extends WoodLotSnap>(lots: T[]): T[] {
  return [...lots].sort((a, b) => {
    const ka = woodAgeKey(a);
    const kb = woodAgeKey(b);
    if (ka === kb) return 0;
    return ka < kb ? -1 : 1;
  });
}

/** The oldest cut burns first. Wood that came after `day` is taken last: it was not there yet. */
export function consumeWoodFifo(lots: WoodLotSnap[], need: Tons4, day?: string) {
  if (need <= 0n) {
    throw new PlantError("INVALID_QTY", "Wood consumed tons must be greater than zero.");
  }
  const byAge = sortWoodLotsOldestCut(lots);
  const wasThere = (lot: WoodLotSnap) => !day || lot.docDate <= day;
  const remaining = [...byAge.filter(wasThere), ...byAge.filter((lot) => !wasThere(lot))];
  const oldestCut = remaining.find((l) => l.tonsRemaining > 0)?.cutDate
    ?? remaining.find((l) => l.tonsRemaining > 0)?.docDate
    ?? null;
  let needLeft = need;
  const takes: {
    lotId: number;
    takeTons: Tons4;
    unitCostCents: Cents;
    layerCostCents: Cents;
    cutDate: string;
  }[] = [];
  let cost = 0n;
  for (const lot of remaining) {
    if (needLeft === 0n) break;
    if (lot.tonsRemaining <= 0n) continue;
    const take = lot.tonsRemaining < needLeft ? lot.tonsRemaining : needLeft;
    const value = lot.valueCents ?? woodLayerCost(lot.tonsRemaining, lot.unitCostCents);
    const layerCost = shareOfValue(value, take, lot.tonsRemaining);
    takes.push({
      lotId: lot.id,
      takeTons: take,
      unitCostCents: lot.unitCostCents,
      layerCostCents: layerCost,
      cutDate: (lot.cutDate ?? lot.docDate).slice(0, 10),
    });
    cost += layerCost;
    lot.valueCents = value - layerCost;
    lot.tonsRemaining -= take;
    needLeft -= take;
  }
  if (needLeft > 0n) {
    throw new PlantError(
      "INSUFFICIENT_WOOD",
      oldestCut
        ? `Insufficient wood of that type. Short ${formatTons(needLeft)} t. Oldest cut on hand: ${oldestCut}.`
        : "Insufficient wood of that type.",
    );
  }
  return { takes, fifoWoodCost: cost };
}

export function consumeCharcoalFifo(lots: CharcoalLotSnap[], needBags: number) {
  const need3 = parseScaled(String(needBags), 3);
  if (need3 <= 0n) {
    throw new PlantError("INVALID_QTY", "Bags must be greater than zero.");
  }
  const remaining = [...lots].sort((a, b) => {
    if (a.closedDocDate !== b.closedDocDate) return a.closedDocDate < b.closedDocDate ? -1 : 1;
    return a.id - b.id;
  });
  let needLeft = need3;
  const lines: { lotId: number; bags: number; cogsCents: Cents }[] = [];
  for (const lot of remaining) {
    if (needLeft === 0n) break;
    const avail3 = parseScaled(String(lot.bagsRemaining), 3);
    if (avail3 <= 0n) continue;
    const take3 = avail3 < needLeft ? avail3 : needLeft;
    const bagsNum = Number(formatBags(take3));
    const value = lot.valueCents ?? bagsTimesCostPerBag(lot.bagsRemaining, lot.costPerBag6);
    const cogsCents = shareOfValue(value, take3, avail3);
    lines.push({ lotId: lot.id, bags: bagsNum, cogsCents });
    lot.valueCents = value - cogsCents;
    lot.bagsRemaining = Number(formatBags(avail3 - take3));
    needLeft -= take3;
  }
  if (needLeft > 0n) {
    throw new PlantError(
      "INSUFFICIENT_BAGS",
      "Insufficient charcoal bags for that grade and bag weight.",
    );
  }
  const totalCogs = lines.reduce((s, l) => s + l.cogsCents, 0n);
  return { lines, totalCogs };
}

function formatBags(bags3: bigint): string {
  const sign = bags3 < 0n ? "-" : "";
  const abs = bags3 < 0n ? -bags3 : bags3;
  const whole = abs / 1000n;
  const frac = abs % 1000n;
  if (frac === 0n) return `${sign}${whole}`;
  const f = frac.toString().padStart(3, "0").replace(/0+$/, "");
  return `${sign}${whole}.${f}`;
}
