/**
 * Sorting orders. Raw bags go in, four grades come out by weight. The scale is the truth: what
 * went in is the sum of what came out. The cost, and the internal profit that travels with the
 * bags, are split by kilograms × the relative value of each grade.
 */
import {
  type LotTake,
  applyCharcoalGives,
  applyCharcoalTakes,
  leftTooEarly,
  logCharcoalMoves,
  movesOf,
} from "./charcoal-stock.ts";
import { charcoalOf, giveBackMissed } from "./counts.ts";
import {
  type Cents,
  allocateByWeight,
  allocateSigned,
  costPerBag6,
  formatCents,
  formatKg,
  formatRate6,
  formatScaled,
  formatTons,
  parseKg,
  parseRate6,
  parseScaled,
  shareOfValue,
} from "./decimal.ts";
import { assertDocumentDate } from "./dates.ts";
import { PlantError } from "./errors.ts";
import { type OrderLot, orderLots, refreshLotRate, signedLine, splitOverGrades, spreadOverBags, stockLines, undoCounts } from "./late-cost.ts";
import {
  type JournalLine,
  type Q,
  correctsOn,
  findNonceId,
  money,
  one,
  postJournal,
  requireNonce,
  tons,
} from "./posting-core.ts";
import { assertPeriodOpen } from "./periods.ts";
import { charcoalIsUsed, usersOfCharcoal } from "./posting-buy.ts";
import { lotsFor } from "./posting-ops.ts";
import { rateOn } from "./rates.ts";
import { ACCOUNTS, KILO_BAG, SORTED_GRADES, type SortedGrade, isSortedGrade } from "./types.ts";

/** A gap above this part of the expected weight is worth a second look at the scale. */
export const SORT_WARN_PERCENT = 5n;

const OUTPUT_KIND: Record<SortedGrade, string> = { natural: "Natural", dars: "Dars", sinn: "Sinn", turaab: "Turaab" };

export type SortingArgs = {
  docDate: string;
  /** Raw lots and the bags taken from each. */
  inputs: { lotId: number; bags: number }[];
  /** What the scale showed, in kilograms. */
  kilos: Record<SortedGrade, string>;
  notes: string;
  createdBy: string;
  clientNonce?: string;
};

type InputLot = {
  id: number;
  remaining: string;
  original: string;
  tons: string;
  value: string;
  code: string;
  wood_type_id: number | null;
};

async function loadInput(q: Q, lotId: number): Promise<InputLot> {
  return one<InputLot>(
    q,
    `select l.id, l.bags_remaining::text as remaining, l.bags_original::text as original, l.tons_original::text as tons,
            l.value_piastres::text as value, g.code, l.wood_type_id
       from charcoal_lots l join charcoal_grades g on g.id = l.grade_id where l.id = $1 for update of l`,
    [lotId],
  );
}

const kindOf = (q: Q, lotId: number) =>
  one<{ gradeId: number; bagKg: string }>(
    q,
    `select grade_id as "gradeId", bag_weight_kg::text as "bagKg" from charcoal_lots where id = $1`,
    [lotId],
  );

const bags3 = (bags = 0) => parseScaled(String(bags), 3);

/**
 * The bags of an order that moves to another day. The counts in between took them when the order was
 * taken back, so its lots can be empty now. Newer ones of the same kind stand in, as for a sale.
 */
export async function bagsStandingIn(q: Q, args: SortingArgs, had: SortingArgs["inputs"]): Promise<SortingArgs["inputs"]> {
  const least = (a: bigint, b: bigint) => (a < b ? a : b);
  const inputs = new Map(args.inputs.map((i) => [i.lotId, bags3(i.bags)]));
  for (const { lotId, bags } of args.inputs) {
    const { lots } = await lotsFor(q, { ...args, ...(await kindOf(q, lotId)), need: formatScaled(bags3(bags), 3) });
    const left = new Map(lots.map((l) => [l.id, bags3(l.bagsRemaining)]));
    // Bags that he adds now have to be in the lot that he chose.
    let gone = least(bags3(bags), bags3(had.find((i) => i.lotId === lotId)?.bags)) - (left.get(lotId) ?? 0n);
    for (const [other, here] of left) {
      const part = least(gone, here - (inputs.get(other) ?? 0n));
      if (other === lotId || part <= 0n) continue;
      inputs.set(other, (inputs.get(other) ?? 0n) + part);
      inputs.set(lotId, inputs.get(lotId)! - part);
      gone -= part;
    }
  }
  return [...inputs].filter(([, n]) => n > 0n).map(([lotId, n]) => ({ lotId, bags: Number(formatScaled(n, 3)) }));
}

