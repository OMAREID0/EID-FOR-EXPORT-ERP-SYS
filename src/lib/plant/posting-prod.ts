import {
  bagsToTons,
  costPerBag6,
  formatCents,
  formatKg,
  formatPct4,
  formatRate6,
  formatTons,
  parseCents,
  parseKg,
  parseScaled,
  parseTons,
  yieldPercent,
} from "./decimal.ts";
import { assertDocumentDate } from "./dates.ts";
import { PlantError } from "./errors.ts";
import { consumeWoodFifo } from "./fifo.ts";
import { ageDaysNow, formatCalendarAge } from "./wood-age.ts";
import {
  ACCOUNTS,
  BATCH_FLOW,
  type BatchStatus,
  type ChamberStatus,
  type PaymentMethod,
  paymentWallet,
} from "./types.ts";
import {
  type JournalLine,
  type Q,
  asInt,
  asStr,
  assertWalletCovers,
  audit,
  cashBankLines,
  kg,
  lastWoodCount,
  money,
  one,
  postJournal,
  postTreasury,
  tons,
} from "./posting-core.ts";

/* ─────────────── production ─────────────── */

/** Lots with wood left, oldest cut first. A kiln burns only Ready wood; a count sees every stage. */
export async function loadWoodLots(
  q: Q,
  woodTypeId: number,
  options: { lock?: boolean; everyStage?: boolean } = {},
) {
  const rows = await q<{
    id: number;
    tons_remaining: string;
    unit_cost: string;
    value_piastres: string;
    doc_date: string;
    cut_date: string;
    received_at: string;
  }>(
    `select id, tons_remaining, unit_cost, value_piastres::text as value_piastres, doc_date,
            coalesce(cut_date, doc_date)::text as cut_date,
            coalesce(received_at, doc_date::timestamptz)::text as received_at
       from wood_lots
      where wood_type_id = $1 and tons_remaining > 0 and (stage = 'Ready' or $2::boolean)
      order by cut_date, received_at, id
      ${options.lock ? "for update" : ""}`,
    [woodTypeId, options.everyStage ?? false],
  );
  return rows.map((r) => ({
    id: asInt(r.id),
    tonsRemaining: tons(r.tons_remaining),
    unitCostCents: money(r.unit_cost),
    valueCents: BigInt(r.value_piastres),
    docDate: asStr(r.doc_date).slice(0, 10),
    cutDate: asStr(r.cut_date).slice(0, 10),
    receivedAt: asStr(r.received_at),
  }));
}

export async function previewWoodConsume(
  q: Q,
  args: { woodTypeId: number; woodConsumedTons: string; asOfDate?: string },
) {
  const need = parseTons(args.woodConsumedTons);
  const lots = await loadWoodLots(q, args.woodTypeId);
  const snaps = lots.map((l) => ({ ...l }));
  const today = (args.asOfDate ?? new Date().toISOString().slice(0, 10)).slice(0, 10);
  try {
    const { takes, fifoWoodCost } = consumeWoodFifo(snaps, need);
    return {
      ok: true as const,
      fifoWoodCost: formatCents(fifoWoodCost),
      takes: takes.map((t) => {
        const lot = lots.find((l) => l.id === t.lotId);
        const cut = t.cutDate;
        return {
          lotId: t.lotId,
          takeTons: formatTons(t.takeTons),
          cutDate: cut,
          ageDaysNow: ageDaysNow(cut, today),
          ageLabel: formatCalendarAge(cut, today),
          remainingAfter: lot ? formatTons(lot.tonsRemaining - t.takeTons) : "0",
        };
      }),
    };
  } catch (e) {
    if (e instanceof PlantError && e.code === "INSUFFICIENT_WOOD") {
      return { ok: false as const, error: e.message, fifoWoodCost: null, takes: [] };
    }
    throw e;
  }
}

