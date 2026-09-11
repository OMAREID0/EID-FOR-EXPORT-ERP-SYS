import {
  type Cents,
  type Rate6,
  type Tons4,
  charcoalCogsLines,
  parseScaled,
  woodLayerCost,
} from "./decimal.ts";
import { PlantError } from "./errors.ts";

export type WoodLotSnap = {
  id: number;
  tonsRemaining: Tons4;
  unitCostCents: Cents;
  docDate: string;
};

export type CharcoalLotSnap = {
  id: number;
  bagsRemaining: number;
  costPerBag6: Rate6;
  closedDocDate: string;
};

export function consumeWoodFifo(lots: WoodLotSnap[], need: Tons4) {
  if (need <= 0n) {
    throw new PlantError("INVALID_QTY", "Wood consumed tons must be greater than zero.");
  }
  const remaining = [...lots].sort((a, b) => {
    if (a.docDate !== b.docDate) return a.docDate < b.docDate ? -1 : 1;
    return a.id - b.id;
  });
  let needLeft = need;
  const takes: {
    lotId: number;
    takeTons: Tons4;
    unitCostCents: Cents;
    layerCostCents: Cents;
  }[] = [];
  let cost = 0n;
  for (const lot of remaining) {
    if (needLeft === 0n) break;
    if (lot.tonsRemaining <= 0n) continue;
    const take = lot.tonsRemaining < needLeft ? lot.tonsRemaining : needLeft;
    const layerCost = woodLayerCost(take, lot.unitCostCents);
    takes.push({
      lotId: lot.id,
      takeTons: take,
      unitCostCents: lot.unitCostCents,
      layerCostCents: layerCost,
    });
    cost += layerCost;
    lot.tonsRemaining -= take;
    needLeft -= take;
  }
  if (needLeft > 0n) {
    throw new PlantError(
      "INSUFFICIENT_WOOD",
      "Insufficient wood of that type.",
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
  const raw: { lotId: number; bags: number; costPerBag6: Rate6 }[] = [];
  for (const lot of remaining) {
    if (needLeft === 0n) break;
    const avail3 = parseScaled(String(lot.bagsRemaining), 3);
    if (avail3 <= 0n) continue;
    const take3 = avail3 < needLeft ? avail3 : needLeft;
    const bagsNum = Number(formatBags(take3));
    raw.push({ lotId: lot.id, bags: bagsNum, costPerBag6: lot.costPerBag6 });
    lot.bagsRemaining = Number(formatBags(avail3 - take3));
    needLeft -= take3;
  }
  if (needLeft > 0n) {
    throw new PlantError(
      "INSUFFICIENT_BAGS",
      "Insufficient charcoal bags for that grade and bag weight.",
    );
  }
  const lines = charcoalCogsLines(raw);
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
