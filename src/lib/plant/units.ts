/**
 * Display conversion between kg and tons.
 * Input and catalog values are kg. Wood posting still uses tons (4 d.p.) internally.
 * 1 ton = 1000 kg exactly.
 *
 * Display: ≥ 1000 kg → tons (max 2 d.p.); otherwise kg (max 1 d.p.).
 * Trailing zeros after the decimal are dropped (10.5, or 10, never 10.0).
 * This rounds the label only. Stored kilograms stay at 3 d.p.
 */

import {
  formatCents,
  formatKg,
  formatScaled,
  formatTons,
  parseBags3,
  parseCents,
  parseKg,
  parseScaled,
  parseTons,
  plainNumber,
  roundAway,
  type Kg3,
  type Tons4,
} from "./decimal.ts";
import { PlantError } from "./errors.ts";

/** tons scale 4 → kg scale 3: multiply by 100 (1.0000 t = 1000.000 kg). */
export function tonsToKg(tons: Tons4): Kg3 {
  return tons * 100n;
}

/** kg scale 3 → tons scale 4: divide by 100 (1000.000 kg = 1.0000 t). */
export function kgToTons(kg: Kg3): Tons4 {
  const sign = kg < 0n ? -1n : 1n;
  const abs = kg < 0n ? -kg : kg;
  const q = abs / 100n;
  const r = abs % 100n;
  const extra = r * 2n >= 100n ? 1n : 0n;
  return sign * (q + extra);
}

const KG_TON_THRESHOLD = parseKg("1000");

export function trimTrailingZeros(s: string): string {
  if (!s.includes(".")) return s;
  const sign = s.startsWith("-") ? "-" : "";
  const body = sign ? s.slice(1) : s;
  const trimmed = body.replace(/0+$/, "").replace(/\.$/, "");
  return sign + (trimmed === "" ? "0" : trimmed);
}

/** Screen label under one ton. One decimal, half away, trailing zero dropped. */
export function formatKgSmart(kg: Kg3): string {
  return trimTrailingZeros(formatScaled(roundAway(kg, 3, 1), 1));
}

/** Sum bag lots in integer thousandths so the card cannot print a binary float. */
export function sumDustOnHand(
  lots: { bags: string | number; kgEach: string | number }[],
): { bags: string; kg: string } {
  let bags = 0n;
  let kg = 0n;
  for (const lot of lots) {
    const count = parseBags3(lot.bags);
    bags += count;
    kg += roundAway(count * parseKg(lot.kgEach), 6, 3);
  }
  return { bags: formatScaled(bags, 3), kg: formatKg(kg) };
}

export function formatTonsSmart(tons: Tons4): string {
  return trimTrailingZeros(formatScaled(roundAway(tons, 4, 2), 2));
}

export type WeightAuto = { value: string; unit: "kg" | "ton" };

function parseKgLoose(input: string | number | bigint | null | undefined): Kg3 {
  if (typeof input === "bigint") return input;
  try {
    return parseKg(input == null || input === "" ? "0" : String(input));
  } catch {
    return 0n;
  }
}

export function formatWeightFromKg(kgInput: string | number | bigint | null | undefined): WeightAuto {
  const kg = parseKgLoose(kgInput);
  const abs = kg < 0n ? -kg : kg;
  if (abs >= KG_TON_THRESHOLD) {
    return { value: formatTonsSmart(kgToTons(kg)), unit: "ton" };
  }
  const value = formatKgSmart(kg);
  const shown = Number(value);
  if (Number.isFinite(shown) && Math.abs(shown) >= 1000) {
    return { value: kg < 0n ? "-1" : "1", unit: "ton" };
  }
  return { value, unit: "kg" };
}

export function formatWeightFromTons(tonsInput: string | number | bigint | null | undefined): WeightAuto {
  try {
    const tons = typeof tonsInput === "bigint" ? tonsInput : parseTons(tonsInput == null || tonsInput === "" ? "0" : String(tonsInput));
    return formatWeightFromKg(tonsToKg(tons));
  } catch {
    return { value: "0", unit: "kg" };
  }
}

/** kg typed in the UI → tons string for wood posting. */
export function kgInputToTons(value: string): string {
  return formatTons(kgToTons(parseKg(value)));
}

/** kg typed in the UI → stored kg (3 d.p.) for bag weights. */
export function kgInputToKg(value: string): string {
  return formatKg(parseKg(value));
}

/** What was typed as a plain number. Not a number, or not a clear one, is NaN. */
export function typedNumber(text: string): number {
  try {
    const plain = plainNumber(text);
    return plain === "" ? 0 : Number(plain);
  } catch {
    return NaN;
  }
}

/**
 * A number of a form that is being saved. Left empty it is 0, but a text that is no clear number
 * stops the save, so a line is never left out because of a comma.
 */
export function savedNumber(text: string): number {
  const number = Number(plainNumber(text));
  if (!Number.isFinite(number)) throw new PlantError("INVALID_AMOUNT", `${text.trim()} is not a number.`);
  return number;
}

/** A price per kilo with five decimals is exactly a price per ton in piastres. */
export function kgPriceToPerTon(price: string): string {
  return formatCents(parseScaled(price, 5));
}

export function perTonToKgPrice(price: string): string {
  const text = formatScaled(parseCents(price), 5);
  return text.replace(/0{1,3}$/, "");
}

/** Label for a screen. Does not change the stored kilograms. */
export function weightLabel(
  input: string | number | bigint | null | undefined,
  from: "kg" | "ton",
  kgWord = "kg",
  tonWord = "ton",
): string {
  const w = from === "ton" ? formatWeightFromTons(input) : formatWeightFromKg(input);
  return `${w.value} ${w.unit === "ton" ? tonWord : kgWord}`;
}

/** "Big sack · 25 kg", and only "25 kg" when that is its name already. */
export function bagLabel(name: string, weightKg: string, kgWord: string, tonWord: string): string {
  const weight = weightLabel(weightKg, "kg", kgWord, tonWord);
  return name === weight ? name : `${name} · ${weight}`;
}

export const SPECIES_CODES = ["casuarina", "lemon", "mango", "guava"] as const;
export type SpeciesCode = (typeof SPECIES_CODES)[number];
