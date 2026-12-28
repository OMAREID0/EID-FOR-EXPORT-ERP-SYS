/**
 * A count says what was there on the evening of its day, and that stands. What is typed, corrected
 * or cancelled later for a day before it changes what the books held on that evening. So the first
 * count since that day missed or found more, or less, than it did: its month gets the right loss,
 * and what lies in the stock stays as he counted it.
 */
import { formatScaled, parseScaled } from "./decimal.ts";
import type { Name } from "./doc-names.ts";
import { type DictKey, type Lang, locName, t } from "./i18n.ts";
import { type CostSource } from "./late-cost.ts";
import { correctionDay } from "./periods.ts";
import { type Q, correctsOn, withSetting } from "./posting-core.ts";
import { bagsAtCount } from "./posting-ops.ts";
import { sacksAtCount } from "./posting-packing.ts";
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
  /** A run with this charcoal was opened again. Its bags come back when it is finished. */
  runOpen: boolean;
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

const COUNTS = `
  with ${MOVES},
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
         c.what = 'charcoal' and exists (
           select 1 from charcoal_lots l join production_batches b on b.id = l.batch_id and b.reopened and b.status <> 'Closed'
            where l.grade_id = c.good and l.bag_weight_kg = c.kg) as run_open,
         coalesce(w.name_en, g.name_en, p.name) as name_en, coalesce(w.name_ar, g.name_ar, p.name) as name_ar
    from wanted c
    left join now h on h.what = c.what and h.good = c.good and h.kg = c.kg
    left join differences d on d.what = c.what and d.good = c.good and d.kg = c.kg and d.day = c.day
    left join wood_types w on c.what = 'wood' and w.id = c.good
    left join charcoal_grades g on c.what = 'charcoal' and g.id = c.good
    left join packing_items p on c.what = 'bags' and p.id = c.good
   order by c.what desc, c.good, c.kg, c.day`;

type Row = {
  what: Goods["what"]; good: number; kg: string; count: number; day: string; counted: string; to_load: string; off: string; gap: string;
  run_open: boolean; name_en: string; name_ar: string;
};

const exact = (n: string) => parseScaled(n, DECIMALS);

/** Every count of some goods, or of everything, with what it says and what the books say. */
export async function countDays(q: Q, of?: Goods): Promise<CountDay[]> {
  const rows = await q<Row>(COUNTS, [of?.what ?? null, of?.id ?? null, of?.kg ?? null]);
  return rows.map((r) => {
    const say = (lang: Lang) =>
      [
        t(lang, KIND[r.what]),
        locName(lang, r),
        r.what === "charcoal" && Number(r.kg) !== Number(KILO_BAG) && weightLabel(r.kg, "kg", t(lang, "kg"), t(lang, "ton")),
      ].filter(Boolean).join(" · ");
    return {
      what: r.what, id: r.good, kg: r.kg, count: r.count, name: { en: say("en"), ar: say("ar") }, day: r.day.slice(0, 10),
      counted: exact(r.counted), off: exact(r.off), gap: exact(r.gap), toLoad: exact(r.to_load), runOpen: r.run_open,
    };
  });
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
export const toCountAgain = async (q: Q) => (await oldCounts(q)).filter((c) => c.gap !== 0n && !c.runOpen).map(nameOf);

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
  const done = await work();
  if (refused?.(done)) return { ...done, counts: [] };
  let after = await countDays(q);
  // What this work changed. Another number is another count, which fits when it is typed.
  const touched = new Set<string>();
  for (const c of after) {
    const was = before.get(nameOf(c).key);
    if (c.gap !== (was?.count === c.count ? was.gap : 0n)) touched.add(goodsKey(c));
  }
  if (touched.size) {
    let goods = "";
    let from = false;
    /** What the counts before this one took, or could not take. */
    let known = 0n;
    for (const c of after) {
      if (goodsKey(c) !== goods) [goods, from, known] = [goodsKey(c), false, 0n];
      if (!touched.has(goods) || c.runOpen) continue;
      // Older counts, before the first one that this work changed, stay as they are.
      from ||= c.gap !== (before.get(nameOf(c).key)?.gap ?? 0n);
      if (!from || c.gap === known) continue;
      await giveToCount(q, c, c.gap - known, createdBy);
      known = c.gap;
    }
    after = await countDays(q);
  }
  const counts = after.flatMap((c) => {
    const was = before.get(nameOf(c).key);
    const same = was?.count === c.count;
    if (c.gap !== 0n && !c.runOpen && c.gap !== (same ? was.gap : 0n)) return [newsOf(c, was?.off ?? c.off)];
    return same && c.off !== was.off ? [newsOf(c, was.off)] : [];
  });
  return { ...done, counts };
}

/** The first count of some goods on a day or after it. */
export const firstCountSince = async (q: Q, of: Goods, day: string) => (await countDays(q, of)).find((c) => c.day >= day);

/** The count that missed goods which were used before it, when the books held them on that day. */
export async function countThatMissed(q: Q, of: Goods, day: string, need: bigint): Promise<CountDay | undefined> {
  const first = await firstCountSince(q, of, day);
  return first && (await stockOn(q, of, day)) >= need ? first : undefined;
}

/**
 * Goods that were used before a count, and are typed only now. The count missed them, so it gives
 * them back. `need` is what the document takes and `have` what the stock holds today, as he types
 * them. When the books did not hold as much on that day either, nothing changes.
 */
export async function giveBackMissed(
  q: Q,
  of: Goods,
  args: { docDate: string; need: string; have: string; createdBy: string },
): Promise<boolean> {
  const [need, have] = [exact(args.need), exact(args.have)];
  if (need <= have) return false;
  const count = await countThatMissed(q, of, (await correctsOn(q)) ?? args.docDate, need);
  if (count) await giveToCount(q, count, have - need, args.createdBy);
  return count != null;
}
