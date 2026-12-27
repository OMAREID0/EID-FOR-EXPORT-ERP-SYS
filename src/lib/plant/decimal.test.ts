import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEMO,
  bagsFromKg,
  bagsTimesCostPerBag,
  bagsTimesPrice,
  bagsToTons,
  allocateByWeight,
  parseBags3,
  charcoalCogsLines,
  costPerBag6,
  displayMoney,
  displayPrice,
  displayPriceOrDash,
  formatCents,
  formatKg,
  formatPct4,
  formatRate6,
  formatScaled,
  formatTons,
  groupThousands,
  parseCents,
  parseKg,
  parsePrice,
  parseRate6,
  parseTons,
  roundAway,
  dustBagsFor,
  dustBagsCut,
  cutDustFromYard,
  splitCutDust,
  splitYardAndDust,
  yardPullFromGoodKg,
  timesPrice,
  tonsTimesPrice,
  yieldPercent,
} from "./decimal.ts";
import { consumeCharcoalFifo, consumeWoodFifo } from "./fifo.ts";
import { PlantError } from "./errors.ts";
import {
  formatWeightFromKg,
  formatWeightFromTons,
  kgInputToKg,
  kgInputToTons,
  kgPriceToPerTon,
  kgToTons,
  savedNumber,
  tonsToKg,
  typedNumber,
} from "./units.ts";