export async function startBatch(
  q: Q,
  args: {
    chamberId: number;
    woodTypeId: number;
    woodConsumedTons: string;
    startDocDate: string;
    createdBy: string;
  },
) {
  assertDocumentDate(args.startDocDate);
  const chamber = await one<{ status: string }>(
    q,
    `select status from chambers where id = $1`,
    [args.chamberId],
  );
  if (chamber.status !== "Available") {
    throw new PlantError("CHAMBER_BUSY", "Chamber is not available.");
  }
  const need = parseTons(args.woodConsumedTons);
  const lots = await loadWoodLots(q, args.woodTypeId, { lock: true });
  const { takes, fifoWoodCost } = consumeWoodFifo(lots, need);

  const batch = await one<{ id: number }>(
    q,
    `insert into production_batches
      (chamber_id, status, wood_type_id, wood_consumed_tons, fifo_wood_cost, start_doc_date, created_by)
     values ($1,'Loading',$2,$3,$4,$5,$6) returning id`,
    [
      args.chamberId,
      args.woodTypeId,
      formatTons(need),
      formatCents(fifoWoodCost),
      args.startDocDate,
      args.createdBy,
    ],
  );
  for (const t of takes) {
    await q(
      `update wood_lots
          set tons_remaining = tons_remaining - $2::numeric,
              value_piastres = value_piastres - $3::bigint
        where id = $1`,
      [t.lotId, formatTons(t.takeTons), t.layerCostCents.toString()],
    );
    await q(
      `insert into batch_wood_layers (batch_id, wood_lot_id, take_tons, unit_cost, layer_cost)
       values ($1,$2,$3,$4,$5)`,
      [
        batch.id,
        t.lotId,
        formatTons(t.takeTons),
        formatCents(t.unitCostCents),
        formatCents(t.layerCostCents),
      ],
    );
  }
  const neg = await q<{ id: number }>(
    `select id from wood_lots where tons_remaining < 0`,
  );
  if (neg.length) throw new PlantError("NEGATIVE_WOOD", "Wood on hand would go negative.");

  await q(`update chambers set status = 'Loading' where id = $1`, [args.chamberId]);
  await postJournal(q, {
    sourceType: "BatchWoodConsume",
    sourceId: batch.id,
    docDate: args.startDocDate,
    createdBy: args.createdBy,
    memo: `Consume wood into batch ${batch.id}`,
    lines: [
      { account: ACCOUNTS.WIP, debit: fifoWoodCost, credit: 0n },
      { account: ACCOUNTS.WoodInventory, debit: 0n, credit: fifoWoodCost },
    ],
  });
  const count = await lastWoodCount(q, args.woodTypeId);
  const countAgain =
    count != null &&
    (count.docDate > args.startDocDate || (count.docDate === args.startDocDate && count.toLoad < need));
  return { id: batch.id, fifoWoodCost: formatCents(fifoWoodCost), countAgain };
}

export async function setBatchStatus(
  q: Q,
  args: { batchId: number; status: BatchStatus; userId: string },
) {
  const b = await one<{ status: string; chamber_id: number }>(
    q,
    `select status, chamber_id from production_batches where id = $1`,
    [args.batchId],
  );
  if (b.status === "Closed") {
    throw new PlantError("IMMUTABLE", "Closed batch fields are immutable.");
  }
  const from = BATCH_FLOW.indexOf(b.status as BatchStatus);
  const to = BATCH_FLOW.indexOf(args.status);
  if (args.status === "Closed") {
    throw new PlantError("USE_CLOSE", "Use close-batch to post inventory.");
  }
  if (to !== from + 1) {
    throw new PlantError(
      "BAD_TRANSITION",
      `Cannot move batch from ${b.status} to ${args.status}.`,
    );
  }
  const chamberStatus: ChamberStatus = args.status;
  await q(`update production_batches set status = $2 where id = $1`, [args.batchId, args.status]);
  await q(`update chambers set status = $2 where id = $1`, [b.chamber_id, chamberStatus]);
}

export async function setChamberMaintenance(
  q: Q,
  args: { chamberId: number; on: boolean; userId: string },
) {
  const c = await one<{ status: string }>(q, `select status from chambers where id = $1`, [
    args.chamberId,
  ]);
  if (args.on) {
    if (c.status !== "Available") {
      throw new PlantError(
        "BAD_TRANSITION",
        "Maintenance can start only from Available (or after a batch is closed).",
      );
    }
    await q(`update chambers set status = 'Maintenance' where id = $1`, [args.chamberId]);
  } else {
    if (c.status !== "Maintenance") {
      throw new PlantError("BAD_TRANSITION", "Chamber is not in maintenance.");
    }
    await q(`update chambers set status = 'Available' where id = $1`, [args.chamberId]);
  }
}

