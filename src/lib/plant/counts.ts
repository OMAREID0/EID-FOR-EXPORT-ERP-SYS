/**
 * A count says what was there on the evening of its day, and that stands. What is typed, corrected
 * or cancelled later for a day before it changes what the books held on that evening. So the first
 * count since that day missed or found more, or less, than it did: its month gets the right loss,
 * and what lies in the stock stays as he counted it.
 */
import { formatScaled, parseScaled, plainNumber } from "./decimal.ts";
import type { Name } from "./doc-names.ts";
import { type DictKey, type Lang, locName, t } from "./i18n.ts";
import { type CostSource } from "./late-cost.ts";
import { correctionDay } from "./periods.ts";
import { type Q, correctsOn, withSetting } from "./posting-core.ts";
import { bagsAtCount } from "./posting-ops.ts";
import { sacksAtCount, watchLateBags } from "./posting-packing.ts";
import { KILO_BAG } from "./types.ts";
import { weightLabel } from "./units.ts";
import { woodAtCount } from "./wood-piles.ts";

/** Wood by its species, charcoal by its grade and size of bag, empty bags by their item. */
export type Goods = { what: "wood" | "charcoal" | "bags"; id: number; kg: string };

export const woodOf = (id: number): Goods => ({ what: "wood", id, kg: "0" });
export const charcoalOf = (id: number, kg: string): Goods => ({ what: "charcoal", id, kg });
export const sacksOf = (id: number): Goods => ({ what: "bags", id, kg: "0" });

/** The last count of a day. Tons, bags and kilograms all have four decimals here. */
export type CountDay = Goods & {
  /** Its number: a count typed again on the same day is another one. */
  count: number;
  name: Name;
  day: string;
  counted: bigint;
  /** What the count missed (below zero) or found. */
  off: bigint;
  /** What the books hold on that evening above what he counted. */
  gap: bigint;
  /** Wood that he was going to load that day, and did not type yet. It is no part of the gap. */
  toLoad: bigint;
  /** Runs that were opened again, and had bags here on that evening. They come back when they are finished. */
  runsOpen: number;
};

const DECIMALS = 4;
const KIND: Record<Goods["what"], DictKey> = { wood: "countWood", charcoal: "countStore", bags: "emptyBags" };

/**
 * Everything that came or left since the books know it, each on its real day: a document that puts
 * a closed month right stands for the day of the first one. Wood of kilns that were full on the
 * first day never lay on a pile.
 */
const MOVES = `
  yard as (
    select l.id, l.wood_type_id as good, l.origin, l.doc_date as day, l.tons_original as made, l.tons_remaining as here
      from wood_lots l
     where l.cancelled_on is null
       and not exists (select 1 from batch_wood_layers x join opening_items i on i.kind = 'Kiln' and i.ref_id = x.batch_id
                        where x.wood_lot_id = l.id)),
  store as (
    select l.id, l.grade_id as good, l.bag_weight_kg as kg, l.closed_doc_date as day, l.bags_original as made, l.bags_remaining as here
      from charcoal_lots l where l.cancelled_on is null),
  now(what, good, kg, n) as (
    select 'wood', good, 0::numeric, sum(here) from yard group by good
     union all select 'charcoal', good, kg, sum(here) from store group by good, kg
     union all select 'bags', id, 0, quantity from packing_items),
  moves(what, good, kg, day, n) as (
    select 'wood', good, 0::numeric, day, made from yard where origin <> 'Count'
     union all
    select 'wood', w.good, 0, b.start_doc_date, -x.take_tons
      from batch_wood_layers x join yard w on w.id = x.wood_lot_id join production_batches b on b.id = x.batch_id
     union all
    select 'wood', w.good, 0, s.doc_date, x.tons
      from wood_settlement_lines x join yard w on w.id = x.wood_lot_id join wood_settlements s on s.id = x.settlement_id
     union all
    -- Bags that a kiln or a sorting order made are in the list of moves. Of all others only the lot knows.
    select 'charcoal', s.good, s.kg, s.day, s.made from store s
     where not exists (select 1 from internal_moves m where m.lot_id = s.id and m.bags > 0 and (m.kind = 'HandOver'
              or m.kind = 'Sort' and exists (select 1 from preparation_outputs o where o.lot_id = s.id and o.batch_id = m.source_id)))
     union all
    select 'charcoal', s.good, s.kg, coalesce(m.corrects_on, m.doc_date), m.bags
      from internal_moves m join store s on s.id = m.lot_id where m.bags <> 0
     union all
    select 'charcoal', s.good, s.kg, coalesce(p.corrects_on, p.doc_date), -p.quantity
      from packing_moves p join store s on s.id = p.source_id where p.source_type = 'PackingFromCharcoal'
     union all
    select 'bags', item_id, 0, coalesce(corrects_on, doc_date), quantity from packing_moves where quantity <> 0)`;

