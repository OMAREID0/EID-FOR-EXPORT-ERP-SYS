import {
  type Cents,
  allocateSigned,
  costPerBag6,
  divAway,
  formatCents,
  formatRate6,
  formatTons,
  parseCents,
  parseTons,
  shareOfValue,
  tonsTimesPrice,
} from "./decimal.ts";
import { assertDocumentDate } from "./dates.ts";
import { PlantError } from "./errors.ts";
import { consumeWoodFifo } from "./fifo.ts";
import { ACCOUNTS } from "./types.ts";
import {
  type Q,
  findNonceId,
  lastWoodCount,
  money,
  one,
  postJournal,
  requireNonce,
  tons,
} from "./posting-core.ts";
import { lastDelivery } from "./posting-buy.ts";
import { loadWoodLots } from "./posting-prod.ts";

/** Above this part of the tons used since the last count, the screen warns. */
export const WOOD_WARN_PERCENT = 5n;

async function assertNothingLater(q: Q, woodTypeId: number, docDate: string) {
  const later = await q<{ d: string }>(
    `select max(d)::text as d from (
       select doc_date as d from wood_deliveries where wood_type_id = $1 and reversed_on is null
       union all select b.start_doc_date from production_batches b
                   join batch_species s on s.batch_id = b.id where s.wood_type_id = $1
       union all select doc_date from wood_settlements where wood_type_id = $1) x
      where d > $2::date`,
    [woodTypeId, docDate],
  );
  const last = later[0]?.d;
  if (last) {
    throw new PlantError(
      "LATER_WOOD",
      `This wood already has a delivery, a load or a count on ${last.slice(0, 10)}. Count it with that date or later.`,
    );
  }
}

type CountLine = { lotId: number; tons: bigint; value: Cents };

async function moveWood(q: Q, line: CountLine) {
  await q(
    `update wood_lots
        set tons_remaining = tons_remaining + $2::numeric, value_piastres = value_piastres + $3::bigint
      where id = $1`,
    [line.lotId, formatTons(line.tons), line.value.toString()],
  );
}

/**
 * What the last count still holds in each lot. Wood that count missed and this one finds is the
 * same wood, so it goes back to its own lots at its own cost. In the same way, wood that count
 * found is the first to be missing. Without this, a count typed wrong and typed again would
 * leave a profit or a loss that never happened.
 */
async function undoLastCount(q: Q, woodTypeId: number, docDate: string, difference: bigint): Promise<CountLine[]> {
  const rows = await q<{ lot: number; tons: string; value: string; left_tons: string; left_value: string }>(
    `select l.wood_lot_id as lot, sum(l.tons)::text as tons, sum(l.value_piastres)::text as value,
            w.tons_remaining::text as left_tons, w.value_piastres::text as left_value
       from wood_settlement_lines l
       join wood_settlements s on s.id = l.settlement_id
       join wood_lots w on w.id = l.wood_lot_id
      where s.wood_type_id = $1
        and s.doc_date = (select max(doc_date) from wood_settlements where wood_type_id = $1 and doc_date <= $2::date)
      group by l.wood_lot_id, w.tons_remaining, w.value_piastres
     having sum(l.tons) <> 0
      order by l.wood_lot_id desc`,
    [woodTypeId, docDate],
  );
  const found = difference > 0n;
  let need = found ? difference : -difference;
  const lines: CountLine[] = [];
  for (const row of rows) {
    const held = tons(row.tons);
    if (need === 0n || held > 0n === found) continue;
    // Found wood may be burned since. Only what is left of it can go.
    const size = held < 0n ? -held : held;
    const left = tons(row.left_tons);
    const most = found || size < left ? size : left;
    const take = most < need ? most : need;
    if (take <= 0n) continue;
    lines.push(
      found
        ? { lotId: row.lot, tons: take, value: shareOfValue(-BigInt(row.value), take, size) }
        : { lotId: row.lot, tons: -take, value: -shareOfValue(BigInt(row.left_value), take, left) },
    );
    need -= take;
  }
  return lines;
}

/**
 * The owner looks at a pile at the end of the day and types the tons he sees. The difference
 * with the books leaves or enters stock at cost, and is a cost or a gain of that day.
 */
