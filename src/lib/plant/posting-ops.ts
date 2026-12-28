/** Expenses, counts of charcoal, cash counts and the owner's own money. */
import {
  applyCharcoalGives,
  internalOfFoundBags,
  loadCharcoalLots,
  logCharcoalMoves,
} from "./charcoal-stock.ts";
import {
  type Cents,
  bagsTimesCostPerBag,
  formatCents,
  formatKg,
  formatScaled,
  parseCents,
  parseKg,
  parseScaled,
  shareOfValue,
} from "./decimal.ts";
import { assertDocumentDate } from "./dates.ts";
import { PlantError } from "./errors.ts";
import { consumeCharcoalFifo } from "./fifo.ts";
import { type CostSource, signedLine, undoCounts } from "./late-cost.ts";
import { correctionDay } from "./periods.ts";
import {
  type JournalLine,
  type Q,
  assertWalletCovers,
  cashBankLines,
  findNonceId,
  money,
  one,
  postJournal,
  postTreasury,
  rate6,
  requireNonce,
  withSetting,
} from "./posting-core.ts";
import {
  ACCOUNTS,
  type PaymentMethod,
  type Role,
  type Wallet,
  isCashMethod,
  paymentWallet,
  walletAccount,
} from "./types.ts";

/* ─────────────── expenses ─────────────── */

export async function postExpense(
  q: Q,
  args: {
    docDate: string;
    categoryId: number;
    amount: string;
    paymentMethod: PaymentMethod;
    description: string;
    chamberId: number | null;
    batchId: number | null;
    createdBy: string;
    clientNonce?: string;
    supplierId?: number | null;
  },
) {
  const nonce = args.clientNonce ? requireNonce(args.clientNonce) : undefined;
  if (nonce) {
    const replay = await findNonceId(q, "expenses_ledger", nonce);
    if (replay != null) return { id: replay };
  }
  assertDocumentDate(args.docDate);
  const amt = parseCents(args.amount);
  if (amt <= 0n) throw new PlantError("INVALID_AMOUNT", "Amount must be greater than zero.");
  if (args.paymentMethod === "CreditOnAccount" && !args.supplierId) {
    throw new PlantError("VALIDATION", "Credit on account requires a supplier.", 400);
  }
  const expenseWallet = paymentWallet(args.paymentMethod);
  if (expenseWallet) await assertWalletCovers(q, expenseWallet, amt);
  const cat = await one<{ account_code: string; code: string }>(
    q,
    `select account_code, code from expense_categories where id = $1`,
    [args.categoryId],
  );
  let toWip = false;
  if (args.batchId) {
    const b = await q<{ status: string }>(`select status from production_batches where id = $1`, [
      args.batchId,
    ]);
    if (!b[0]) throw new PlantError("NOT_FOUND", "Batch not found.", 404);
    toWip = b[0].status !== "Closed";
  }
  const row = await one<{ id: number }>(
    q,
    `insert into expenses_ledger
      (doc_date, category_id, amount, payment_method, description, chamber_id, batch_id, client_nonce, created_by, supplier_id)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id`,
    [
      args.docDate,
      args.categoryId,
      formatCents(amt),
      args.paymentMethod,
      args.description,
      args.chamberId,
      args.batchId,
      nonce ?? null,
      args.createdBy,
      args.supplierId ?? null,
    ],
  );
  const drAccount = toWip ? ACCOUNTS.WIP : cat.account_code;
  const lines: JournalLine[] = [{ account: drAccount, debit: amt, credit: 0n }];
  if (args.paymentMethod === "CreditOnAccount") {
    lines.push({ account: ACCOUNTS.AP, debit: 0n, credit: amt });
  } else if (isCashMethod(args.paymentMethod)) {
    const cb = cashBankLines(args.paymentMethod, amt, "pay");
    lines.push(...cb.lines);
    if (cb.wallet) {
      await postTreasury(q, {
        docDate: args.docDate,
        direction: "Outflow",
        wallet: cb.wallet,
        amount: amt,
        sourceType: "Expense",
        sourceId: row.id,
        description: args.description || cat.code,
        createdBy: args.createdBy,
        noFee: cat.account_code === ACCOUNTS.BankFees,
      });
    }
  } else {
    throw new PlantError("INVALID_METHOD", "Unsupported payment method.");
  }
  await postJournal(q, {
    sourceType: "Expense",
    sourceId: row.id,
    docDate: args.docDate,
    createdBy: args.createdBy,
    memo: args.description || "Expense",
    lines,
  });
  if (toWip && args.batchId) {
    await q(
      `insert into batch_direct_costs
        (batch_id, category_id, amount, payment_method, doc_date, description, source_type, source_id, created_by, supplier_id)
       values ($1,$2,$3,$4,$5,$6,'Expense',$7,$8,$9)`,
      [
        args.batchId,
        args.categoryId,
        formatCents(amt),
        args.paymentMethod,
        args.docDate,
        args.description,
        row.id,
        args.createdBy,
        args.supplierId ?? null,
      ],
    );
    await q(
      `update production_batches set total_direct_cost = total_direct_cost + $2::numeric where id = $1`,
      [args.batchId, formatCents(amt)],
    );
  }
  return { id: row.id };
}

