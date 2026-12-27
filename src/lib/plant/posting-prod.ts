import {
  type Cents,
  allocateByWeight,
  allocateSigned,
  bagsToTons,
  costPerBag6,
  formatCents,
  formatKg,
  formatPct4,
  formatRate6,
  formatTons,
  parseCents,
  parseKg,
  parsePct4,
  parseRate6,
  parseScaled,
  parseTons,
  yieldPercent,
} from "./decimal.ts";
import { type StockMove, logCharcoalMoves } from "./charcoal-stock.ts";
import { assertDocumentDate, localTodayISO } from "./dates.ts";
import { PlantError } from "./errors.ts";
import { consumeWoodFifo } from "./fifo.ts";
import { marketKey, type RateKind, rateOn, saveRate, timesRate } from "./rates.ts";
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

/** One species in the kiln, with its estimated tons. */
export type SpeciesLoad = { woodTypeId: number; tons: string };

function checkLoads(loads: SpeciesLoad[]) {
  if (!loads.length) throw new PlantError("INVALID_QTY", "Choose the wood that goes in the kiln.");
  if (new Set(loads.map((l) => l.woodTypeId)).size !== loads.length) {
    throw new PlantError("VALIDATION", "The same wood is typed twice for this kiln.");
  }
  return loads.map((l) => {
    const need = parseTons(l.tons);
    if (need <= 0n) throw new PlantError("INVALID_QTY", "Wood tons must be greater than zero.");
    return { woodTypeId: l.woodTypeId, need };
  });
}