export async function addBatchDirectCost(
  q: Q,
  args: {
    batchId: number;
    categoryId: number;
    amount: string;
    paymentMethod: PaymentMethod;
    docDate: string;
    description: string;
    createdBy: string;
    supplierId?: number | null;
  },
) {
  assertDocumentDate(args.docDate);
  const b = await one<{ status: string; total_direct_cost: string }>(
    q,
    `select status, total_direct_cost from production_batches where id = $1`,
    [args.batchId],
  );
  if (b.status === "Closed") throw new PlantError("IMMUTABLE", "Closed batch is immutable.");
  const amt = parseCents(args.amount);
  if (amt <= 0n) throw new PlantError("INVALID_AMOUNT", "Amount must be greater than zero.");
  if (args.paymentMethod === "Mixed") {
    throw new PlantError("INVALID_METHOD", "Mixed is not supported on this document.");
  }
  if (args.paymentMethod === "CreditOnAccount" && !args.supplierId) {
    throw new PlantError("VALIDATION", "Credit on account requires a supplier.", 400);
  }
  const directWallet = paymentWallet(args.paymentMethod);
  if (directWallet) await assertWalletCovers(q, directWallet, amt);
  const row = await one<{ id: number }>(
    q,
    `insert into batch_direct_costs
      (batch_id, category_id, amount, payment_method, doc_date, description, source_type, created_by, supplier_id)
     values ($1,$2,$3,$4,$5,$6,'Direct',$7,$8) returning id`,
    [
      args.batchId,
      args.categoryId,
      formatCents(amt),
      args.paymentMethod,
      args.docDate,
      args.description,
      args.createdBy,
      args.supplierId ?? null,
    ],
  );
  const lines: JournalLine[] = [{ account: ACCOUNTS.WIP, debit: amt, credit: 0n }];
  if (args.paymentMethod === "CreditOnAccount") {
    lines.push({ account: ACCOUNTS.AP, debit: 0n, credit: amt });
  } else {
    const cb = cashBankLines(args.paymentMethod, amt, "pay");
    lines.push(...cb.lines);
    if (cb.wallet) {
      await postTreasury(q, {
        docDate: args.docDate,
        direction: "Outflow",
        wallet: cb.wallet,
        amount: amt,
        sourceType: "BatchDirectCost",
        sourceId: row.id,
        description: args.description || "Batch direct cost",
      });
    }
  }
  await postJournal(q, {
    sourceType: "BatchDirectCost",
    sourceId: row.id,
    docDate: args.docDate,
    createdBy: args.createdBy,
    memo: `Batch ${args.batchId} direct cost`,
    lines,
  });
  await q(
    `update production_batches
        set total_direct_cost = total_direct_cost + $2::numeric
      where id = $1`,
    [args.batchId, formatCents(amt)],
  );
  return { id: row.id };
}