/* ─────────────── counts of charcoal ─────────────── */

type LotChange = {
  lotId: number;
  /** All three are signed from the side of the stock. */
  bags: bigint;
  cost: Cents;
  internal: Cents;
};

/** Bags missing or found by a count. A Trading cost or gain, at the real cost of the lot. */
async function adjustLot(
  q: Q,
  doc: { docDate: string; reason: string; userId: string },
  change: LotChange,
) {
  const bags = Number(formatScaled(change.bags, 3));
  await applyCharcoalGives(q, [
    { lotId: change.lotId, bags, valueCents: change.cost, internalCents: change.internal },
  ]);
  const row = await one<{ id: number }>(
    q,
    `insert into inventory_adjustments (doc_date, lot_id, bags_delta, reason, cogs_amount, user_id)
     values ($1,$2,$3,$4,$5,$6) returning id`,
    [
      doc.docDate,
      change.lotId,
      bags,
      doc.reason,
      formatCents(change.cost < 0n ? -change.cost : change.cost),
      doc.userId,
    ],
  );
  const source = { docDate: doc.docDate, sourceType: "Adjustment", sourceId: row.id };
  await logCharcoalMoves(q, { kind: "Count", ...source }, [
    { lotId: change.lotId, bags, costCents: change.cost, internalCents: change.internal },
  ]);
  if (change.cost !== 0n) {
    await postJournal(q, {
      ...source,
      createdBy: doc.userId,
      memo: doc.reason,
      lines: [signedLine(ACCOUNTS.CharcoalInventory, change.cost), signedLine(ACCOUNTS.StockCount, -change.cost)],
    });
  }
  return row.id;
}

type HeldLot = { remaining: string; rate: string; value: string; internal: string };

function loadHeld(q: Q, lotId: number) {
  return one<HeldLot>(
    q,
    `select bags_remaining::text as remaining, cost_per_bag::text as rate, value_piastres::text as value,
            internal_piastres::text as internal
       from charcoal_lots where id = $1 for update`,
    [lotId],
  );
}

async function missingFrom(q: Q, lotId: number, bags: bigint): Promise<LotChange> {
  const lot = await loadHeld(q, lotId);
  const left = parseScaled(lot.remaining, 3);
  if (bags > left) throw new PlantError("INSUFFICIENT_BAGS", "Not enough bags on the lot.");
  return {
    lotId,
    bags: -bags,
    cost: -shareOfValue(BigInt(lot.value), bags, left),
    internal: -shareOfValue(BigInt(lot.internal), bags, left),
  };
}

async function foundIn(q: Q, lotId: number, bags: bigint): Promise<LotChange> {
  const lot = await loadHeld(q, lotId);
  const count = Number(formatScaled(bags, 3));
  return {
    lotId,
    bags,
    cost: bagsTimesCostPerBag(count, rate6(lot.rate)),
    internal: await internalOfFoundBags(q, lotId, count),
  };
}

