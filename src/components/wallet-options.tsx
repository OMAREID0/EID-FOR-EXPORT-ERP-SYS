import { isolate } from "@/components/language";
import { groupThousands } from "@/lib/plant/decimal";
import type { DictKey } from "@/lib/plant/i18n";
import { CASH_METHODS, type CashMethod, type Wallet, WALLETS } from "@/lib/plant/types";

type Tr = (key: DictKey) => string;

const NAME: Record<Wallet, DictKey> = { Vault: "vault", Bank: "bank", Bank2: "bankSecond", Shop: "shopBox" };

export type PayMethod = CashMethod | "CreditOnAccount";

export function walletName(tr: Tr, wallet: string): string {
  return tr(NAME[wallet as Wallet] ?? "wallet");
}

export const lastCount = (tr: Tr, day: string | null) =>
  day ? tr("countedOnDay").replace("{day}", isolate(day)) : tr("neverCounted");

/** "Shop cash box (counted on 14 June): 300.00 EGP missing". `off` is below zero when money is missing. */
export function countedBox(tr: Tr, wallet: Wallet, day: string | null, off: string): string {
  const box = `${walletName(tr, wallet)} (${day ? lastCount(tr, day) : tr("notThisMonth")})`;
  if (Number(off) === 0) return box;
  const gap = tr(off.startsWith("-") ? "boxShort" : "boxOver").replace("{amount}", isolate(groupThousands(off.replace("-", ""))));
  return `${box}: ${gap}`;
}

export function methodName(tr: Tr, method: string): string {
  if (method === "CreditOnAccount") return tr("credit");
  if (method === "Mixed") return tr("mixed");
  if (method === "Wages") return tr("wages");
  return walletName(tr, method === "CashVault" ? "Vault" : method);
}

// Plain functions, not components: Select reads the option elements of its children.
export function walletOptions(tr: Tr) {
  return WALLETS.map((w) => (
    <option key={w} value={w}>
      {walletName(tr, w)}
    </option>
  ));
}

export function methodOptions(tr: Tr, extra: ("CreditOnAccount" | "Mixed")[] = []) {
  return [...CASH_METHODS, ...extra].map((m) => (
    <option key={m} value={m}>
      {methodName(tr, m)}
    </option>
  ));
}