async function gradeIds(q: Q): Promise<Record<SortedGrade, number>> {
  const rows = await q<{ id: number; code: SortedGrade }>(
    `select id, code from charcoal_grades where code = any($1::text[])`,
    [[...SORTED_GRADES]],
  );
  return Object.fromEntries(rows.map((r) => [r.code, r.id])) as Record<SortedGrade, number>;
}

export async function postSortingOrder(q: Q, args: SortingArgs) {
  const nonce = args.clientNonce ? requireNonce(args.clientNonce) : undefined;
  if (nonce) {
    const replay = await findNonceId(q, "preparation_batches", nonce);
    if (replay != null) return { id: replay, expectedKg: null, warn: false, tooEarly: false };
  }
  assertDocumentDate(args.docDate);
  await assertPeriodOpen(q, args.docDate);
  /** The day it was sorted, also when this puts a closed month right. */
  const day = (await correctsOn(q)) ?? args.docDate;
  if (!args.inputs.length) throw new PlantError("INVALID_QTY", "Choose the raw charcoal that was sorted.");
  if (new Set(args.inputs.map((i) => i.lotId)).size !== args.inputs.length) {
    throw new PlantError("VALIDATION", "The same lot is chosen twice.");
  }
  const kilos = SORTED_GRADES.map((code) => ({ code, kg: parseKg(args.kilos[code]?.trim() || "0") }));
  if (kilos.some((k) => k.kg < 0n)) throw new PlantError("INVALID_QTY", "Kilograms cannot be negative.");
  const scale = kilos.reduce((sum, k) => sum + k.kg, 0n);
  if (scale <= 0n) throw new PlantError("INVALID_QTY", "Type what the scale showed for each grade.");

  let expected = 0n;
  const takes: LotTake[] = [];
  const species = new Set<number | null>();
  for (const input of args.inputs) {
    // When they were sorted before a count, and are typed after it, the count gives them back.
    const { gradeId, bagKg } = await kindOf(q, input.lotId);
    await giveBackMissed(q, charcoalOf(gradeId, bagKg), { ...args, need: formatScaled(bags3(input.bags), 3) });
    const lot = await loadInput(q, input.lotId);
    if (isSortedGrade(lot.code) || lot.code === "fines") {
      throw new PlantError("VALIDATION", `Lot ${lot.id} is already sorted.`);
    }
    const bags = bags3(input.bags);
    const left = parseScaled(lot.remaining, 3);
    if (bags <= 0n) throw new PlantError("INVALID_QTY", "Bags must be greater than zero.");
    if (bags > left) {
      throw new PlantError("INSUFFICIENT_BAGS", `Only ${Number(formatScaled(left, 3))} bags are left in lot ${lot.id}.`);
    }
    // tons × 1,000 with four decimals, for the part of the lot that was taken, as kilograms with three.
    expected += (tons(lot.tons) * 100n * bags) / parseScaled(lot.original, 3);
    takes.push({ lotId: lot.id, bags: input.bags, cogsCents: shareOfValue(BigInt(lot.value), bags, left) });
    species.add(lot.wood_type_id);
  }
  const taken = await applyCharcoalTakes(q, takes);
  const cost = taken.reduce((sum, t) => sum + t.cogsCents, 0n);
  const internal = taken.reduce((sum, t) => sum + t.internalCents, 0n);

  const outputs = [];
  for (const k of kilos) {
    if (k.kg === 0n) continue;
    const value = await rateOn(q, "GradeValue", k.code, day);
    if (value == null) throw new PlantError("RATE_NEEDED", `Set the relative value of ${k.code} in Settings first.`);
    outputs.push({ ...k, value, weight: k.kg * parseRate6(value) });
  }
  // With every value at zero the split falls back to plain weight.
  const flat = outputs.every((o) => o.weight === 0n);
  const weights = outputs.map((o) => (flat ? o.kg : o.weight));
  const costs = allocateByWeight(weights, cost);
  const internals = allocateSigned(weights, internal);

  const kg = Object.fromEntries(kilos.map((k) => [k.code, formatKg(k.kg)])) as Record<SortedGrade, string>;
  const order = await one<{ id: number }>(
    q,
    `insert into preparation_batches
      (doc_date, allocation, input_kg, good_kg, dars_kg, sinn_kg, turaab_kg, input_value, output_value,
       expected_kg, notes, client_nonce, created_by)
     values ($1,'Value',$2,$3,$4,$5,$6,$7,$7,$8,$9,$10,$11) returning id`,
    [
      day,
      formatKg(scale),
      kg.natural,
      kg.dars,
      kg.sinn,
      kg.turaab,
      formatCents(cost),
      formatKg(expected),
      args.notes,
      nonce ?? null,
      args.createdBy,
    ],
  );
  const inputKg = allocateByWeight(args.inputs.map((i) => parseScaled(String(i.bags), 3)), scale);
  for (const [i, t] of taken.entries()) {
    await q(
      `insert into preparation_inputs (batch_id, lot_id, kg, bags, value_piastres) values ($1,$2,$3,$4,$5)`,
      [order.id, t.lotId, formatKg(inputKg[i]!), formatScaled(parseScaled(String(t.bags), 3), 3), t.cogsCents.toString()],
    );
  }
  const ids = await gradeIds(q);
  const made = [];
  for (const [i, o] of outputs.entries()) {
    const lot = await one<{ id: number }>(
      q,
      `insert into charcoal_lots
        (grade_id, wood_type_id, bag_weight_kg, bags_original, bags_remaining, tons_original, tons_remaining,
         cost_per_bag, closed_doc_date, value_piastres, internal_piastres, origin, prep_kind)
       values ($1,$2,$3,$4,$4,$5,$5,$6,$7,$8,$9,'Preparation',$10) returning id`,
      [
        ids[o.code],
        species.size === 1 ? [...species][0] : null,
        KILO_BAG,
        formatKg(o.kg),
        // 1 kg is 0.001 ton, and a ton has four decimals here.
        formatTons(o.kg / 100n),
        formatRate6(costPerBag6(costs[i]!, Number(formatKg(o.kg)))),
        day,
        costs[i]!.toString(),
        internals[i]!.toString(),
        OUTPUT_KIND[o.code],
      ],
    );
    await q(
      `insert into preparation_outputs (batch_id, lot_id, kind, kg, bags, value_piastres, grade_value)
       values ($1,$2,$3,$4,$4,$5,$6)`,
      [order.id, lot.id, OUTPUT_KIND[o.code], formatKg(o.kg), costs[i]!.toString(), o.value],
    );
    made.push({ lotId: lot.id, kg: o.kg, cost: costs[i]!, internal: internals[i]! });
  }
  await logCharcoalMoves(
    q,
    { kind: "Sort", docDate: args.docDate, sourceType: "Sorting", sourceId: order.id },
    [
      ...taken.map((t) => ({ lotId: t.lotId, bags: -t.bags, costCents: -t.cogsCents, internalCents: -t.internalCents })),
      ...made.map((m) => ({ lotId: m.lotId, bags: Number(formatKg(m.kg)), costCents: m.cost, internalCents: m.internal })),
    ],
  );
  await spreadSortingWages(q, { docDate: day, createdBy: args.createdBy, entryDate: args.docDate });
  const gap = scale > expected ? scale - expected : expected - scale;
  return {
    id: order.id,
    expectedKg: formatKg(expected),
    warn: gap * 100n > expected * SORT_WARN_PERCENT,
    tooEarly: await leftTooEarly(q, args.inputs.map((i) => i.lotId), day),
  };
}

