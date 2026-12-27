/**
 * Exact decimal arithmetic for plant postings.
 * Money is integer piastres (1 EGP = 100). Rounding: MidpointAwayFromZero.
 */

import { PlantError } from "./errors.ts";

export type Cents = bigint;
export type Tons4 = bigint;
export type Kg3 = bigint;
export type Rate6 = bigint;
export type Pct4 = bigint;

export function pow10(scale: number): bigint {
  let n = 1n;
  for (let i = 0; i < scale; i += 1) n *= 10n;
  return n;
}

/** Round `n` from `fromScale` to `toScale` using midpoint away from zero. */
export function roundAway(n: bigint, fromScale: number, toScale: number): bigint {
  if (toScale === fromScale) return n;
  if (toScale > fromScale) return n * pow10(toScale - fromScale);
  const factor = pow10(fromScale - toScale);
  const sign = n < 0n ? -1n : 1n;
  const abs = n < 0n ? -n : n;
  const q = abs / factor;
  const r = abs % factor;
  const extra = r * 2n >= factor ? 1n : 0n;
  return sign * (q + extra);
}

/** Arabic digits and signs as Latin ones. Every sign stays in its place. */
export function latinDigits(text: string): string {
  return text
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x660))
    .replace(/[\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) - 0x6f0))
    .replace(/\u066b/g, ".")
    .replace(/[\u066c\u060c]/g, ",");
}

/**
 * A number the way it was typed, without its thousands signs. 1,250 is read. 12,50 is refused,
 * because it could only mean 12.50, and reading it as 1250 is a mistake nobody sees.
 */
export function plainNumber(text: string): string {
  const latin = latinDigits(text).trim();
  if (!latin.includes(",")) return latin;
  if (!/^[+-]?\d{1,3}(,\d{3})+(\.\d*)?$/.test(latin)) {
    throw new PlantError("INVALID_AMOUNT", `${latin} is not clear. Write parts with a point, like 12.50. A comma is only for thousands.`);
  }
  return latin.replace(/,/g, "");
}

export function parseScaled(input: string | number, scale: number): bigint {
  const raw = typeof input === "number" ? numberToDecString(input, scale + 4) : plainNumber(String(input));
  if (!raw || raw === "+" || raw === "-") throw new PlantError("INVALID_AMOUNT", "A number is missing.");
  const sign = raw.startsWith("-") ? -1n : 1n;
  const body = raw.replace(/^[+-]/, "");
  const [w, f = "", more] = body.split(".");
  if (more !== undefined) throw new PlantError("INVALID_AMOUNT", `${raw} is not a number.`);
  if (!/^\d*$/.test(w) || !/^\d*$/.test(f)) throw new PlantError("INVALID_AMOUNT", `${raw} is not a number.`);
  const whole = w === "" ? 0n : BigInt(w);
  const fracPadded = (f + "0".repeat(scale)).slice(0, scale);
  const frac = fracPadded === "" ? 0n : BigInt(fracPadded);
  const extraDigit = f.length > scale ? f[scale] : undefined;
  let n = whole * pow10(scale) + frac;
  if (extraDigit !== undefined) {
    const rest = f.slice(scale);
    const restN = BigInt(rest || "0");
    const restScale = rest.length;
    const half = restScale === 0 ? 0n : 5n * pow10(restScale - 1);
    if (restN >= half) n += 1n;
  }
  return sign * n;
}

function numberToDecString(n: number, maxFrac: number): string {
  if (!Number.isFinite(n)) throw new Error("invalid number");
  const s = n.toFixed(Math.min(12, maxFrac));
  return s;
}

export function parseCents(input: string | number): Cents {
  return parseScaled(input, 2);
}
export function parseTons(input: string | number): Tons4 {
  return parseScaled(input, 4);
}
export function parseKg(input: string | number): Kg3 {
  return parseScaled(input, 3);
}
export function parseRate6(input: string | number): Rate6 {
  return parseScaled(input, 6);
}
export function parsePct4(input: string | number): Pct4 {
  return parseScaled(input, 4);
}

export function formatScaled(n: bigint, scale: number): string {
  const sign = n < 0n ? "-" : "";
  const abs = n < 0n ? -n : n;
  const factor = pow10(scale);
  const whole = abs / factor;
  const frac = abs % factor;
  if (scale === 0) return `${sign}${whole}`;
  return `${sign}${whole}.${frac.toString().padStart(scale, "0")}`;
}

