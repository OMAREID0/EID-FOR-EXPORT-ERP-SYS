/**
 * A count says what was there on the evening of its day. What is typed, corrected or cancelled
 * after it can change what the books hold on that evening. The loss or gain of the count is not
 * right any more then, and only another count puts it right.
 */
import type { Name } from "./doc-names.ts";
import { type DictKey, type Lang, locName, t } from "./i18n.ts";
import type { Q } from "./posting-core.ts";
import { KILO_BAG } from "./types.ts";
import { weightLabel } from "./units.ts";

export type OldCount = Name & {
  key: string;
  what: "wood" | "charcoal" | "bags";
  day: string;
  /** What the books hold on that evening, less what he counted. */
  gap: string;
  /** Wood he was going to load that day, and did not type yet. */
  waits: boolean;
};

const KIND: Record<OldCount["what"], DictKey> = { wood: "countWood", charcoal: "countStore", bags: "emptyBags" };

/**
 * The last count of everything that was counted. The books of its evening are what they hold now,
 * without what came since and with what left since. A document that puts a closed month right
 * stands for the day of the first one.
 */
const LAST_COUNTS = `
  select 'wood' as what, w.id, null::text as kg, w.name_en, w.name_ar, c.doc_date::text as day, c.tons_to_load as to_load,
         coalesce((select sum(l.tons_remaining - case when l.doc_date > c.doc_date then l.tons_original else 0 end)
                     from wood_lots l where l.wood_type_id = w.id and l.cancelled_on is null), 0)
         + coalesce((select sum(x.take_tons) from production_batches b join batch_wood_layers x on x.batch_id = b.id
                       join wood_lots l on l.id = x.wood_lot_id
                      where l.wood_type_id = w.id and b.start_doc_date > c.doc_date), 0) - c.tons_counted as gap
    from wood_types w
    join lateral (select doc_date, tons_counted, tons_to_load from wood_settlements
                   where wood_type_id = w.id order by doc_date desc, id desc limit 1) c on true
  union all
  select 'charcoal', g.id, c.kg::text, g.name_en, g.name_ar, c.day::text, 0,
         coalesce((
           select sum(l.bags_remaining
                      -- A purchase and the first day are in no list of moves, only the lot knows them.
                      - case when l.closed_doc_date > c.day and not exists (
                          select 1 from internal_moves m where m.lot_id = l.id and m.kind in ('HandOver', 'Sort') and m.bags > 0)
                        then l.bags_original else 0 end
                      - coalesce((select sum(m.bags) from internal_moves m
                                   where m.lot_id = l.id and coalesce(m.corrects_on, m.doc_date) > c.day), 0)
                      + coalesce((select sum(p.quantity) from packing_moves p
                                   where p.source_type = 'PackingFromCharcoal' and p.source_id = l.id and p.doc_date > c.day), 0))
             from charcoal_lots l
            where l.grade_id = c.grade_id and l.bag_weight_kg = c.kg and l.cancelled_on is null), 0) - c.counted
    from (select distinct on (grade_id, bag_weight_kg) grade_id, bag_weight_kg as kg, doc_date as day, counted
            from stock_counts where item_id is null
           order by grade_id, bag_weight_kg, doc_date desc, id desc) c
    join charcoal_grades g on g.id = c.grade_id
  union all
  select 'bags', i.id, null, i.name, i.name, c.doc_date::text, 0,
         i.quantity - coalesce((select sum(m.quantity) from packing_moves m
                                 where m.item_id = i.id and coalesce(m.corrects_on, m.doc_date) > c.doc_date), 0) - c.counted
    from packing_items i
    join lateral (select doc_date, counted from stock_counts
                   where item_id = i.id order by doc_date desc, id desc limit 1) c on true`;

type Row = {
  what: OldCount["what"]; id: number; kg: string | null; name_en: string; name_ar: string; day: string; gap: string; waits: boolean;
};

/** The last count of everything, whether it still fits or not. */
export async function lastCounts(q: Q): Promise<OldCount[]> {
  const rows = await q<Row>(
    `select what, id, kg, name_en, name_ar, day, trim_scale(gap)::text as gap, gap > 0 and gap <= to_load as waits
       from (${LAST_COUNTS}) x order by what desc, id, kg`,
  );
  return rows.map(({ what, id, kg, day, gap, waits, ...name }) => {
    const say = (lang: Lang) =>
      [t(lang, KIND[what]), locName(lang, name), kg && Number(kg) !== Number(KILO_BAG) && weightLabel(kg, "kg", t(lang, "kg"), t(lang, "ton"))]
        .filter(Boolean)
        .join(" · ");
    return { key: `${what}:${id}:${kg ?? ""}`, what, en: say("en"), ar: say("ar"), day: day.slice(0, 10), gap, waits };
  });
}

/** The last counts that do not fit the books any more. */
export const oldCounts = async (q: Q) => (await lastCounts(q)).filter((c) => c.gap !== "0");

/** Does the work, and names the counts that do not fit any more because of it. */
export async function namingOldCounts<T extends object>(q: Q, work: () => Promise<T>): Promise<T & { countAgain: OldCount[] }> {
  const before = new Map((await oldCounts(q)).map((c) => [c.key, c.gap]));
  const done = await work();
  const countAgain = (await oldCounts(q)).filter((c) => !c.waits && c.gap !== before.get(c.key));
  return { ...done, countAgain };
}