async function orderIsUsed(q: Q, lots: OrderLot[], labor: Cents): Promise<boolean> {
  const parts = splitOverGrades(lots, labor);
  for (const [i, lot] of lots.entries()) {
    if (await charcoalIsUsed(q, lot.lot_id, BigInt(lot.value) + parts[i]!)) return true;
  }
  return false;
}

/**
 * The sorting wages of a day belong to the sorting orders of that day, shared by weight. Runs
 * again after an order or a wage of that day changes, and the change follows charcoal that was
 * already sold. Without an order that day they stay a Trading expense.
 */
export async function spreadSortingWages(
  q: Q,
  args: { docDate: string; createdBy: string; entryDate?: string },
) {
  const { v } = await one<{ v: string }>(
    q,
    `select coalesce(sum(s.amount), 0)::text as v
       from labor_shares s join daily_labor_logs l on l.id = s.log_id
      where s.target = 'Sorting' and l.doc_date = $1`,
    [args.docDate],
  );
  const orders = await q<{ id: number; kg: string; labor: string }>(
    `select id, input_kg::text as kg, labor_cost::text as labor from preparation_batches
      where doc_date = $1 and status = 'Closed' order by id for update`,
    [args.docDate],
  );
  const shares = allocateByWeight(orders.map((o) => parseKg(o.kg)), orders.length ? money(v) : 0n);
  for (const [i, order] of orders.entries()) {
    const now = money(order.labor);
    const change = shares[i]! - now;
    if (change === 0n) continue;
    const lots = await orderLots(q, order.id);
    const before = splitOverGrades(lots, now);
    const after = splitOverGrades(lots, shares[i]!);
    const source = {
      sourceType: "SortingWages", sourceId: order.id, docDate: args.entryDate ?? args.docDate, createdBy: args.createdBy,
    };
    let waits = 0n;
    for (const [n, lot] of lots.entries()) {
      waits += await spreadOverBags(q, source, { lotId: lot.lot_id, total: after[n]! - before[n]!, fromFactory: false });
    }
    await q(
      `update preparation_batches set labor_cost = $2, output_value = input_value + $2::numeric where id = $1`,
      [order.id, formatCents(shares[i]!)],
    );
    await postJournal(q, {
      ...source,
      repeatable: true,
      memo: `Sorting wages of order ${order.id}`,
      lines: [...stockLines(change, waits), { ...signedLine(ACCOUNTS.LaborPeriod, -change), center: "Trading" }],
    });
  }
}

