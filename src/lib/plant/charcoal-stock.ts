/**
 * Charcoal lots: taking bags out, giving them back, and the log of every move.
 * A lot holds its real cost (value_piastres) and its internal profit: what Trading would
 * have paid above that cost. Both leave in proportion to the bags, and the last bag takes
 * all that is left.
 */
import { type Cents, divAway, formatScaled, formatTons, parseScaled, shareOfValue } from "./decimal.ts";
import { PlantError } from "./errors.ts";
import { type Q, asInt, asStr, one, rate6, tons } from "./posting-core.ts";

type LotRow = {
  id: number;
  bags_remaining: number;
  cost_per_bag: string;
  value_piastres: string;
  closed_doc_date: string;
};

const LOT_COLUMNS =
  "l.id, l.bags_remaining, l.cost_per_bag, l.value_piastres::text as value_piastres, l.closed_doc_date";

const snap = (r: LotRow) => ({
  id: asInt(r.id),
  bagsRemaining: Number(r.bags_remaining),
  costPerBag6: rate6(r.cost_per_bag),
  valueCents: BigInt(r.value_piastres),
  closedDocDate: asStr(r.closed_doc_date).slice(0, 10),
});

export async function loadCharcoalLots(q: Q, gradeId: number, bagKg: string) {
  const rows = await q<LotRow>(
    `select ${LOT_COLUMNS} from charcoal_lots l
      where l.grade_id = $1 and l.bag_weight_kg = $2::numeric and l.bags_remaining > 0
      order by l.closed_doc_date, l.id`,
    [gradeId, bagKg],
  );
  return rows.map(snap);
}

const bags3 = (bags: number | string) => parseScaled(String(bags), 3);

type LotState = {
  bags_original: string;
  bags_remaining: string;
  tons_original: string;
  value_piastres: string;
  internal_piastres: string;
};

function lotState(q: Q, lotId: number) {
  return one<LotState>(
    q,
    `select bags_original::text as bags_original, bags_remaining::text as bags_remaining,
            tons_original::text as tons_original, value_piastres::text as value_piastres,
            internal_piastres::text as internal_piastres
       from charcoal_lots where id = $1 for update`,
    [lotId],
  );
}

/** Tons always follow the bags, at the average weight the lot started with. */
function tonsFor(lot: LotState, bagsLeft: bigint): bigint {
  const original = bags3(lot.bags_original);
  return original === 0n ? 0n : divAway(tons(lot.tons_original) * bagsLeft, original);
}

async function changeLot(q: Q, lotId: number, lot: LotState, change: { bags: bigint; value: Cents; internal: Cents }) {
  const left = bags3(lot.bags_remaining) + change.bags;
  if (left < 0n) throw new PlantError("NEGATIVE_BAGS", "Bags on hand would go negative.");
  await q(
    `update charcoal_lots
        set bags_remaining = $2::numeric, tons_remaining = $3::numeric,
            value_piastres = value_piastres + $4::bigint, internal_piastres = internal_piastres + $5::bigint
      where id = $1`,
    [lotId, formatScaled(left, 3), formatTons(tonsFor(lot, left)), change.value.toString(), change.internal.toString()],
  );
}

export type LotTake = { lotId: number; bags: number; cogsCents: Cents };
export type LotTaken = LotTake & { internalCents: Cents };

/** Take bags out of their lots. The internal profit that left comes back with each line. */
export async function applyCharcoalTakes(q: Q, takes: LotTake[]): Promise<LotTaken[]> {
  const out: LotTaken[] = [];
  for (const take of takes) {
    const lot = await lotState(q, take.lotId);
    const bags = bags3(take.bags);
    const internal = shareOfValue(BigInt(lot.internal_piastres), bags, bags3(lot.bags_remaining));
    await changeLot(q, take.lotId, lot, { bags: -bags, value: -take.cogsCents, internal: -internal });
    out.push({ ...take, internalCents: internal });
  }
  return out;
}

/**
 * Goods that came into the store after the day they left it. The books take them, but one of the
 * two dates is likely typed wrong, so the screens say it.
 */
export async function leftTooEarly(q: Q, lotIds: number[], day: string): Promise<boolean> {
  const late = await q(`select 1 from charcoal_lots where id = any($1::int[]) and closed_doc_date > $2::date limit 1`, [lotIds, day]);
  return late.length > 0;
}

