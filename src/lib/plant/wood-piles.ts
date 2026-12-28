/**
 * Putting wood right after it was burned or counted: another weight, another day, another cost, a
 * truck that was forgotten, or one that never came. The runs and the counts follow it, so the books
 * end as if it had been typed right.
 */
import { type Cents, allocateByWeight, divAway, formatCents, formatTons, shareOfValue, tonsTimesPrice } from "./decimal.ts";
import { sortWoodLotsOldestCut } from "./fifo.ts";
import { type CostSource, addWoodCostToRun, signedLine } from "./late-cost.ts";
import { correctionDay } from "./periods.ts";
import { type JournalLine, type Q, money, one, postJournal, tons, withSetting } from "./posting-core.ts";
import { ACCOUNTS } from "./types.ts";

const least = (a: bigint, b: bigint) => (a < b ? a : b);
const sum = (parts: bigint[]) => parts.reduce((all, part) => all + part, 0n);

/** The last delivery of this species up to a day, and what it cost with its unloading. */
export async function lastDelivery(q: Q, woodTypeId: number, day: string) {
  const rows = await q<{ id: number; tons: string; price: string; cost: string; cut_date: string | null }>(
    `select d.id, d.weight_tons::text as tons, d.price_per_ton::text as price,
            (d.total_amount + d.unloading_cost)::text as cost, came.cut_date::text as cut_date
       from wood_deliveries d
       cross join lateral (select min(l.id) as lot, coalesce(min(l.doc_date), d.doc_date) as day, max(l.cut_date) as cut_date
                             from wood_lots l where l.delivery_id = d.id) came
      where d.wood_type_id = $1 and came.day <= $2::date and d.reversed_on is null
      order by came.day desc, came.lot desc nulls last limit 1`,
    [woodTypeId, day],
  );
  return rows[0];
}

/**
 * What a ton of the piles of the first day costs, and when the newest was cut. The wood of a kiln
 * that was full counts only when there was no pile.
 */
export async function woodOfFirstDay(q: Q, woodTypeId: number): Promise<{ price: string; cut: string | null } | undefined> {
  const [had] = await q<{ price: string; cut: string | null }>(
    `select round(sum(l.unit_cost * l.tons_original) / sum(l.tons_original), 2)::text as price, max(l.cut_date)::text as cut
       from wood_lots l left join opening_items i on i.kind = 'Wood' and i.ref_id = l.id and i.reversed_on is null
      where l.wood_type_id = $1 and l.origin = 'Opening' and l.cancelled_on is null
      group by i.id is null order by i.id is null limit 1`,
    [woodTypeId],
  );
  return had;
}

/** What wood costs that a count finds: like the last truck, or like the piles of the first day. */
export type FoundPrice = {
  price: Cents;
  cut: string;
  pricedFrom: number | null;
  likeFirstDay: boolean;
  valueOf: (tons: bigint) => Cents;
};

/** `typed` is his own price for a species that never had a delivery. */
export async function foundPrice(q: Q, woodTypeId: number, day: string, typed?: Cents): Promise<FoundPrice | null> {
  const last = await lastDelivery(q, woodTypeId, day);
  if (last) {
    return {
      price: money(last.price), cut: last.cut_date?.slice(0, 10) ?? day, pricedFrom: last.id, likeFirstDay: false,
      valueOf: (part) => divAway(money(last.cost) * part, tons(last.tons)),
    };
  }
  const had = await woodOfFirstDay(q, woodTypeId);
  const price = typed ?? (had ? money(had.price) : null);
  if (price == null) return null;
  return {
    price, cut: had?.cut?.slice(0, 10) ?? day, pricedFrom: null, likeFirstDay: typed == null,
    valueOf: (part) => tonsTimesPrice(part, price),
  };
}