/**
 * The counts since the bags of a lot came saw the store as it was. When fewer bags came than were
 * typed, they missed bags that never were there, and when more came, they found bags that were
 * there all along. So what they missed or found gets less, the first count first: in this lot, then
 * in the others of its kind. `change` is what the lot holds more. Returns what comes to this lot, or
 * leaves it below zero. For wood see letCountsStand.
 */
export async function letStoreCountsStand(q: Q, lotId: number, change: bigint, source: CostSource & { reason: string }): Promise<bigint> {
  if (change === 0n) return 0n;
  const counts = await q<{ lot: number; day: string; off: string }>(
    `select a.lot_id as lot, a.day::text as day, sum(a.bags_delta)::text as off
       from (select lot_id, coalesce(corrects_on, doc_date) as day, bags_delta from inventory_adjustments where reversed_on is null) a
       join charcoal_lots l on l.id = a.lot_id and l.cancelled_on is null
       join charcoal_lots own on own.id = $1 and own.grade_id = l.grade_id and own.bag_weight_kg = l.bag_weight_kg
      where a.day >= own.closed_doc_date
      group by a.lot_id, a.day having sum(a.bags_delta) <> 0 order by a.day, a.lot_id <> $1, a.lot_id desc`,
    [lotId],
  );
  const size = (bags: bigint) => (bags < 0n ? -bags : bags);
  const inStore = async (lot: number) => parseScaled((await loadHeld(q, lot)).remaining, 3);
  let need = size(change);
  let own = 0n;
  for (const { lot, day, off } of counts) {
    const was = parseScaled(off, 3);
    if (was < 0n !== change < 0n) continue;
    const before = await inStore(lot);
    // Found bags that were sold since cannot go. The next count says what is there.
    if (was > before) continue;
    await undoCounts(q, [lot], source, day);
    const back = (await inStore(lot)) - before;
    const rest = size(back) - need;
    if (rest > 0n) {
      // The rest of them was still missed, or found, on that day.
      const on = await correctionDay(q, day.slice(0, 10));
      const doc = { docDate: on.date, reason: "Recount", userId: source.createdBy };
      const again = change < 0n ? await missingFrom(q, lot, rest) : await foundIn(q, lot, rest);
      await withSetting(q, "app.corrects_on", on.correctsOn ?? "", () => adjustLot(q, doc, again));
    }
    const part = rest > 0n ? need : size(back);
    need -= part;
    if (lot === lotId) own += change < 0n ? part : -part;
    if (need === 0n) break;
  }
  return own;
}

/** What the last count of this charcoal still holds in each lot, at its cost of today. See undoLastCount for wood. */
async function lastCountLines(q: Q, args: { gradeId: number; bagKg: string; docDate: string }) {
  const rows = await q<{ lot_id: number; bags: string; cost: string; internal: string }>(
    `with counts as (
       select m.lot_id, coalesce(m.corrects_on, m.doc_date) as counted_on, m.bags, m.cost_piastres, m.internal_piastres
         from internal_moves m join charcoal_lots l on l.id = m.lot_id
        where m.kind = 'Count' and l.grade_id = $1 and l.bag_weight_kg = $2::numeric
          and l.cancelled_on is null and m.doc_date <= $3::date),
     last as (select max(counted_on) as day from counts),
     held as (
       select lot_id, bags, cost_piastres, internal_piastres from counts join last on day = counted_on
       union all
       select c.lot_id, 0, -c.amount_piastres, c.internal_piastres
         from late_costs c join inventory_adjustments a on a.id = c.adjustment_id join last on day = coalesce(a.corrects_on, a.doc_date)
        where not c.returned and c.lot_id in (select lot_id from counts))
     select lot_id, sum(bags)::text as bags, sum(cost_piastres)::text as cost, sum(internal_piastres)::text as internal
       from held group by lot_id having sum(bags) <> 0 order by lot_id desc`,
    [args.gradeId, args.bagKg, args.docDate],
  );
  return rows.map((r) => ({
    lotId: r.lot_id,
    bags: parseScaled(r.bags, 3),
    cost: BigInt(r.cost),
    internal: BigInt(r.internal),
  }));
}

/**
 * The bags, or the kilograms of a sorted grade, that are really in the store. What is missing
 * leaves the oldest lots, and what is found joins the newest one. A count typed again first
 * undoes the one before it, so a typing mistake leaves no profit or loss behind.
 */
