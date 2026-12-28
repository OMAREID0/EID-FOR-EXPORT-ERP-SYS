/** Wood deliveries, bought charcoal and supplier payments: posting them and putting them right. */
import {
  type Cents,
  allocateByWeight,
  bagsToTons,
  costPerBag6,
  divAway,
  formatCents,
  formatKg,
  formatPrice,
  formatRate6,
  formatScaled,
  formatTons,
  parseCents,
  parseKg,
  parsePrice,
  parseScaled,
  parseTons,
  timesPrice,
  tonsTimesPrice,
} from "./decimal.ts";
import { assertDocumentDate } from "./dates.ts";
import { PlantError } from "./errors.ts";
import {
  type CostSource,
  addWoodCostToRun,
  matchDay,
  signedLine,
  spreadOverBags,
  stockLines,
} from "./late-cost.ts";
import { assertPeriodOpen } from "./periods.ts";
import { bagsNeverCame, storeWasCounted } from "./posting-ops.ts";
import { movedToPacking, repriceMovedLot } from "./posting-packing.ts";
import {
  type JournalLine,
  type Q,
  assertWalletCovers,
  cashBankLines,
  findNonceId,
  lastWoodCount,
  money,
  one,
  postJournal,
  postTreasury,
  requireNonce,
  reverseEntries,
  supplierOpenPayable,
  tons,
  withSetting,
} from "./posting-core.ts";
import { ACCOUNTS, type PaymentMethod, isCashMethod, paymentWallet } from "./types.ts";
import { perTonToKgPrice, tonsToKg, trimTrailingZeros } from "./units.ts";
import { type AgeInputUnit, normalizeCutAge } from "./wood-age.ts";

/* ─────────────── wood deliveries ─────────────── */

export type WoodAgePatch = {
  weightTons: string;
  ageUnit?: AgeInputUnit | string;
  ageValue?: number | null;
  notes?: string;
  adminOverride?: boolean;
};

export type DeliveryArgs = {
  docDate: string;
  /** The day the truck came, when a correction has to be posted in a later month. */
  receivedOn?: string;
  supplierId: number;
  woodTypeId: number;
  weightTons: string;
  pricePerTon: string;
  notes: string;
  createdBy: string;
  clientNonce?: string;
  stage?: "Stock" | "Drying" | "Ready";
  moistureNote?: string;
  storageLocation?: string;
  ageUnit?: AgeInputUnit | string;
  ageValue?: number | null;
  adminOverride?: boolean;
  patches?: WoodAgePatch[];
  /** Paid to unload the truck. Part of the cost of this wood. */
  unloadingCost?: string;
  /** From a cash box or bank, or CreditOnAccount to owe it to the wood supplier. */
  unloadingMethod?: PaymentMethod;
};

function readDelivery(args: DeliveryArgs) {
  const price = parseCents(args.pricePerTon);
  const typed = args.patches?.length
    ? args.patches
    : [{
        weightTons: args.weightTons,
        ageUnit: args.ageUnit,
        ageValue: args.ageValue,
        notes: args.notes,
        adminOverride: args.adminOverride,
      }];
  const assumed = !args.patches?.length && args.ageUnit == null;
  const parts = typed.map((patch) => {
    const weight = parseTons(patch.weightTons);
    if (weight <= 0n) throw new PlantError("INVALID_QTY", "Weight must be greater than zero.");
    return {
      tons: weight,
      age: normalizeCutAge({
        receiptDate: args.receivedOn ?? args.docDate,
        unit: patch.ageUnit ?? args.ageUnit ?? "NOW",
        value: patch.ageValue ?? args.ageValue ?? 0,
        adminOverride: patch.adminOverride ?? args.adminOverride,
      }),
      notes: (patch.notes ?? "").trim(),
      assumed: assumed && patch.ageUnit == null,
    };
  });
  const weight = parts.reduce((sum, part) => sum + part.tons, 0n);
  if (args.patches?.length && args.weightTons && parseTons(args.weightTons) !== weight) {
    throw new PlantError("INVALID_QTY", "Patch weights must add up to the delivery weight.");
  }
  const wood = tonsTimesPrice(weight, price);
  const unloading = parseCents(args.unloadingCost?.trim() || "0");
  if (unloading < 0n) throw new PlantError("INVALID_AMOUNT", "Unloading cost cannot be negative.");
  const unloadingMethod = unloading > 0n ? (args.unloadingMethod ?? "CashVault") : null;
  if (unloadingMethod === "Mixed") {
    throw new PlantError("INVALID_METHOD", "Pay the unloading from one cash box, or owe it.");
  }
  return { parts, weight, price, wood, unloading, unloadingMethod };
}
type Delivery = ReturnType<typeof readDelivery>;

/** The document with its ledger entry and cash. The lots are written by the caller. */
async function writeDelivery(q: Q, args: DeliveryArgs, d: Delivery, nonce?: string): Promise<number> {
  const row = await one<{ id: number }>(
    q,
    `insert into wood_deliveries
      (doc_date, supplier_id, wood_type_id, weight_tons, price_per_ton, total_amount, notes, client_nonce, created_by,
       unloading_cost, unloading_method)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`,
    [
      args.docDate,
      args.supplierId,
      args.woodTypeId,
      formatTons(d.weight),
      formatCents(d.price),
      formatCents(d.wood),
      args.notes,
      nonce ?? null,
      args.createdBy,
      formatCents(d.unloading),
      d.unloadingMethod,
    ],
  );
  const wallet = d.unloadingMethod ? paymentWallet(d.unloadingMethod) : null;
  if (wallet) await assertWalletCovers(q, wallet, d.unloading);
  if (d.wood + d.unloading !== 0n) {
    await postJournal(q, {
      sourceType: "WoodDelivery",
      sourceId: row.id,
      docDate: args.docDate,
      createdBy: args.createdBy,
      memo: "Wood delivery",
      lines: [
        { account: ACCOUNTS.WoodInventory, debit: d.wood + d.unloading, credit: 0n, memo: "Wood in" },
        { account: ACCOUNTS.AP, debit: 0n, credit: d.wood, memo: "Supplier AP" },
        ...(d.unloadingMethod === "CreditOnAccount"
          ? [{ account: ACCOUNTS.AP, debit: 0n, credit: d.unloading, memo: "Unloading" }]
          : d.unloadingMethod
            ? cashBankLines(d.unloadingMethod, d.unloading, "pay").lines
            : []),
      ],
    });
  }
  if (wallet) {
    await postTreasury(q, {
      docDate: args.docDate,
      direction: "Outflow",
      wallet,
      amount: d.unloading,
      sourceType: "WoodDelivery",
      sourceId: row.id,
      description: "Truck unloading",
      createdBy: args.createdBy,
    });
  }
  return row.id;
}