describe("rounding", () => {
  it("midpoint away from zero on money", () => {
    assert.equal(formatCents(roundAway(15333333300n, 6, 2)), "15333.33");
    assert.equal(formatCents(roundAway(-15333333300n, 6, 2)), "-15333.33");
    assert.equal(formatCents(roundAway(7666666650n, 6, 2)), "7666.67");
  });
  it("groups thousands for display only", () => {
    assert.equal(groupThousands("54750.00"), "54,750.00");
    assert.equal(displayMoney("54750.00"), "54,750.00 EGP");
    assert.equal(displayPriceOrDash("0.00"), "—");
    assert.equal(displayPriceOrDash("250.00"), "250.00 EGP");
    assert.equal(formatCents(parseCents("54750.00")), "54750.00");
  });
  it("invoice line = bags × unit price, due = total − paid", () => {
    const line = bagsTimesPrice(100, parseCents("250.00"));
    const paid = parseCents("15000.00");
    assert.equal(formatCents(line), "25000.00");
    assert.equal(groupThousands(formatCents(line)), "25,000.00");
    assert.equal(formatCents(line - paid), "10000.00");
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
  it("auto-sift cut 15%: 100 yard → 15 dust, remainder on dust", () => {
    assert.equal(dustBagsCut(10, "15.00"), 2);
    assert.equal(dustBagsCut(100, "15.00"), 15);
    assert.equal(dustBagsCut(1000, "15.00"), 150);
    assert.equal(dustBagsFor(100, "0"), 0);
    const c10 = cutDustFromYard({ yardBags: 1000, bagKg: parseKg("10"), percent: "15.00" });
    assert.equal(c10.goodBags, 850);
    assert.equal(c10.dustBags, 150);
    assert.equal(c10.dustKgText, "1500.000");
    assert.equal(c10.goodKgText, "8500.000");
    const c20 = cutDustFromYard({ yardBags: 100, bagKg: parseKg("20"), percent: "15.00" });
    assert.equal(c20.goodBags, 85);
    assert.equal(c20.dustKgText, "300.000");
    const split = splitCutDust(DEMO.saleCogs, 100, 15);
    assert.equal(split.costEach, DEMO.costEachSifted);
    assert.equal(split.goodCogs, DEMO.saleCogsSifted);
    assert.equal(split.dustValue, DEMO.dustValue);
    assert.equal(split.goodCogs + split.dustValue, DEMO.saleCogs);
    const alias = splitYardAndDust(DEMO.saleCogs, 100, 15);
    assert.equal(alias.yardCogs, split.goodCogs);
    const pull = yardPullFromGoodKg(parseKg("20"), parseKg("20"), "15.00");
    assert.equal(formatScaled(pull.yardBags3, 3), "1.176");
    assert.equal(formatKg(pull.yardKg), "23.520");
    assert.equal(formatKg(pull.dustKg), "3.520");
    const pull0 = yardPullFromGoodKg(parseKg("1.001"), parseKg("20"), "0");
    assert.ok(pull0.yardKg >= parseKg("1.001"));
    assert.equal(pull0.dustKg, 0n);
    assert.equal(formatCents(bagsTimesPrice(1.5, parseCents("10.00"))), "15.00");
  });
  it("multi-lot COGS never goes negative when each line rounds up", () => {
    const takes = Array.from({ length: 10 }, (_, i) => ({
      lotId: i + 1,
      bags: 1,
      costPerBag6: parseRate6("0.005000"),
    }));
    const lines = charcoalCogsLines(takes);
    const sum = lines.reduce((s, l) => s + l.cogsCents, 0n);
    assert.equal(sum, 5n);
    for (const l of lines) assert.ok(l.cogsCents >= 0n);
    const shares = allocateByWeight(Array.from({ length: 10 }, () => 1n), 5n);
    assert.equal(shares.reduce((s, n) => s + n, 0n), 5n);
    assert.ok(shares.every((n) => n >= 0n));
  });

  it("reads Arabic digits, and a comma only as a thousands sign", () => {
    assert.equal(parseCents("1,250"), 1_250_00n);
    assert.equal(parseCents("-1,234,567.89"), -1_234_567_89n);
    assert.equal(parseCents("\u0661\u0662\u066b\u0665"), 12_50n);
    assert.equal(parseCents("\u0661\u066c\u0662\u0665\u0660"), 1_250_00n);
    assert.equal(typedNumber("\u0663\u0660\u0660"), 300);
    // Read as 1250, 198 and 500 before.
    for (const text of ["12,50", "19,8", "0,500", "00,500", "\u0660,\u0665\u0660\u0660", "1234,567", "1,25", ",5", "1.2.3", "12a", ""]) {
      assert.throws(() => parseCents(text), PlantError, text);
    }
    assert.ok(Number.isNaN(typedNumber("12,50")));
    assert.equal(typedNumber(""), 0);
  });

  it("stops a save when a typed number is not clear, and takes an empty one as nothing", () => {
    assert.equal(savedNumber(" 1,250.5 "), 1250.5);
    assert.equal(savedNumber(""), 0);
    // The line was left out without a word before.
    for (const text of ["2,5", "12,50", "0,500", "4o"]) assert.throws(() => savedNumber(text), PlantError, text);
  });

  it("keeps five decimals of a price, and shows them when it has them", () => {
    assert.equal(formatCents(timesPrice(10_000, parsePrice("22.125"))), "221250.00");
    assert.equal(formatCents(timesPrice(10_000, parsePrice("33.333"))), "333330.00");
    assert.equal(formatCents(timesPrice(1.176, parsePrice("250"))), "294.00");
    assert.equal(displayPrice("22.12500"), "22.125 EGP");
    assert.equal(displayPrice("1200"), "1,200.00 EGP");
    assert.equal(displayPrice(null), "—");
  });

  it("dust and bag count stay on integer piastres", () => {
    const ten = parseKg("10.000");
    assert.equal(formatScaled(bagsFromKg(parseKg("100.000"), ten), 3), "10.000");
    assert.equal(formatScaled(bagsFromKg(parseKg("15.000"), parseKg("20.000")), 3), "0.750");
    assert.equal(formatCents(bagsTimesPrice(1.176, parseCents("250.00"))), "294.00");
    // The literal is intentionally not an exact binary float: parseBags3 must still land on 1.176.
    // eslint-disable-next-line no-loss-of-precision
    assert.equal(parseBags3(1.1759999999999998), 1176n);
  });
});

describe("kg/ton conversion 1 t = 1000 kg", () => {
  it("converts both ways without drift", () => {
    assert.equal(formatKg(tonsToKg(parseTons("1.0000"))), "1000.000");
    assert.equal(formatTons(kgToTons(parseKg("1000.000"))), "1.0000");
    assert.equal(formatKg(tonsToKg(parseTons("10.0000"))), "10000.000");
    assert.equal(formatTons(kgToTons(parseKg("10000.000"))), "10.0000");
    assert.equal(kgInputToTons("10000"), "10.0000");
    assert.equal(kgInputToKg("20"), "20.000");
    assert.equal(kgPriceToPerTon("2.00"), "2000.00");
  });
  it("displays kg below 1000 and tons at or above 1000, trimming zeros", () => {
    assert.deepEqual(formatWeightFromKg("10"), { value: "10", unit: "kg" });
    assert.deepEqual(formatWeightFromKg("10.5"), { value: "10.5", unit: "kg" });
    assert.deepEqual(formatWeightFromKg("10.0"), { value: "10", unit: "kg" });
    assert.deepEqual(formatWeightFromKg("10.54"), { value: "10.5", unit: "kg" });
    assert.deepEqual(formatWeightFromKg("10.55"), { value: "10.6", unit: "kg" });
    assert.deepEqual(formatWeightFromKg("999.9"), { value: "999.9", unit: "kg" });
    assert.deepEqual(formatWeightFromKg("999.96"), { value: "1", unit: "ton" });
    assert.deepEqual(formatWeightFromKg("1000"), { value: "1", unit: "ton" });
    assert.deepEqual(formatWeightFromKg("10000"), { value: "10", unit: "ton" });
    assert.deepEqual(formatWeightFromKg("10250"), { value: "10.25", unit: "ton" });
    assert.deepEqual(formatWeightFromKg("10200"), { value: "10.2", unit: "ton" });
    assert.deepEqual(formatWeightFromKg("20"), { value: "20", unit: "kg" });
    assert.deepEqual(formatWeightFromKg("20.000"), { value: "20", unit: "kg" });
    assert.deepEqual(formatWeightFromTons("10.0000"), { value: "10", unit: "ton" });
    assert.deepEqual(formatWeightFromTons("0.0200"), { value: "20", unit: "kg" });
    assert.deepEqual(formatWeightFromTons("3.0000"), { value: "3", unit: "ton" });
  });
  it("prints kilograms under one ton to one decimal", async () => {
    assert.deepEqual(formatWeightFromKg("328.82"), { value: "328.8", unit: "kg" });
    assert.deepEqual(formatWeightFromKg("328.820"), { value: "328.8", unit: "kg" });
    assert.notEqual(formatWeightFromKg("328.82").value, "328.82");
    assert.equal(formatKg(parseKg("10.540")), "10.540");
    assert.equal(formatKg(parseKg("328.820")), "328.820");
    const { sumDustOnHand } = await import("./units.ts");
    const dust = sumDustOnHand([
      { bags: "10.220", kgEach: "1.000" },
      { bags: "6.221", kgEach: "1.000" },
    ]);
    assert.equal(dust.bags, "16.441");
    assert.equal(dust.kg, "16.441");
    assert.equal(String(dust.bags).includes("000000"), false);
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
