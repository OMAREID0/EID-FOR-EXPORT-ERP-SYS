/** The language of the screens: Arabic, unless the owner chose English on this PC. */
import * as plain from "@/lib/plant/decimal";
import type { Lang } from "@/lib/plant/i18n";
import { inArabic } from "@/lib/plant/messages-ar";
import type { OldCount } from "@/lib/plant/old-counts";
import { useSyncExternalStore } from "react";

/** The page reads the same key before it is drawn, in __root.tsx. */
const KEY = "plant-lang";
const never = () => () => {};

export const currentLang = (): Lang => (typeof document !== "undefined" && document.documentElement.lang === "en" ? "en" : "ar");

/** The page is drawn again, so no old word stays anywhere. */
export function chooseLang(lang: Lang) {
  try {
    localStorage.setItem(KEY, lang);
  } catch {
    return;
  }
  window.location.reload();
}

export const useLang = (): Lang => useSyncExternalStore(never, currentLang, () => "ar");

/** Keeps a number in one piece inside Arabic text, with its minus in front. */
export const isolate = (number: string) => (currentLang() === "ar" && number !== "—" ? `\u2066${number}\u2069` : number);

/** "Wood · Lemon (2026-03-31)" */
export const countName = (count: OldCount) => `${count[currentLang()]} (${isolate(count.day)})`;

/** "1,250.00 EGP" is "1,250.00 ج.م" in Arabic. */
function localMoney(text: string): string {
  const at = text.lastIndexOf(" ");
  if (at < 0 || currentLang() === "en") return text;
  return `${isolate(text.slice(0, at))} ${text.slice(at + 1) === "EGP" ? "ج.م" : text.slice(at + 1)}`;
}
export const displayMoney = (...args: Parameters<typeof plain.displayMoney>) => localMoney(plain.displayMoney(...args));
export const displayPrice = (...args: Parameters<typeof plain.displayPrice>) => localMoney(plain.displayPrice(...args));
export const displayPriceOrDash = (...args: Parameters<typeof plain.displayPriceOrDash>) =>
  localMoney(plain.displayPriceOrDash(...args));

/** Without piastres, which would only make a chart harder to read. */
export function displayPounds(value: string | null | undefined): string {
  if (!value) return "—";
  return localMoney(`${plain.groupThousands(plain.roundAway(plain.parseCents(value), 2, 0).toString())} EGP`);
}

/** Woods, grades and expense kinds are written in English inside a message. */
const names = new Map<string, string>();
export function learnNames(rows: { name_en?: string | null; name_ar?: string | null }[]) {
  for (const row of rows) if (row.name_en && row.name_ar) names.set(row.name_en, row.name_ar);
}

/** What the books said, in the language of the screens. */
export function errorText(error: unknown): string {
  const message = typeof error === "string" ? error : error instanceof Error ? error.message : "";
  if (currentLang() === "en") return message || "This did not work. Try again.";
  return message ? inArabic(message, names) : "لم ينجح ذلك. حاول مرة أخرى.";
}