export function formatCents(n: Cents): string {
  return formatScaled(n, 2);
}
export function formatTons(n: Tons4): string {
  return formatScaled(n, 4);
}
export function formatKg(n: Kg3): string {
  return formatScaled(n, 3);
}
export function formatRate6(n: Rate6): string {
  return formatScaled(n, 6);
}
export function formatPct4(n: Pct4): string {
  return formatScaled(n, 4);
}

export function formatPctDisplay(n: Pct4): string {
  return formatScaled(roundAway(n, 4, 2), 2);
}

/** Display grouping only — never use in posting. 54750.00 → 54,750.00 */
export function groupThousands(raw: string): string {
  const s = String(raw).trim();
  const neg = s.startsWith("-");
  const body = (neg ? s.slice(1) : s).replace(/,/g, "");
  if (!/^\d+(\.\d+)?$/.test(body)) return s;
  const [w, f] = body.split(".");
  const g = w.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${neg ? "-" : ""}${g}${f != null ? `.${f}` : ""}`;
}

export function displayMoney(value: string | number | null | undefined, currency = "EGP"): string {
  if (value == null || value === "" || value === "—") return "—";
  try {
    return `${groupThousands(formatCents(parseCents(String(value))))} ${currency}`;
  } catch {
    return String(value);
  }
}

/** Selling price: 0.00 is unset, not a real price. */
export function displayPriceOrDash(value: string | number | null | undefined): string {
  if (value == null || value === "" || value === "—") return "—";
  try {
    if (parseCents(String(value)) === 0n) return "—";
    return displayMoney(value);
  } catch {
    return "—";
  }
}

export function formatMoneyGroup(n: Cents, locale: "en" | "ar" = "en"): string {
  const s = formatCents(n);
  const [w, f] = s.replace("-", "").split(".");
  const grouped = w.replace(/\B(?=(\d{3})+(?!\d))/g, locale === "ar" ? "٬" : ",");
  const sign = n < 0n ? "-" : "";
  return `${sign}${grouped}.${f}`;
}

/** tons * price_per_ton, rounded to 2 d.p. at posting. */
export function tonsTimesPrice(tons: Tons4, priceCents: Cents): Cents {
  return roundAway(tons * priceCents, 4 + 2, 2);
}

/**
 * bags × unit price, rounded to 2 d.p. Bags may be fractional (3 d.p.).
 * Whole bags stay exact: 100 × 250.00 = 25000.00.
 */
/**
 * Bag counts are stored at 3 d.p. A JS number is quantized with toFixed(3)
 * before scaling so binary float noise cannot move a piastre.
 */
export function parseBags3(bags: number | string): bigint {
  if (typeof bags === "number") {
    if (!Number.isFinite(bags)) throw new Error("invalid bags");
    return parseScaled(bags.toFixed(3), 3);
  }
  return parseScaled(bags, 3);
}

export function bagsTimesPrice(bags: number, priceCents: Cents): Cents {
  return roundAway(parseBags3(bags) * priceCents, 5, 2);
}

/** The price of one bag or one kilogram. Five decimals, so 22.125 a kilo stays exact. */
export type Price5 = bigint;

export function parsePrice(input: string | number): Price5 {
  return parseScaled(input, 5);
}
export function formatPrice(price: Price5): string {
  return formatScaled(price, 5);
}
export function timesPrice(quantity: number, price: Price5): Cents {
  return roundAway(parseBags3(quantity) * price, 8, 2);
}

/** A price on screen: two decimals, and more only when it has them. */
export function displayPrice(value: string | number | null | undefined, currency = "EGP"): string {
  if (value == null || value === "") return "—";
  const [whole, part = ""] = formatPrice(parsePrice(value)).split(".");
  return `${groupThousands(whole!)}.${part.replace(/0{1,3}$/, "")} ${currency}`;
}

/** An amount in foreign currency at a rate in EGP for one unit. */
export function toEgp(foreign: Cents, rate: Rate6): Cents {
  return divAway(foreign * rate, 1_000_000n);
}

/** Bags (3 d.p.) implied by a kilogram quantity and a bag weight. */
export function bagsFromKg(qtyKg: Kg3, bagKg: Kg3): bigint {
  if (qtyKg < 0n) throw new Error("kg must be non-negative");
  if (bagKg <= 0n) throw new Error("bag kg is zero");
  return divAway(qtyKg * 1000n, bagKg);
}

/**
 * Split `target` across non-negative weights so the shares sum to `target`
 * and none is negative. Largest remainders get the leftover piastres.
 * A zero weight never receives a piastre while a positive weight exists.
 */
export function allocateByWeight(weights: bigint[], target: bigint): bigint[] {
  const n = weights.length;
  if (n === 0) return [];
  if (target < 0n) throw new Error("allocation target must be non-negative");
  for (const w of weights) {
    if (w < 0n) throw new Error("allocation weight must be non-negative");
  }
  const total = weights.reduce((s, w) => s + w, 0n);
  if (total === 0n) {
    const out = weights.map(() => 0n);
    out[n - 1] = target;
    return out;
  }
  const out: bigint[] = [];
  const rems: { i: number; rem: bigint }[] = [];
  let running = 0n;
  for (let i = 0; i < n; i += 1) {
    const num = weights[i]! * target;
    const q = num / total;
    out.push(q);
    running += q;
    rems.push({ i, rem: num % total });
  }
  let left = target - running;
  rems.sort((a, b) => (a.rem === b.rem ? a.i - b.i : a.rem > b.rem ? -1 : 1));
  for (const item of rems) {
    if (left <= 0n) break;
    if (weights[item.i] === 0n) continue;
    out[item.i]! += 1n;
    left -= 1n;
  }
  if (left > 0n) {
    let idx = n - 1;
    for (let i = n - 1; i >= 0; i -= 1) {
      if (weights[i]! > 0n) {
        idx = i;
        break;
      }
    }
    out[idx]! += left;
  }
  return out;
}

/** The same split for an amount that can be negative, such as a correction. */
export function allocateSigned(weights: bigint[], target: bigint): bigint[] {
  if (target >= 0n) return allocateByWeight(weights, target);
  return allocateByWeight(weights, -target).map((share) => -share);
}

/** The part of a value that leaves with `take` out of `whole`. Taking all of it takes all the value. */
export function shareOfValue(value: bigint, take: bigint, whole: bigint): bigint {
  if (take >= whole) return value;
  return allocateSigned([take, whole - take], value)[0]!;
}

/** TotalOutputTons = bags * bag_weight_kg / 1000  (4 d.p.). Bags may be fractional (3 d.p.). */
export function bagsToTons(bags: number, bagKg: Kg3): Tons4 {
  return (parseBags3(bags) * bagKg) / 100000n;
}

/** YieldPercent = Round(outputTons / woodTons * 100, 4) */
export function yieldPercent(outputTons: Tons4, woodTons: Tons4): Pct4 {
  if (woodTons === 0n) throw new Error("wood tons is zero");
  return divAway(outputTons * 1_000_000n, woodTons);
}

/** cost_per_bag (6 d.p.) = total / bags, midpoint-away at 6 d.p. Bags may be fractional. */
export function costPerBag6(totalCents: Cents, bags: number): Rate6 {
  const bags3 = parseBags3(bags);
  if (bags3 <= 0n) throw new Error("bags must be > 0");
  return divAway(totalCents * pow10(7), bags3);
}

export function divAway(n: bigint, d: bigint): bigint {
  if (d === 0n) throw new Error("division by zero");
  const sign = n < 0n !== d < 0n ? -1n : 1n;
  const na = n < 0n ? -n : n;
  const da = d < 0n ? -d : d;
  const q = na / da;
  const r = na % da;
  const extra = r * 2n >= da ? 1n : 0n;
  return sign * (q + extra);
}

/** Round(bags * cost_per_bag, 2). Bags may be fractional (3 d.p.). */
export function bagsTimesCostPerBag(bags: number, rate6: Rate6): Cents {
  return roundAway(parseBags3(bags) * rate6, 9, 2);
}

export type CharcoalTake = { lotId: number; bags: number; cogsCents: Cents };

/**
 * FIFO charcoal remainder rule:
 * total_cogs_target = Round(sum(bags_i * cost_per_bag_i), 2)
 * each line except last: Round(bags * cost_per_bag, 2)
 * last = target - running
 */
export function charcoalCogsLines(
  takes: { lotId: number; bags: number; costPerBag6: Rate6 }[],
): CharcoalTake[] {
  if (takes.length === 0) return [];
  const weights = takes.map((t) => parseBags3(t.bags) * t.costPerBag6);
  let productSum9 = 0n;
  for (const w of weights) productSum9 += w;
  const target = roundAway(productSum9, 9, 2);
  const shares = allocateByWeight(weights, target);
  return takes.map((t, i) => ({ lotId: t.lotId, bags: t.bags, cogsCents: shares[i]! }));
}

export type WoodTake = {
  lotId: number;
  takeTons: Tons4;
  unitCostCents: Cents;
  layerCostCents: Cents;
};

export function woodLayerCost(takeTons: Tons4, unitCostCents: Cents): Cents {
  return tonsTimesPrice(takeTons, unitCostCents);
}

export function parseIntBags(input: string | number): number {
  const n = typeof input === "number" ? input : Number(String(input).trim());
  if (!Number.isInteger(n) || n < 0) throw new Error("bags must be a non-negative integer");
  return n;
}

/**
 * Dust is CUT FROM yard bags (mass conserved). `percent` is 15.00 for 15%.
 * dustBags3 = round_half_away(bags × percent / 100) at 3 d.p.
 */
export function dustBagsCut3(bagsIn: number, percent: string | number): bigint {
  if (!(bagsIn > 0) || !Number.isFinite(bagsIn)) return 0n;
  const bags3 = parseBags3(bagsIn);
  const p = parseScaled(String(percent), 2);
  if (p <= 0n) return 0n;
  if (p >= 10000n) throw new Error("dust percent must be under 100");
  return roundAway(bags3 * p, 7, 3);
}

/** Whole bags: round_half_away(bags × percent / 100) to 0 d.p. */
export function dustBagsCut(bagsIn: number, percent: string | number): number {
  const d3 = dustBagsCut3(bagsIn, percent);
  return Number(roundAway(d3, 3, 0));
}

/** @deprecated name — same as dustBagsCut (percent, not per-10). */
export function dustBagsFor(bagsIn: number, percent: string | number): number {
  return dustBagsCut(bagsIn, percent);
}

/** The dust that was cut from a sale. */
export type DustSeen = { yard: number; dust: number };

/** A correction cuts the same part as the sale did, whatever the percent is today. */
export function dustLike(bags: number, was: DustSeen): number {
  if (bags === was.yard || was.dust === 0) return was.dust;
  return dustBagsCut(bags, ((100 * was.dust) / was.yard).toFixed(4));
}

export type DustCut = {
  yardBags: number;
  goodBags: number;
  dustBags: number;
  yardKg: Kg3;
  goodKg: Kg3;
  dustKg: Kg3;
  yardKgText: string;
  goodKgText: string;
  dustKgText: string;
  percent: string;
};

/** Sale rule: user types bags taken from yard. Invoice bags = good. Mass: good_kg + dust_kg = yard_kg. */
export function cutDustFromYard(args: {
  yardBags: number;
  bagKg: Kg3;
  percent: string | number;
}): DustCut {
  const yardBags = args.yardBags;
  if (!(yardBags > 0)) throw new Error("yard bags must be > 0");
  const p = parseScaled(String(args.percent), 2);
  const percent = formatScaled(p, 2);
  const dustBags = dustBagsCut(yardBags, percent);
  const yardBags3 = parseBags3(yardBags);
  const dustBags3 = parseBags3(dustBags);
  const goodBags3 = yardBags3 - dustBags3;
  const goodBags = Number(formatScaled(goodBags3, 3));
  const yardKg3 = (yardBags3 * args.bagKg) / 1000n;
  const dustKg3 = (dustBags3 * args.bagKg) / 1000n;
  const goodKg3 = yardKg3 - dustKg3;
  return {
    yardBags,
    goodBags,
    dustBags,
    yardKg: yardKg3,
    goodKg: goodKg3,
    dustKg: dustKg3,
    yardKgText: formatKg(yardKg3),
    goodKgText: formatKg(goodKg3),
    dustKgText: formatKg(dustKg3),
    percent,
  };
}

/**
 * Split FIFO consumed value across yard bags pulled.
 * Dust is a cut of those bags, not extra bags. Remainder piastres on dust.
 * goodCogs + dustValue = consumed.
 */
export function splitCutDust(
  consumed: Cents,
  yardBags: number,
  dustBags: number,
): { costEach: Rate6; goodCogs: Cents; dustValue: Cents; goodBags: number } {
  if (!(yardBags > 0)) throw new Error("yard bags must be > 0");
  const yard3 = parseBags3(yardBags);
  const dust3 = parseBags3(dustBags);
  if (dust3 <= 0n) {
    return {
      costEach: costPerBag6(consumed, yardBags),
      goodCogs: consumed,
      dustValue: 0n,
      goodBags: yardBags,
    };
  }
  if (dust3 >= yard3) {
    return {
      costEach: costPerBag6(consumed, yardBags),
      goodCogs: 0n,
      dustValue: consumed,
      goodBags: 0,
    };
  }
  const goodBags = Number(formatScaled(yard3 - dust3, 3));
  const costEach = costPerBag6(consumed, yardBags);
  const goodCogs = bagsTimesCostPerBag(goodBags, costEach);
  return { costEach, goodCogs, dustValue: consumed - goodCogs, goodBags };
}

/** Alias: yardCogs is the GOOD (invoiced/packed) portion. */
export function splitYardAndDust(
  consumed: Cents,
  yardBags: number,
  dustBags: number,
): { costEach: Rate6; yardCogs: Cents; dustValue: Cents } {
  const s = splitCutDust(consumed, yardBags, dustBags);
  return { costEach: s.costEach, yardCogs: s.goodCogs, dustValue: s.dustValue };
}

/**
 * Export rule: pack lines are GOOD kg in the container.
 * Yard pull = good / (1 − p). Millibags rounded so kg = bags × weight, good+dust=yard.
 */
export function yardPullFromGoodKg(
  goodKg: Kg3,
  sourceKg: Kg3,
  percent: string | number,
): { yardKg: Kg3; dustKg: Kg3; yardBags3: bigint } {
  if (sourceKg <= 0n) throw new Error("source bag weight must be greater than zero");
  if (goodKg <= 0n) throw new Error("good kilograms must be greater than zero");
  const p = parseScaled(String(percent), 2);
  if (p <= 0n) {
    // No dust cut. Ceil the millibags so the yard pull covers the good kilograms.
    // Truncating division can leave yard kg short of the packed kg.
    let yardBags3 = divAway(goodKg * 1000n, sourceKg);
    let yardKg = (yardBags3 * sourceKg) / 1000n;
    if (yardKg < goodKg) {
      yardBags3 += 1n;
      yardKg = (yardBags3 * sourceKg) / 1000n;
    }
    return { yardKg, dustKg: 0n, yardBags3 };
  }
  if (p >= 10000n) throw new Error("dust percent must be under 100");
  const denom = 10000n - p;
  const yardBags3 = divAway(goodKg * 10000n * 1000n, denom * sourceKg);
  let yardKg = (yardBags3 * sourceKg) / 1000n;
  if (yardKg < goodKg) {
    const bumped = yardBags3 + 1n;
    yardKg = (bumped * sourceKg) / 1000n;
    return { yardKg, dustKg: yardKg - goodKg, yardBags3: bumped };
  }
  return { yardKg, dustKg: yardKg - goodKg, yardBags3 };
}

export const DEMO = {
  vaultOpening: parseCents("100000.00"),
  deliveryTons: parseTons("10.0000"),
  pricePerTon: parseCents("2000.00"),
  deliveryAmount: parseCents("20000.00"),
  supplierPay: parseCents("8000.00"),
  supplierBalanceAfterPay: parseCents("12000.00"),
  vaultAfterPay: parseCents("92000.00"),
  fifoWoodCost: parseCents("20000.00"),
  fuel: parseCents("2000.00"),
  covers: parseCents("1000.00"),
  totalDirect: parseCents("3000.00"),
  vaultAfterDirect: parseCents("89000.00"),
  bags: 150,
  bagKg: parseKg("20.000"),
  outputTons: parseTons("3.0000"),
  yieldPct: parsePct4("30.0000"),
  totalBatchCost: parseCents("23000.00"),
  costPerBag: parseRate6("153.333333"),
  saleBags: 100,
  invoiceBags: 85,
  unitPrice: parseCents("250.00"),
  revenue: parseCents("21250.00"),
  saleWeight: parseTons("1.7000"),
  amountPaid: parseCents("15000.00"),
  ar: parseCents("6250.00"),
  /** FIFO consumed value of the 100 yard bags (before auto-sift split). */
  saleCogs: parseCents("15333.33"),
  remainingBags: 50,
  remainingLotValue: parseCents("7666.67"),
  vaultAfterSale: parseCents("104000.00"),
  siftPercent: "15.00",
  dustBags: 15,
  costEachSifted: parseRate6("153.333300"),
  saleCogsSifted: parseCents("13033.33"),
  dustValue: parseCents("2300.00"),
  charcoalAfterSaleSift: parseCents("9966.67"),
  remainingBagsTotal: 65,
  gross: parseCents("8216.67"),
  viewBRevenue: parseCents("21250.00"),
  viewBCogs: parseCents("13033.33"),
  viewBNet: parseCents("8216.67"),
  cashIn: parseCents("15000.00"),
  cashOut: parseCents("11000.00"),
  cashNet: parseCents("4000.00"),
} as const;