export async function postWoodDelivery(q: Q, args: DeliveryArgs) {
  const nonce = args.clientNonce ? requireNonce(args.clientNonce) : undefined;
  if (nonce) {
    const replay = await findNonceId(q, "wood_deliveries", nonce);
    if (replay != null) {
      const prev = await one<{ id: number; total_amount: string }>(
        q,
        `select id, total_amount from wood_deliveries where id = $1`,
        [replay],
      );
      return { id: prev.id, totalAmount: String(prev.total_amount), countAgain: false };
    }
  }
  assertDocumentDate(args.docDate);
  await assertPeriodOpen(q, args.docDate);
  const d = readDelivery(args);
  const stage = args.stage ?? "Ready";
  if (stage !== "Stock" && stage !== "Drying" && stage !== "Ready") {
    throw new PlantError("VALIDATION", "Wood stage must be stock, drying, or ready.");
  }
  const id = await writeDelivery(q, args, d, nonce);
  const received = args.receivedOn ?? args.docDate;
  const values = allocateByWeight(d.parts.map((part) => part.tons), d.wood + d.unloading);
  for (const [index, part] of d.parts.entries()) {
    await q(
      `insert into wood_lots
        (delivery_id, wood_type_id, unit_cost, tons_original, tons_remaining, doc_date,
         age_input_unit, age_input_value, cut_date, age_days_at_receipt, age_assumed, notes,
         stage, moisture_note, storage_location, drying_started_on, ready_on, value_piastres)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
      [
        id,
        args.woodTypeId,
        formatCents(d.price),
        formatTons(part.tons),
        formatTons(part.tons),
        received,
        part.age.unit,
        part.age.value,
        part.age.cutDate,
        part.age.ageDaysAtReceipt,
        part.assumed,
        part.notes,
        stage,
        args.moistureNote ?? "",
        args.storageLocation ?? "",
        stage === "Drying" ? received : null,
        stage === "Ready" ? received : null,
        values[index]!.toString(),
      ],
    );
  }
  const count = await lastWoodCount(q, args.woodTypeId);
  return {
    id,
    totalAmount: formatCents(d.wood),
    unloading: formatCents(d.unloading),
    countAgain: count != null && count.docDate >= args.docDate,
  };
}

type WoodLot = {
  id: number;
  tons_original: string;
  tons_remaining: string;
  value_piastres: string;
  age_input_unit: string;
  age_input_value: number;
  doc_date: string;
};

export async function deliveryIsUsed(q: Q, deliveryId: number): Promise<boolean> {
  return (await deliveryLots(q, deliveryId)).some(isUsed);
}

async function deliveryLots(q: Q, deliveryId: number): Promise<WoodLot[]> {
  return q<WoodLot>(
    `select id, tons_original::text as tons_original, tons_remaining::text as tons_remaining,
            value_piastres::text as value_piastres, age_input_unit, age_input_value, doc_date::text as doc_date
       from wood_lots where delivery_id = $1 and cancelled_on is null order by id for update`,
    [deliveryId],
  );
}

/** What was used cannot get less. The right cost on the weight in the books leaves the same profit. */
const moreWasUsed = (used: bigint, users: string, keep: { tons: bigint; cost: Cents }) => {
  const price = perTonToKgPrice(formatCents(divAway(keep.cost * 10_000n, keep.tons)));
  return `${Number(formatTons(used))} tons of it were already used by ${users}. Keep the ${Number(formatKg(tonsToKg(keep.tons)))} kg and type the price ${price} instead: the cost is right then. When a load is wrong too, cancel that load first.`;
};
const moreBagsWereUsed = (used: bigint, users: string, keep: { bags: bigint; cost: Cents }) => {
  const price = trimTrailingZeros(formatPrice(divAway(keep.cost * 1_000_000n, keep.bags)));
  return `${Number(formatScaled(used, 3))} bags were already used by ${users}. Keep the number ${Number(formatScaled(keep.bags, 3))} and type the price ${price} instead: the cost is right then.`;
};

/** "kiln run 12 (3.2 tons), count of 2026-03-05 (1 ton)" */
async function usersOfWood(q: Q, lotIds: number[]): Promise<string> {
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

const isUsed = (lot: WoodLot) => tons(lot.tons_original) !== tons(lot.tons_remaining);

/** Take a delivery back in full. Refused once any of its wood was used. */
export async function reverseWoodDelivery(
  q: Q,
  args: { id: number; docDate: string; createdBy: string; reason: string },
) {
  const lots = await deliveryLots(q, args.id);
  if (lots.some(isUsed)) {
    throw new PlantError(
      "STOCK_USED",
      `This wood was already used by ${await usersOfWood(q, lots.map((l) => l.id))}. You can still correct its price, supplier, unloading and weight.`,
    );
  }
  await reverseEntries(q, { ...args, sourceType: "WoodDelivery", sourceId: args.id });
  await q(
    `update wood_lots set tons_remaining = 0, value_piastres = 0, cancelled_on = $2
      where delivery_id = $1 and cancelled_on is null`,
    [args.id, args.docDate],
  );
}

/** Goods cannot come after the first of them was used. Only asked when the day moves later. */
async function assertCameBefore(q: Q, day: { was: string; now: string }, firstUse: string, ids: number[]) {
  if (day.now <= day.was.slice(0, 10)) return;
  const [first] = await q<{ day: string; who: string }>(`select day::text as day, who from (${firstUse}) x order by day limit 1`, [ids]);
  if (first && first.day.slice(0, 10) < day.now) {
    throw new PlantError(
      "INVALID_DATE",
      `Some of it was already used by ${first.who} on ${first.day.slice(0, 10)}, so it cannot have come later than that.`,
    );
  }
}

/**
 * Less wood came than was typed, so a count missed wood that never was there. It goes first, the
 * earliest count first, and the pile stays as he counted it. Returns how much it was.
 */
async function neverCame(q: Q, lotId: number, less: bigint): Promise<bigint> {
  if (less <= 0n) return 0n;
  const missed = await q<{ id: number; settlement_id: number; tons: string }>(
    `select l.id, l.settlement_id, (-l.tons)::text as tons
       from wood_settlement_lines l join wood_settlements s on s.id = l.settlement_id
      where l.wood_lot_id = $1 and l.tons < 0 order by s.doc_date, l.id`,
    [lotId],
  );
  let need = less;
  for (const line of missed) {
    const size = tons(line.tons);
    const part = size < need ? size : need;
    await q(`update wood_settlement_lines set tons = tons + $2::numeric where id = $1`, [line.id, formatTons(part)]);
    await q(`update wood_settlements set tons_expected = tons_expected - $2::numeric where id = $1`, [
      line.settlement_id,
      formatTons(part),
    ]);
    need -= part;
    if (need === 0n) break;
  }
  return less - need;
}

/**
 * Give a lot of wood its new cost. What left it follows, each at its part: kiln runs, and counts
 * that missed or found some. Returns what stays in the lot, and the entry lines of the rest.
 */
async function recostWood(
  q: Q,
  source: CostSource,
  lot: { id: number; woodTypeId: number },
  to: { left: bigint; cost: Cents; price: Cents; ofTons: (found: bigint) => Cents },
): Promise<{ here: Cents; lines: JournalLine[]; moved: Cents }> {
  const layers = await q<{ id: number; batch_id: number; tons: string; cost: string }>(
    `select id, batch_id, take_tons::text as tons, layer_cost::text as cost
       from batch_wood_layers where wood_lot_id = $1 order by id`,
    [lot.id],
  );
  const counts = await q<{ id: number; settlement_id: number; tons: string; value: string; day: string }>(
    `select l.id, l.settlement_id, l.tons::text as tons, l.value_piastres::text as value, s.doc_date::text as day
       from wood_settlement_lines l join wood_settlements s on s.id = l.settlement_id
      where l.wood_lot_id = $1 order by l.id`,
    [lot.id],
  );
  // None is left of what never came. Its value goes back below.
  const missed = counts.filter((c) => tons(c.tons) <= 0n);
  const found = counts.filter((c) => tons(c.tons) > 0n);
  const foundTons = found.map((c) => tons(c.tons));
  const foundCost = to.ofTons(foundTons.reduce((sum, t) => sum + t, 0n));
  const [here, ...gone] = allocateByWeight(
    [to.left, ...layers.map((l) => tons(l.tons)), ...missed.map((c) => -tons(c.tons))],
    to.cost + foundCost,
  );
  const lines: JournalLine[] = [];
  let moved = 0n;
  for (const [n, layer] of layers.entries()) {
    const change = gone[n]! - money(layer.cost);
    await q(`update batch_wood_layers set layer_cost = $2, unit_cost = $3 where id = $1`, [
      layer.id,
      formatCents(gone[n]!),
      formatCents(to.price),
    ]);
    lines.push(...(await addWoodCostToRun(q, source, {
      batchId: layer.batch_id, woodTypeId: lot.woodTypeId, amount: change,
    })));
    moved += change;
  }
  const recounted = [
    ...missed.map((count, n) => ({ count, now: -gone[layers.length + n]! })),
    ...allocateByWeight(foundTons, foundCost).map((now, n) => ({ count: found[n]!, now })),
  ];
  for (const { count, now } of recounted) {
    const change = now - BigInt(count.value);
    if (change === 0n) continue;
    await q(`update wood_settlement_lines set value_piastres = $2 where id = $1`, [count.id, now.toString()]);
    await q(`update wood_settlements set value_difference = value_difference + $2::numeric where id = $1`, [
      count.settlement_id,
      formatCents(change),
    ]);
    // The month of the count carries the loss it found, at the price that is right now.
    const on = await matchDay(q, source.docDate, { date: count.day.slice(0, 10), correctsOn: null });
    await withSetting(q, "app.corrects_on", on.correctsOn ?? "", () =>
      postJournal(q, {
        sourceType: "WoodCountValue",
        sourceId: count.id,
        repeatable: true,
        docDate: on.date,
        createdBy: source.createdBy,
        memo: "Counted wood at its new price",
        lines: [signedLine(ACCOUNTS.WoodVariance, -change), signedLine(ACCOUNTS.WoodInventory, change)],
      }),
    );
  }
  return { here: here!, lines, moved };
}

/**
 * Put a delivery right after some of its wood was used: supplier, price, unloading, weight.
 * The new cost is spread over the same tons, and the difference follows them into the kilns.
 */
export async function correctUsedDelivery(
  q: Q,
  id: number,
  args: DeliveryArgs,
  entry: { docDate: string; reason: string },
) {
  const old = await one<{ wood_type_id: number }>(q, `select wood_type_id from wood_deliveries where id = $1`, [id]);
  const lots = await deliveryLots(q, id);
  const d = readDelivery(args);
  const received = args.receivedOn ?? args.docDate;
  const sameWood =
    old.wood_type_id === args.woodTypeId &&
    d.parts.length === lots.length &&
    d.parts.every((p, i) => p.age.unit === lots[i]!.age_input_unit && p.age.value === lots[i]!.age_input_value);
  const ids = lots.map((l) => l.id);
  const users = await usersOfWood(q, ids);
  if (!sameWood) {
    throw new PlantError("STOCK_USED", `The species and age cannot change, because this wood was already used by ${users}.`);
  }
  await assertCameBefore(
    q,
    { was: lots[0]!.doc_date, now: received },
    `select b.start_doc_date as day, 'kiln run ' || b.id as who
       from batch_wood_layers l join production_batches b on b.id = l.batch_id where l.wood_lot_id = any($1::int[])`,
    ids,
  );
  const made = lots.reduce((sum, lot) => sum + tons(lot.tons_original), 0n);
  const used: bigint[] = [];
  for (const [i, lot] of lots.entries()) {
    const [came, was] = [d.parts[i]!.tons, tons(lot.tons_original)];
    used.push(was - tons(lot.tons_remaining) - (await neverCame(q, lot.id, was - came)));
    if (came < used[i]!) {
      throw new PlantError("STOCK_USED", moreWasUsed(used[i]!, await usersOfWood(q, ids), { tons: made, cost: d.wood }));
    }
  }

  await reverseEntries(q, { ...entry, createdBy: args.createdBy, sourceType: "WoodDelivery", sourceId: id });
  const newId = await writeDelivery(q, args, d, args.clientNonce);
  const source: CostSource = {
    sourceType: "DeliveryCorrection", sourceId: newId, docDate: entry.docDate, createdBy: args.createdBy,
  };
  const costs = allocateByWeight(d.parts.map((p) => p.tons), d.wood + d.unloading);
  const lines: JournalLine[] = [];
  let moved = 0n;
  for (const [i, lot] of lots.entries()) {
    const part = d.parts[i]!;
    const left = part.tons - used[i]!;
    const done = await recostWood(q, source, { id: lot.id, woodTypeId: args.woodTypeId }, {
      left,
      cost: costs[i]!,
      price: d.price,
      // Wood that one count missed and a later one found again came back at the cost of a ton.
      ofTons: (found) => divAway(costs[i]! * found, part.tons),
    });
    lines.push(...done.lines);
    moved += done.moved;
    await q(
      `update wood_lots
          set delivery_id = $2, unit_cost = $3, tons_original = $4, tons_remaining = $5, value_piastres = $6,
              doc_date = $7, cut_date = $8
        where id = $1`,
      [
        lot.id,
        newId,
        formatCents(d.price),
        formatTons(part.tons),
        formatTons(left),
        done.here.toString(),
        received,
        part.age.cutDate,
      ],
    );
  }
  await postCostChange(q, { source, lines, from: ACCOUNTS.WoodInventory, moved, memo: entry.reason });
  const count = await lastWoodCount(q, args.woodTypeId);
  const was = lots.reduce((sum, lot) => sum + tons(lot.tons_remaining), 0n);
  const now = d.weight - used.reduce((sum, part) => sum + part, 0n);
  return {
    id: newId,
    totalAmount: formatCents(d.wood),
    unloading: formatCents(d.unloading),
    countAgain: was !== now && count != null && count.docDate >= received,
  };
}

/**
 * A count found wood, and gave it the price of the delivery before it. That delivery was put
 * right or cancelled, so this wood takes the price of the delivery that is the last one now.
 */
export async function repriceFoundWood(q: Q, deliveryId: number, entry: { docDate: string; createdBy: string; reason: string }) {
  const lots = await q<{ id: number; wood_type_id: number; day: string; left: string }>(
    `select id, wood_type_id, doc_date::text as day, tons_remaining::text as left
       from wood_lots where priced_from = $1 and cancelled_on is null order by id for update`,
    [deliveryId],
  );
  for (const lot of lots) {
    const last = await lastDelivery(q, lot.wood_type_id, lot.day.slice(0, 10));
    if (!last) continue;
    await q(`update wood_lots set priced_from = $2, cut_date = $3 where id = $1`, [
      lot.id, last.id, last.cut_date?.slice(0, 10) ?? lot.day.slice(0, 10),
    ]);
    await recostFound(q, lot, entry, { price: money(last.price), ofTons: (found) => divAway(money(last.cost) * found, tons(last.tons)) });
  }
}

async function recostFound(
  q: Q,
  lot: { id: number; wood_type_id: number; left: string },
  entry: { docDate: string; createdBy: string; reason: string },
  to: { price: Cents; ofTons: (found: bigint) => Cents },
) {
  const source: CostSource = { sourceType: "FoundWoodPrice", sourceId: lot.id, docDate: entry.docDate, createdBy: entry.createdBy };
  const done = await recostWood(q, source, { id: lot.id, woodTypeId: lot.wood_type_id }, { left: tons(lot.left), cost: 0n, ...to });
  await q(`update wood_lots set unit_cost = $2, value_piastres = $3 where id = $1`, [lot.id, formatCents(to.price), done.here.toString()]);
  await postCostChange(q, { source, lines: done.lines, from: ACCOUNTS.WoodInventory, moved: done.moved, memo: entry.reason });
}

/* ─────────────── wood and charcoal of the first day ─────────────── */

/**
 * What a ton of the piles of the first day costs, and when the newest was cut. Wood that a count
 * finds before the first truck is like them. The wood of a kiln that was full counts only when
 * there was no pile.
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

/**
 * A pile of the first day gets its right weight and price. What was used of it since follows.
 * Returns whether another weight is left of it now.
 */
export async function recostFirstWood(
  q: Q,
  lotId: number,
  to: { tons: bigint; price: Cents; value: Cents },
  entry: { source: CostSource; reason: string },
): Promise<boolean> {
  const lot = await one<{ wood_type_id: number; made: string; left: string }>(
    q,
    `select wood_type_id, tons_original::text as made, tons_remaining::text as left from wood_lots where id = $1 for update`,
    [lotId],
  );
  const made = tons(lot.made);
  const used = made - tons(lot.left) - (await neverCame(q, lotId, made - to.tons));
  if (to.tons < used) {
    throw new PlantError("STOCK_USED", moreWasUsed(used, await usersOfWood(q, [lotId]), { tons: made, cost: to.value }));
  }
  const left = to.tons - used;
  const { source, reason } = entry;
  const done = await recostWood(q, source, { id: lotId, woodTypeId: lot.wood_type_id }, {
    left, cost: to.value, price: to.price, ofTons: (found) => divAway(to.value * found, to.tons),
  });
  await q(`update wood_lots set unit_cost = $2, tons_original = $3, tons_remaining = $4, value_piastres = $5 where id = $1`, [
    lotId, formatCents(to.price), formatTons(to.tons), formatTons(left), done.here.toString(),
  ]);
  await postCostChange(q, { source, lines: done.lines, from: ACCOUNTS.WoodInventory, moved: done.moved, memo: reason });
  await repriceLikeFirstDay(q, { ...source, reason });
  return left !== tons(lot.left);
}

/** The wood that was found before the first truck, after a pile of the first day came, went or got another price. */
export async function repriceLikeFirstDay(q: Q, entry: { docDate: string; createdBy: string; reason: string }) {
  const found = await q<{ id: number; wood_type_id: number; left: string; was: string }>(
    `select id, wood_type_id, tons_remaining::text as left, unit_cost::text as was
       from wood_lots where like_first_day and cancelled_on is null order by id for update`,
  );
  for (const lot of found) {
    const now = (await woodOfFirstDay(q, lot.wood_type_id))?.price;
    if (!now || money(now) === money(lot.was)) continue;
    await recostFound(q, lot, entry, { price: money(now), ofTons: (part) => tonsTimesPrice(part, money(now)) });
  }
}

/** The same for charcoal of the first day: its right number and cost. */
export async function recostFirstCharcoal(
  q: Q,
  lotId: number,
  to: { bags: bigint; value: Cents },
  entry: { source: CostSource; was: Cents; reason: string },
): Promise<boolean> {
  const lot = await one<{ made: string; left: string; tons: string }>(
    q,
    `select bags_original::text as made, bags_remaining::text as left, tons_original::text as tons from charcoal_lots where id = $1 for update`,
    [lotId],
  );
  const [made, left] = [parseScaled(lot.made, 3), parseScaled(lot.left, 3)];
  const used = made - left - (await bagsNeverCame(q, lotId, made - to.bags, { ...entry.source, reason: entry.reason }));
  if (to.bags < used) {
    throw new PlantError("STOCK_USED", moreBagsWereUsed(used, await usersOfCharcoal(q, [lotId]), { bags: made, cost: to.value }));
  }
  await resizeLot(q, lotId, { made, tons: tons(lot.tons), used, bags: to.bags });
  await recostBags(q, entry.source, { lotId, was: { cost: entry.was, bags: made }, now: { cost: to.value, bags: to.bags }, memo: entry.reason });
  return to.bags - used !== left;
}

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

/** The stock account gives up what its used part costs more, or takes back what it costs less. */
async function postCostChange(
  q: Q,
  args: { source: CostSource; lines: JournalLine[]; from: string; moved: Cents; memo: string },
) {
  const stays = args.lines.filter((l) => l.account === args.from).reduce((sum, l) => sum + l.debit - l.credit, 0n);
  const lines = args.lines.filter((l) => l.account !== args.from);
  if (stays !== args.moved) lines.push(signedLine(args.from, stays - args.moved));
  if (!lines.length) return;
  await postJournal(q, { ...args.source, repeatable: true, memo: args.memo || "Cost corrected", lines });
}

/* ─────────────── supplier payments ─────────────── */

export async function postSupplierPayment(
  q: Q,
  args: {
    docDate: string;
    supplierId: number;
    amount: string;
    paymentMethod: PaymentMethod;
    notes: string;
    createdBy: string;
    clientNonce?: string;
    /** Set when a purchase was paid at once. They are corrected together. */
    purchaseId?: number;
    packingPurchaseId?: number;
  },
) {
  const nonce = args.clientNonce ? requireNonce(args.clientNonce) : undefined;
  if (nonce) {
    const replay = await findNonceId(q, "supplier_payments", nonce);
    if (replay != null) return { id: replay };
  }
  assertDocumentDate(args.docDate);
  await assertPeriodOpen(q, args.docDate);
  const amt = parseCents(args.amount);
  if (amt <= 0n) throw new PlantError("INVALID_AMOUNT", "Amount must be greater than zero.");
  if (!isCashMethod(args.paymentMethod)) {
    throw new PlantError("INVALID_METHOD", "Pay the supplier from a cash box or a bank.");
  }
  const open = await supplierOpenPayable(q, args.supplierId);
  if (amt > open) {
    throw new PlantError("INSUFFICIENT_PAYABLE", "Supplier payment is above the open payable.");
  }
  await assertWalletCovers(q, paymentWallet(args.paymentMethod)!, amt);
  const row = await one<{ id: number }>(
    q,
    `insert into supplier_payments
      (doc_date, supplier_id, amount, payment_method, notes, client_nonce, created_by, purchase_id, packing_purchase_id)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
    [
      args.docDate,
      args.supplierId,
      formatCents(amt),
      args.paymentMethod,
      args.notes,
      nonce ?? null,
      args.createdBy,
      args.purchaseId ?? null,
      args.packingPurchaseId ?? null,
    ],
  );
  const cb = cashBankLines(args.paymentMethod, amt, "pay");
  await postJournal(q, {
    sourceType: "SupplierPayment",
    sourceId: row.id,
    docDate: args.docDate,
    createdBy: args.createdBy,
    memo: "Supplier payment",
    lines: [{ account: ACCOUNTS.AP, debit: amt, credit: 0n }, ...cb.lines],
  });
  await postTreasury(q, {
    docDate: args.docDate,
    direction: "Outflow",
    wallet: cb.wallet!,
    amount: amt,
    sourceType: "SupplierPayment",
    sourceId: row.id,
    description: "Supplier payment",
    createdBy: args.createdBy,
  });
  return { id: row.id };
}

/* ─────────────── charcoal from other factories ─────────────── */

export type PurchaseArgs = {
  docDate: string;
  /** The day the bags came, when a correction has to be posted in a later month. */
  receivedOn?: string;
  supplierId: number;
  /** Raw charcoal by its species, or one sorted grade. */
  gradeId: number;
  bagWeightKg: string;
  bags: number;
  pricePerBag: string;
  paymentMethod: PaymentMethod;
  notes: string;
  createdBy: string;
  clientNonce?: string;
};

function readPurchase(args: PurchaseArgs) {
  const bags = parseScaled(String(args.bags), 3);
  if (bags <= 0n) throw new PlantError("INVALID_QTY", "Bags must be greater than zero.");
  const bagKg = parseKg(args.bagWeightKg);
  if (bagKg <= 0n) throw new PlantError("INVALID_QTY", "Bag weight must be greater than zero.");
  const price = parsePrice(args.pricePerBag);
  if (price < 0n) throw new PlantError("INVALID_AMOUNT", "Price cannot be negative.");
  const total = timesPrice(args.bags, price);
  if (total <= 0n) throw new PlantError("INVALID_AMOUNT", "Purchase total must be greater than zero.");
  if (args.paymentMethod === "Mixed") {
    throw new PlantError("INVALID_METHOD", "Pay from one cash box or bank, or buy on credit.");
  }
  return { bags, bagKg, price, total };
}

async function writePurchase(
  q: Q,
  args: PurchaseArgs,
  p: ReturnType<typeof readPurchase>,
  nonce?: string,
): Promise<number> {
  const wallet = paymentWallet(args.paymentMethod);
  if (wallet) await assertWalletCovers(q, wallet, p.total);
  const supplier = await one<{ is_active: boolean }>(q, `select is_active from suppliers where id = $1`, [
    args.supplierId,
  ]);
  if (!supplier.is_active) throw new PlantError("INACTIVE", "Supplier is inactive.");
  const row = await one<{ id: number }>(
    q,
    `insert into charcoal_purchases
      (doc_date, supplier_id, grade_id, bag_weight_kg, bags, price_per_bag, total_amount,
       payment_method, notes, client_nonce, created_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`,
    [
      args.docDate,
      args.supplierId,
      args.gradeId,
      formatKg(p.bagKg),
      formatScaled(p.bags, 3),
      formatPrice(p.price),
      formatCents(p.total),
      args.paymentMethod,
      args.notes,
      nonce ?? null,
      args.createdBy,
    ],
  );
  await postJournal(q, {
    sourceType: "CharcoalPurchase",
    sourceId: row.id,
    docDate: args.docDate,
    createdBy: args.createdBy,
    memo: "Charcoal bag purchase",
    lines: [
      { account: ACCOUNTS.CharcoalInventory, debit: p.total, credit: 0n, memo: "Bags in" },
      { account: ACCOUNTS.AP, debit: 0n, credit: p.total, memo: "Supplier AP" },
    ],
  });
  if (isCashMethod(args.paymentMethod)) {
    await postSupplierPayment(q, {
      docDate: args.docDate,
      supplierId: args.supplierId,
      amount: formatCents(p.total),
      paymentMethod: args.paymentMethod,
      notes: "Bag purchase",
      createdBy: args.createdBy,
      clientNonce: nonce ? `${nonce}:pay` : undefined,
      purchaseId: row.id,
    });
  }
  return row.id;
}

export async function postCharcoalPurchase(q: Q, args: PurchaseArgs) {
  const nonce = args.clientNonce ? requireNonce(args.clientNonce) : undefined;
  if (nonce) {
    const replay = await findNonceId(q, "charcoal_purchases", nonce);
    if (replay != null) return { id: replay, countAgain: false };
  }
  assertDocumentDate(args.docDate);
  await assertPeriodOpen(q, args.docDate);
  const p = readPurchase(args);
  await one<{ id: number }>(q, `select id from charcoal_grades where id = $1 and is_active`, [args.gradeId]);
  const id = await writePurchase(q, args, p, nonce);
  await q(`insert into bag_weights (kg) values ($1) on conflict (kg) do nothing`, [formatKg(p.bagKg)]);
  await q(
    `insert into charcoal_lots
      (batch_id, purchase_id, grade_id, bag_weight_kg, bags_original, bags_remaining,
       tons_original, tons_remaining, cost_per_bag, closed_doc_date, value_piastres, origin, wood_type_id)
     values (null,$1,$2,$3,$4,$4,$5,$5,$6,$7,$8,'Purchase',
       (select w.id from wood_types w join charcoal_grades g on g.code = w.code where g.id = $2))`,
    [
      id,
      args.gradeId,
      formatKg(p.bagKg),
      formatScaled(p.bags, 3),
      formatTons(bagsToTons(args.bags, p.bagKg)),
      formatRate6(costPerBag6(p.total, args.bags)),
      args.receivedOn ?? args.docDate,
      p.total.toString(),
    ],
  );
  const countAgain = await storeWasCounted(q, args.receivedOn ?? args.docDate, args);
  return { id, totalAmount: formatCents(p.total), countAgain };
}

type PurchaseLot = {
  id: number;
  came_on: string;
  original: string;
  remaining: string;
  value: string;
  tons: string;
  grade_id: number;
  kg: string;
};

async function purchaseLot(q: Q, purchaseId: number): Promise<PurchaseLot> {
  return one<PurchaseLot>(
    q,
    `select id, bags_original::text as original, bags_remaining::text as remaining, value_piastres::text as value,
            tons_original::text as tons, grade_id, bag_weight_kg::text as kg, closed_doc_date::text as came_on
       from charcoal_lots where purchase_id = $1 and cancelled_on is null order by id limit 1 for update`,
    [purchaseId],
  );
}

/**
 * Whether anything happened to a lot since it was made at this cost. A count can put back as
 * many bags as were sold, so the number of bags alone does not tell.
 */
export async function charcoalIsUsed(q: Q, lotId: number, cost: Cents): Promise<boolean> {
  const lot = await one<{ whole: boolean; value: string }>(
    q,
    `select bags_original = bags_remaining as whole, value_piastres::text as value from charcoal_lots where id = $1`,
    [lotId],
  );
  return !lot.whole || BigInt(lot.value) !== cost || (await usersOfCharcoal(q, [lotId], { counts: false })) !== "";
}

async function purchaseCost(q: Q, purchaseId: number) {
  const row = await one<{ bags: string; extra: string }>(
    q,
    `select p.total_amount::text as bags,
            (select coalesce(sum(c.amount), 0) from purchase_costs c
              where c.purchase_id = p.id and c.reversed_on is null)::text as extra
       from charcoal_purchases p where p.id = $1`,
    [purchaseId],
  );
  return { bags: money(row.bags), extra: money(row.extra) };
}

export async function purchaseIsUsed(q: Q, purchaseId: number): Promise<boolean> {
  const cost = await purchaseCost(q, purchaseId);
  return charcoalIsUsed(q, (await purchaseLot(q, purchaseId)).id, cost.bags + cost.extra);
}

/** "sale 14 (20), sorting order 3 (5)". Counts are listed too, unless they are left out. */
export async function usersOfCharcoal(q: Q, lotIds: number[], show = { counts: true }): Promise<string> {
  const rows = await q<{ who: string; bags: string }>(
    `select 'sale ' || plant_paper_number('Sale', c.sale_id) as who, sum(c.bags)::text as bags
       from sale_lines_consumed c join sales_transactions s on s.id = c.sale_id
      where c.charcoal_lot_id = any($1::int[]) and s.reversed_on is null group by c.sale_id
     union all
     select 'container ' || coalesce(nullif(e.container_number, ''), '#' || e.id), sum(c.bags)::text
       from shipment_load_consumed c join export_shipments e on e.id = c.shipment_id
      where c.charcoal_lot_id = any($1::int[]) group by e.id, e.container_number
     union all
     select 'sorting order ' || i.batch_id, sum(i.bags)::text
       from preparation_inputs i join preparation_batches p on p.id = i.batch_id
      where i.lot_id = any($1::int[]) and p.status = 'Closed' group by i.batch_id
     union all
     select 'the count of ' || a.doc_date, (-sum(a.bags_delta))::text
       from inventory_adjustments a where a.lot_id = any($1::int[]) and a.reversed_on is null and $2::boolean
      group by a.doc_date having sum(a.bags_delta) <> 0`,
    [lotIds, show.counts],
  );
  return rows.map((r) => `${r.who} (${Number(r.bags)})`).join(", ");
}

/** The payment made with the purchase goes back with it. */
async function reversePurchaseEntries(q: Q, id: number, entry: { docDate: string; createdBy: string; reason: string }) {
  await reverseEntries(q, { ...entry, sourceType: "CharcoalPurchase", sourceId: id });
  const paid = await q<{ id: number }>(
    `update supplier_payments set reversed_on = $2 where purchase_id = $1 and reversed_on is null returning id`,
    [id, entry.docDate],
  );
  for (const row of paid) await reverseEntries(q, { ...entry, sourceType: "SupplierPayment", sourceId: row.id });
}

export async function reverseCharcoalPurchase(
  q: Q,
  args: { id: number; docDate: string; createdBy: string; reason: string },
) {
  const lot = await purchaseLot(q, args.id);
  if (await movedToPacking(q, lot.id)) {
    throw new PlantError(
      "STOCK_USED",
      "These bags were moved to the empty bags, so this purchase cannot be cancelled. You can still correct its price and supplier.",
    );
  }
  if (await purchaseIsUsed(q, args.id)) {
    throw new PlantError(
      "STOCK_USED",
      `These bags were already used by ${await usersOfCharcoal(q, [lot.id])}. You can still correct the price, supplier and count.`,
    );
  }
  if ((await purchaseCost(q, args.id)).extra !== 0n) {
    throw new PlantError("HAS_COSTS", "Other costs were added to these bags. Cancel those first, or correct the purchase.");
  }
  await reversePurchaseEntries(q, args.id, args);
  await q(
    `update charcoal_lots set bags_remaining = 0, tons_remaining = 0, value_piastres = 0, cancelled_on = $2 where id = $1`,
    [lot.id, args.docDate],
  );
}

/** Put a purchase right after some of its bags were used: supplier, price, payment, bag count. */
export async function correctUsedPurchase(
  q: Q,
  id: number,
  args: PurchaseArgs,
  entry: { docDate: string; reason: string },
) {
  const lot = await purchaseLot(q, id);
  const p = readPurchase(args);
  const users = await usersOfCharcoal(q, [lot.id]);
  if (lot.grade_id !== args.gradeId || parseKg(lot.kg) !== p.bagKg) {
    throw new PlantError("STOCK_USED", `The kind and size of bag cannot change, because some were already used by ${users}.`);
  }
  const received = args.receivedOn ?? args.docDate;
  await assertCameBefore(
    q,
    { was: lot.came_on, now: received },
    `select s.doc_date as day, 'sale ' || plant_paper_number('Sale', s.id) as who
       from sale_lines_consumed c join sales_transactions s on s.id = c.sale_id
      where c.charcoal_lot_id = any($1::int[]) and s.reversed_on is null
     union all
     select p.doc_date, 'sorting order ' || p.id from preparation_inputs i join preparation_batches p on p.id = i.batch_id
      where i.lot_id = any($1::int[]) and p.status = 'Closed'
     union all
     select e.ship_date, 'container ' || coalesce(nullif(e.container_number, ''), '#' || e.id)
       from shipment_load_consumed c join export_shipments e on e.id = c.shipment_id
      where c.charcoal_lot_id = any($1::int[]) and e.ship_date is not null`,
    [lot.id],
  );
  const { bags: oldTotal, extra } = await purchaseCost(q, id);
  const change = p.total - oldTotal;

  await reversePurchaseEntries(q, id, { ...entry, createdBy: args.createdBy });
  const newId = await writePurchase(q, args, p, args.clientNonce);
  await q(`update purchase_costs set purchase_id = $2 where purchase_id = $1`, [id, newId]);
  await q(`update charcoal_lots set purchase_id = $2, closed_doc_date = $3 where id = $1`, [lot.id, newId, received]);
  const source: CostSource = {
    sourceType: "PurchaseCorrection", sourceId: newId, docDate: entry.docDate, createdBy: args.createdBy,
  };
  // A count found the difference already. With the right number typed it would be there twice.
  const counted = await storeWasCounted(q, received, args);
  const [made, left] = [parseScaled(lot.original, 3), parseScaled(lot.remaining, 3)];
  // Bags that were empty ones all along went to the stock of empty bags.
  if (await movedToPacking(q, lot.id)) {
    if (p.bags !== made) {
      throw new PlantError("STOCK_USED", "These bags are in the empty bags now. Put their number right with a count there.");
    }
    if (change !== 0n) await repriceMovedLot(q, lot.id, change, { ...entry, createdBy: args.createdBy });
    return { id: newId, totalAmount: formatCents(p.total), countAgain: false };
  }
  const used = made - left - (await bagsNeverCame(q, lot.id, made - p.bags, { ...source, reason: entry.reason }));
  if (p.bags < used) {
    throw new PlantError("STOCK_USED", moreBagsWereUsed(used, await usersOfCharcoal(q, [lot.id]), { bags: made, cost: p.total }));
  }
  await resizeLot(q, lot.id, { made, tons: tons(lot.tons), used, bags: p.bags });
  await recostBags(q, source, {
    lotId: lot.id, was: { cost: oldTotal + extra, bags: made }, now: { cost: p.total + extra, bags: p.bags }, memo: entry.reason,
  });
  return { id: newId, totalAmount: formatCents(p.total), countAgain: counted && p.bags - used !== left };
}

/** The lot holds another number of bags than was typed. The ones that were used stay used. */
async function resizeLot(q: Q, lotId: number, to: { made: bigint; tons: bigint; used: bigint; bags: bigint }) {
  const weight = (bags: bigint) => formatTons(divAway(to.tons * bags, to.made));
  const left = to.bags - to.used;
  await q(`update charcoal_lots set bags_original = $2, bags_remaining = $3, tons_original = $4, tons_remaining = $5 where id = $1`, [
    lotId, formatScaled(to.bags, 3), formatScaled(left, 3), weight(to.bags), weight(left),
  ]);
}

/** Every bag now costs its part of the new total, instead of its part of the old one. */
async function recostBags(
  q: Q,
  source: CostSource,
  args: { lotId: number; was: { cost: Cents; bags: bigint }; now: { cost: Cents; bags: bigint }; memo: string },
) {
  const { was, now } = args;
  const of = (bags: bigint) => divAway(now.cost * bags, now.bags) - divAway(was.cost * bags, was.bags);
  const waits = await spreadOverBags(q, source, { lotId: args.lotId, total: now.cost - was.cost, of, fromFactory: false });
  if (waits === 0n) return;
  await postJournal(q, {
    ...source,
    memo: args.memo || "Cost corrected",
    lines: [signedLine(ACCOUNTS.ContainersNotInvoiced, waits), signedLine(ACCOUNTS.CharcoalInventory, -waits)],
  });
}

export type PurchaseCostArgs = {
  purchaseId: number;
  docDate: string;
  amount: string;
  paymentMethod: PaymentMethod;
  description: string;
  createdBy: string;
  clientNonce?: string;
};

/** Spread a cost over the bags of a purchase, wherever they are now. Returns what waits with containers. */
async function spreadOnPurchase(q: Q, lotId: number, total: Cents, source: CostSource & { reason: string }): Promise<Cents> {
  if (await movedToPacking(q, lotId)) {
    await repriceMovedLot(q, lotId, total, source);
    return 0n;
  }
  return spreadOverBags(q, source, { lotId, total, fromFactory: false });
}

/**
 * A cost paid for bought charcoal after it came in, such as its transport. Bags still in the lot
 * take their part. The part of bags already sold or sorted goes to cost of sales.
 */
export async function addPurchaseCost(q: Q, args: PurchaseCostArgs) {
  const nonce = args.clientNonce ? requireNonce(args.clientNonce) : undefined;
  if (nonce) {
    const replay = await findNonceId(q, "purchase_costs", nonce);
    if (replay != null) return { id: replay };
  }
  assertDocumentDate(args.docDate);
  const amt = parseCents(args.amount);
  if (amt <= 0n) throw new PlantError("INVALID_AMOUNT", "Amount must be greater than zero.");
  const lot = await purchaseLot(q, args.purchaseId);
  const wallet = paymentWallet(args.paymentMethod);
  if (!wallet && args.paymentMethod !== "CreditOnAccount") {
    throw new PlantError("INVALID_METHOD", "Pay from a cash box or bank, or on account.");
  }
  if (wallet) await assertWalletCovers(q, wallet, amt);
  const row = await one<{ id: number }>(
    q,
    `insert into purchase_costs
      (purchase_id, lot_id, doc_date, amount, payment_method, description, client_nonce, created_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
    [
      args.purchaseId, lot.id, args.docDate, formatCents(amt), args.paymentMethod, args.description, nonce ?? null,
      args.createdBy,
    ],
  );
  const source = { docDate: args.docDate, sourceType: "PurchaseCost", sourceId: row.id, createdBy: args.createdBy };
  const waits = await spreadOnPurchase(q, lot.id, amt, { ...source, reason: args.description });
  await postJournal(q, {
    ...source,
    memo: "Cost on purchased charcoal",
    lines: [
      ...stockLines(amt, waits),
      ...(wallet
        ? cashBankLines(args.paymentMethod, amt, "pay").lines
        : [{ account: ACCOUNTS.AP, debit: 0n, credit: amt }]),
    ],
  });
  if (wallet) {
    const description = args.description || "Cost on purchased charcoal";
    await postTreasury(q, { ...source, direction: "Outflow", wallet, amount: amt, description });
  }
  return { id: row.id };
}

/** Take such a cost back from the lot, and from everything that took bags of it. */
export async function takeBackPurchaseCost(
  q: Q,
  args: { id: number; docDate: string; createdBy: string; reason: string },
) {
  const cost = await one<{ lot_id: number; amount: string }>(
    q,
    `select lot_id, amount::text as amount from purchase_costs where id = $1`,
    [args.id],
  );
  const change = -money(cost.amount);
  const source = { docDate: args.docDate, sourceType: "PurchaseCostBack", sourceId: args.id, createdBy: args.createdBy };
  const waits = await spreadOnPurchase(q, cost.lot_id, change, { ...source, reason: args.reason });

  // The entry gives the cost back to the accounts it went to. Since then some bags may have
  // moved between the store and a container that waits for its invoice.
  const before = await one<{ v: string }>(
    q,
    `select coalesce(sum(l.debit - l.credit), 0)::text as v
       from journal_lines l join journal_entries e on e.id = l.entry_id
      where e.source_type = 'PurchaseCost' and e.source_id = $1 and l.account_code = $2 and e.reversal_of_id is null`,
    [args.id, ACCOUNTS.ContainersNotInvoiced],
  );
  await reverseEntries(q, { ...args, sourceType: "PurchaseCost", sourceId: args.id });
  const moved = waits + money(before.v);
  if (moved === 0n) return;
  await postJournal(q, {
    ...source,
    memo: args.reason,
    lines: [signedLine(ACCOUNTS.ContainersNotInvoiced, moved), signedLine(ACCOUNTS.CharcoalInventory, -moved)],
  });
}