export async function countCharcoal(
  q: Q,
  args: { docDate: string; gradeId: number; bagWeightKg: string; counted: string; userId: string; role: Role },
) {
  assertDocumentDate(args.docDate);
  if (args.role !== "Admin") throw new PlantError("FORBIDDEN", "Counting is Admin only.", 403);
  const bagKg = formatKg(parseKg(args.bagWeightKg));
  const counted = parseScaled(args.counted, 3);
  if (counted < 0n) throw new PlantError("INVALID_QTY", "The count cannot be negative.");
  const later = await one<{ d: string | null }>(
    q,
    `select max(d)::text as d from (
       select m.doc_date as d from internal_moves m join charcoal_lots l on l.id = m.lot_id
        where l.grade_id = $1 and l.bag_weight_kg = $2::numeric and m.bags <> 0
       union all select closed_doc_date from charcoal_lots
        where grade_id = $1 and bag_weight_kg = $2::numeric and cancelled_on is null) x`,
    [args.gradeId, bagKg],
  );
  if (later.d && later.d.slice(0, 10) > args.docDate) {
    throw new PlantError(
      "LATER_STOCK",
      `This charcoal already moved on ${later.d.slice(0, 10)}. Count it with that date or later.`,
    );
  }
  const lots = await loadCharcoalLots(q, args.gradeId, bagKg);
  const inBooks = lots.reduce((sum, l) => sum + parseScaled(String(l.bagsRemaining), 3), 0n);
  const difference = counted - inBooks;
  const doc = { docDate: args.docDate, reason: "Recount", userId: args.userId };
  let rest = difference;
  let value = 0n;
  const apply = async (change: LotChange) => {
    await adjustLot(q, doc, change);
    rest -= change.bags;
    value += change.cost;
  };
  for (const held of await lastCountLines(q, { ...args, bagKg })) {
    if (rest > 0n && held.bags < 0n) {
      const size = -held.bags;
      const back = size < rest ? size : rest;
      await apply({
        lotId: held.lotId,
        bags: back,
        cost: shareOfValue(-held.cost, back, size),
        internal: shareOfValue(-held.internal, back, size),
      });
    } else if (rest < 0n && held.bags > 0n) {
      const left = parseScaled(String(lots.find((l) => l.id === held.lotId)?.bagsRemaining ?? 0), 3);
      const most = held.bags < left ? held.bags : left;
      const take = most < -rest ? most : -rest;
      if (take > 0n) await apply(await missingFrom(q, held.lotId, take));
    }
  }
  if (rest < 0n) {
    const oldest = await loadCharcoalLots(q, args.gradeId, bagKg);
    for (const take of consumeCharcoalFifo(oldest, Number(formatScaled(-rest, 3))).lines) {
      await apply(await missingFrom(q, take.lotId, parseScaled(String(take.bags), 3)));
    }
  }
  if (rest > 0n) {
    const newest = await q<{ id: number }>(
      `select id from charcoal_lots where grade_id = $1 and bag_weight_kg = $2::numeric and cancelled_on is null
        order by closed_doc_date desc, id desc limit 1`,
      [args.gradeId, bagKg],
    );
    if (!newest[0]) {
      throw new PlantError("PRICE_NEEDED", "The books never had this charcoal. Type it as bought, with its price.");
    }
    await apply(await foundIn(q, newest[0].id, rest));
  }
  await q(`insert into stock_counts (doc_date, grade_id, bag_weight_kg, counted, created_by) values ($1,$2,$3,$4,$5)`, [
    args.docDate, args.gradeId, bagKg, formatScaled(counted, 3), args.userId,
  ]);
  return { difference: formatScaled(difference, 3), valueDifference: formatCents(value) };
}

