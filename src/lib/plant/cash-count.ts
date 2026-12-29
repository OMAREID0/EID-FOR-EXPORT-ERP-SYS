/**
 * The money he counts at night, against the books. Until the month closes a difference is only
 * shown: most are lines he forgot, and typing them makes it smaller by itself. What the last count
 * of the month still misses or finds becomes a cost or a gain of that month when it closes, or it
 * would stay in the profit for good.
 */
import { assertDocumentDate, daysBefore, laterOf } from "./dates.ts";
import { type Cents, formatCents, parseCents } from "./decimal.ts";
import { signedLine } from "./late-cost.ts";
import { assertPeriodOpen, firstDay, type Month } from "./periods.ts";
import { type JournalLine, type Q, money, one, postJournal, postTreasury, withSetting } from "./posting-core.ts";
import { ACCOUNTS, type Wallet, WALLETS, walletAccount } from "./types.ts";

/** What the books hold in a box at the end of a day. */
export async function heldOn(q: Q, wallet: Wallet, day: string): Promise<Cents> {
  const { held } = await one<{ held: string }>(
    q,
    `select coalesce(sum(case direction when 'Inflow' then amount else -amount end), 0)::text as held
       from treasury_ledger where wallet = $1 and doc_date <= $2`,
    [wallet, day],
  );
  return money(held);
}

/** Write down what he counted on the evening of a day. It is kept as what the next day starts with. */
export async function postCashCount(
  q: Q,
  args: { docDate: string; wallet: Wallet; countedCash: string; notes: string; createdBy: string },
) {
  assertDocumentDate(args.docDate);
  await assertPeriodOpen(q, args.docDate);
  const counted = parseCents(args.countedCash);
  const book = await heldOn(q, args.wallet, args.docDate);
  const variance = counted - book;
  await q(
    `insert into daily_reconciliation
      (doc_date, wallet, opening_book, counted_cash, variance, notes, created_by)
     values ($1,$2,$3,$4,$5,$6,$7)
     on conflict (doc_date, wallet) do update set
       opening_book = excluded.opening_book, counted_cash = excluded.counted_cash, variance = excluded.variance, notes = excluded.notes`,
    [daysBefore(args.docDate, -1), args.wallet, formatCents(book), formatCents(counted), formatCents(variance), args.notes, args.createdBy],
  );
  return { book: formatCents(book), variance: formatCents(variance) };
}

export type BoxCount = {
  wallet: Wallet;
  /** The last evening of the month it was counted. Null when it was not. */
  day: string | null;
  /** What he counted above what the books hold for that evening now. Below zero is missing. */
  off: Cents;
  /**
   * Money that is in the books twice: a close booked it as missing or found, and since then a
   * correction of that month typed it too. The next count takes one of them back.
   */
  twice: Cents;
  /** Money came or went in this month, and it was not counted after that. */
  toCount: boolean;
  /** The least the books hold from the end of the month on. */
  held: Cents;
};

/** What two amounts have in common, when both are missing money or both are found. */
function common(a: Cents, b: Cents): Cents {
  if (a > 0n && b > 0n) return a < b ? a : b;
  if (a < 0n && b < 0n) return a > b ? a : b;
  return 0n;
}

/** The last count of every box in a month, from the first day of the books on. */
export async function boxCounts(q: Q, month: { from: string; to: string }): Promise<BoxCount[]> {
  const from = laterOf(month.from, (await firstDay(q)) ?? month.from);
  const rows = await q<{
    wallet: Wallet; day: string | null; off: string | null; booked: string; typed: string; moved: string | null; held: string;
  }>(
    `with again as materialized (
       select l.account_code as account, e.source_type = 'CashDifference' as by_close, e.doc_date as day, l.debit - l.credit as m
         from journal_lines l join journal_entries e on e.id = l.entry_id
        where l.account_code = any($4::text[]) and (e.source_type = 'CashDifference' or e.corrects_on is not null))
     select w.wallet, c.day::text as day, (c.counted - b.at_count)::text as off, f.booked::text as booked, f.typed::text as typed,
            b.moved::text as moved, least(b.at_end, b.now)::text as held
       from unnest($3::text[], $4::text[]) with ordinality as w(wallet, account, place)
       left join lateral (select r.doc_date - 1 as day, r.counted_cash as counted from daily_reconciliation r
                           where r.wallet = w.wallet and r.doc_date - 1 between $1::date and $2::date
                           order by r.doc_date desc limit 1) c on true
       cross join lateral (
         select coalesce(sum(m) filter (where doc_date <= c.day), 0) as at_count, coalesce(sum(m) filter (where doc_date <= $2::date), 0) as at_end,
                coalesce(sum(m), 0) as now, max(doc_date) filter (where doc_date between $1::date and $2::date) as moved
           from (select doc_date, case direction when 'Inflow' then amount else -amount end as m
                   from treasury_ledger where wallet = w.wallet) t) b
       cross join lateral (
         select coalesce(sum(m) filter (where by_close and a.day < $1::date), 0) as booked,
                coalesce(sum(m) filter (where not by_close and a.day <= c.day
                  and a.day > coalesce((select max(r.doc_date) - 1 from daily_reconciliation r
                                         where r.wallet = w.wallet and r.doc_date - 1 < $1::date), $1::date - 1)), 0) as typed
           from again a where a.account = w.account) f
      order by w.place`,
    [from, month.to, [...WALLETS], WALLETS.map(walletAccount)],
  );
  return rows.map((r) => {
    const day = r.day?.slice(0, 10) ?? null;
    return {
      wallet: r.wallet, day, off: money(r.off ?? "0"), twice: common(money(r.booked), money(r.typed)), held: money(r.held),
      toCount: r.moved != null && (day == null || r.moved.slice(0, 10) > day),
    };
  });
}

/** Put what the last counts of the month missed or found in the books. Called once, by the month close. */
export async function postCashDifferences(q: Q, month: Month, args: { docDate: string; createdBy: string }) {
  const source = { ...args, sourceType: "CashDifference", sourceId: month.id };
  const found: { wallet: Wallet; amount: Cents; old: Cents }[] = [];
  for (const { wallet, off, twice, held } of await boxCounts(q, month)) {
    // No more can be missing than there is.
    const most = held > 0n ? held : 0n;
    const amount = -off > most ? -most : off;
    if (amount !== 0n) found.push({ wallet, amount, old: -common(-amount, twice) });
  }
  const post = async (memo: string, of: (box: { amount: Cents; old: Cents }) => Cents) => {
    const lines = found.flatMap((box): JournalLine[] => {
      const amount = of(box);
      if (amount === 0n) return [];
      return [
        signedLine(walletAccount(box.wallet), amount),
        { ...signedLine(ACCOUNTS.CashCount, -amount), center: box.wallet === "Shop" ? "Trading" : "Admin" },
      ];
    });
    if (lines.length) await postJournal(q, { ...source, repeatable: true, memo, lines });
  };
  await post(`Cash counts of ${month.code}`, (box) => box.amount - box.old);
  // Money that was in the books twice belongs to the closed month, and stands beside its correction.
  await withSetting(q, "app.corrects_on", daysBefore(month.from, 1), () =>
    post(`Cash counts of ${month.code}, mistakes of closed months`, (box) => box.old),
  );
  for (const { wallet, amount } of found) {
    await postTreasury(q, {
      ...source, wallet, direction: amount > 0n ? "Inflow" : "Outflow", amount: amount > 0n ? amount : -amount, description: "Cash count",
    });
  }
}