export async function previewCloseBatch(q: Q, batchId: number) {
  const b = await one<{
    id: number;
    status: string;
    wood_consumed_tons: string;
    fifo_wood_cost: string;
    total_direct_cost: string;
    total_bags_produced: number | null;
    bag_weight_kg: string | null;
    charcoal_grade_id: number | null;
    accept_abnormal_yield: boolean;
  }>(q, `select * from production_batches where id = $1`, [batchId]);
  const layers = await q<{
    wood_lot_id: number;
    take_tons: string;
    unit_cost: string;
    layer_cost: string;
  }>(`select wood_lot_id, take_tons, unit_cost, layer_cost from batch_wood_layers where batch_id = $1`, [
    batchId,
  ]);
  const directs = await q<{ amount: string; description: string }>(
    `select amount, description from batch_direct_costs where batch_id = $1 order by id`,
    [batchId],
  );
  const layerSum = layers.reduce((s, l) => s + money(l.layer_cost), 0n);
  const fifo = money(b.fifo_wood_cost);
  const direct = money(b.total_direct_cost);
  const directSum = directs.reduce((s, d) => s + money(d.amount), 0n);
  const total = fifo + direct;
  const bags = b.total_bags_produced ?? 0;
  const bagKg = b.bag_weight_kg ? kg(b.bag_weight_kg) : 0n;
  const woodTons = tons(b.wood_consumed_tons);
  const output = bags >= 1 && bagKg > 0n ? bagsToTons(bags, bagKg) : 0n;
  const yld = woodTons > 0n && output > 0n ? yieldPercent(output, woodTons) : 0n;
  const cpb = bags >= 1 ? costPerBag6(total, bags) : 0n;
  return {
    batch: b,
    layers: layers.map((l) => ({
      lotId: asInt(l.wood_lot_id),
      takeTons: asStr(l.take_tons),
      unitCost: asStr(l.unit_cost),
      layerCost: asStr(l.layer_cost),
    })),
    layerSum: formatCents(layerSum),
    fifoWoodCost: formatCents(fifo),
    totalDirectCost: formatCents(direct),
    directSum: formatCents(directSum),
    totalBatchCost: formatCents(total),
    totalBags: bags,
    bagWeightKg: b.bag_weight_kg,
    outputTons: formatTons(output),
    yieldPercent: formatPct4(yld),
    costPerBag: formatRate6(cpb),
    charcoalValue: formatCents(total),
    costs: directs.map((d) => ({ amount: asStr(d.amount), description: asStr(d.description) })),
  };
}

export async function setBatchOutput(
  q: Q,
  args: {
    batchId: number;
    totalBags: number;
    bagWeightKg: string;
    charcoalGradeId: number;
    endDocDate: string;
  },
) {
  const b = await one<{ status: string }>(
    q,
    `select status from production_batches where id = $1`,
    [args.batchId],
  );
  if (b.status === "Closed") throw new PlantError("IMMUTABLE", "Closed batch is immutable.");
  if (args.totalBags < 1) throw new PlantError("INVALID_QTY", "Total bags must be at least 1.");
  const bw = parseKg(args.bagWeightKg);
  const ok = await q<{ id: number }>(`select id from bag_weights where kg = $1::numeric and is_active`, [
    formatKg(bw),
  ]);
  if (!ok[0]) throw new PlantError("INVALID_BAG", "Bag weight is not in the lookup list.");
  await q(
    `update production_batches
        set total_bags_produced = $2,
            bag_weight_kg = $3,
            charcoal_grade_id = $4,
            end_doc_date = $5
      where id = $1 and status <> 'Closed'`,
    [args.batchId, args.totalBags, formatKg(bw), args.charcoalGradeId, args.endDocDate],
  );
}

async function advanceBatchToUnloading(q: Q, batchId: number, userId: string) {
  for (let i = 0; i < BATCH_FLOW.length; i++) {
    const cur = await one<{ status: string }>(q, `select status from production_batches where id = $1`, [
      batchId,
    ]);
    if (cur.status === "Unloading" || cur.status === "Closed") return;
    const from = BATCH_FLOW.indexOf(cur.status as BatchStatus);
    const next = BATCH_FLOW[from + 1];
    if (!next || next === "Closed") return;
    await setBatchStatus(q, { batchId, status: next, userId });
  }
}

export async function finishBatch(
  q: Q,
  args: {
    batchId: number;
    totalBags: number;
    bagTypeId: number;
    charcoalGradeId: number;
    endDocDate: string;
    closedBy: string;
  },
) {
  const b = await one<{ status: string }>(
    q,
    `select status from production_batches where id = $1`,
    [args.batchId],
  );
  if (b.status === "Closed") throw new PlantError("IMMUTABLE", "Batch is already closed.");
  const bag = await one<{ weight_kg: string }>(
    q,
    `select weight_kg from bag_types where id = $1 and is_active`,
    [args.bagTypeId],
  );
  await one<{ id: number }>(
    q,
    `select id from charcoal_grades where id = $1 and is_active`,
    [args.charcoalGradeId],
  );
  await q(`insert into bag_weights (kg) values ($1) on conflict (kg) do nothing`, [bag.weight_kg]);

  await setBatchOutput(q, {
    batchId: args.batchId,
    totalBags: args.totalBags,
    bagWeightKg: bag.weight_kg,
    charcoalGradeId: args.charcoalGradeId,
    endDocDate: args.endDocDate,
  });
  await advanceBatchToUnloading(q, args.batchId, args.closedBy);
  return closeBatch(q, {
    batchId: args.batchId,
    closedBy: args.closedBy,
    acceptAbnormalYield: true,
    endDocDate: args.endDocDate,
  });
}

