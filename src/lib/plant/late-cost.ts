/**
 * A cost that changes after the wood or charcoal moved on: a supplier's price put right, a
 * weight typed wrong, a bill that came late. The change follows the charcoal: from the kiln run to
 * its raw bags, from there into sorted charcoal, and to every sale, container and count that took
 * some. It counts in the month of each of those, so the books end up as if the cost had been
 * right from the start. late_costs remembers which document each part belongs to.
 *
 * Each function changes the stock and says which accounts hold the change. The caller posts it.
 */
import { applyCharcoalGives, logCharcoalMoves, logLeftLots, logSoldBy } from "./charcoal-stock.ts";
import {
  type Cents,
  allocateSigned,
  costPerBag6,
  divAway,
  formatCents,
  formatRate6,
  formatScaled,
  parseKg,
  parseRate6,
  parseScaled,
} from "./decimal.ts";
import { correctionDay } from "./periods.ts";
import { type JournalLine, type Q, correctsOn, one, postJournal, reverseOnOwnDay, withSetting } from "./posting-core.ts";
import { ACCOUNTS } from "./types.ts";

export type CostSource = { sourceType: string; sourceId: number; docDate: string; createdBy: string };

/** A debit when the amount is above zero, a credit when it is below. */
export function signedLine(account: string, amount: Cents, memo?: string): JournalLine {
  return { account, debit: amount > 0n ? amount : 0n, credit: amount < 0n ? -amount : 0n, memo };
}

/** The rate on screen follows the value of the lot. */
export async function refreshLotRate(q: Q, lotId: number) {
  const lot = await one<{ bags: string; value: string }>(
    q,
    `select bags_remaining::text as bags, value_piastres::text as value from charcoal_lots where id = $1`,
    [lotId],
  );
  const bags = Number(lot.bags);
  if (bags <= 0 || BigInt(lot.value) < 0n) return;
  await q(`update charcoal_lots set cost_per_bag = $2 where id = $1`, [
    lotId,
    formatRate6(costPerBag6(BigInt(lot.value), bags)),
  ]);
}

/** When something counted in the profit, and the date it corrects when that is a closed month. */
export type CountedOn = { date: string; correctsOn: string | null };

/**
 * The day a change of cost counts in the profit: the day of the sale it belongs to, or its own
 * day when that is later. So the month of a sale carries the whole cost of the sale.
 * A cost that puts right a closed month stays a correction only for sales of closed months.
 */
export async function matchDay(q: Q, docDate: string, sold: CountedOn): Promise<CountedOn> {
  const day = await correctionDay(q, sold.date);
  const old = (await correctsOn(q)) !== null;
  // A sale that was put right already sits on the first open day. What counts is the day it stands for.
  const later = docDate > day.date || (!old && sold.correctsOn !== null && docDate === day.date && docDate > sold.correctsOn);
  return {
    date: later ? docDate : day.date,
    correctsOn: old ? (sold.correctsOn ?? day.correctsOn) : later ? null : sold.correctsOn,
  };
}

type Taker = {
  sale_id: number | null;
  shipment_id: number | null;
  preparation_id: number | null;
  adjustment_id: number | null;
  /** Below zero for bags that a count found. */
  bags: string;
  /** Empty for a container that waits for its invoice. */
  sold_on: string | null;
  corrects_on: string | null;
  /** Its charcoal is held in the account of containers without an invoice. */
  held: boolean;
};

