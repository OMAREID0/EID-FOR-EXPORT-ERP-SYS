/**
 * The money he counts at night, against the books. Until the month closes a difference is only
 * shown: most are lines he forgot, and typing them makes it smaller by itself. What the last count
 * of the month still misses or finds becomes a cost or a gain of that month when it closes, or it
 * would stay in the profit for good.
 */
import type { Cents } from "./decimal.ts";
import { signedLine } from "./late-cost.ts";
import type { Month } from "./periods.ts";
import { type JournalLine, type Q, money, postJournal, postTreasury } from "./posting-core.ts";
import { ACCOUNTS, type Wallet, WALLETS, walletAccount } from "./types.ts";

export type BoxCount = {
  wallet: Wallet;
  /** The last evening of the month it was counted. Null when it was not. */
  day: string | null;
  /** What he counted above what the books hold for that evening now. Below zero is missing. */
  off: Cents;
  /** Money came or went in this month, and it was not counted after that. */
  toCount: boolean;
  /** The least the books hold from the end of the month on. */
  held: Cents;
};

/** An evening is written down as what the next day starts with. */
export async function boxCounts(q: Q, month: { from: string; to: string }): Promise<BoxCount[]> {
  const rows = await q<{ wallet: Wallet; day: string | null; off: string | null; moved: string | null; held: string }>(
    `select w.wallet, c.day::text as day, (c.counted - b.at_count)::text as off, b.moved::text as moved, least(b.at_end, b.now)::text as held
       from unnest($3::text[]) with ordinality as w(wallet, place)
       left join lateral (select r.doc_date - 1 as day, r.counted_cash as counted from daily_reconciliation r
                           where r.wallet = w.wallet and r.doc_date - 1 between $1::date and $2::date
                           order by r.doc_date desc limit 1) c on true
       cross join lateral (
         select coalesce(sum(m) filter (where doc_date <= c.day), 0) as at_count, coalesce(sum(m) filter (where doc_date <= $2::date), 0) as at_end,
                coalesce(sum(m), 0) as now, max(doc_date) filter (where doc_date between $1::date and $2::date) as moved
           from (select doc_date, case direction when 'Inflow' then amount else -amount end as m
                   from treasury_ledger where wallet = w.wallet) t) b
      order by w.place`,
    [month.from, month.to, [...WALLETS]],
  );
  return rows.map((r) => {
    const day = r.day?.slice(0, 10) ?? null;
    return {
      wallet: r.wallet, day, off: money(r.off ?? "0"), held: money(r.held),
      toCount: r.moved != null && (day == null || r.moved.slice(0, 10) > day),
    };
  });
}

/** Put what the last counts of the month missed or found in the books. Called once, by the month close. */
export async function postCashDifferences(q: Q, month: Month, args: { docDate: string; createdBy: string }) {
  const source = { ...args, sourceType: "CashDifference", sourceId: month.id };
  const found: { wallet: Wallet; amount: Cents }[] = [];
  for (const { wallet, off, held } of await boxCounts(q, month)) {
    // No more can be missing than there is.
    const most = held > 0n ? held : 0n;
    const amount = -off > most ? -most : off;
    if (amount !== 0n) found.push({ wallet, amount });
  }
  if (!found.length) return;
  const lines = found.flatMap(({ wallet, amount }): JournalLine[] => [
    signedLine(walletAccount(wallet), amount),
    { ...signedLine(ACCOUNTS.CashCount, -amount), center: wallet === "Shop" ? "Trading" : "Admin" },
  ]);
  await postJournal(q, { ...source, memo: `Cash counts of ${month.code}`, lines });
  for (const { wallet, amount } of found) {
    await postTreasury(q, {
      ...source, wallet, direction: amount > 0n ? "Inflow" : "Outflow", amount: amount > 0n ? amount : -amount, description: "Cash count",
    });
  }
}