/** "kiln run 12 (3.2 tons), the count of 2026-03-05 (1 tons)" */
export async function usersOfWood(q: Q, lotIds: number[]): Promise<string> {
  const rows = await q<{ who: string; tons: string }>(
    `select 'kiln run ' || l.batch_id as who, sum(l.take_tons)::text as tons
       from batch_wood_layers l where l.wood_lot_id = any($1::int[]) group by l.batch_id
     union all
     select 'the count of ' || s.doc_date, sum(-l.tons)::text
       from wood_settlement_lines l join wood_settlements s on s.id = l.settlement_id
      where l.wood_lot_id = any($1::int[]) group by s.doc_date having sum(l.tons) <> 0`,
    [lotIds],
  );
  return rows.map((r) => `${r.who} (${Number(r.tons)} tons)`).join(", ");
}

/* ─────────────── who took what ─────────────── */

/** A kiln run, or a count, with its number and day. */
type Taker = { kind: "run" | "count"; of: number; day: string };
/** What a run took from a lot, or what a count missed (below zero) or found in it. `was` stands in the books. */
type Part = Taker & { id: number | null; tons: bigint; was: bigint };
type Pile = {
  id: number;
  docDate: string;
  cutDate: string;
  receivedAt: string;
  tonsRemaining: bigint;
  unitCostCents: Cents;
  made: bigint;
  ready: boolean;
  /** The count that found this lot. Empty for wood that a truck brought. */
  foundBy: number | null;
  runs: Part[];
  counts: Part[];
  /** Found only now, so it is not in the books yet. */
  isNew?: FoundPrice;
};
/** Wood that was taken from a lot, and was not there. `early` when the lot came after that day. */
type Piece = Taker & { tons: bigint; from: Pile; early?: boolean };
/** The kilns took more than all the wood there was, or took some of it before it came. */
type Outcome = "right" | "short" | "early";
/** Every lot of a species, the oldest wood first, and the last count of every day since one. */
export type Yard = { woodTypeId: number; piles: Pile[]; counts: { id: number; day: string }[] };

/** In the order of the days. A count is what was there in the evening. */
const byTime = (a: Taker, b: Taker) =>
  a.day === b.day ? Number(a.kind === "count") - Number(b.kind === "count") || a.of - b.of : a.day < b.day ? -1 : 1;

export async function loadYard(q: Q, woodTypeId: number, since: string): Promise<Yard> {
  // The wood of a kiln that was full on the first day never lay on a pile.
  const lots = await q<{
    id: number; day: string; cut: string; received: string; left: string; made: string; price: string; ready: boolean; found_by: number | null;
  }>(
    `select l.id, l.doc_date::text as day, coalesce(l.cut_date, l.doc_date)::text as cut,
            coalesce(l.received_at, l.doc_date::timestamptz)::text as received, l.tons_remaining::text as left,
            l.tons_original::text as made, l.unit_cost::text as price, l.stage = 'Ready' as ready,
            case when l.origin = 'Count' then (select min(x.settlement_id) from wood_settlement_lines x where x.wood_lot_id = l.id) end as found_by
       from wood_lots l
      where l.wood_type_id = $1 and l.cancelled_on is null
        and not exists (select 1 from batch_wood_layers x join opening_items i on i.kind = 'Kiln' and i.ref_id = x.batch_id
                         where x.wood_lot_id = l.id)
      order by l.id for update of l`,
    [woodTypeId],
  );
  const ids = lots.map((l) => l.id);
  type Row = { id: number; of: number; lot: number; tons: string; day: string };
  const runs = await q<Row>(
    `select x.id, x.batch_id as of, x.wood_lot_id as lot, x.take_tons::text as tons, b.start_doc_date::text as day
       from batch_wood_layers x join production_batches b on b.id = x.batch_id
      where x.wood_lot_id = any($1::int[]) order by x.batch_id, x.id`,
    [ids],
  );
  const lines = await q<Row>(
    `select x.id, x.settlement_id as of, x.wood_lot_id as lot, x.tons::text as tons, s.doc_date::text as day
       from wood_settlement_lines x join wood_settlements s on s.id = x.settlement_id
      where x.wood_lot_id = any($1::int[]) and s.doc_date >= $2::date order by s.doc_date, x.id`,
    [ids, since],
  );
  const counts = await q<{ id: number; day: string }>(
    `select distinct on (doc_date) id, doc_date::text as day from wood_settlements
      where wood_type_id = $1 and doc_date >= $2::date order by doc_date, id desc`,
    [woodTypeId, since],
  );
  const partsOf = (lot: number, kind: Taker["kind"], rows: Row[]): Part[] =>
    rows
      .filter((r) => r.lot === lot)
      .map((r) => ({ kind, id: r.id, of: r.of, day: r.day.slice(0, 10), tons: tons(r.tons), was: tons(r.tons) }));
  return {
    woodTypeId,
    counts: counts.map((c) => ({ id: c.id, day: c.day.slice(0, 10) })),
    piles: sortWoodLotsOldestCut(
      lots.map((l) => ({
        id: l.id, docDate: l.day.slice(0, 10), cutDate: l.cut.slice(0, 10), receivedAt: l.received, tonsRemaining: tons(l.left),
        unitCostCents: money(l.price), made: tons(l.made), ready: l.ready, foundBy: l.found_by,
        runs: partsOf(l.id, "run", runs), counts: partsOf(l.id, "count", lines),
      })),
    ),
  };
}

