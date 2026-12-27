import type { DictKey } from "@/lib/plant/i18n";
import { CASH_METHODS, type CashMethod, type Wallet, WALLETS } from "@/lib/plant/types";

type Tr = (key: DictKey) => string;

const NAME: Record<Wallet, DictKey> = { Vault: "vault", Bank: "bank", Bank2: "bankSecond", Shop: "shopBox" };

export type PayMethod = CashMethod | "CreditOnAccount";

export function walletName(tr: Tr, wallet: string): string {
  return tr(NAME[wallet as Wallet] ?? "wallet");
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