export async function postReconciliation(
  q: Q,
  args: {
    docDate: string;
    wallet: Wallet;
    countedCash: string;
    notes: string;
    createdBy: string;
  },
) {
  assertDocumentDate(args.docDate);
  const counted = parseCents(args.countedCash);
  const opening = await walletOpeningBook(q, args.wallet, args.docDate);
  const variance = counted - opening;
  await q(
    `insert into daily_reconciliation
      (doc_date, wallet, opening_book, counted_cash, variance, notes, created_by)
     values ($1,$2,$3,$4,$5,$6,$7)
     on conflict (doc_date, wallet) do update set
       opening_book = excluded.opening_book,
       counted_cash = excluded.counted_cash,
       variance = excluded.variance,
       notes = excluded.notes`,
    [
      args.docDate,
      args.wallet,
      formatCents(opening),
      formatCents(counted),
      formatCents(variance),
      args.notes,
      args.createdBy,
    ],
  );
  return { openingBook: formatCents(opening), variance: formatCents(variance) };
}

export const OWNER_MOVES = ["Took", "PutIn", "Tax"] as const;

/** What each move is called, and the account on the other side of the cash. */
const OWNER_MOVE = {
  Took: { memo: "Owner took money", account: ACCOUNTS.OwnerDrawings },
  PutIn: { memo: "Owner put money in", account: ACCOUNTS.OwnerCapital },
  Tax: { memo: "Income tax paid", account: ACCOUNTS.IncomeTaxPayable },
} as const;

/** Money the owner takes out or puts in, and the income tax he pays. It is never profit or loss. */
export async function postOwnerMove(
  q: Q,
  args: {
    docDate: string;
    direction: (typeof OWNER_MOVES)[number];
    wallet: Wallet;
    amount: string;
    notes: string;
    createdBy: string;
    clientNonce?: string;
  },
) {
  const nonce = args.clientNonce ? requireNonce(args.clientNonce) : undefined;
  if (nonce) {
    const replay = await findNonceId(q, "owner_moves", nonce);
    if (replay != null) return { id: replay };
  }
  assertDocumentDate(args.docDate);
  const amt = parseCents(args.amount);
  if (amt <= 0n) throw new PlantError("INVALID_AMOUNT", "Amount must be greater than zero.");
  const { memo, account } = OWNER_MOVE[args.direction];
  const goesOut = args.direction !== "PutIn";
  const cash = walletAccount(args.wallet);
  if (goesOut) await assertWalletCovers(q, args.wallet, amt);
  const row = await one<{ id: number }>(
    q,
    `insert into owner_moves (doc_date, direction, wallet, amount, notes, client_nonce, created_by)
     values ($1,$2,$3,$4,$5,$6,$7) returning id`,
    [args.docDate, args.direction, args.wallet, formatCents(amt), args.notes, nonce ?? null, args.createdBy],
  );
  await postJournal(q, {
    sourceType: "OwnerMove",
    sourceId: row.id,
    docDate: args.docDate,
    createdBy: args.createdBy,
    memo,
    lines: [
      { account: goesOut ? account : cash, debit: amt, credit: 0n },
      { account: goesOut ? cash : account, debit: 0n, credit: amt },
    ],
  });
  await postTreasury(q, {
    docDate: args.docDate,
    direction: goesOut ? "Outflow" : "Inflow",
    wallet: args.wallet,
    amount: amt,
    sourceType: "OwnerMove",
    sourceId: row.id,
    description: args.notes || memo,
    createdBy: args.createdBy,
  });
  return { id: row.id };
}

export async function walletOpeningBook(q: Q, wallet: Wallet, docDate: string): Promise<Cents> {
  const rows = await q<{ inflow: string; outflow: string }>(
    `select
        coalesce(sum(case when direction = 'Inflow' then amount else 0 end),0) as inflow,
        coalesce(sum(case when direction = 'Outflow' then amount else 0 end),0) as outflow
     from treasury_ledger where wallet = $1 and doc_date < $2`,
    [wallet, docDate],
  );
  const r = rows[0]!;
  return money(r.inflow) - money(r.outflow);
}

export async function accountBalance(q: Q, code: string): Promise<Cents> {
  const rows = await q<{ debit: string; credit: string }>(
    `select coalesce(sum(debit),0) as debit, coalesce(sum(credit),0) as credit
     from journal_lines where account_code = $1`,
    [code],
  );
  const r = rows[0]!;
  return money(r.debit) - money(r.credit);
}