/** What a lot held on the evening of a day: what is there now, with all that left it since. */
const eveningOf = (pile: Pile, day: string) =>
  pile.tonsRemaining +
  sum(pile.runs.filter((r) => r.day > day).map((r) => r.tons)) -
  sum(pile.counts.filter((c) => c.day > day).map((c) => c.tons)) -
  (pile.foundBy == null && pile.docDate > day ? pile.made : 0n);
const evening = (yard: Yard, day: string) => sum(yard.piles.map((pile) => eveningOf(pile, day)));

/** A count finds more wood, in a lot of its own. */
async function findMore(q: Q, yard: Yard, count: { id: number; day: string }, more: bigint, price?: Cents) {
  const has = yard.piles.find((p) => p.foundBy === count.id);
  if (has) {
    has.made += more;
    has.tonsRemaining += more;
    addTo(has.counts, { kind: "count", of: count.id, day: count.day }, more);
    return;
  }
  const like = await foundPrice(q, yard.woodTypeId, count.day);
  // The only truck of this wood never came. Its price is all that is known.
  const last = price ?? yard.piles.at(-1)?.unitCostCents ?? 0n;
  const isNew = like ?? { price: last, cut: count.day, pricedFrom: null, likeFirstDay: false, valueOf: (part: bigint) => tonsTimesPrice(part, last) };
  yard.piles = sortWoodLotsOldestCut([
    ...yard.piles,
    {
      // The youngest number, until the books give it one.
      id: 2_000_000_000 + count.id, docDate: count.day, cutDate: isNew.cut, receivedAt: count.day, tonsRemaining: more, unitCostCents: isNew.price,
      made: more, ready: true, foundBy: count.id, runs: [],
      counts: [{ kind: "count", id: null, of: count.id, day: count.day, tons: more, was: 0n }], isNew,
    },
  ]);
}

/**
 * The pile stays as he counted it. The books hold `change` more on that evening, so the count
 * misses as much more, or finds as much less. Below zero it is the other way. Returns what the
 * count took: wood that is not there any more cannot be missed.
 */
async function woodTakes(q: Q, yard: Yard, count: { id: number; day: string }, change: bigint): Promise<bigint> {
  const fewer = change < 0n;
  const now = sum(yard.piles.map((p) => p.tonsRemaining));
  const all = fewer ? -change : least(change, now > 0n ? now : 0n);
  let rest = all;
  // A count takes what is missing from the oldest wood, so the youngest comes back first.
  for (const pile of [...yard.piles].reverse()) {
    for (const line of pile.counts) {
      if (line.day !== count.day || line.tons === 0n || line.tons < 0n !== fewer) continue;
      const part = least(rest, fewer ? -line.tons : line.tons);
      line.tons += fewer ? part : -part;
      pile.tonsRemaining += fewer ? part : -part;
      if (!fewer && pile.foundBy === line.of) pile.made -= part;
      rest -= part;
    }
  }
  if (fewer && rest > 0n) {
    await findMore(q, yard, count, rest);
    rest = 0n;
  }
  // The oldest wood that was there on that evening. Who took it since gets it from other lots.
  for (const pile of fewer ? [] : yard.piles) {
    const there = pile.docDate <= count.day ? eveningOf(pile, count.day) : 0n;
    const part = least(rest, there > 0n ? there : 0n);
    if (part === 0n) continue;
    addTo(pile.counts, { kind: "count", of: count.id, day: count.day }, -part);
    pile.tonsRemaining -= part;
    rest -= part;
  }
  return fewer ? rest - all : all - rest;
}