/** What the runs had made that are open again: the bags that went back when each was opened last. */
const OPEN_AGAIN = `
  open_again(run, good, kg, day) as (
    select b.id, l.grade_id, l.bag_weight_kg, l.closed_doc_date
      from production_batches b
      join internal_moves m on m.batch_id = b.id and m.kind = 'Reopen'
      join charcoal_lots l on l.id = m.lot_id
     where b.reopened and b.status <> 'Closed'
       and m.id > coalesce((select max(h.id) from internal_moves h where h.batch_id = b.id and h.kind = 'HandOver' and h.bags > 0), 0))`;

const COUNTS = `
  with ${MOVES}, ${OPEN_AGAIN},
  counts(what, good, kg, count, day, counted, to_load) as (
    (select distinct on (wood_type_id, doc_date) 'wood', wood_type_id, 0::numeric, id, doc_date, tons_counted, tons_waiting
       from wood_settlements order by wood_type_id, doc_date, id desc)
     union all
    (select distinct on (grade_id, bag_weight_kg, item_id, doc_date) case when item_id is null then 'charcoal' else 'bags' end,
            coalesce(item_id, grade_id), coalesce(bag_weight_kg, 0), id, doc_date, counted, 0
       from stock_counts order by grade_id, bag_weight_kg, item_id, doc_date, id desc)),
  wanted as (select * from counts where $1::text is null or (what = $1 and good = $2::int and kg = $3::numeric)),
  since as (
    select what, good, kg, day, sum(sum(n)) over (partition by what, good, kg order by day desc) as n
      from moves where (what, good, kg) in (select what, good, kg from wanted) group by what, good, kg, day),
  differences(what, good, kg, day, n) as (
    select 'wood', wood_type_id, 0::numeric, doc_date, sum(tons_counted - tons_expected) from wood_settlements group by wood_type_id, doc_date
     union all
    select 'charcoal', s.good, s.kg, coalesce(m.corrects_on, m.doc_date), sum(m.bags)
      from internal_moves m join store s on s.id = m.lot_id where m.kind = 'Count' group by 2, 3, 4
     union all
    select 'bags', item_id, 0, coalesce(corrects_on, doc_date), sum(quantity) from packing_moves where kind = 'Count' group by 2, 4)
  select c.what, c.good, c.kg::text as kg, c.count, c.day::text as day, c.counted::text as counted, c.to_load::text as to_load,
         coalesce(d.n, 0)::text as off,
         (coalesce(h.n, 0) - coalesce((select s.n from since s where s.what = c.what and s.good = c.good and s.kg = c.kg and s.day > c.day
                                        order by s.day limit 1), 0) - c.counted - c.to_load)::text as gap,
         (select count(distinct o.run) from open_again o
           where c.what = 'charcoal' and o.good = c.good and o.kg = c.kg and o.day <= c.day)::int as runs_open,
         coalesce(w.name_en, g.name_en, p.name) as name_en, coalesce(w.name_ar, g.name_ar, p.name) as name_ar
    from wanted c
    left join now h on h.what = c.what and h.good = c.good and h.kg = c.kg
    left join differences d on d.what = c.what and d.good = c.good and d.kg = c.kg and d.day = c.day
    left join wood_types w on c.what = 'wood' and w.id = c.good
    left join charcoal_grades g on c.what = 'charcoal' and g.id = c.good
    left join packing_items p on c.what = 'bags' and p.id = c.good
   order by c.what desc, c.good, c.kg, c.day`;

/** A count more than 5% away from the books is worth a look: a zero too many is a loss at once. */
export function farOff(difference: string | number, counted: string | number): boolean {
  return Math.abs(Number(difference)) * 20 > Number(plainNumber(String(counted))) - Number(difference);
}

type Row = {
  what: Goods["what"]; good: number; kg: string; count: number; day: string; counted: string; to_load: string; off: string; gap: string;
  runs_open: number; name_en: string; name_ar: string;
};

const exact = (n: string) => parseScaled(n, DECIMALS);

/** "Store · Lemon · 20 kg" */
export function goodsName(of: { what: Goods["what"]; kg: string; name_en: string; name_ar: string }): Name {
  const say = (lang: Lang) =>
    [
      t(lang, KIND[of.what]),
      locName(lang, of),
      of.what === "charcoal" && Number(of.kg) !== Number(KILO_BAG) && weightLabel(of.kg, "kg", t(lang, "kg"), t(lang, "ton")),
    ].filter(Boolean).join(" · ");
  return { en: say("en"), ar: say("ar") };
}