/** Start one kiln. It can hold several species, each at the cost of its own wood. */
export async function startBatch(
  q: Q,
  args: { chamberId: number; species: SpeciesLoad[]; startDocDate: string; createdBy: string },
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
  const loads = [];
  for (const load of checkLoads(args.species)) {
    const lots = await loadWoodLots(q, load.woodTypeId, { lock: true });
    loads.push({ ...load, ...consumeWoodFifo(lots, load.need) });
  }
  const total = loads.reduce((sum, l) => sum + l.need, 0n);
  const fifoWoodCost = loads.reduce((sum, l) => sum + l.fifoWoodCost, 0n);
  // The run is listed under the species it holds most of.
  const main = loads.reduce((best, l) => (l.need > best.need ? l : best));

  const batch = await one<{ id: number }>(
    q,
    `insert into production_batches
      (chamber_id, status, wood_type_id, wood_consumed_tons, fifo_wood_cost, start_doc_date, created_by)
     values ($1,'Loading',$2,$3,$4,$5,$6) returning id`,
    [
      args.chamberId,
      main.woodTypeId,
      formatTons(total),
      formatCents(fifoWoodCost),
      args.startDocDate,
      args.createdBy,
    ],
  );
  for (const load of loads) {
    await q(`insert into batch_species (batch_id, wood_type_id, tons, wood_cost) values ($1,$2,$3,$4)`, [
      batch.id,
      load.woodTypeId,
      formatTons(load.need),
      formatCents(load.fifoWoodCost),
    ]);
    for (const t of load.takes) {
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
  }
  await noteStep(q, { batchId: batch.id, status: "Loading", docDate: args.startDocDate, userId: args.createdBy });
  await q(`update chambers set status = 'Loading' where id = $1`, [args.chamberId]);
  if (fifoWoodCost !== 0n) {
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
  }
  let countAgain = false;
  for (const load of loads) {
    const count = await lastWoodCount(q, load.woodTypeId);
    if (!count) continue;
    if (count.docDate > args.startDocDate) countAgain = true;
    if (count.docDate === args.startDocDate && count.toLoad < load.need) countAgain = true;
  }
  return { id: batch.id, fifoWoodCost: formatCents(fifoWoodCost), countAgain };
}

/** Start several kilns together, each with the same load. All of them start, or none does. */
export async function startLine(
  q: Q,
  args: { chamberIds: number[]; species: SpeciesLoad[]; startDocDate: string; createdBy: string },
) {
  if (!args.chamberIds.length) throw new PlantError("VALIDATION", "Choose the kilns to start.");
  const runs = [];
  for (const chamberId of args.chamberIds) runs.push(await startBatch(q, { ...args, chamberId }));
  return { ids: runs.map((r) => r.id), countAgain: runs.some((r) => r.countAgain) };
}

/** The day a step began. Going back to a step keeps its first day. */
async function noteStep(
  q: Q,
  args: { batchId: number; status: BatchStatus; docDate: string; userId: string },
) {
  await q(
    `insert into batch_steps (batch_id, status, doc_date, created_by) values ($1,$2,$3,$4)
     on conflict (batch_id, status) do nothing`,
    [args.batchId, args.status, args.docDate, args.userId],
  );
}

export async function setBatchStatus(
  q: Q,
  args: { batchId: number; status: BatchStatus; userId: string; docDate?: string },
) {
  const b = await one<{ status: string; chamber_id: number; start_doc_date: string }>(
    q,
    `select status, chamber_id, start_doc_date::text as start_doc_date from production_batches where id = $1`,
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
  if (args.docDate) {
    assertDocumentDate(args.docDate);
    if (args.docDate < b.start_doc_date.slice(0, 10)) {
      throw new PlantError("INVALID_DATE", "This day is before the kiln was started.");
    }
    await noteStep(q, { ...args, docDate: args.docDate });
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

/* ─────────────── closing a run ─────────────── */

type BatchRow = {
  status: string;
  chamber_id: number;
  start_doc_date: string;
  wood_consumed_tons: string;
  fifo_wood_cost: string;
  total_direct_cost: string;
  total_batch_cost: string;
  total_bags_produced: number | null;
  bag_weight_kg: string | null;
  average_bag_kg: string | null;
};

function loadBatch(q: Q, batchId: number) {
  return one<BatchRow>(
    q,
    `select status, chamber_id, start_doc_date::text as start_doc_date, wood_consumed_tons, fifo_wood_cost,
            total_direct_cost, total_batch_cost, total_bags_produced, bag_weight_kg, average_bag_kg
       from production_batches where id = $1`,
    [batchId],
  );
}

type SpeciesPlan = {
  woodTypeId: number;
  code: string;
  nameEn: string;
  nameAr: string;
  tons: bigint;
  bags: number;
  woodCost: Cents;
  sharedCost: Cents;
  cost: Cents;
  /** Market price of one bag on the closing day. Null when none was set. */
  price: string | null;
  /** What Trading would have paid for these bags. */
  handOver: Cents | null;
};

type TypedRates = { overheadRate?: string; marketPrices?: { woodTypeId: number; price: string }[] };

type ClosePlan = {
  woodTons: bigint;
  outputTons: bigint;
  yield: bigint;
  overheadRate: string | null;
  overhead: Cents;
  /** Every cost line of the run except overhead. */
  direct: Cents;
  total: Cents;
  species: SpeciesPlan[];
};

/**
 * Everything the close of a run will post. The preview shows it and the close uses it, so
 * the owner always sees the figures that are saved.
 */
async function planClose(
  q: Q,
  batchId: number,
  output: { bags: number; bagKg: bigint; averageKg: bigint; endDocDate: string },
  /** Rates typed on the form and not saved yet. */
  typed: TypedRates = {},
): Promise<ClosePlan> {
  const b = await loadBatch(q, batchId);
  const rows = await q<{
    wood_type_id: number;
    code: string;
    name_en: string;
    name_ar: string;
    tons: string;
    wood_cost: string;
  }>(
    `select s.wood_type_id, t.code, t.name_en, t.name_ar, s.tons::text as tons, s.wood_cost::text as wood_cost
       from batch_species s join wood_types t on t.id = s.wood_type_id
      where s.batch_id = $1 order by s.id`,
    [batchId],
  );
  const direct = (
    await q<{ v: string }>(
      `select coalesce(sum(amount), 0)::text as v from batch_direct_costs
        where batch_id = $1 and source_type <> 'Overhead'`,
      [batchId],
    )
  )[0]!;
  const woodTons = tons(b.wood_consumed_tons);
  const overheadRate = typed.overheadRate?.trim() || (await rateOn(q, "Overhead", "", output.endDocDate));
  const overhead = overheadRate == null ? 0n : timesRate(woodTons, 4, overheadRate);
  const shared = money(direct.v) + overhead;
  const weights = rows.map((r) => tons(r.tons));
  const sharedParts = allocateSigned(weights, shared);
  const bagParts = allocateByWeight(weights, BigInt(output.bags));
  const species: SpeciesPlan[] = [];
  for (const [i, r] of rows.entries()) {
    const price =
      typed.marketPrices?.find((p) => p.woodTypeId === asInt(r.wood_type_id))?.price.trim() ||
      (await rateOn(q, "MarketPrice", marketKey(r.code, formatKg(output.bagKg)), output.endDocDate));
    const bags = Number(bagParts[i]!);
    species.push({
      woodTypeId: asInt(r.wood_type_id),
      code: r.code,
      nameEn: r.name_en,
      nameAr: r.name_ar,
      tons: weights[i]!,
      bags,
      woodCost: money(r.wood_cost),
      sharedCost: sharedParts[i]!,
      cost: money(r.wood_cost) + sharedParts[i]!,
      price,
      handOver: price == null ? null : timesRate(BigInt(bags), 0, price),
    });
  }
  const outputTons = output.bags >= 1 ? bagsToTons(output.bags, output.averageKg) : 0n;
  return {
    woodTons,
    outputTons,
    yield: woodTons > 0n && outputTons > 0n ? yieldPercent(outputTons, woodTons) : 0n,
    overheadRate,
    overhead,
    direct: money(direct.v),
    total: money(b.fifo_wood_cost) + shared,
    species,
  };
}

async function yieldLimits(q: Q) {
  const row = await one<{ yield_warn_min: string; yield_warn_max: string }>(
    q,
    `select yield_warn_min, yield_warn_max from company_settings where id = 1`,
  );
  return { min: row.yield_warn_min, max: row.yield_warn_max };
}

const outsideLimits = (yld: bigint, limits: { min: string; max: string }) =>
  yld < parsePct4(limits.min) || yld > parsePct4(limits.max);

/** What the finish form shows before the owner confirms. Rates that are missing come back null. */
export async function previewCloseBatch(
  q: Q,
  batchId: number,
  input: {
    totalBags?: number;
    bagWeightKg?: string;
    averageBagKg?: string;
    endDocDate?: string;
  } & TypedRates = {},
) {
  const b = await loadBatch(q, batchId);
  const bags = input.totalBags ?? b.total_bags_produced ?? 0;
  const bagKg = parseKg(input.bagWeightKg ?? b.bag_weight_kg ?? "0");
  const averageKg = input.averageBagKg?.trim() ? parseKg(input.averageBagKg) : bagKg;
  const endDocDate = input.endDocDate ?? localTodayISO();
  const plan = await planClose(q, batchId, { bags, bagKg, averageKg, endDocDate }, input);
  const costs = await q<{ amount: string; description: string; source_type: string }>(
    `select amount::text as amount, description, source_type from batch_direct_costs
      where batch_id = $1 and source_type <> 'Overhead' order by id`,
    [batchId],
  );
  const limits = await yieldLimits(q);
  const lastSize = await q<{ kg: string }>(
    `select bag_weight_kg::text as kg from production_batches
      where status = 'Closed' order by end_doc_date desc, id desc limit 1`,
  );
  return {
    /** The bag size of the last finished run, offered first on the form. */
    usualBagKg: lastSize[0]?.kg ?? "20.000",
    batch: { status: b.status, wood_consumed_tons: b.wood_consumed_tons, start_doc_date: b.start_doc_date.slice(0, 10) },
    totalBags: bags,
    fifoWoodCost: b.fifo_wood_cost,
    directCost: formatCents(plan.direct),
    overheadRate: plan.overheadRate,
    overhead: formatCents(plan.overhead),
    totalBatchCost: formatCents(plan.total),
    costPerBag: bags >= 1 ? formatRate6(costPerBag6(plan.total, bags)) : null,
    outputTons: formatTons(plan.outputTons),
    yieldPercent: formatPct4(plan.yield),
    yieldLimits: limits,
    abnormalYield: bags >= 1 && outsideLimits(plan.yield, limits),
    species: plan.species.map((s) => ({
      woodTypeId: s.woodTypeId,
      name_en: s.nameEn,
      name_ar: s.nameAr,
      tons: formatTons(s.tons),
      bags: s.bags,
      woodCost: formatCents(s.woodCost),
      cost: formatCents(s.cost),
      costPerBag: s.bags >= 1 ? formatRate6(costPerBag6(s.cost, s.bags)) : null,
      marketPrice: s.price,
      internal: s.handOver == null ? null : formatCents(s.handOver - s.cost),
    })),
    costs: costs.map((c) => ({ amount: c.amount, description: c.description, wage: c.source_type === "Labor" })),
  };
}

export async function setBatchOutput(
  q: Q,
  args: {
    batchId: number;
    totalBags: number;
    /** The listed size of the bag, such as 20 kg. Stock is found by it. */
    bagWeightKg: string;
    /** The weight measured at packing. The listed size when it was not measured. */
    averageBagKg?: string;
    endDocDate: string;
  },
) {
  const b = await loadBatch(q, args.batchId);
  if (b.status === "Closed") throw new PlantError("IMMUTABLE", "Closed batch is immutable.");
  if (!Number.isInteger(args.totalBags) || args.totalBags < 1) {
    throw new PlantError("INVALID_QTY", "Total bags must be a whole number, at least 1.");
  }
  const bw = parseKg(args.bagWeightKg);
  const ok = await q<{ id: number }>(`select id from bag_weights where kg = $1::numeric and is_active`, [
    formatKg(bw),
  ]);
  if (!ok[0]) throw new PlantError("INVALID_BAG", "Bag weight is not in the lookup list.");
  const average = args.averageBagKg?.trim() ? parseKg(args.averageBagKg) : bw;
  if (average * 2n < bw || average > bw * 2n) {
    throw new PlantError(
      "INVALID_BAG",
      `An average of ${formatKg(average)} kg is too far from the listed ${formatKg(bw)} kg bag.`,
    );
  }
  await q(
    `update production_batches
        set total_bags_produced = $2, bag_weight_kg = $3, average_bag_kg = $4, end_doc_date = $5
      where id = $1 and status <> 'Closed'`,
    [args.batchId, args.totalBags, formatKg(bw), formatKg(average), args.endDocDate],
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

/** The finish form: bags out, prices of the day, then the close. */
export async function finishBatch(
  q: Q,
  args: {
    batchId: number;
    totalBags: number;
    bagTypeId: number;
    averageBagKg?: string;
    endDocDate: string;
    closedBy: string;
    /** Typed on the form. Saved as dated rates from the closing day when they changed. */
  } & TypedRates,
) {
  const b = await loadBatch(q, args.batchId);
  if (b.status === "Closed") throw new PlantError("IMMUTABLE", "Batch is already closed.");
  const bag = await one<{ weight_kg: string }>(
    q,
    `select weight_kg from bag_types where id = $1 and is_active`,
    [args.bagTypeId],
  );
  await q(`insert into bag_weights (kg) values ($1) on conflict (kg) do nothing`, [bag.weight_kg]);
  const rates: { kind: RateKind; key: string; value: string }[] = [];
  if (args.overheadRate?.trim()) rates.push({ kind: "Overhead", key: "", value: args.overheadRate });
  for (const typed of args.marketPrices ?? []) {
    if (!typed.price.trim()) continue;
    const { code } = await one<{ code: string }>(q, `select code from wood_types where id = $1`, [typed.woodTypeId]);
    rates.push({ kind: "MarketPrice", key: marketKey(code, bag.weight_kg), value: typed.price });
  }
  for (const rate of rates) {
    const now = await rateOn(q, rate.kind, rate.key, args.endDocDate);
    if (now != null && parseRate6(now) === parseRate6(rate.value.trim())) continue;
    await saveRate(q, { ...rate, fromDate: args.endDocDate, createdBy: args.closedBy });
  }
  await setBatchOutput(q, {
    batchId: args.batchId,
    totalBags: args.totalBags,
    bagWeightKg: bag.weight_kg,
    averageBagKg: args.averageBagKg,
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

/** The charcoal of a species is called by the name of its wood until it is sorted. */
async function speciesGrade(q: Q, species: SpeciesPlan): Promise<number> {
  const found = await q<{ id: number }>(`select id from charcoal_grades where code = $1`, [species.code]);
  if (found[0]) return found[0].id;
  const made = await one<{ id: number }>(
    q,
    `insert into charcoal_grades (code, name_en, name_ar) values ($1,$2,$3) returning id`,
    [species.code, species.nameEn, species.nameAr],
  );
  return made.id;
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
  const b = await loadBatch(q, args.batchId);
  if (b.status === "Closed") throw new PlantError("IMMUTABLE", "Batch is already closed.");
  if (b.status !== "Unloading") {
    throw new PlantError("BAD_TRANSITION", "Batch must be in Unloading before close.");
  }
  if (args.endDocDate < b.start_doc_date.slice(0, 10)) {
    throw new PlantError("INVALID_DATE", "This day is before the kiln was started.");
  }
  const bags = b.total_bags_produced ?? 0;
  if (bags < 1) throw new PlantError("INVALID_QTY", "Total bags produced must be at least 1.");
  if (!b.bag_weight_kg) throw new PlantError("MISSING_OUTPUT", "Set the bag size and bag count before close.");
  const bagKg = kg(b.bag_weight_kg);
  const averageKg = kg(b.average_bag_kg ?? b.bag_weight_kg);
  await assertCostLines(q, args.batchId, b);

  const plan = await planClose(q, args.batchId, { bags, bagKg, averageKg, endDocDate: args.endDocDate });
  if (plan.woodTons <= 0n) throw new PlantError("INVALID_QTY", "Wood consumed tons must be greater than zero.");
  if (plan.overheadRate == null) {
    throw new PlantError(
      "RATE_NEEDED",
      "Type the factory overhead per ton of wood first. You can type 0 until you know it.",
    );
  }
  for (const s of plan.species) {
    if (s.price == null) {
      throw new PlantError("PRICE_NEEDED", `Type the market price of a ${formatKg(bagKg)} kg bag of ${s.nameEn} first.`);
    }
    if (s.bags < 1) {
      throw new PlantError("INVALID_QTY", `${bags} bags are too few to give ${s.nameEn} one bag of its own.`);
    }
  }
  const limits = await yieldLimits(q);
  if (outsideLimits(plan.yield, limits) && !args.acceptAbnormalYield) {
    throw new PlantError(
      "ABNORMAL_YIELD",
      `Yield ${formatPct4(plan.yield)}% is outside ${limits.min}–${limits.max}. Admin must accept.`,
    );
  }

  if (plan.overhead !== 0n) {
    await q(
      `insert into batch_direct_costs
        (batch_id, category_id, amount, payment_method, doc_date, description, source_type, created_by)
       values ($1, (select id from expense_categories where code = 'Overhead'), $2, 'Overhead', $3,
               'Factory overhead', 'Overhead', $4)`,
      [args.batchId, formatCents(plan.overhead), args.endDocDate, args.closedBy],
    );
    await postJournal(q, {
      sourceType: "BatchOverhead",
      repeatable: true,
      sourceId: args.batchId,
      docDate: args.endDocDate,
      createdBy: args.closedBy,
      memo: `Factory overhead of batch ${args.batchId}`,
      lines: [
        { account: ACCOUNTS.WIP, debit: plan.overhead, credit: 0n },
        { account: ACCOUNTS.OverheadVariance, debit: 0n, credit: plan.overhead },
      ],
    });
  }

  const tonsParts = allocateByWeight(plan.species.map((s) => BigInt(s.bags)), plan.outputTons);
  const moves: StockMove[] = [];
  for (const [i, s] of plan.species.entries()) {
    const handOver = s.handOver!;
    await q(
      `update batch_species set shared_cost = $3, bags = $4, market_price = $5
        where batch_id = $1 and wood_type_id = $2`,
      [args.batchId, s.woodTypeId, formatCents(s.sharedCost), s.bags, s.price],
    );
    const lot = await one<{ id: number }>(
      q,
      `insert into charcoal_lots
        (batch_id, grade_id, wood_type_id, bag_weight_kg, bags_original, bags_remaining,
         tons_original, tons_remaining, cost_per_bag, closed_doc_date, value_piastres, internal_piastres)
       values ($1,$2,$3,$4,$5,$5,$6,$6,$7,$8,$9,$10) returning id`,
      [
        args.batchId,
        await speciesGrade(q, s),
        s.woodTypeId,
        formatKg(bagKg),
        s.bags,
        formatTons(tonsParts[i]!),
        formatRate6(costPerBag6(s.cost, s.bags)),
        args.endDocDate,
        s.cost.toString(),
        (handOver - s.cost).toString(),
      ],
    );
    moves.push({
      lotId: lot.id,
      batchId: args.batchId,
      bags: s.bags,
      costCents: s.cost,
      internalCents: handOver - s.cost,
    });
  }
  await logCharcoalMoves(
    q,
    { kind: "HandOver", docDate: args.endDocDate, sourceType: "Batch", sourceId: args.batchId },
    moves,
  );
  const main = plan.species.reduce((best, s) => (s.tons > best.tons ? s : best));
  const cpb = costPerBag6(plan.total, bags);
  await q(
    `update production_batches set
        status = 'Closed',
        charcoal_grade_id = $2,
        total_direct_cost = $3,
        total_batch_cost = $4,
        total_output_tons = $5,
        yield_percent = $6,
        cost_per_bag = $7,
        accept_abnormal_yield = $8,
        overhead_rate = $9,
        end_doc_date = $10,
        closed_at = now(),
        closed_by = $11
      where id = $1 and status <> 'Closed'`,
    [
      args.batchId,
      await speciesGrade(q, main),
      formatCents(plan.direct + plan.overhead),
      formatCents(plan.total),
      formatTons(plan.outputTons),
      formatPct4(plan.yield),
      formatRate6(cpb),
      args.acceptAbnormalYield,
      plan.overheadRate,
      args.endDocDate,
      args.closedBy,
    ],
  );
  await q(`update chambers set status = 'Available' where id = $1`, [b.chamber_id]);
  if (plan.total !== 0n) {
    await postJournal(q, {
      sourceType: "BatchClose",
      repeatable: true,
      sourceId: args.batchId,
      docDate: args.endDocDate,
      createdBy: args.closedBy,
      memo: `Close batch ${args.batchId}`,
      lines: [
        { account: ACCOUNTS.CharcoalInventory, debit: plan.total, credit: 0n },
        { account: ACCOUNTS.WIP, debit: 0n, credit: plan.total },
      ],
    });
  }
  return {
    totalBatchCost: formatCents(plan.total),
    outputTons: formatTons(plan.outputTons),
    yieldPercent: formatPct4(plan.yield),
    costPerBag: formatRate6(cpb),
  };
}

/** The totals kept on the run must match the rows they came from, or the close is refused. */
async function assertCostLines(q: Q, batchId: number, b: BatchRow) {
  const sums = await one<{ layers: string; species: string; tons: string; directs: string }>(
    q,
    `select (select coalesce(sum(layer_cost), 0) from batch_wood_layers where batch_id = $1)::text as layers,
            (select coalesce(sum(wood_cost), 0) from batch_species where batch_id = $1)::text as species,
            (select coalesce(sum(tons), 0) from batch_species where batch_id = $1)::text as tons,
            (select coalesce(sum(amount), 0) from batch_direct_costs where batch_id = $1)::text as directs`,
    [batchId],
  );
  const wood = money(b.fifo_wood_cost);
  if (money(sums.layers) !== wood || money(sums.species) !== wood) {
    throw new PlantError("LAYER_MISMATCH", "FifoWoodCost must equal the sum of wood layers.");
  }
  if (tons(sums.tons) !== tons(b.wood_consumed_tons)) {
    throw new PlantError("LAYER_MISMATCH", "The tons of each species must add up to the run.");
  }
  if (money(sums.directs) !== money(b.total_direct_cost)) {
    throw new PlantError("DIRECT_MISMATCH", "TotalDirectCost must equal the sum of direct costs.");
  }
}

/** Open a closed run again. Its lots are cancelled, and its overhead is taken back. */
export async function reopenBatch(
  q: Q,
  args: { batchId: number; reason: string; userId: string; docDate: string },
) {
  assertDocumentDate(args.docDate);
  if (!args.reason.trim()) throw new PlantError("REASON", "Reopen requires a reason.");
  const b = await loadBatch(q, args.batchId);
  if (b.status !== "Closed") throw new PlantError("NOT_CLOSED", "Only closed batches can be reopened.");
  const lots = await q<{
    id: number;
    bags_original: string;
    bags_remaining: string;
    value_piastres: string;
    internal_piastres: string;
  }>(
    `select id, bags_original::text as bags_original, bags_remaining::text as bags_remaining,
            value_piastres::text as value_piastres, internal_piastres::text as internal_piastres
       from charcoal_lots where batch_id = $1 and cancelled_on is null order by id for update`,
    [args.batchId],
  );
  if (lots.some((l) => parseScaled(l.bags_remaining, 3) !== parseScaled(l.bags_original, 3))) {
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

  const value = lots.reduce((sum, l) => sum + BigInt(l.value_piastres), 0n);
  await logCharcoalMoves(
    q,
    { kind: "Reopen", docDate: args.docDate, sourceType: "Batch", sourceId: args.batchId },
    lots.map((l) => ({
      lotId: l.id,
      batchId: args.batchId,
      bags: -Number(l.bags_remaining),
      costCents: -BigInt(l.value_piastres),
      internalCents: -BigInt(l.internal_piastres),
    })),
  );
  await q(
    `update charcoal_lots
        set bags_remaining = 0, tons_remaining = 0, value_piastres = 0, internal_piastres = 0, cancelled_on = $2
      where batch_id = $1 and cancelled_on is null`,
    [args.batchId, args.docDate],
  );
  if (value !== 0n) {
    await postJournal(q, {
      sourceType: "BatchReopen",
      repeatable: true,
      sourceId: args.batchId,
      docDate: args.docDate,
      createdBy: args.userId,
      memo: `Reopen batch ${args.batchId}`,
      lines: [
        { account: ACCOUNTS.WIP, debit: value, credit: 0n },
        { account: ACCOUNTS.CharcoalInventory, debit: 0n, credit: value },
      ],
    });
  }
  const overhead = (
    await q<{ amount: string }>(
      `delete from batch_direct_costs where batch_id = $1 and source_type = 'Overhead' returning amount::text as amount`,
      [args.batchId],
    )
  ).reduce((sum, row) => sum + money(row.amount), 0n);
  if (overhead !== 0n) {
    await postJournal(q, {
      sourceType: "BatchOverheadBack",
      repeatable: true,
      sourceId: args.batchId,
      docDate: args.docDate,
      createdBy: args.userId,
      memo: `Take back the factory overhead of batch ${args.batchId}`,
      lines: [
        { account: ACCOUNTS.OverheadVariance, debit: overhead, credit: 0n },
        { account: ACCOUNTS.WIP, debit: 0n, credit: overhead },
      ],
    });
  }
  await q(
    `update batch_species set shared_cost = 0, bags = null, market_price = null where batch_id = $1`,
    [args.batchId],
  );
  await q(
    `update production_batches set
        status = 'Unloading',
        closed_at = null,
        closed_by = null,
        end_doc_date = null,
        overhead_rate = null,
        total_direct_cost = total_direct_cost - $2::numeric,
        total_batch_cost = 0,
        total_output_tons = null,
        yield_percent = null,
        cost_per_bag = null
      where id = $1`,
    [args.batchId, formatCents(overhead)],
  );
  await q(`update chambers set status = 'Unloading' where id = $1`, [b.chamber_id]);
  await q(
    `insert into batch_reopens (batch_id, reason, user_id) values ($1,$2,$3)`,
    [args.batchId, args.reason, args.userId],
  );
  await audit(q, args.userId, "ProductionBatch", args.batchId, "Reopen", b, { status: "Unloading" }, args.reason);
}
