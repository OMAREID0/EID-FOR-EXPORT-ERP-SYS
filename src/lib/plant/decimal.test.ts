import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEMO,
  bagsTimesCostPerBag,
  bagsToTons,
  charcoalCogsLines,
  costPerBag6,
  formatCents,
  formatPct4,
  formatRate6,
  formatTons,
  parseCents,
  parseKg,
  parseRate6,
  parseTons,
  roundAway,
  tonsTimesPrice,
  yieldPercent,
} from "./decimal.ts";
import { consumeCharcoalFifo, consumeWoodFifo } from "./fifo.ts";
import { PlantError } from "./errors.ts";

describe("rounding", () => {
  it("midpoint away from zero on money", () => {
    assert.equal(formatCents(roundAway(15333333300n, 6, 2)), "15333.33");
    assert.equal(formatCents(roundAway(-15333333300n, 6, 2)), "-15333.33");
    assert.equal(formatCents(roundAway(7666666650n, 6, 2)), "7666.67");
  });
});

describe("demo formulas T13-T16", () => {
  it("delivery total", () => {
    assert.equal(tonsTimesPrice(DEMO.deliveryTons, DEMO.pricePerTon), DEMO.deliveryAmount);
  });
  it("output tons and yield", () => {
    assert.equal(bagsToTons(DEMO.bags, DEMO.bagKg), DEMO.outputTons);
    assert.equal(yieldPercent(DEMO.outputTons, DEMO.deliveryTons), DEMO.yieldPct);
    assert.equal(formatTons(DEMO.outputTons), "3.0000");
    assert.equal(formatPct4(DEMO.yieldPct), "30.0000");
  });
  it("cost per bag 153.333333", () => {
    const cpb = costPerBag6(DEMO.totalBatchCost, DEMO.bags);
    assert.equal(cpb, DEMO.costPerBag);
    assert.equal(formatRate6(cpb), "153.333333");
  });
  it("sale COGS remainder rule", () => {
    const lines = charcoalCogsLines([
      { lotId: 1, bags: 100, costPerBag6: DEMO.costPerBag },
    ]);
    assert.equal(lines[0]?.cogsCents, DEMO.saleCogs);
    assert.equal(formatCents(DEMO.saleCogs), "15333.33");
    const remain = bagsTimesCostPerBag(50, DEMO.costPerBag);
    assert.equal(remain, DEMO.remainingLotValue);
    assert.equal(DEMO.totalBatchCost - DEMO.saleCogs, DEMO.remainingLotValue);
  });
  it("view B and A cash", () => {
    assert.equal(DEMO.viewBRevenue - DEMO.viewBCogs, DEMO.viewBNet);
    assert.equal(DEMO.cashIn - DEMO.cashOut, DEMO.cashNet);
    assert.notEqual(DEMO.cashNet, DEMO.viewBNet);
  });
});

describe("FIFO rejects", () => {
  it("T1 insufficient wood", () => {
    assert.throws(
      () =>
        consumeWoodFifo(
          [
            {
              id: 1,
              tonsRemaining: parseTons("1.0000"),
              unitCostCents: parseCents("2000.00"),
              docDate: "2026-03-02",
            },
          ],
          parseTons("10.0000"),
        ),
      (e: unknown) => e instanceof PlantError && e.code === "INSUFFICIENT_WOOD",
    );
  });
  it("T2 insufficient bags", () => {
    assert.throws(
      () =>
        consumeCharcoalFifo(
          [
            {
              id: 1,
              bagsRemaining: 10,
              costPerBag6: parseRate6("153.333333"),
              closedDocDate: "2026-03-08",
            },
          ],
          100,
        ),
      (e: unknown) => e instanceof PlantError && e.code === "INSUFFICIENT_BAGS",
    );
  });
  it("oldest lot first", () => {
    const { takes } = consumeWoodFifo(
      [
        {
          id: 2,
          tonsRemaining: parseTons("4.0000"),
          unitCostCents: parseCents("2100.00"),
          docDate: "2026-03-05",
        },
        {
          id: 1,
          tonsRemaining: parseTons("4.0000"),
          unitCostCents: parseCents("2000.00"),
          docDate: "2026-03-02",
        },
      ],
      parseTons("5.0000"),
    );
    assert.equal(takes[0]?.lotId, 1);
    assert.equal(takes[0]?.takeTons, parseTons("4.0000"));
    assert.equal(takes[1]?.lotId, 2);
    assert.equal(takes[1]?.takeTons, parseTons("1.0000"));
  });
});

void parseKg;