/** Adds to what a run or a count holds of a lot. */
function addTo(list: Part[], { kind, of, day }: Taker, amount: bigint) {
  // A count misses and finds in lines of their own.
  const part = list.find((p) => p.of === of && (kind === "run" || (p.was || p.tons) < 0n === amount < 0n));
  if (part) part.tons += amount;
  else list.push({ kind, id: null, of, day, tons: amount, was: 0n });
}

/** Takes wood back from the runs that burned it last, and the counts that missed it, but only after `since`. */
function takeBack(pile: Pile, need: bigint, since?: Taker): Piece[] {
  const pieces: Piece[] = [];
  const takers = [...pile.runs, ...pile.counts.filter((line) => line.tons < 0n)].sort(byTime).reverse();
  for (const taker of takers) {
    if (need === 0n || (since && byTime(taker, since) <= 0)) break;
    const part = least(need, taker.kind === "run" ? taker.tons : -taker.tons);
    if (part === 0n) continue;
    taker.tons += taker.kind === "run" ? -part : part;
    need -= part;
    pieces.push({ kind: taker.kind, of: taker.of, day: taker.day, tons: part, from: pile });
  }
  return pieces;
}

/**
 * More was taken from a lot than there was. The last ones who took it got it from what came next,
 * and the ones after them from one lot further, and so on. `waiting` is wood that has to come from
 * other lots in any case.
 */
function moveOn(piles: Pile[], grown: Pile[] = [], waiting: Piece[] = []): Outcome {
  for (const pile of piles) {
    if (pile.tonsRemaining >= 0n) continue;
    waiting.push(...takeBack(pile, -pile.tonsRemaining));
    pile.tonsRemaining = 0n;
  }
  while (waiting.length) {
    waiting.sort(byTime);
    const piece = waiting.shift()!;
    // The order in which a run of that day burns the lots. See consumeWoodFifo.
    const order = [...piles.filter((p) => p.docDate <= piece.day), ...(piece.early ? [] : piles.filter((p) => p.docDate > piece.day))];
    const at = order.indexOf(piece.from);
    for (const pile of [...(piece.early ? [] : grown), ...order.slice(at + 1), ...order.slice(0, Math.max(at, 0))]) {
      if (piece.tons === 0n) break;
      const here = pile.ready || piece.kind === "count" ? least(pile.tonsRemaining, piece.tons) : 0n;
      pile.tonsRemaining -= here;
      const later = takeBack(pile, piece.tons - here, piece);
      waiting.push(...later);
      const got = here + sum(later.map((p) => p.tons));
      if (got === 0n) continue;
      piece.tons -= got;
      if (piece.kind === "run") addTo(pile.runs, piece, got);
      else addTo(pile.counts, piece, -got);
    }
    if (piece.tons > 0n) return piece.early ? "early" : "short";
  }
  return "right";
}

const changed = (part: Part) => part.tons !== part.was;

async function saveParts(q: Q, pile: Pile) {
  for (const run of pile.runs.filter(changed)) {
    if (run.id != null) await q(`update batch_wood_layers set take_tons = $2 where id = $1`, [run.id, formatTons(run.tons)]);
    else {
      await q(`insert into batch_wood_layers (batch_id, wood_lot_id, take_tons, unit_cost, layer_cost) values ($1,$2,$3,0,0)`, [
        run.of, pile.id, formatTons(run.tons),
      ]);
    }
  }
  for (const line of pile.counts.filter(changed)) {
    if (line.id != null) await q(`update wood_settlement_lines set tons = $2 where id = $1`, [line.id, formatTons(line.tons)]);
    else {
      await q(`insert into wood_settlement_lines (settlement_id, wood_lot_id, tons, value_piastres) values ($1,$2,$3,0)`, [
        line.of, pile.id, formatTons(line.tons),
      ]);
    }
    await q(`update wood_settlements set tons_expected = tons_expected - $2::numeric where id = $1`, [line.of, formatTons(line.tons - line.was)]);
  }
}