/** Every count of some goods, or of everything, with what it says and what the books say. */
export async function countDays(q: Q, of?: Goods): Promise<CountDay[]> {
  const rows = await q<Row>(COUNTS, [of?.what ?? null, of?.id ?? null, of?.kg ?? null]);
  return rows.map((r) => ({
    what: r.what, id: r.good, kg: r.kg, count: r.count, name: goodsName(r), day: r.day.slice(0, 10),
    counted: exact(r.counted), off: exact(r.off), gap: exact(r.gap), toLoad: exact(r.to_load), runsOpen: r.runs_open,
  }));
}

/** What the books held of some goods on the evening of a day. */
export async function stockOn(q: Q, of: Goods, day: string): Promise<bigint> {
  const [row] = await q<{ n: string }>(
    `with ${MOVES}
     select (coalesce((select n from now where what = $1 and good = $2::int and kg = $3::numeric), 0)
             - coalesce((select sum(n) from moves where what = $1 and good = $2::int and kg = $3::numeric and day > $4::date), 0))::text as n`,
    [of.what, of.id, of.kg, day],
  );
  return exact(row!.n);
}

const goodsKey = (c: Goods) => `${c.what}:${c.id}:${c.kg}`;

/** The last count of everything up to a day, when it does not fit the books any more. */
export async function oldCounts(q: Q, upTo?: string): Promise<CountDay[]> {
  const last = new Map<string, CountDay>();
  for (const c of await countDays(q)) if (!upTo || c.day <= upTo) last.set(goodsKey(c), c);
  return [...last.values()].filter((c) => c.gap !== 0n || c.toLoad !== 0n);
}

/** What a list or a message says about a count. */
export type CountName = Name & { key: string; what: Goods["what"]; day: string };
export const nameOf = (c: CountDay): CountName => ({ key: `${goodsKey(c)}:${c.day}`, what: c.what, ...c.name, day: c.day });

/** Only another count puts these right. The others wait for something that he still has to type. */
export const toCountAgain = async (q: Q) => (await oldCounts(q)).filter((c) => c.gap !== 0n && !c.runsOpen).map(nameOf);

/**
 * The books hold `change` more on the evening of a count than he counted. The count takes it: it
 * missed as much more, or found as much less. Below zero it is the other way. Returns what it took,
 * which is less when the stock of today does not hold as much.
 */
async function giveToCount(q: Q, count: CountDay, change: bigint, createdBy: string): Promise<bigint> {
  const { id, kg, day } = count;
  const on = await correctionDay(q, day);
  const source: CostSource & { reason: string } = {
    sourceType: "CountStands", sourceId: count.count, docDate: on.date, createdBy, reason: "The count stands",
  };
  // A count of a closed month is put right in the oldest open one, for its own month.
  return withSetting(q, "app.corrects_on", on.correctsOn ?? "", async () => {
    if (count.what === "wood") return woodAtCount(q, { woodTypeId: id, day }, change, source);
    if (count.what === "bags") return (await sacksAtCount(q, { itemId: id, day }, change / 10_000n, source)) * 10_000n;
    return (await bagsAtCount(q, { gradeId: id, bagKg: kg, day }, change / 10n, source)) * 10n;
  });
}

/** A count that still says what he saw, but missed or found something else than before. */
export type CountNews = CountName & {
  unit: "kg" | "bags";
  /** Below zero is missing, above zero was found. */
  was: string;
  now: string;
  /** It does not fit the books any more, and only another count puts it right. */
  again: boolean;
};

function newsOf(c: CountDay, was: bigint): CountNews {
  const kilos = c.what === "wood" || Number(c.kg) === Number(KILO_BAG);
  // A ton is 1,000 kg.
  const size = (n: bigint) => String(Number(formatScaled(c.what === "wood" ? n * 1000n : n, DECIMALS)));
  return { ...nameOf(c), unit: kilos ? "kg" : "bags", was: size(was), now: size(c.off), again: c.gap !== 0n };
}

/**
 * Does the work, and lets the counts stand: what it changed on the evenings of the counts goes to
 * the first count since then. Says which counts changed, and which do not fit any more. Work that
 * was `refused` is taken back by the caller.
 */
