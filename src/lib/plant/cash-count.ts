/**
 * The money he counts at night, against the books. Until the month closes a difference is only
 * shown: most are lines he forgot, and typing them makes it smaller by itself. What the last count
 * of the month still misses or finds becomes a cost or a gain of that month when it closes, or it
 * would stay in the profit for good. From then on that count stands, like one of wood.
 */
import { assertDocumentDate, daysBefore, laterOf } from "./dates.ts";
import { type Cents, formatCents, parseCents } from "./decimal.ts";
import { signedLine } from "./late-cost.ts";
import { assertPeriodOpen, correctionDay, firstDay, type Month } from "./periods.ts";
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
  /** Money came or went in this month, and it was not counted after that. */
  toCount: boolean;
  /** The least the books hold from the end of the month on. */
  held: Cents;
};

/** The last count of every box in a month, from the first day of the books on. */
export async function boxCounts(q: Q, month: { from: string; to: string }): Promise<BoxCount[]> {
  const from = laterOf(month.from, (await firstDay(q)) ?? month.from);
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
    [from, month.to, [...WALLETS]],
  );
  return rows.map((r) => {
    const day = r.day?.slice(0, 10) ?? null;
    return {
      wallet: r.wallet, day, off: money(r.off ?? "0"), held: money(r.held),
      toCount: r.moved != null && (day == null || r.moved.slice(0, 10) > day),
    };
  });
}

type Difference = { wallet: Wallet; amount: Cents };

/** After this the boxes hold what was counted. */
async function bookDifferences(
  q: Q,
  args: { sourceId: number; docDate: string; createdBy: string; memo: string },
  boxes: Difference[],
) {
  const { memo, ...entry } = args;
  const source = { ...entry, sourceType: "CashDifference" };
  const found = boxes.filter((box) => box.amount !== 0n);
  if (!found.length) return;
  await postJournal(q, {
    ...source,
    repeatable: true,
    memo,
    lines: found.flatMap(({ wallet, amount }): JournalLine[] => [
      signedLine(walletAccount(wallet), amount),
      { ...signedLine(ACCOUNTS.CashCount, -amount), center: wallet === "Shop" ? "Trading" : "Admin" },
    ]),
  });
  for (const { wallet, amount } of found) {
    await postTreasury(q, {
      ...source, wallet, direction: amount > 0n ? "Inflow" : "Outflow", amount: amount > 0n ? amount : -amount, description: "Cash count",
    });
  }
}

/**
 * What closed months had as missing, and nothing has explained since. The boxes are taken together:
 * a transfer between them that is not typed yet makes one too full and another too empty.
 */
async function missingSoFar(q: Q): Promise<Cents> {
  let missing = 0n;
  for (const { off } of await q<{ off: string }>(
    `select sum(case t.direction when 'Inflow' then t.amount else -t.amount end)::text as off
       from treasury_ledger t join fiscal_periods p on p.id = t.source_id
      where t.source_type = 'CashDifference' group by p.id order by p.start_date`,
  )) {
    const left = missing - money(off);
    missing = left > 0n ? left : 0n;
  }
  return missing;
}

/**
 * Put what the last counts of the month missed or found in the books. Called once, by the month
 * close. Money that a closed month had as missing and that is there again, because he found it or
 * typed its paper late, is no gain of this month: it stands with the corrections.
 */
export async function postCashDifferences(q: Q, month: Month, args: { docDate: string; createdBy: string }) {
  let missing = await missingSoFar(q);
  const boxes = (await boxCounts(q, month)).map(({ wallet, off, held }): Difference => {
    // No more can be missing than there is.
    const most = held > 0n ? held : 0n;
    return { wallet, amount: -off > most ? -most : off };
  });
  const [own, old]: [Difference[], Difference[]] = [[], []];
  for (const { wallet, amount } of boxes) {
    // As much too much here as is missing in another box went from there to here. Nothing was found.
    const moved = boxes.some((other) => other.amount === -amount);
    const again = amount <= 0n || moved ? 0n : amount < missing ? amount : missing;
    missing -= again;
    own.push({ wallet, amount: amount - again });
    old.push({ wallet, amount: again });
  }
  const source = { ...args, sourceId: month.id };
  await bookDifferences(q, { ...source, memo: `Cash counts of ${month.code}` }, own);
  await withSetting(q, "app.corrects_on", daysBefore(month.from, 1), () =>
    bookDifferences(q, { ...source, memo: `Cash that closed months had as missing, found in ${month.code}` }, old),
  );
}

/**
 * A count that a close has booked stands. When `work` puts a paper from before it right, the box
 * keeps what was counted then. The first count since the day of that paper takes the difference: it
 * missed or found that much more or less. That is written beside the correction, on the first open
 * day, so the counts since then fit as they did.
 */
export async function letCashCountsStand<T>(q: Q, createdBy: string, work: () => Promise<T>): Promise<T> {
  const { last } = await one<{ last: number }>(q, `select coalesce(max(id), 0)::int as last from journal_entries`);
  const done = await work();
  const rows = await q<{ wallet: Wallet; month: number; day: string; moved: string }>(
    `select w.wallet, c.month, c.day::text as day, sum(l.debit - l.credit)::text as moved
       from unnest($1::text[], $2::text[]) with ordinality as w(wallet, account, place)
       join journal_lines l on l.account_code = w.account
       join journal_entries e on e.id = l.entry_id and e.id > $3 and e.corrects_on is not null
       cross join lateral (select s.period_id as month, max(r.doc_date) - 1 as day
                             from daily_reconciliation r
                             join fiscal_periods p on r.doc_date - 1 between p.start_date and p.end_date
                             -- Version 11.0 closed a month without its cash counts.
                             join month_snapshots s on s.period_id = p.id and s.body ? 'counts'
                            where r.wallet = w.wallet group by s.period_id having max(r.doc_date) - 1 >= e.corrects_on
                            order by 2 limit 1) c
      group by w.wallet, w.place, c.month, c.day having sum(l.debit - l.credit) <> 0 order by c.day, w.place`,
    [[...WALLETS], WALLETS.map(walletAccount), last],
  );
  for (const { wallet, month, day, moved } of rows) {
    const on = day.slice(0, 10);
    const { date: docDate } = await correctionDay(q, on);
    await withSetting(q, "app.corrects_on", on, () =>
      bookDifferences(q, { docDate, createdBy, sourceId: month, memo: `The cash count of ${on} stands` }, [{ wallet, amount: -money(moved) }]),
    );
  }
  return done;
}