export async function closeBatch(
  q: Q,
  args: {
    batchId: number;
    closedBy: string;
    acceptAbnormalYield: boolean;
    endDocDate: string;
  },
) {
  assertDocumentDate(args.endDocDate);
  const b = await one<{
    status: string;
    chamber_id: number;
    wood_consumed_tons: string;
    fifo_wood_cost: string;
    total_direct_cost: string;
    total_bags_produced: number | null;
    bag_weight_kg: string | null;
    charcoal_grade_id: number | null;
  }>(q, `select * from production_batches where id = $1`, [args.batchId]);
  if (b.status === "Closed") throw new PlantError("IMMUTABLE", "Batch is already closed.");
  if (b.status !== "Unloading") {
    throw new PlantError("BAD_TRANSITION", "Batch must be in Unloading before close.");
  }
  const woodTons = tons(b.wood_consumed_tons);
  if (woodTons <= 0n) throw new PlantError("INVALID_QTY", "Wood consumed tons must be greater than zero.");
  const bags = b.total_bags_produced ?? 0;
  if (bags < 1) throw new PlantError("INVALID_QTY", "Total bags produced must be at least 1.");
  if (!b.bag_weight_kg || !b.charcoal_grade_id) {
    throw new PlantError("MISSING_OUTPUT", "Set bag weight, grade, and bag count before close.");
  }
  const bw = kg(b.bag_weight_kg);
  const ok = await q<{ id: number }>(`select id from bag_weights where kg = $1::numeric and is_active`, [
    formatKg(bw),
  ]);
  if (!ok[0]) throw new PlantError("INVALID_BAG", "Bag weight is not in the lookup list.");

  const layers = await q<{ layer_cost: string }>(
    `select layer_cost from batch_wood_layers where batch_id = $1`,
    [args.batchId],
  );
  const layerSum = layers.reduce((s, l) => s + money(l.layer_cost), 0n);
  const fifo = money(b.fifo_wood_cost);
  if (layerSum !== fifo) {
    throw new PlantError("LAYER_MISMATCH", "FifoWoodCost must equal the sum of wood layers.");
  }
  const directs = await q<{ amount: string }>(
    `select amount from batch_direct_costs where batch_id = $1`,
    [args.batchId],
  );
  const directSum = directs.reduce((s, d) => s + money(d.amount), 0n);
  const direct = money(b.total_direct_cost);
  if (direct !== directSum) {
    throw new PlantError("DIRECT_MISMATCH", "TotalDirectCost must equal the sum of direct costs.");
  }
  const total = fifo + direct;
  const output = bagsToTons(bags, bw);
  const yld = yieldPercent(output, woodTons);
  const settings = await one<{ yield_warn_min: string; yield_warn_max: string }>(
    q,
    `select yield_warn_min, yield_warn_max from company_settings where id = 1`,
  );
  const ymin = parseTons(String(settings.yield_warn_min)); // 4dp pct stored numeric 9,4 — parse as 4
  const ymax = parseTons(String(settings.yield_warn_max));
  const abnormal = yld < ymin || yld > ymax;
  if (abnormal && !args.acceptAbnormalYield) {
    throw new PlantError(
      "ABNORMAL_YIELD",
      `Yield ${formatPct4(yld)}% is outside ${settings.yield_warn_min}–${settings.yield_warn_max}. Admin must accept.`,
    );
  }
  // cost_per_bag = (FIFO wood + this batch's expenses) / bags_out, 6 d.p.
  // The lot stores `total` piastres, the same amount debited to 1400.
  // FIFO sales round bags × cost_per_bag; the take that empties the lot uses the remainder.
  const cpb = costPerBag6(total, bags);

  await q(
    `update production_batches set
        status = 'Closed',
        total_batch_cost = $2,
        total_output_tons = $3,
        yield_percent = $4,
        cost_per_bag = $5,
        accept_abnormal_yield = $6,
        end_doc_date = $7,
        closed_at = now(),
        closed_by = $8
      where id = $1 and status <> 'Closed'`,
    [
      args.batchId,
      formatCents(total),
      formatTons(output),
      formatPct4(yld),
      formatRate6(cpb),
      args.acceptAbnormalYield,
      args.endDocDate,
      args.closedBy,
    ],
  );
  await q(
    `insert into charcoal_lots
      (batch_id, grade_id, bag_weight_kg, bags_original, bags_remaining,
       tons_original, tons_remaining, cost_per_bag, closed_doc_date, value_piastres)
     values ($1,$2,$3,$4,$4,$5,$5,$6,$7,$8)`,
    [
      args.batchId,
      b.charcoal_grade_id,
      formatKg(bw),
      bags,
      formatTons(output),
      formatRate6(cpb),
      args.endDocDate,
      total.toString(),
    ],
  );
  await q(`update chambers set status = 'Available' where id = $1`, [b.chamber_id]);
  await postJournal(q, {
    sourceType: "BatchClose",
    repeatable: true,
    sourceId: args.batchId,
    docDate: args.endDocDate,
    createdBy: args.closedBy,
    memo: `Close batch ${args.batchId}`,
    lines: [
      { account: ACCOUNTS.CharcoalInventory, debit: total, credit: 0n },
      { account: ACCOUNTS.WIP, debit: 0n, credit: total },
    ],
  });
  return {
    totalBatchCost: formatCents(total),
    outputTons: formatTons(output),
    yieldPercent: formatPct4(yld),
    costPerBag: formatRate6(cpb),
  };
}

