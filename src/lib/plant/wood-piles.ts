/**
 * Putting wood right after it was burned or counted: another weight, another day, another cost, a
 * truck that was forgotten, or one that never came. The runs and the counts follow it, so the books
 * end as if it had been typed right.
 */
import { type Cents, allocateByWeight, divAway, formatCents, formatTons, shareOfValue } from "./decimal.ts";
import { sortWoodLotsOldestCut } from "./fifo.ts";
import { type CostSource, addWoodCostToRun, matchDay, signedLine } from "./late-cost.ts";
import { type JournalLine, type Q, money, one, postJournal, tons, withSetting } from "./posting-core.ts";
import { ACCOUNTS } from "./types.ts";

const least = (a: bigint, b: bigint) => (a < b ? a : b);
const sum = (parts: bigint[]) => parts.reduce((all, part) => all + part, 0n);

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
};
/** Wood that was taken from a lot, and was not there. */
type Piece = Taker & { tons: bigint; from: Pile };

/** In the order of the days. A count is what was there in the evening. */
const byTime = (a: Taker, b: Taker) =>
  a.day === b.day ? Number(a.kind === "count") - Number(b.kind === "count") || a.of - b.of : a.day < b.day ? -1 : 1;

/** Every lot of a species, the oldest wood first, with the counts since a day. */
async function loadPiles(q: Q, woodTypeId: number, since: string): Promise<Pile[]> {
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
  const counts = await q<Row>(
    `select x.id, x.settlement_id as of, x.wood_lot_id as lot, x.tons::text as tons, s.doc_date::text as day
       from wood_settlement_lines x join wood_settlements s on s.id = x.settlement_id
      where x.wood_lot_id = any($1::int[]) and s.doc_date >= $2::date order by s.doc_date, x.id`,
    [ids, since],
  );
  const partsOf = (lot: number, kind: Taker["kind"], rows: Row[]): Part[] =>
    rows
      .filter((r) => r.lot === lot)
      .map((r) => ({ kind, id: r.id, of: r.of, day: r.day.slice(0, 10), tons: tons(r.tons), was: tons(r.tons) }));
  return sortWoodLotsOldestCut(
    lots.map((l) => ({
      id: l.id, docDate: l.day.slice(0, 10), cutDate: l.cut.slice(0, 10), receivedAt: l.received, tonsRemaining: tons(l.left),
      unitCostCents: money(l.price), made: tons(l.made), ready: l.ready, foundBy: l.found_by,
      runs: partsOf(l.id, "run", runs), counts: partsOf(l.id, "count", counts),
    })),
  );
}

/**
 * The counts saw the piles as they were. When less came than was typed, a count missed wood that
 * never was there, and when more came, it found wood that was there all along. So what the counts
 * missed or found gets less, the first count first, and what they left stays. `change` is what the
 * books hold more, or less, on a day. Lines of the lots that are put right go first.
 */
