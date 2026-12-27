/** Wood deliveries, bought charcoal and supplier payments: posting them and putting them right. */
import {
  type Cents,
  allocateByWeight,
  bagsTimesPrice,
  bagsToTons,
  costPerBag6,
  divAway,
  formatCents,
  formatKg,
  formatRate6,
  formatScaled,
  formatTons,
  parseCents,
  parseKg,
  parseScaled,
  parseTons,
  shareOfValue,
  tonsTimesPrice,
} from "./decimal.ts";
import { assertDocumentDate } from "./dates.ts";
import { PlantError } from "./errors.ts";
import {
  type CostSource,
  addWoodCostToRun,
  chargeTakenBags,
  refreshLotRate,
  signedLine,
} from "./late-cost.ts";
import { assertPeriodOpen } from "./periods.ts";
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
} from "./posting-core.ts";
import { ACCOUNTS, type PaymentMethod, isCashMethod, paymentWallet } from "./types.ts";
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
};

export async function deliveryIsUsed(q: Q, deliveryId: number): Promise<boolean> {
  return (await deliveryLots(q, deliveryId)).some(isUsed);
}

async function deliveryLots(q: Q, deliveryId: number): Promise<WoodLot[]> {
  return q<WoodLot>(
    `select id, tons_original::text as tons_original, tons_remaining::text as tons_remaining,
            value_piastres::text as value_piastres, age_input_unit, age_input_value
       from wood_lots where delivery_id = $1 and cancelled_on is null order by id for update`,
    [deliveryId],
  );
}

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
  const sameWood =
    old.wood_type_id === args.woodTypeId &&
    d.parts.length === lots.length &&
    d.parts.every((p, i) => p.age.unit === lots[i]!.age_input_unit && p.age.value === lots[i]!.age_input_value);
  const users = await usersOfWood(q, lots.map((l) => l.id));
  if (!sameWood) {
    throw new PlantError("STOCK_USED", `The species and age cannot change, because this wood was already used by ${users}.`);
  }
  for (const [i, lot] of lots.entries()) {
    const used = tons(lot.tons_original) - tons(lot.tons_remaining);
    if (d.parts[i]!.tons < used) {
      throw new PlantError("STOCK_USED", `${Number(formatTons(used))} tons of it were already used by ${users}.`);
    }
  }

  await reverseEntries(q, { ...entry, createdBy: args.createdBy, sourceType: "WoodDelivery", sourceId: id });
  const newId = await writeDelivery(q, args, d, args.clientNonce);
  const source: CostSource = { sourceType: "DeliveryCorrection", sourceId: newId, docDate: entry.docDate };
  const costs = allocateByWeight(d.parts.map((p) => p.tons), d.wood + d.unloading);
  const lines: JournalLine[] = [];
  let moved = 0n;
  for (const [i, lot] of lots.entries()) {
    const part = d.parts[i]!;
    const left = part.tons - (tons(lot.tons_original) - tons(lot.tons_remaining));
    const layers = await q<{ id: number; batch_id: number; tons: string; cost: string }>(
      `select id, batch_id, take_tons::text as tons, layer_cost::text as cost
         from batch_wood_layers where wood_lot_id = $1 order by id`,
      [lot.id],
    );
    const counts = await q<{ id: number; settlement_id: number; tons: string; value: string }>(
      `select id, settlement_id, tons::text as tons, value_piastres::text as value
         from wood_settlement_lines where wood_lot_id = $1 order by id`,
      [lot.id],
    );
    const missed = counts.filter((c) => tons(c.tons) < 0n);
    // Wood that one count missed and a later one found again came back at the cost of a ton.
    const found = counts.filter((c) => tons(c.tons) > 0n);
    const foundTons = found.map((c) => tons(c.tons));
    const foundCost = divAway(costs[i]! * foundTons.reduce((sum, t) => sum + t, 0n), part.tons);
    const [here, ...gone] = allocateByWeight(
      [left, ...layers.map((l) => tons(l.tons)), ...missed.map((c) => -tons(c.tons))],
      costs[i]! + foundCost,
    );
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
        here!.toString(),
        args.receivedOn ?? args.docDate,
        part.age.cutDate,
      ],
    );
    for (const [n, layer] of layers.entries()) {
      const change = gone[n]! - money(layer.cost);
      await q(`update batch_wood_layers set layer_cost = $2, unit_cost = $3 where id = $1`, [
        layer.id,
        formatCents(gone[n]!),
        formatCents(d.price),
      ]);
      lines.push(...(await addWoodCostToRun(q, source, {
        batchId: layer.batch_id,
        woodTypeId: args.woodTypeId,
        amount: change,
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
      lines.push(signedLine(ACCOUNTS.WoodVariance, -change, "Counted wood"));
      moved -= change;
    }
  }
  await postCostChange(q, { source, lines, from: ACCOUNTS.WoodInventory, moved, createdBy: args.createdBy, memo: entry.reason });
  const count = await lastWoodCount(q, args.woodTypeId);
  const before = lots.reduce((sum, lot) => sum + tons(lot.tons_original), 0n);
  return {
    id: newId,
    totalAmount: formatCents(d.wood),
    unloading: formatCents(d.unloading),
    countAgain: before !== d.weight && count != null && count.docDate >= (args.receivedOn ?? args.docDate),
  };
}

/** The stock account gives up what its used part costs more, or takes back what it costs less. */
async function postCostChange(
  q: Q,
  args: { source: CostSource; lines: JournalLine[]; from: string; moved: Cents; createdBy: string; memo: string },
) {
  if (!args.lines.length) return;
  await postJournal(q, {
    ...args.source,
    createdBy: args.createdBy,
    memo: args.memo || "Cost corrected",
    lines: args.moved === 0n ? args.lines : [...args.lines, signedLine(args.from, -args.moved)],
  });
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
  const price = parseCents(args.pricePerBag);
  if (price < 0n) throw new PlantError("INVALID_AMOUNT", "Price cannot be negative.");
  const total = bagsTimesPrice(args.bags, price);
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
      formatCents(p.price),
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
    if (replay != null) return { id: replay };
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
  return { id, totalAmount: formatCents(p.total) };
}

type PurchaseLot = {
  id: number;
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
            tons_original::text as tons, grade_id, bag_weight_kg::text as kg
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
            (select coalesce(sum(c.amount), 0) from purchase_costs c where c.purchase_id = p.id)::text as extra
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
    `select 'sale ' || c.sale_id as who, sum(c.bags)::text as bags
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
     select 'the count of ' || a.doc_date, (-a.bags_delta)::text
       from inventory_adjustments a where a.lot_id = any($1::int[]) and $2::boolean`,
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
  if (await purchaseIsUsed(q, args.id)) {
    throw new PlantError(
      "STOCK_USED",
      `These bags were already used by ${await usersOfCharcoal(q, [lot.id])}. You can still correct the price, supplier and count.`,
    );
  }
  if ((await purchaseCost(q, args.id)).extra !== 0n) {
    throw new PlantError("HAS_COSTS", "Other costs were added to these bags, so the purchase can only be corrected.");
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
  const made = parseScaled(lot.original, 3);
  const used = made - parseScaled(lot.remaining, 3);
  if (p.bags < used) {
    throw new PlantError("STOCK_USED", `${Number(formatScaled(used, 3))} bags were already used by ${users}.`);
  }
  const { bags: oldTotal, extra } = await purchaseCost(q, id);

  await reversePurchaseEntries(q, id, { ...entry, createdBy: args.createdBy });
  const newId = await writePurchase(q, args, p, args.clientNonce);
  await q(`update purchase_costs set purchase_id = $2 where purchase_id = $1`, [id, newId]);
  // The used bags pay the change of the cost of one bag. The lot takes the rest.
  const taken = used < 0n ? 0n : used;
  let change = shareOfValue(p.total + extra, taken, p.bags) - shareOfValue(oldTotal + extra, taken, made);
  let value = BigInt(lot.value) + p.total - oldTotal - change;
  const left = p.bags - used;
  if (left === 0n) {
    change += value;
    value = 0n;
  }
  await q(
    `update charcoal_lots
        set purchase_id = $2, bags_original = $3, bags_remaining = $4, tons_original = $5, tons_remaining = $6,
            closed_doc_date = $7, value_piastres = $8
      where id = $1`,
    [
      lot.id,
      newId,
      formatScaled(p.bags, 3),
      formatScaled(left, 3),
      formatTons(divAway(tons(lot.tons) * p.bags, made)),
      formatTons(divAway(tons(lot.tons) * left, made)),
      args.receivedOn ?? args.docDate,
      value.toString(),
    ],
  );
  await refreshLotRate(q, lot.id);
  const source: CostSource = { sourceType: "PurchaseCorrection", sourceId: newId, docDate: entry.docDate };
  const lines = await chargeTakenBags(q, source, { lotId: lot.id, amount: change, fromFactory: false });
  await postCostChange(q, {
    source, lines, from: ACCOUNTS.CharcoalInventory, moved: change, createdBy: args.createdBy, memo: entry.reason,
  });
  return { id: newId, totalAmount: formatCents(p.total) };
}