/* ─────────────── what it costs ─────────────── */

type Found = { id: number; tons: bigint; value: Cents };
/** `cost` is without what counts found in the lot. `found` says what each of those costs. */
type LotCost = { left: bigint; cost: Cents; price: Cents; found: (lines: Found[]) => Cents[] };

/** Wood that one count missed and a later one found again came back at the cost of a ton. */
const atCostOf = (lot: { tons: bigint; cost: Cents }) => (lines: Found[]) => {
  const all = sum(lines.map((l) => l.tons));
  return allocateByWeight(lines.map((l) => l.tons), lot.tons === 0n ? 0n : divAway(lot.cost * all, lot.tons));
};

/**
 * Gives a lot of wood its new cost. What left it follows, each at its part: kiln runs, and counts
 * that missed or found some. Adds what each run costs more to `runs`, and returns what stays here.
 */
async function recostWood(q: Q, source: CostSource, lotId: number, to: LotCost, runs: Map<number, Cents>): Promise<Cents> {
  const layers = await q<{ id: number; batch_id: number; tons: string; cost: string }>(
    `select id, batch_id, take_tons::text as tons, layer_cost::text as cost
       from batch_wood_layers where wood_lot_id = $1 order by id`,
    [lotId],
  );
  const counts = (
    await q<{ id: number; settlement_id: number; tons: string; value: string; day: string }>(
      `select l.id, l.settlement_id, l.tons::text as tons, l.value_piastres::text as value, s.doc_date::text as day
         from wood_settlement_lines l join wood_settlements s on s.id = l.settlement_id
        where l.wood_lot_id = $1 order by l.id`,
      [lotId],
    )
  ).map((c) => ({ ...c, tons: tons(c.tons), value: BigInt(c.value) }));
  // A line with nothing left of it gives back what it cost.
  const found = counts.filter((c) => c.tons > 0n || c.value > 0n);
  const missed = counts.filter((c) => !found.includes(c));
  const foundCosts = to.found(found);
  const [here, ...gone] = allocateByWeight(
    [to.left, ...layers.map((l) => tons(l.tons)), ...missed.map((c) => -c.tons)],
    to.cost + sum(foundCosts),
  );
  for (const [n, layer] of layers.entries()) {
    const cost = gone[n]!;
    await q(`update batch_wood_layers set layer_cost = $2, unit_cost = $3 where id = $1`, [layer.id, formatCents(cost), formatCents(to.price)]);
    runs.set(layer.batch_id, (runs.get(layer.batch_id) ?? 0n) + cost - money(layer.cost));
  }
  const recounted = [
    ...missed.map((count, n) => ({ count, now: -gone[layers.length + n]! })),
    ...found.map((count, n) => ({ count, now: foundCosts[n]! })),
  ];
  for (const { count, now } of recounted) {
    const change = now - count.value;
    if (change === 0n) continue;
    await q(`update wood_settlement_lines set value_piastres = $2 where id = $1`, [count.id, now.toString()]);
    await q(`update wood_settlements set value_difference = value_difference + $2::numeric where id = $1`, [
      count.settlement_id,
      formatCents(change),
    ]);
    // The month of the count carries the loss it found, at the weight and price that are right now.
    const on = await correctionDay(q, count.day.slice(0, 10));
    await withSetting(q, "app.corrects_on", on.correctsOn ?? "", () =>
      postJournal(q, {
        sourceType: "WoodCountValue",
        sourceId: count.id,
        repeatable: true,
        docDate: on.date,
        createdBy: source.createdBy,
        memo: "Counted wood put right",
        lines: [signedLine(ACCOUNTS.WoodVariance, -change), signedLine(ACCOUNTS.WoodInventory, change)],
      }),
    );
  }
  return here!;
}