/** Every live document that took bags of a lot, with the bags it took. */
async function takersOf(q: Q, lotId: number) {
  return q<Taker>(
    `select c.sale_id, null::int as shipment_id, null::int as preparation_id, null::int as adjustment_id, sum(c.bags)::text as bags,
            s.doc_date::text as sold_on,
            (select e.corrects_on::text from journal_entries e
              where e.source_type = 'Sale' and e.source_id = s.id order by e.id limit 1) as corrects_on,
            false as held
       from sale_lines_consumed c join sales_transactions s on s.id = c.sale_id
      where c.charcoal_lot_id = $1 and s.reversed_on is null group by c.sale_id, s.id
     union all
     select null, c.shipment_id, null, null, sum(c.bags)::text,
            (case when e.cost_held then i.doc_date else e.ship_date end)::text,
            case when e.cost_held then i.corrects_on::text end, e.cost_held
       from shipment_load_consumed c
       join export_shipments e on e.id = c.shipment_id
       left join export_invoices i on i.shipment_id = e.id and i.reversed_on is null
      where c.charcoal_lot_id = $1 group by c.shipment_id, e.id, i.id
     union all
     select null, null, i.batch_id, null, sum(i.bags)::text, p.doc_date::text, null, false
       from preparation_inputs i join preparation_batches p on p.id = i.batch_id
      where i.lot_id = $1 and p.status = 'Closed' group by i.batch_id, p.id
     union all
     select null, null, null, max(a.id), (-sum(a.bags_delta))::text, a.doc_date::text, a.corrects_on::text, false
       from inventory_adjustments a
      where a.lot_id = $1 and a.reversed_on is null group by a.doc_date, a.corrects_on having sum(a.bags_delta) <> 0`,
    [lotId],
  );
}

/** Cost that came after the bags had left. Signed: below zero when the cost went down. */
type LateCost = {
  id: number;
  docDate: string;
  amount: Cents;
  internal: Cents;
  account: string;
  /** Bags that a count missed or found, instead of bags that were sold. */
  counted?: boolean;
};

/** A late cost becomes cost of sales, or a part of what a count lost. */
export async function expenseLateCost(q: Q, late: LateCost, sold: CountedOn, createdBy: string) {
  const on = await matchDay(q, late.docDate, sold);
  await withSetting(q, "app.corrects_on", on.correctsOn ?? "", async () => {
    const entryId = await postJournal(q, {
      sourceType: "LateCost",
      sourceId: late.id,
      repeatable: true,
      docDate: on.date,
      createdBy,
      memo: "Cost corrected after the sale",
      lines: [
        signedLine(late.counted ? ACCOUNTS.StockCount : ACCOUNTS.SalesCOGS, late.amount),
        signedLine(late.account, -late.amount),
      ],
    });
    const left = { bags: 0, cost: late.amount, internal: -late.internal };
    await logSoldBy(q, entryId, on.date, left, late.counted ? "Count" : "Sold");
  });
  await q(`update late_costs set expensed = true where id = $1`, [late.id]);
}

async function chargeTaker(q: Q, source: CostSource, lotId: number, taker: Taker, amount: Cents, internal: Cents) {
  const account = taker.held ? ACCOUNTS.ContainersNotInvoiced : ACCOUNTS.CharcoalInventory;
  const { id } = await one<{ id: number }>(
    q,
    `insert into late_costs
      (doc_date, source_type, source_id, lot_id, sale_id, shipment_id, adjustment_id,
       amount_piastres, internal_piastres, asset_account, expensed)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,false) returning id`,
    [
      source.docDate,
      source.sourceType,
      source.sourceId,
      lotId,
      taker.sale_id,
      taker.shipment_id,
      taker.adjustment_id,
      amount.toString(),
      internal.toString(),
      account,
    ],
  );
  await logLeftLots(q, source, [{ lotId, bags: 0, cost: amount, internal: -internal }]);
  if (!taker.sold_on) return;
  await expenseLateCost(
    q,
    { id, docDate: source.docDate, amount, internal, account, counted: taker.adjustment_id != null },
    { date: taker.sold_on.slice(0, 10), correctsOn: taker.corrects_on?.slice(0, 10) ?? null },
    source.createdBy,
  );
}