/** Put bags back where they came from. */
export async function applyCharcoalGives(
  q: Q,
  gives: { lotId: number; bags: number; valueCents: Cents; internalCents: Cents }[],
) {
  for (const give of gives) {
    const lot = await lotState(q, give.lotId);
    await changeLot(q, give.lotId, lot, {
      bags: bags3(give.bags),
      value: give.valueCents,
      internal: give.internalCents,
    });
  }
}

/** Internal profit of one bag of the whole lot, later costs included, times the bags. For bags found by a count. */
export async function internalOfFoundBags(q: Q, lotId: number, bags: number): Promise<Cents> {
  const rows = await q<{ bags: string; internal: string }>(
    `select sum(m.bags)::text as bags, sum(m.internal_piastres)::text as internal
       from internal_moves m join charcoal_lots l on l.id = m.lot_id
      where m.lot_id = $1 and m.kind = case l.origin when 'Preparation' then 'Sort' else 'HandOver' end`,
    [lotId],
  );
  const made = bags3(rows[0]?.bags ?? "0");
  return made === 0n ? 0n : divAway(BigInt(rows[0]!.internal) * bags3(bags), made);
}

/**
 * HandOver, Reopen  a kiln run closed, or was opened again
 * Shipped           left its lot and waits for the sale. Always two rows that add up to zero
 * Sold, Reversal    counted as sold, or taken back
 */
export type InternalKind = "HandOver" | "Reopen" | "Sold" | "Count" | "Reversal" | "Sort" | "Shipped";

/** Signed from the side of the stock: what a lot gains is above zero. */
export type StockMove = {
  lotId: number | null;
  bags: number;
  costCents: Cents;
  internalCents: Cents;
  batchId?: number | null;
};

export async function logCharcoalMoves(
  q: Q,
  doc: { kind: InternalKind; docDate: string; sourceType: string; sourceId: number },
  moves: StockMove[],
) {
  for (const move of moves) {
    await q(
      `insert into internal_moves
        (doc_date, kind, lot_id, batch_id, source_type, source_id, bags, cost_piastres, internal_piastres)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        doc.docDate,
        doc.kind,
        move.lotId,
        move.batchId ?? null,
        doc.sourceType,
        doc.sourceId,
        formatScaled(bags3(move.bags), 3),
        move.costCents.toString(),
        move.internalCents.toString(),
      ],
    );
  }
}

/**
 * Charcoal, or a cost of it, that left its lot and is not sold yet. Written from both sides: the
 * lot, and what waits. A minus sign brings it back.
 */
export async function logLeftLots(
  q: Q,
  source: { docDate: string; sourceType: string; sourceId: number },
  left: { lotId: number; bags: number; cost: Cents; internal: Cents }[],
) {
  await logCharcoalMoves(
    q,
    { ...source, kind: "Shipped" },
    left.flatMap((m) => [
      { lotId: m.lotId, bags: -m.bags, costCents: -m.cost, internalCents: -m.internal },
      { lotId: null, bags: m.bags, costCents: m.cost, internalCents: m.internal },
    ]),
  );
}

/**
 * What waited counts as sold: a container got its invoice, or a late cost reached its sale or its
 * count. The row belongs to the ledger entry, and is taken back with it.
 */
export async function logSoldBy(
  q: Q,
  entryId: number,
  docDate: string,
  sold: { bags: number; cost: Cents; internal: Cents },
  kind: "Sold" | "Count" = "Sold",
) {
  await logCharcoalMoves(q, { kind, docDate, sourceType: "Journal", sourceId: entryId }, [
    { lotId: null, bags: -sold.bags, costCents: -sold.cost, internalCents: -sold.internal },
  ]);
}

/** What a document still holds of each lot: the sum of its moves, reversals included. */
export async function movesOf(q: Q, sourceType: string, sourceId: number) {
  const rows = await q<{ lot_id: number; bags: string; cost: string; internal: string }>(
    `select lot_id, sum(bags)::text as bags, sum(cost_piastres)::text as cost, sum(internal_piastres)::text as internal
       from internal_moves where source_type = $1 and source_id = $2 and lot_id is not null
      group by lot_id having sum(bags) <> 0 or sum(internal_piastres) <> 0 or sum(cost_piastres) <> 0
      order by lot_id`,
    [sourceType, sourceId],
  );
  return rows.map((r) => ({
    lotId: asInt(r.lot_id),
    bags: Number(r.bags),
    costCents: BigInt(r.cost),
    internalCents: BigInt(r.internal),
  }));
}