/** What the runs cost more leaves the wood, and lies where their charcoal is now. */
async function chargeRuns(q: Q, source: CostSource, woodTypeId: number, runs: Map<number, Cents>, memo: string) {
  const lines: JournalLine[] = [];
  for (const [batchId, amount] of runs) lines.push(...(await addWoodCostToRun(q, source, { batchId, woodTypeId, amount })));
  const moved = sum([...runs.values()]);
  if (moved !== 0n) lines.push(signedLine(ACCOUNTS.WoodInventory, -moved));
  if (lines.length) await postJournal(q, { ...source, repeatable: true, memo: memo || "Cost corrected", lines });
}

/** What a lot cost, without what counts found in it. */
async function costOf(q: Q, lotId: number): Promise<Cents> {
  const row = await one<{ cost: string }>(
    q,
    `select (l.value_piastres
             + coalesce((select sum(round(x.layer_cost * 100)) from batch_wood_layers x where x.wood_lot_id = l.id), 0)
             - coalesce((select sum(x.value_piastres) from wood_settlement_lines x where x.wood_lot_id = l.id), 0))::bigint::text as cost
       from wood_lots l where l.id = $1`,
    [lotId],
  );
  return BigInt(row.cost);
}

/** What came. A weight of nothing is wood that never came. `cut` when its age was wrong. */
export type RightLot = { id: number; tons: bigint; cost: Cents; price?: Cents; cut?: string };
type Work = { source: CostSource; reason: string };

/** Writes down who took what now, and what it costs. */
async function saveYard(q: Q, yard: Yard, { source, reason }: Work, right = new Map<number, RightLot>()) {
  const runs = new Map<number, Cents>();
  for (const pile of yard.piles) {
    const to = right.get(pile.id);
    if (!to && ![...pile.runs, ...pile.counts].some(changed)) continue;
    const { isNew } = pile;
    if (isNew) {
      const { id } = await one<{ id: number }>(
        q,
        `insert into wood_lots
          (wood_type_id, unit_cost, tons_original, tons_remaining, doc_date, cut_date, stage, ready_on,
           value_piastres, origin, priced_from, like_first_day)
         values ($1,$2,0,0,$3,$4,'Ready',$3,0,'Count',$5,$6) returning id`,
        [yard.woodTypeId, formatCents(isNew.price), pile.docDate, isNew.cut, isNew.pricedFrom, isNew.likeFirstDay],
      );
      pile.id = id;
    }
    const cost = to?.cost ?? (await costOf(q, pile.id));
    await saveParts(q, pile);
    // Found wood keeps its price for a ton when less or more of it was found.
    const asBefore = (lines: Found[]) =>
      lines.map((line) => {
        const part = pile.counts.find((c) => c.id === line.id);
        if (!part || !changed(part)) return line.value;
        return part.tons <= part.was ? shareOfValue(line.value, part.tons, part.was) : divAway(line.value * part.tons, part.was);
      });
    const found = to ? atCostOf(to) : isNew ? (lines: Found[]) => lines.map((line) => isNew.valueOf(line.tons)) : asBefore;
    const price = to?.price ?? pile.unitCostCents;
    const here = await recostWood(q, source, pile.id, { left: pile.tonsRemaining, cost, price, found }, runs);
    // A cancelled truck keeps the weight that was typed.
    const made = to?.tons === 0n ? null : formatTons(pile.made);
    await q(
      `update wood_lots set unit_cost = $2, tons_original = coalesce($3::numeric, tons_original), tons_remaining = $4, value_piastres = $5 where id = $1`,
      [pile.id, formatCents(price), made, formatTons(pile.tonsRemaining), here.toString()],
    );
  }
  const ids = yard.piles.map((p) => p.id);
  await q(`delete from batch_wood_layers where take_tons = 0 and wood_lot_id = any($1::int[])`, [ids]);
  await q(`delete from wood_settlement_lines where tons = 0 and value_piastres = 0 and wood_lot_id = any($1::int[])`, [ids]);
  await q(`update wood_lots set cancelled_on = doc_date where origin = 'Count' and tons_original = 0 and id = any($1::int[])`, [ids]);
  await chargeRuns(q, source, yard.woodTypeId, runs, reason);
}