/** Raw charcoal that was sorted passes the change on to the grades that came out of it. */
async function passToSorted(
  q: Q,
  source: CostSource,
  args: { orderId: number; lotId: number; amount: Cents; fromFactory: boolean },
): Promise<Cents> {
  const amount = formatCents(args.amount);
  await q(`update preparation_inputs set value_piastres = value_piastres + $3::bigint where batch_id = $1 and lot_id = $2`, [
    args.orderId,
    args.lotId,
    args.amount.toString(),
  ]);
  await q(
    `update preparation_batches set input_value = input_value + $2::numeric, output_value = output_value + $2::numeric where id = $1`,
    [args.orderId, amount],
  );
  const lots = await orderLots(q, args.orderId);
  const parts = splitOverGrades(lots, args.amount);
  const internal = (cents: Cents) => (args.fromFactory ? -cents : 0n);
  await logCharcoalMoves(q, { kind: "Sort", docDate: source.docDate, sourceType: "Sorting", sourceId: args.orderId }, [
    { lotId: args.lotId, bags: 0, costCents: -args.amount, internalCents: -internal(args.amount) },
    ...lots.map((lot, i) => ({ lotId: lot.lot_id, bags: 0, costCents: parts[i]!, internalCents: internal(parts[i]!) })),
  ]);
  let waits = 0n;
  for (const [i, lot] of lots.entries()) {
    const part = parts[i]!;
    if (part === 0n) continue;
    await q(`update preparation_outputs set value_piastres = value_piastres + $2::bigint where id = $1`, [lot.id, part.toString()]);
    waits += await spreadOverBags(q, source, { lotId: lot.lot_id, total: part, fromFactory: args.fromFactory });
  }
  return waits;
}

export type OrderLot = { id: number; lot_id: number; kg: string; grade_value: string | null; value: string };

/** The lots that came out of a sorting order. */
export async function orderLots(q: Q, orderId: number): Promise<OrderLot[]> {
  return q<OrderLot>(
    `select o.id, o.lot_id, o.kg::text as kg, o.grade_value::text as grade_value, o.value_piastres::text as value
       from preparation_outputs o join charcoal_lots l on l.id = o.lot_id
      where o.batch_id = $1 order by o.id for update of l`,
    [orderId],
  );
}

/** The cost of an order lies on its lots by kilograms × relative value. */
export function splitOverGrades(lots: OrderLot[], amount: Cents): Cents[] {
  const weights = lots.map((l) => parseKg(l.kg) * parseRate6(l.grade_value ?? "1"));
  const flat = weights.every((w) => w === 0n);
  return allocateSigned(flat ? lots.map((l) => parseKg(l.kg)) : weights, amount);
}

/**
 * The bags of a lot cost `total` more, or less. Bags that are still there take their part, and
 * the rest follows the bags that left.
 *   of            what a number of bags costs more. Left out: the same for every bag of the lot
 *   fromFactory   the Factory handed these bags over at a fixed price, so its profit changes and
 *                 Trading's does not
 * Returns the part that waits with containers, in account 1420. All the rest is in 1400.
 */
