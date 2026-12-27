/**
 * A cost that changes after the wood or charcoal moved on: a supplier's price put right, a
 * weight typed wrong. What is still there takes its part. What was sold or sorted goes to
 * cost of sales, and late_costs remembers which invoice or container it belongs to.
 *
 * Each function changes the stock and returns the journal lines for it. The caller posts them.
 */
import { logCharcoalMoves } from "./charcoal-stock.ts";
import {
  type Cents,
  allocateSigned,
  costPerBag6,
  formatCents,
  formatRate6,
  parseScaled,
  shareOfValue,
} from "./decimal.ts";
import { type JournalLine, type Q, one } from "./posting-core.ts";
import { ACCOUNTS } from "./types.ts";

export type CostSource = { sourceType: string; sourceId: number; docDate: string };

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

/** Every live document that took bags of a lot, with the bags it took. */
async function takersOf(q: Q, lotId: number) {
  return q<{ sale_id: number | null; shipment_id: number | null; preparation_id: number | null; bags: string }>(
    `select c.sale_id, null::int as shipment_id, null::int as preparation_id, sum(c.bags)::text as bags
       from sale_lines_consumed c join sales_transactions s on s.id = c.sale_id
      where c.charcoal_lot_id = $1 and s.reversed_on is null group by c.sale_id
     union all
     select null, c.shipment_id, null, sum(c.bags)::text from shipment_load_consumed c
      where c.charcoal_lot_id = $1 group by c.shipment_id
     union all
     select null, null, i.batch_id, sum(i.bags)::text
       from preparation_inputs i join preparation_batches p on p.id = i.batch_id
      where i.lot_id = $1 and p.status = 'Closed' group by i.batch_id`,
    [lotId],
  );
}

/**
 * Charge a cost to the documents that already took bags of a lot.
 * fromFactory: the Factory handed these bags over at a fixed price, so its profit changes and
 * Trading's does not.
 */
export async function chargeTakenBags(
  q: Q,
  source: CostSource,
  args: { lotId: number; amount: Cents; fromFactory: boolean },
): Promise<JournalLine[]> {
  if (args.amount === 0n) return [];
  const internal = (cents: Cents) => (args.fromFactory ? cents : 0n);
  await logCharcoalMoves(q, { kind: "Sold", ...source }, [
    { lotId: args.lotId, bags: 0, costCents: -args.amount, internalCents: internal(args.amount) },
  ]);
  const takers = await takersOf(q, args.lotId);
  const parts = allocateSigned(takers.map((t) => parseScaled(t.bags, 3)), args.amount);
  const rows = takers.length
    ? takers.map((t, i) => ({ ...t, amount: parts[i]! }))
    : [{ sale_id: null, shipment_id: null, preparation_id: null, amount: args.amount }];
  for (const row of rows) {
    if (row.amount === 0n) continue;
    await q(
      `insert into late_costs
        (doc_date, source_type, source_id, lot_id, sale_id, shipment_id, preparation_id, amount_piastres, internal_piastres)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        source.docDate,
        source.sourceType,
        source.sourceId,
        args.lotId,
        row.sale_id,
        row.shipment_id,
        row.preparation_id,
        row.amount.toString(),
        internal(row.amount).toString(),
      ],
    );
  }
  return [signedLine(ACCOUNTS.SalesCOGS, args.amount, "Cost corrected after the sale")];
}

/** Add a cost of the Factory to the charcoal of a closed run. The bags still in the lot take their part. */
async function addFactoryCostToLot(
  q: Q,
  source: CostSource,
  args: { lotId: number; batchId: number; amount: Cents },
): Promise<JournalLine[]> {
  const lot = await one<{ original: string; remaining: string }>(
    q,
    `select bags_original::text as original, bags_remaining::text as remaining
       from charcoal_lots where id = $1 for update`,
    [args.lotId],
  );
  const made = parseScaled(lot.original, 3);
  const left = parseScaled(lot.remaining, 3);
  const kept = shareOfValue(args.amount, left > made ? made : left, made);
  await q(
    `update charcoal_lots set value_piastres = value_piastres + $2::bigint,
            internal_piastres = internal_piastres - $2::bigint where id = $1`,
    [args.lotId, kept.toString()],
  );
  await refreshLotRate(q, args.lotId);
  // The hand-over price of the run is fixed, so a higher cost is less profit for the Factory.
  await logCharcoalMoves(q, { kind: "HandOver", ...source }, [
    { lotId: args.lotId, batchId: args.batchId, bags: 0, costCents: args.amount, internalCents: -args.amount },
  ]);
  return [
    ...(kept !== 0n ? [signedLine(ACCOUNTS.CharcoalInventory, kept)] : []),
    ...(await chargeTakenBags(q, source, { lotId: args.lotId, amount: args.amount - kept, fromFactory: true })),
  ];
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

/** A document that took bags is taken back: the cost corrected since then returns to its lots. */
export async function returnLateCosts(
  q: Q,
  source: CostSource,
  taker: { saleId?: number; shipmentId?: number; preparationId?: number },
): Promise<Cents> {
  const rows = await q<{ lot_id: number; amount: string; internal: string }>(
    `update late_costs set returned = true
      where not returned and (sale_id = $1 or shipment_id = $2 or preparation_id = $3)
      returning lot_id, amount_piastres::text as amount, internal_piastres::text as internal`,
    [taker.saleId ?? null, taker.shipmentId ?? null, taker.preparationId ?? null],
  );
  let total = 0n;
  for (const row of rows) {
    const amount = BigInt(row.amount);
    total += amount;
    await q(
      `update charcoal_lots set value_piastres = value_piastres + $2::bigint,
              internal_piastres = internal_piastres - $3::bigint where id = $1`,
      [row.lot_id, row.amount, row.internal],
    );
    await refreshLotRate(q, row.lot_id);
    await logCharcoalMoves(q, { kind: "Reversal", ...source }, [
      { lotId: row.lot_id, bags: 0, costCents: amount, internalCents: -BigInt(row.internal) },
    ]);
  }
  return total;
}