/**
 * Gives lots of one species their right weight, day, age and cost, after some of the wood was
 * burned or counted. `yard` is what stands in the books before it. Changes nothing when the
 * outcome is not right.
 */
export async function correctLots(q: Q, yard: Yard, lots: RightLot[], work: Work & { day?: string }): Promise<Outcome> {
  const was = new Map(yard.counts.map((count) => [count.id, evening(yard, count.day)]));
  const right = new Map(lots.map((l) => [l.id, l]));
  const own = yard.piles.filter((p) => right.has(p.id));
  const grown = own.filter((p) => right.get(p.id)!.tons > p.made);
  const early: Piece[] = [];
  for (const pile of own) {
    const to = right.get(pile.id)!;
    // Kilns that burned some of it before it came had other wood.
    for (const run of pile.runs.filter((r) => work.day && r.day < work.day && r.day >= pile.docDate)) {
      early.push({ kind: "run", of: run.of, day: run.day, tons: run.tons, from: pile, early: true });
      pile.tonsRemaining += run.tons;
      run.tons = 0n;
    }
    pile.tonsRemaining += to.tons - pile.made;
    pile.made = to.tons;
    pile.docDate = work.day ?? pile.docDate;
    pile.cutDate = to.cut ?? pile.cutDate;
    // What a count found again of wood that never came is other wood.
    for (const line of to.tons === 0n ? pile.counts.filter((c) => c.tons > 0n) : []) {
      await findMore(q, yard, { id: line.of, day: line.day }, line.tons, pile.unitCostCents);
      pile.tonsRemaining -= line.tons;
      line.tons = 0n;
    }
  }
  yard.piles = sortWoodLotsOldestCut(yard.piles);
  /** What an earlier count could not take is no business of the next one. */
  let left = 0n;
  for (const count of yard.counts) {
    const change = evening(yard, count.day) - was.get(count.id)! - left;
    if (change !== 0n) left += change - (await woodTakes(q, yard, count, change));
  }
  const outcome = moveOn(yard.piles, grown, early);
  if (outcome === "right") await saveYard(q, yard, work, right);
  return outcome;
}

/** Something else changed what the books held on the evening of a count. See woodTakes. */
export async function woodAtCount(
  q: Q,
  at: { woodTypeId: number; day: string },
  change: bigint,
  source: CostSource & { reason: string },
): Promise<bigint> {
  const yard = await loadYard(q, at.woodTypeId, at.day);
  const count = yard.counts.find((c) => c.day === at.day);
  const took = count ? await woodTakes(q, yard, count, change) : 0n;
  if (took === 0n || moveOn(yard.piles) !== "right") return 0n;
  await saveYard(q, yard, { source, reason: source.reason });
  return took;
}

/** Whether a count was typed for this day, or for one after it. */
export async function countedSince(q: Q, woodTypeId: number, day: string): Promise<boolean> {
  return (await q(`select 1 from wood_settlements where wood_type_id = $1 and doc_date >= $2::date limit 1`, [woodTypeId, day])).length > 0;
}

/** Wood that a count found gets another price for a ton. What was burned or missed of it follows. */
export async function repriceFound(
  q: Q,
  lot: { id: number; woodTypeId: number; left: bigint },
  entry: { docDate: string; createdBy: string; reason: string },
  to: { price: Cents; ofTons: (found: bigint) => Cents },
) {
  const source: CostSource = { sourceType: "FoundWoodPrice", sourceId: lot.id, docDate: entry.docDate, createdBy: entry.createdBy };
  const runs = new Map<number, Cents>();
  const found = (lines: Found[]) => allocateByWeight(lines.map((l) => l.tons), to.ofTons(sum(lines.map((l) => l.tons))));
  const here = await recostWood(q, source, lot.id, { left: lot.left, cost: 0n, price: to.price, found }, runs);
  await q(`update wood_lots set unit_cost = $2, value_piastres = $3 where id = $1`, [lot.id, formatCents(to.price), here.toString()]);
  await chargeRuns(q, source, lot.woodTypeId, runs, entry.reason);
}