export async function spreadOverBags(
  q: Q,
  source: CostSource,
  args: { lotId: number; total: Cents; of?: (bags: bigint) => Cents; fromFactory: boolean },
): Promise<Cents> {
  if (args.total === 0n && !args.of) return 0n;
  const lot = await one<{ original: string; remaining: string; value: string }>(
    q,
    `select bags_original::text as original, bags_remaining::text as remaining, value_piastres::text as value
       from charcoal_lots where id = $1 for update`,
    [args.lotId],
  );
  const made = parseScaled(lot.original, 3);
  const left = parseScaled(lot.remaining, 3);
  const of = args.of ?? ((bags: bigint) => divAway(args.total * bags, made));
  const takers = (await takersOf(q, args.lotId)).map((t) => {
    const bags = parseScaled(t.bags, 3);
    return { ...t, size: bags < 0n ? -bags : bags, bags3: bags, amount: bags < 0n ? -of(-bags) : of(bags) };
  });
  // Older versions could take bags in ways that are no document today.
  const unknown = made - left - takers.reduce((sum, t) => sum + t.bags3, 0n);
  if (unknown !== 0n) {
    const nobody = { sale_id: null, shipment_id: null, preparation_id: null, adjustment_id: null, held: false };
    takers.push({
      ...nobody, bags: "0", bags3: unknown, size: unknown < 0n ? -unknown : unknown, sold_on: source.docDate,
      corrects_on: await correctsOn(q), amount: unknown < 0n ? -of(-unknown) : of(unknown),
    });
  }
  let kept = args.total - takers.reduce((sum, t) => sum + t.amount, 0n);
  // An empty lot holds no money, and no lot holds less than nothing. The biggest taker carries the rest.
  const value = BigInt(lot.value);
  const spare = left === 0n ? kept + value : kept < -value ? kept + value : 0n;
  if (spare !== 0n && takers.length) {
    kept -= spare;
    takers.reduce((big, t) => (t.size > big.size ? t : big)).amount += spare;
  }
  await q(
    `update charcoal_lots set value_piastres = value_piastres + $2::bigint,
            internal_piastres = internal_piastres - $3::bigint where id = $1`,
    [args.lotId, kept.toString(), (args.fromFactory ? kept : 0n).toString()],
  );
  if (left > 0n) await refreshLotRate(q, args.lotId);
  // Bags that a count finds later take the cost of a bag from their lot, also when it is empty.
  else {
    await q(`update charcoal_lots set cost_per_bag = greatest(cost_per_bag + $2::numeric, 0) where id = $1`, [
      args.lotId,
      formatScaled(of(1_000_000n), 5),
    ]);
  }
  let waits = 0n;
  for (const taker of takers) {
    if (taker.amount === 0n) continue;
    if (taker.preparation_id) {
      waits += await passToSorted(q, source, {
        orderId: taker.preparation_id, lotId: args.lotId, amount: taker.amount, fromFactory: args.fromFactory,
      });
    } else {
      // A part of these bags was cut as dust. It lies on the dust, or went on with it.
      const cut = await dustOf(q, taker);
      const dust = cut ? divAway(taker.amount * cut.dust, cut.yard) : 0n;
      if (cut && dust !== 0n) waits += await spreadOverBags(q, source, { lotId: cut.lotId, total: dust, fromFactory: false });
      await chargeTaker(q, source, args.lotId, taker, taker.amount - dust, args.fromFactory ? taker.amount : 0n);
      if (taker.held) waits += taker.amount;
    }
  }
  return waits;
}

/** The dust lot that was cut from a sale of raw bags, or from a container of the old program. */
async function dustOf(q: Q, taker: { sale_id: number | null; shipment_id: number | null }) {
  const [cut] = await q<{ lot: number; yard: string; dust: string }>(
    `select dust_lot_id as lot, yard_bags::text as yard, dust_bags::text as dust from auto_sift_events
      where source_type = $1 and source_id = $2 and dust_lot_id is not null and dust_bags > 0 and yard_bags > 0`,
    [taker.sale_id ? "Sale" : "Shipment", taker.sale_id ?? taker.shipment_id],
  );
  return cut ? { lotId: cut.lot, yard: parseScaled(cut.yard, 3), dust: parseScaled(cut.dust, 3) } : null;
}

/** Where a change of cost lies after spreadOverBags. */
export function stockLines(total: Cents, waits: Cents): JournalLine[] {
  return [
    ...(total !== waits ? [signedLine(ACCOUNTS.CharcoalInventory, total - waits)] : []),
    ...(waits !== 0n ? [signedLine(ACCOUNTS.ContainersNotInvoiced, waits)] : []),
  ];
}

/** Add a cost of the Factory to the charcoal of a closed run. */
async function addFactoryCostToLot(
  q: Q,
  source: CostSource,
  args: { lotId: number; batchId: number; amount: Cents },
): Promise<JournalLine[]> {
  // The hand-over price of the run is fixed, so a higher cost is less profit for the Factory,
  // in the month of the run.
  const closed = await one<{ day: string; corrects_on: string | null }>(
    q,
    `select b.end_doc_date::text as day,
            (select m.corrects_on::text from internal_moves m
              where m.batch_id = b.id and m.kind = 'HandOver' order by m.id desc limit 1) as corrects_on
       from production_batches b where b.id = $1`,
    [args.batchId],
  );
  const on = await matchDay(q, source.docDate, {
    date: closed.day.slice(0, 10), correctsOn: closed.corrects_on?.slice(0, 10) ?? null,
  });
  await withSetting(q, "app.corrects_on", on.correctsOn ?? "", () =>
    logCharcoalMoves(q, { ...source, kind: "HandOver", docDate: on.date }, [
      { lotId: args.lotId, batchId: args.batchId, bags: 0, costCents: args.amount, internalCents: -args.amount },
    ]),
  );
  return stockLines(args.amount, await spreadOverBags(q, source, { lotId: args.lotId, total: args.amount, fromFactory: true }));
}

