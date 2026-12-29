/**
 * A pile is counted by eye. Ten tons that he did not see in March are a cost of March, and a later
 * count finds them, maybe after one that made the same mistake. That gain is no work of its month:
 * it takes back a mistake of March. When a month closes, that part of its counts goes to the
 * corrections, outside the markup of the month. What is missing always counts in the month that
 * misses it, so no loss can hide there.
 */
import { daysBefore } from "./dates.ts";
import type { Cents } from "./decimal.ts";
import { signedLine } from "./late-cost.ts";
import type { Month } from "./periods.ts";
import { type JournalLine, postJournal, type Q, withSetting } from "./posting-core.ts";
import { ACCOUNTS } from "./types.ts";

/** What each count found (above zero) or missed, with a line of nothing for a count that fitted. Four decimals. */
const FOUND = `
  found(what, good, kg, day, n, value) as (
    select 'wood', wood_type_id, 0::numeric, doc_date, sum(tons_counted - tons_expected), sum(value_difference) * 100
      from wood_settlements group by wood_type_id, doc_date
     union all
    select what, good, kg, day, sum(n), sum(value) from (
      select 'charcoal' as what, l.grade_id as good, l.bag_weight_kg as kg, coalesce(m.corrects_on, m.doc_date) as day, m.bags as n, m.cost_piastres as value
        from internal_moves m join charcoal_lots l on l.id = m.lot_id where m.kind = 'Count'
       union all
      select 'bags', item_id, 0, coalesce(corrects_on, doc_date), quantity, value_piastres from packing_moves where kind = 'Count'
       union all
      select case when item_id is null then 'charcoal' else 'bags' end, coalesce(item_id, grade_id), coalesce(bag_weight_kg, 0), doc_date, 0, 0
        from stock_counts) x group by what, good, kg, day)`;

const STOCK = {
  wood: [ACCOUNTS.WoodVariance, ACCOUNTS.WoodInventory],
  charcoal: [ACCOUNTS.StockCount, ACCOUNTS.CharcoalInventory],
  bags: [ACCOUNTS.StockCount, ACCOUNTS.PackingMaterials],
} as const;

type Mistake = { what: keyof typeof STOCK; amount: Cents };

/**
 * Every pile that was counted in the month. `value` is what its counts found or missed in money, and
 * `again` is the part of it that the months before had as missing.
 */
async function countedPiles(q: Q, month: { from: string; to: string }): Promise<{ what: Mistake["what"]; value: Cents; again: Cents }[]> {
  const rows = await q<{ what: Mistake["what"]; pile: string; older: boolean; n: string; value: string }>(
    `with ${FOUND}
     select what, what || good || '/' || kg as pile, day < $1 as older, (n * 10000)::bigint::text as n, value::bigint::text as value
       from found
      where day <= $2 and (what, good, kg) in (select what, good, kg from found where day between $1 and $2)
      order by pile, day`,
    [month.from, month.to],
  );
  // `missed` was not found since. A count finds what its own month missed first.
  const piles = new Map<string, { what: Mistake["what"]; own: bigint; missed: bigint; value: Cents; again: Cents }>();
  for (const { what, pile, older, ...r } of rows) {
    const [n, value] = [BigInt(r.n), BigInt(r.value)];
    const now = piles.get(pile) ?? { what, own: 0n, missed: 0n, value: 0n, again: 0n };
    piles.set(pile, now);
    if (older) {
      now.missed = now.missed > n ? now.missed - n : 0n;
      continue;
    }
    const left = now.own < 0n ? n + now.own : n;
    const back = left <= 0n ? 0n : left < now.missed ? left : now.missed;
    now.own += n - back;
    now.missed -= back;
    now.value += value;
    if (back !== 0n) now.again += (value * back) / n;
  }
  return [...piles.values()];
}

/** What the counts of a month found again of what the months before it had missed, in money. */
export async function countMistakes(q: Q, month: { from: string; to: string }): Promise<Mistake[]> {
  const totals = new Map<Mistake["what"], Cents>();
  for (const { what, again } of await countedPiles(q, month)) totals.set(what, (totals.get(what) ?? 0n) + again);
  return [...totals].flatMap(([what, amount]) => (amount === 0n ? [] : [{ what, amount }]));
}

/** What the counts of a month found in some piles, whatever they missed in others. */
export async function foundInPiles(q: Q, month: { from: string; to: string }): Promise<Cents> {
  return (await countedPiles(q, month)).reduce((sum, p) => (p.value > p.again ? sum + p.value - p.again : sum), 0n);
}

/** Called once, by the month close. The stock does not move: it goes out and in again on the same day. */
export async function postCountMistakes(q: Q, month: Month, args: { docDate: string; createdBy: string }) {
  const mistakes = await countMistakes(q, month);
  if (!mistakes.length) return;
  const post = (memo: string, sign: bigint) =>
    postJournal(q, {
      ...args,
      sourceType: "CountMistake",
      sourceId: month.id,
      repeatable: true,
      memo,
      lines: mistakes.flatMap(({ what, amount }): JournalLine[] => {
        const [variance, stock] = STOCK[what];
        return [signedLine(variance, sign * amount), signedLine(stock, -sign * amount)];
      }),
    });
  await post(`Counts of ${month.code} without mistakes of older counts`, 1n);
  await withSetting(q, "app.corrects_on", daysBefore(month.from, 1), () => post(`Mistakes of older counts, found in ${month.code}`, -1n));
}