export async function reopenBatch(
  q: Q,
  args: { batchId: number; reason: string; userId: string; docDate: string },
) {
  assertDocumentDate(args.docDate);
  if (!args.reason.trim()) throw new PlantError("REASON", "Reopen requires a reason.");
  const b = await one<{
    status: string;
    chamber_id: number;
    total_batch_cost: string;
    total_bags_produced: number | null;
  }>(q, `select * from production_batches where id = $1`, [args.batchId]);
  if (b.status !== "Closed") throw new PlantError("NOT_CLOSED", "Only closed batches can be reopened.");
  const lot = await one<{
    id: number;
    bags_original: number;
    bags_remaining: number;
  }>(q, `select id, bags_original, bags_remaining from charcoal_lots where batch_id = $1`, [
    args.batchId,
  ]);
  if (parseScaled(String(lot.bags_remaining), 3) !== parseScaled(String(lot.bags_original), 3)) {
    throw new PlantError(
      "BAGS_SOLD",
      "Reopen rejected: bags from this lot have already been sold or adjusted.",
    );
  }
  const open = await q<{ id: number }>(
    `select id from production_batches where chamber_id = $1 and status <> 'Closed'`,
    [b.chamber_id],
  );
  if (open[0]) throw new PlantError("CHAMBER_BUSY", "Chamber already has an open batch.");

  const total = money(b.total_batch_cost);
  await q(`delete from charcoal_lots where id = $1`, [lot.id]);
  await postJournal(q, {
    sourceType: "BatchReopen",
    repeatable: true,
    sourceId: args.batchId,
    docDate: args.docDate,
    createdBy: args.userId,
    memo: `Reopen batch ${args.batchId}`,
    lines: [
      { account: ACCOUNTS.WIP, debit: total, credit: 0n },
      { account: ACCOUNTS.CharcoalInventory, debit: 0n, credit: total },
    ],
  });
  await q(
    `update production_batches set
        status = 'Unloading',
        closed_at = null,
        closed_by = null,
        total_batch_cost = 0,
        total_output_tons = null,
        yield_percent = null,
        cost_per_bag = null
      where id = $1`,
    [args.batchId],
  );
  await q(`update chambers set status = 'Unloading' where id = $1`, [b.chamber_id]);
  await q(
    `insert into batch_reopens (batch_id, reason, user_id) values ($1,$2,$3)`,
    [args.batchId, args.reason, args.userId],
  );
  await audit(q, args.userId, "ProductionBatch", args.batchId, "Reopen", b, { status: "Unloading" }, args.reason);
}

/* ─────────────── charcoal fifo helpers ─────────────── */