/** Add a wood cost to one species of a kiln run, open or closed. */
export async function addWoodCostToRun(
  q: Q,
  source: CostSource,
  args: { batchId: number; woodTypeId: number; amount: Cents },
): Promise<JournalLine[]> {
  if (args.amount === 0n) return [];
  const amount = formatCents(args.amount);
  await q(`update batch_species set wood_cost = wood_cost + $3::numeric where batch_id = $1 and wood_type_id = $2`, [
    args.batchId,
    args.woodTypeId,
    amount,
  ]);
  const run = await one<{ status: string; total: string; bags: number | null }>(
    q,
    `update production_batches
        set fifo_wood_cost = fifo_wood_cost + $2::numeric,
            total_batch_cost = case when status = 'Closed' then total_batch_cost + $2::numeric else total_batch_cost end
      where id = $1
      returning status, round(total_batch_cost * 100)::bigint::text as total, total_bags_produced as bags`,
    [args.batchId, amount],
  );
  if (run.status !== "Closed") return [signedLine(ACCOUNTS.WIP, args.amount, `Kiln run ${args.batchId}`)];
  if (run.bags) {
    await q(`update production_batches set cost_per_bag = $2 where id = $1`, [
      args.batchId,
      formatRate6(costPerBag6(BigInt(run.total), run.bags)),
    ]);
  }
  const lot = await one<{ id: number }>(
    q,
    `select id from charcoal_lots where batch_id = $1 and wood_type_id = $2 and cancelled_on is null order by id limit 1`,
    [args.batchId, args.woodTypeId],
  );
  return addFactoryCostToLot(q, source, { lotId: lot.id, batchId: args.batchId, amount: args.amount });
}

/** Add a cost that the species of a finished run share, such as empty bags whose price was put right. */
export async function addSharedCostToRun(
  q: Q,
  source: CostSource,
  args: { batchId: number; amount: Cents },
): Promise<JournalLine[]> {
  const run = await one<{ total: string; bags: number }>(
    q,
    `update production_batches set total_direct_cost = total_direct_cost + $2::numeric, total_batch_cost = total_batch_cost + $2::numeric
      where id = $1 and status = 'Closed'
      returning round(total_batch_cost * 100)::bigint::text as total, total_bags_produced as bags`,
    [args.batchId, formatCents(args.amount)],
  );
  await q(`update production_batches set cost_per_bag = $2 where id = $1`, [
    args.batchId,
    formatRate6(costPerBag6(BigInt(run.total), run.bags)),
  ]);
  const species = await q<{ id: number; tons: string; lot: number }>(
    `select s.id, s.tons::text as tons,
            (select l.id from charcoal_lots l where l.batch_id = s.batch_id and l.wood_type_id = s.wood_type_id
                                                and l.cancelled_on is null order by l.id limit 1) as lot
       from batch_species s where s.batch_id = $1 order by s.id`,
    [args.batchId],
  );
  const parts = allocateSigned(species.map((s) => parseScaled(s.tons, 4)), args.amount);
  const lines: JournalLine[] = [];
  for (const [i, s] of species.entries()) {
    const part = parts[i]!;
    if (part === 0n) continue;
    await q(`update batch_species set shared_cost = shared_cost + $2::numeric where id = $1`, [s.id, formatCents(part)]);
    lines.push(...(await addFactoryCostToLot(q, source, { lotId: s.lot, batchId: args.batchId, amount: part })));
  }
  return lines;
}