export async function settleWoodPile(
  q: Q,
  args: {
    docDate: string;
    woodTypeId: number;
    tonsCounted: string;
    /** Loaded today but not typed yet, so it is still in the books and not in the pile. */
    tonsToLoad?: string;
    /** Only for a species that never had a delivery. */
    pricePerTon?: string;
    notes?: string;
    createdBy: string;
    clientNonce?: string;
  },
) {
  const nonce = args.clientNonce ? requireNonce(args.clientNonce) : undefined;
  if (nonce) {
    const replay = await findNonceId(q, "wood_settlements", nonce);
    if (replay != null) {
      const prev = await one<{ tons_expected: string; tons_counted: string; value_difference: string }>(
        q,
        `select tons_expected, tons_counted, value_difference from wood_settlements where id = $1`,
        [replay],
      );
      return {
        id: replay,
        tonsDifference: formatTons(tons(prev.tons_counted) - tons(prev.tons_expected)),
        valueDifference: String(prev.value_difference),
        warn: false,
      };
    }
  }
  assertDocumentDate(args.docDate);
  const counted = parseTons(args.tonsCounted);
  const toLoad = parseTons(args.tonsToLoad?.trim() || "0");
  if (counted < 0n || toLoad < 0n) throw new PlantError("INVALID_QTY", "Tons cannot be negative.");
  await assertNothingLater(q, args.woodTypeId, args.docDate);

  const load = () => loadWoodLots(q, args.woodTypeId, { lock: true, everyStage: true });
  const inBooks = (await load()).reduce((sum, lot) => sum + lot.tonsRemaining, 0n);
  const expected = inBooks - toLoad;
  const difference = counted - expected;
  if (difference < 0n && toLoad > 0n) {
    throw new PlantError(
      "LOAD_FIRST",
      `${formatTons(-difference)} tons are missing. Type today's kiln loads first, then the count.`,
    );
  }

  const lines = await undoLastCount(q, args.woodTypeId, args.docDate, difference);
  for (const line of lines) await moveWood(q, line);
  const rest = lines.reduce((left, line) => left - line.tons, difference);
  if (rest < 0n) {
    for (const take of consumeWoodFifo(await load(), -rest).takes) {
      const line = { lotId: take.lotId, tons: -take.takeTons, value: -take.layerCostCents };
      await moveWood(q, line);
      lines.push(line);
    }
  }
  if (rest > 0n) {
    const last = await lastDelivery(q, args.woodTypeId, args.docDate);
    // Before the first truck, found wood costs like the piles he had on the first day. The wood of a
    // kiln that was full counts only when there was no pile.
    const [had] = await q<{ price: string }>(
      `select round(sum(l.unit_cost * l.tons_original) / sum(l.tons_original), 2)::text as price
         from wood_lots l left join opening_items i on i.kind = 'Wood' and i.ref_id = l.id
        where l.wood_type_id = $1 and l.origin = 'Opening' and l.cancelled_on is null
        group by i.id is null order by i.id is null limit 1`,
      [args.woodTypeId],
    );
    const typed = last?.price ?? (args.pricePerTon?.trim() || had?.price);
    if (!typed) throw new PlantError("PRICE_NEEDED", "This wood never had a delivery. Type its price per ton.");
    const price = parseCents(typed);
    const value = last
      ? divAway(money(last.cost) * rest, tons(last.tons))
      : tonsTimesPrice(rest, price);
    const lot = await one<{ id: number }>(
      q,
      `insert into wood_lots
        (wood_type_id, unit_cost, tons_original, tons_remaining, doc_date, cut_date, stage, ready_on,
         value_piastres, origin, priced_from)
       values ($1,$2,$3,$3,$4,$5,'Ready',$4,$6,'Count',$7) returning id`,
      [
        args.woodTypeId,
        formatCents(price),
        formatTons(rest),
        args.docDate,
        last?.cut_date?.slice(0, 10) ?? args.docDate,
        value.toString(),
        last?.id ?? null,
      ],
    );
    lines.push({ lotId: lot.id, tons: rest, value });
  }

  const value = lines.reduce((sum, line) => sum + line.value, 0n);
  const row = await one<{ id: number }>(
    q,
    `insert into wood_settlements
      (doc_date, wood_type_id, tons_expected, tons_counted, tons_to_load, value_difference, notes, client_nonce, created_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
    [
      args.docDate,
      args.woodTypeId,
      formatTons(expected),
      formatTons(counted),
      formatTons(toLoad),
      formatCents(value),
      args.notes ?? "",
      nonce ?? null,
      args.createdBy,
    ],
  );
  for (const line of lines) {
    await q(
      `insert into wood_settlement_lines (settlement_id, wood_lot_id, tons, value_piastres) values ($1,$2,$3,$4)`,
      [row.id, line.lotId, formatTons(line.tons), line.value.toString()],
    );
  }
  if (value !== 0n) {
    const amount = value < 0n ? -value : value;
    const missing = value < 0n;
    await postJournal(q, {
      sourceType: "WoodCount",
      sourceId: row.id,
      docDate: args.docDate,
      createdBy: args.createdBy,
      memo: missing ? "Wood missing at count" : "Wood found at count",
      lines: [
        { account: ACCOUNTS.WoodVariance, debit: missing ? amount : 0n, credit: missing ? 0n : amount },
        { account: ACCOUNTS.WoodInventory, debit: missing ? 0n : amount, credit: missing ? amount : 0n },
      ],
    });
  }
  const day = (await settledCostPerBag(q, args.woodTypeId))[0]!;
  return {
    id: row.id,
    tonsDifference: formatTons(difference),
    valueDifference: formatCents(value),
    warn: isBigDifference(tons(day.tonsDifference), tons(day.tonsUsed) + toLoad),
  };
}

/** More than 5% of what was used. With nothing used, any difference is worth a look. */
function isBigDifference(difference: bigint, used: bigint): boolean {
  const size = difference < 0n ? -difference : difference;
  return size * 100n > used * WOOD_WARN_PERCENT;
}

/** A kiln that was full on the first day never took its wood from the piles that are counted here. */
const FROM_THE_PILE = `not exists (select 1 from opening_items i where i.kind = 'Kiln' and i.ref_id = b.id)`;

/** Tons loaded into kilns after the last count of this species. */
export async function tonsSinceSettled(q: Q, woodTypeId: number): Promise<bigint> {
  const last = await lastWoodCount(q, woodTypeId);
  const rows = await q<{ t: string }>(
    `select coalesce(sum(s.tons), 0)::text as t
       from batch_species s join production_batches b on b.id = s.batch_id
      where s.wood_type_id = $1 and ($2::date is null or b.start_doc_date > $2::date) and ${FROM_THE_PILE}`,
    [woodTypeId, last?.docDate ?? null],
  );
  return tons(rows[0]?.t);
}

export type WoodCountRow = {
  docDate: string;
  woodTypeId: number;
  tonsExpected: string;
  tonsCounted: string;
  tonsDifference: string;
  valueDifference: string;
  tonsUsed: string;
  warn: boolean;
  runs: {
    batchId: number;
    chamberId: number;
    tons: string;
    share: string;
    costPerBag: string | null;
    settledCostPerBag: string | null;
  }[];
};

/**
 * Every count day with the runs that used the pile since the count before it. The difference
 * is shared over those runs by tons, to show what a bag really cost. The runs do not change.
 * In a kiln with several species, each species is settled with its own pile.
 */
export async function settledCostPerBag(q: Q, woodTypeId?: number): Promise<WoodCountRow[]> {
  const days = await q<{
    doc_date: string;
    wood_type_id: number;
    counted: string;
    tons_difference: string;
    value: string;
  }>(
    `select doc_date::text as doc_date, wood_type_id,
            (array_agg(tons_counted order by id desc))[1]::text as counted,
            sum(tons_counted - tons_expected)::text as tons_difference,
            sum(value_difference)::text as value
       from wood_settlements
      where $1::int is null or wood_type_id = $1
      group by doc_date, wood_type_id
      order by doc_date, wood_type_id`,
    [woodTypeId ?? null],
  );
  const runs = await q<{
    id: number;
    row_id: number;
    chamber_id: number;
    wood_type_id: number;
    start_doc_date: string;
    tons: string;
    status: string;
    total: string;
    bags: number | null;
  }>(
    `select b.id, b.chamber_id, s.id as row_id, s.wood_type_id, b.start_doc_date::text as start_doc_date,
            s.tons::text as tons, b.status, (s.wood_cost + s.shared_cost)::text as total, s.bags
       from batch_species s join production_batches b on b.id = s.batch_id
      where ($1::int is null or s.wood_type_id = $1) and ${FROM_THE_PILE}
      order by b.start_doc_date, b.id, s.id`,
    [woodTypeId ?? null],
  );
  const taken = new Set<number>();
  return days
    .map((day): WoodCountRow => {
      const used = runs.filter(
        (run) =>
          !taken.has(run.row_id) &&
          run.wood_type_id === day.wood_type_id &&
          run.start_doc_date.slice(0, 10) <= day.doc_date.slice(0, 10),
      );
      for (const run of used) taken.add(run.row_id);
      const value = money(day.value);
      const weights = used.map((run) => tons(run.tons));
      const usedTons = weights.reduce((sum, w) => sum + w, 0n);
      // A gain lowers the cost of a bag, a loss raises it.
      const shares = allocateSigned(weights, -value);
      return {
        docDate: day.doc_date.slice(0, 10),
        woodTypeId: day.wood_type_id,
        tonsExpected: formatTons(tons(day.counted) - tons(day.tons_difference)),
        tonsCounted: day.counted,
        tonsDifference: day.tons_difference,
        valueDifference: formatCents(value),
        tonsUsed: formatTons(usedTons),
        warn: isBigDifference(tons(day.tons_difference), usedTons),
        runs: used.map((run, i) => ({
          batchId: run.id,
          chamberId: run.chamber_id,
          tons: run.tons,
          share: formatCents(shares[i]!),
          costPerBag: run.status === "Closed" && run.bags ? formatRate6(costPerBag6(money(run.total), run.bags)) : null,
          settledCostPerBag:
            run.status === "Closed" && run.bags
              ? formatRate6(costPerBag6(money(run.total) + shares[i]!, run.bags))
              : null,
        })),
      };
    })
    .reverse();
}