export async function letCountsStand<T extends object>(
  q: Q,
  createdBy: string,
  work: () => Promise<T>,
  refused?: (done: T) => boolean,
): Promise<T & { counts: CountNews[] }> {
  const before = new Map((await countDays(q)).map((c) => [nameOf(c).key, c]));
  /** The same count before the work. Another number is another count. */
  const sameBefore = (c: CountDay) => {
    const was = before.get(nameOf(c).key);
    return was?.count === c.count ? was : undefined;
  };
  /** While a run is open again, the gap of a count says nothing: its bags are not in the books. */
  const gapBefore = (c: CountDay) => {
    const was = sameBefore(c);
    return was && !was.runsOpen ? was.gap : 0n;
  };
  /** What a count has to take, and what it could not take before. Null while it waits for a run. */
  const due = (c: CountDay): [now: bigint, before: bigint] | null => {
    if (!c.runsOpen) return [c.gap, gapBefore(c)];
    const was = sameBefore(c);
    // Only what else changed is the business of the count. The rest is, when the run is finished.
    return was?.runsOpen === c.runsOpen ? [c.gap - was.gap, 0n] : null;
  };
  const priceLateBags = await watchLateBags(q);
  const done = await work();
  if (refused?.(done)) return { ...done, counts: [] };
  await priceLateBags(createdBy);
  let after = await countDays(q);
  const touched = new Set<string>();
  for (const c of after) {
    const take = due(c);
    if (take && take[0] !== take[1]) touched.add(goodsKey(c));
  }
  if (touched.size) {
    let goods = "";
    let from = false;
    /** What the counts before this one took, or could not take. */
    let known = 0n;
    for (const c of after) {
      if (goodsKey(c) !== goods) [goods, from, known] = [goodsKey(c), false, 0n];
      const take = touched.has(goods) && due(c);
      if (!take) continue;
      const [now, was] = take;
      // Older counts, before the first one that this work changed, stay as they are.
      from ||= now !== was;
      if (!from || now === known) continue;
      await giveToCount(q, c, now - known, createdBy);
      known = now;
    }
    after = await countDays(q);
  }
  const counts = after.flatMap((c) => {
    const was = sameBefore(c);
    if (c.gap !== 0n && !c.runsOpen && c.gap !== gapBefore(c)) return [newsOf(c, was?.off ?? c.off)];
    return was && c.off !== was.off ? [newsOf(c, was.off)] : [];
  });
  return { ...done, counts };
}

/** The first count of some goods on a day or after it. */
export async function firstCountSince(q: Q, of: Goods, day: string): Promise<CountDay | undefined> {
  const [since] = await q(
    `select 1 from wood_settlements where $1 = 'wood' and wood_type_id = $2 and doc_date >= $4::date
      union all
     select 1 from stock_counts
      where doc_date >= $4::date
        and case $1 when 'bags' then item_id = $2 when 'charcoal' then grade_id = $2 and bag_weight_kg = $3::numeric else false end
      limit 1`,
    [of.what, of.id, of.kg, day],
  );
  return since && (await countDays(q, of)).find((c) => c.day >= day);
}

/** What is left today of the goods that were there on a day. Empty bags have no lots. */
async function leftOf(q: Q, of: Goods, day: string): Promise<bigint> {
  const [row] = await q<{ n: string }>(
    `select coalesce(case $1
       when 'wood' then (select sum(tons_remaining) from wood_lots where wood_type_id = $2 and stage = 'Ready' and doc_date <= $4::date)
       when 'charcoal' then (select sum(bags_remaining) from charcoal_lots
                              where grade_id = $2 and bag_weight_kg = $3::numeric and closed_doc_date <= $4::date)
       else (select quantity from packing_items where id = $2) end, 0)::text as n`,
    [of.what, of.id, of.kg, day],
  );
  return exact(row!.n);
}

/**
 * Before goods are taken: when they were used before a count and are typed only now, that count
 * missed them. It gives back all that it missed, so the oldest are taken as on that day, and
 * letCountsStand lets it miss the rest again. When that is not enough it found some, but only if
 * the books held as much on that day.
 */
export async function giveBackMissed(q: Q, of: Goods, args: { docDate: string; need: string; createdBy: string }): Promise<void> {
  const day = (await correctsOn(q)) ?? args.docDate;
  const count = await firstCountSince(q, of, day);
  if (!count) return;
  const need = exact(args.need);
  let back = count.off < 0n ? -count.off : 0n;
  const short = need - (await leftOf(q, of, day));
  // On its own day a count comes in the evening, after everything else.
  if (short > back && (await stockOn(q, of, day)) - (count.day === day ? count.off : 0n) >= need) back = short;
  if (back > 0n) await giveToCount(q, count, -back, args.createdBy);
}