/**
 * A document that took bags is taken back: the cost corrected since then returns to its lots.
 * Returns the part that waited with a container, which the caller moves back to stock.
 */
export async function returnLateCosts(
  q: Q,
  source: CostSource & { reason: string },
  taker: { saleId?: number; shipmentId?: number; countsOfLots?: number[]; countedOn?: string },
): Promise<Cents> {
  const rows = await q<{ id: number; lot_id: number; amount: string; internal: string; account: string }>(
    `update late_costs set returned = true, expensed = false
      where not returned
        and (sale_id = $1 or shipment_id = $2
             or adjustment_id in (select id from inventory_adjustments
                                   where lot_id = any($3::int[]) and ($4::date is null or coalesce(corrects_on, doc_date) = $4)))
      returning id, lot_id, amount_piastres::text as amount, internal_piastres::text as internal, asset_account as account`,
    [taker.saleId ?? null, taker.shipmentId ?? null, taker.countsOfLots ?? [], taker.countedOn ?? null],
  );
  let waited = 0n;
  for (const row of rows) {
    await reverseOnOwnDay(q, { ...source, sourceType: "LateCost", sourceId: row.id });
    await q(
      `update charcoal_lots set value_piastres = value_piastres + $2::bigint,
              internal_piastres = internal_piastres - $3::bigint where id = $1`,
      [row.lot_id, row.amount, row.internal],
    );
    // The bags of a count come back after its costs, and only then the lot has a rate again.
    if (!taker.countsOfLots) await refreshLotRate(q, row.lot_id);
    await logLeftLots(q, source, [
      { lotId: row.lot_id, bags: 0, cost: -BigInt(row.amount), internal: BigInt(row.internal) },
    ]);
    if (row.account === ACCOUNTS.ContainersNotInvoiced) waited += BigInt(row.amount);
  }
  return waited;
}

/**
 * Bags that a count missed or found come back to their lots, each on the day of its count. `day`
 * picks the counts of one day.
 */
export async function undoCounts(q: Q, lotIds: number[], source: CostSource & { reason: string }, day?: string) {
  await returnLateCosts(q, source, { countsOfLots: lotIds, countedOn: day });
  const counts = await q<{ id: number; lot_id: number; day: string; bags: string; cost: string; internal: string }>(
    `select a.id, a.lot_id, coalesce(a.corrects_on, a.doc_date)::text as day, m.bags::text as bags, m.cost::text as cost,
            m.internal::text as internal
       from inventory_adjustments a
       cross join lateral (select coalesce(sum(bags), 0) as bags, coalesce(sum(cost_piastres), 0) as cost,
                                  coalesce(sum(internal_piastres), 0) as internal
                             from internal_moves where source_type = 'Adjustment' and source_id = a.id) m
      where a.lot_id = any($1::int[]) and a.reversed_on is null and m.bags = a.bags_delta
        and ($2::date is null or coalesce(a.corrects_on, a.doc_date) = $2)
        -- What comes back is there first. A count typed twice on one day can have found more than are left.
      order by a.bags_delta, a.id`,
    [lotIds, day ?? null],
  );
  for (const count of counts) {
    const on = await correctionDay(q, count.day.slice(0, 10));
    await q(`update inventory_adjustments set reversed_on = $2 where id = $1`, [count.id, on.date]);
    await reverseOnOwnDay(q, { ...source, sourceType: "Adjustment", sourceId: count.id });
    const back = { lotId: count.lot_id, bags: -Number(count.bags), internalCents: -BigInt(count.internal) };
    await applyCharcoalGives(q, [{ ...back, valueCents: -BigInt(count.cost) }]);
    await withSetting(q, "app.corrects_on", on.correctsOn ?? "", () =>
      logCharcoalMoves(q, { kind: "Count", docDate: on.date, sourceType: "Adjustment", sourceId: count.id }, [
        { ...back, costCents: -BigInt(count.cost) },
      ]),
    );
  }
  for (const lotId of new Set(counts.map((c) => c.lot_id))) await refreshLotRate(q, lotId);
}