/** Take a sorting order back. Refused once any of its sorted charcoal was used. */
export async function reverseSortingOrder(
  q: Q,
  args: { id: number; docDate: string; createdBy: string },
) {
  const order = await one<{ doc_date: string; status: string; labor: string }>(
    q,
    `select doc_date::text as doc_date, status, labor_cost::text as labor from preparation_batches where id = $1 for update`,
    [args.id],
  );
  if (order.status !== "Closed") throw new PlantError("ALREADY_REVERSED", "This sorting order was already taken back.");
  // What the counts missed or found of its charcoal goes back. They stand, and take it from the others.
  // Under another name than the order, which takes its own moves back below.
  await undoCounts(q, (await orderLots(q, args.id)).map((l) => l.lot_id), {
    docDate: args.docDate, sourceType: "SortingReversal", sourceId: args.id, createdBy: args.createdBy, reason: "Sorting order taken back",
  });
  const lots = await orderLots(q, args.id);
  const labor = money(order.labor);
  if (await orderIsUsed(q, lots, labor)) {
    throw new PlantError(
      "STOCK_USED",
      `Charcoal of this order was already used by ${await usersOfCharcoal(q, lots.map((l) => l.lot_id))}.`,
    );
  }
  const source = { docDate: args.docDate, sourceType: "Sorting", sourceId: args.id };
  const lines: JournalLine[] = [];
  if (labor !== 0n) {
    lines.push(signedLine(ACCOUNTS.CharcoalInventory, -labor), {
      ...signedLine(ACCOUNTS.LaborPeriod, labor),
      center: "Trading",
    });
  }
  // What the order holds of each lot, with the cost that was corrected since.
  const moves = await movesOf(q, "Sorting", args.id);
  const back = moves.filter((m) => m.bags < 0);
  await q(
    `update charcoal_lots set bags_remaining = 0, tons_remaining = 0, value_piastres = 0, internal_piastres = 0,
            cancelled_on = $2 where id = any($1::int[])`,
    [lots.map((l) => l.lot_id), args.docDate],
  );
  await applyCharcoalGives(
    q,
    back.map((m) => ({ lotId: m.lotId, bags: -m.bags, valueCents: -m.costCents, internalCents: -m.internalCents })),
  );
  await logCharcoalMoves(
    q,
    { ...source, kind: "Sort" },
    moves.map((m) => ({ lotId: m.lotId, bags: -m.bags, costCents: -m.costCents, internalCents: -m.internalCents })),
  );
  for (const m of back) await refreshLotRate(q, m.lotId);
  if (lines.length) {
    await postJournal(q, {
      ...source,
      sourceType: "SortingReversal",
      createdBy: args.createdBy,
      memo: `Sorting order ${args.id} taken back`,
      lines,
    });
  }
  await q(
    `update preparation_batches set status = 'Reversed', reversed_on = $2, labor_cost = 0, output_value = input_value
      where id = $1`,
    [args.id, args.docDate],
  );
  // The wages of that day go to its other orders. Not when that day is in a closed month.
  if (args.docDate === order.doc_date.slice(0, 10)) {
    await spreadSortingWages(q, { docDate: args.docDate, createdBy: args.createdBy });
  }
}
