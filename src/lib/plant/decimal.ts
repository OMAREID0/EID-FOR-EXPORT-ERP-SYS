/**
 * Exact decimal arithmetic for plant postings.
 * Money is integer piastres (1 EGP = 100). Rounding: MidpointAwayFromZero.
 */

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

export function parseScaled(input: string | number, scale: number): bigint {
  const raw = typeof input === "number" ? numberToDecString(input, scale + 4) : String(input).trim();
  if (!raw || raw === "+" || raw === "-") throw new Error("invalid decimal");
  const sign = raw.startsWith("-") ? -1n : 1n;
  const body = raw.replace(/^[+-]/, "").replace(/,/g, "");
  const [w, f = ""] = body.split(".");
  if (!/^\d*$/.test(w) || !/^\d*$/.test(f)) throw new Error(`invalid decimal: ${input}`);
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

export function displayMoney(value: string | number | null | undefined): string {
  if (value == null || value === "" || value === "—") return "—";
  try {
    return `${groupThousands(formatCents(parseCents(String(value))))} EGP`;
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

/** bags * unit_price, rounded to 2 d.p. */
export function bagsTimesPrice(bags: number, priceCents: Cents): Cents {
  return BigInt(bags) * priceCents;
}

/** TotalOutputTons = bags * bag_weight_kg / 1000  (4 d.p.) */
export function bagsToTons(bags: number, bagKg: Kg3): Tons4 {
  return (BigInt(bags) * bagKg) / 100n;
}

/** YieldPercent = Round(outputTons / woodTons * 100, 4) */
export function yieldPercent(outputTons: Tons4, woodTons: Tons4): Pct4 {
  if (woodTons === 0n) throw new Error("wood tons is zero");
  return divAway(outputTons * 1_000_000n, woodTons);
}

/** cost_per_bag (6 d.p.) = total / bags, midpoint-away at 6 d.p. */
export function costPerBag6(totalCents: Cents, bags: number): Rate6 {
  if (bags < 1) throw new Error("bags must be >= 1");
  // totalCents has scale 2; we want scale 6 → multiply by 10^4 then divide bags, then round?
  // 2,300,000 * 10,000 = 23,000,000,000  (now 6 d.p. units of the TOTAL)
  // divide by 150 with midpoint-away at integer (already 6 d.p.)
  const scaled = totalCents * pow10(4);
  return divAway(scaled, BigInt(bags));
}

function divAway(n: bigint, d: bigint): bigint {
  if (d === 0n) throw new Error("division by zero");
  const sign = n < 0n !== d < 0n ? -1n : 1n;
  const na = n < 0n ? -n : n;
  const da = d < 0n ? -d : d;
  const q = na / da;
  const r = na % da;
  const extra = r * 2n >= da ? 1n : 0n;
  return sign * (q + extra);
}

/** Round(bags * cost_per_bag, 2) */
export function bagsTimesCostPerBag(bags: number, rate6: Rate6): Cents {
  return roundAway(BigInt(bags) * rate6, 6, 2);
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
  let productSum6 = 0n;
  for (const t of takes) productSum6 += BigInt(t.bags) * t.costPerBag6;
  const target = roundAway(productSum6, 6, 2);
  const lines: CharcoalTake[] = [];
  let running = 0n;
  for (let i = 0; i < takes.length; i += 1) {
    const t = takes[i]!;
    let cogs: Cents;
    if (i === takes.length - 1) {
      cogs = target - running;
    } else {
      cogs = bagsTimesCostPerBag(t.bags, t.costPerBag6);
      running += cogs;
    }
    lines.push({ lotId: t.lotId, bags: t.bags, cogsCents: cogs });
  }
  return lines;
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
  unitPrice: parseCents("250.00"),
  revenue: parseCents("25000.00"),
  saleWeight: parseTons("2.0000"),
  amountPaid: parseCents("15000.00"),
  ar: parseCents("10000.00"),
  saleCogs: parseCents("15333.33"),
  remainingBags: 50,
  remainingLotValue: parseCents("7666.67"),
  vaultAfterSale: parseCents("104000.00"),
  gross: parseCents("9666.67"),
  viewBRevenue: parseCents("25000.00"),
  viewBCogs: parseCents("15333.33"),
  viewBNet: parseCents("9666.67"),
  cashIn: parseCents("15000.00"),
  cashOut: parseCents("11000.00"),
  cashNet: parseCents("4000.00"),
} as const;