function letCountsStand(piles: Pile[], own: Set<Pile>, change: (day: string) => bigint) {
  // The last lots first: a count takes what is missing from the oldest wood.
  const order = [...piles].reverse().sort((a, b) => Number(own.has(b)) - Number(own.has(a)));
  const lines = order.flatMap((pile) => pile.counts.map((line) => ({ pile, line }))).sort((a, b) => byTime(a.line, b.line));
  let since = 0n;
  for (const { pile, line } of lines) {
    const off = change(line.day) + since;
    if (off === 0n || line.tons === 0n || line.tons < 0n !== off < 0n) continue;
    const part = off < 0n ? least(-off, -line.tons) : -least(off, line.tons);
    line.tons += part;
    pile.tonsRemaining += part;
    if (pile.foundBy === line.of && part < 0n) pile.made += part;
    since += part;
  }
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

function giveTo(pile: Pile, { kind, of, day }: Taker, amount: bigint) {
  const list = kind === "run" ? pile.runs : pile.counts;
  const signed = kind === "run" ? amount : -amount;
  const part = list.find((p) => p.of === of && (kind === "run" || p.tons < 0n || p.was < 0n));
  if (part) part.tons += signed;
  else list.push({ kind, id: null, of, day, tons: signed, was: 0n });
}

/**
 * More was taken from a lot than there was. The last ones who took it got it from what came next,
 * and the ones after them from one lot further, and so on. Returns false when there is not enough
 * wood in all lots together.
 */
function moveOn(piles: Pile[], grown: Pile[]): boolean {
  const waiting: Piece[] = [];
  for (const pile of piles) {
    if (pile.tonsRemaining >= 0n) continue;
    waiting.push(...takeBack(pile, -pile.tonsRemaining));
    pile.tonsRemaining = 0n;
  }
  while (waiting.length) {
    waiting.sort(byTime);
    const piece = waiting.shift()!;
    // The order in which a run of that day burns the lots. See consumeWoodFifo.
    const order = [...piles.filter((p) => p.docDate <= piece.day), ...piles.filter((p) => p.docDate > piece.day)];
    const at = order.indexOf(piece.from);
    for (const pile of [...grown, ...order.slice(at + 1), ...order.slice(0, at)]) {
      if (piece.tons === 0n) break;
      const here = pile.ready || piece.kind === "count" ? least(pile.tonsRemaining, piece.tons) : 0n;
      pile.tonsRemaining -= here;
      const later = takeBack(pile, piece.tons - here, piece);
      waiting.push(...later);
      const got = here + sum(later.map((p) => p.tons));
      if (got === 0n) continue;
      piece.tons -= got;
      giveTo(pile, piece, got);
    }
    if (piece.tons > 0n) return false;
  }
  return true;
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
    const on = await matchDay(q, source.docDate, { date: count.day.slice(0, 10), correctsOn: null });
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

export type RightLot = { id: number; tons: bigint; cost: Cents; price?: Cents };
type Correction = {
  source: CostSource;
  reason: string;
  woodTypeId: number;
  /** What came. A weight of nothing is wood that never came. */
  lots: RightLot[];
  /** The day it came, when the books have another one. */
  day?: string;
  /** Typed only now, although it came before a count. */
  isNew?: boolean;
};

/**
 * Gives lots of one species their right weight, day and cost, after some of the wood was burned or
 * counted. Returns false, and changes nothing, when more was taken than there was in all lots
 * together.
 */
export async function correctLots(q: Q, { source, reason, woodTypeId, lots, day, isNew }: Correction): Promise<boolean> {
  const [old] = await q<{ day: string }>(`select min(doc_date)::text as day from wood_lots where id = any($1::int[])`, [lots.map((l) => l.id)]);
  const cameOn = { was: old!.day.slice(0, 10), now: day ?? old!.day.slice(0, 10) };
  const piles = await loadPiles(q, woodTypeId, cameOn.now < cameOn.was ? cameOn.now : cameOn.was);
  const right = new Map(lots.map((l) => [l.id, l]));
  const own = piles.filter((p) => right.has(p.id));
  const before = isNew ? 0n : sum(own.map((p) => p.made));
  const now = sum(lots.map((l) => l.tons));
  const grown = isNew ? own : own.filter((p) => right.get(p.id)!.tons > p.made);
  for (const pile of own) {
    pile.tonsRemaining += right.get(pile.id)!.tons - pile.made;
    pile.made = right.get(pile.id)!.tons;
    pile.docDate = cameOn.now;
  }
  letCountsStand(piles, new Set(own), (on) => (cameOn.now <= on ? now : 0n) - (cameOn.was <= on ? before : 0n));
  // Wood of a truck that never came, and a count found it again. He has to say what is there.
  if (own.some((p) => p.made === 0n && p.tonsRemaining > 0n)) return false;
  if (!moveOn(piles, grown)) return false;

  const runs = new Map<number, Cents>();
  for (const pile of piles) {
    const to = right.get(pile.id);
    if (!to && ![...pile.runs, ...pile.counts].some(changed)) continue;
    const cost = to?.cost ?? (await costOf(q, pile.id));
    await saveParts(q, pile);
    // Found wood keeps its price for a ton when less of it was found.
    const asBefore = (lines: Found[]) =>
      lines.map((line) => {
        const part = pile.counts.find((c) => c.id === line.id);
        return part && changed(part) ? shareOfValue(line.value, part.tons, part.was) : line.value;
      });
    const price = to?.price ?? pile.unitCostCents;
    const here = await recostWood(q, source, pile.id, { left: pile.tonsRemaining, cost, price, found: to ? atCostOf(to) : asBefore }, runs);
    // A cancelled truck keeps the weight that was typed.
    const made = to?.tons === 0n ? null : formatTons(pile.made);
    await q(
      `update wood_lots set unit_cost = $2, tons_original = coalesce($3::numeric, tons_original), tons_remaining = $4, value_piastres = $5 where id = $1`,
      [pile.id, formatCents(price), made, formatTons(pile.tonsRemaining), here.toString()],
    );
  }
  const ids = piles.map((p) => p.id);
  await q(`delete from batch_wood_layers where take_tons = 0 and wood_lot_id = any($1::int[])`, [ids]);
  await q(`delete from wood_settlement_lines where tons = 0 and value_piastres = 0 and wood_lot_id = any($1::int[])`, [ids]);
  await q(`update wood_lots set cancelled_on = doc_date where origin = 'Count' and tons_original = 0 and id = any($1::int[])`, [ids]);
  await chargeRuns(q, source, woodTypeId, runs, reason);
  return true;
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
