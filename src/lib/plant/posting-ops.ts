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

/**
 * Whether the store was counted on this day or later, and the count found a difference. Goods typed
 * only now were in that count, so they are in the books twice until the next one.
 */
export async function storeWasCounted(
  q: Q,
  docDate: string,
  what: { gradeId: number; bagWeightKg: string } | { itemId: number },
): Promise<boolean> {
  const counts = await ("itemId" in what
    ? q(`select 1 from packing_moves where item_id = $1 and kind = 'Count' and doc_date >= $2 limit 1`, [what.itemId, docDate])
    : q(
        `select 1 from inventory_adjustments a join charcoal_lots l on l.id = a.lot_id
          where l.grade_id = $1 and l.bag_weight_kg = $2 and a.doc_date >= $3 and a.reversed_on is null limit 1`,
        [what.gradeId, what.bagWeightKg, docDate],
      ));
  return counts.length > 0;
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
 * Fewer bags came than were typed, so a count missed bags that never were there. They go first,
 * the earliest count first, and the store stays as he counted it. Returns how many. For wood it
 * is neverCame.
 */
export async function bagsNeverCame(
  q: Q,
  lotId: number,
  less: bigint,
  source: CostSource & { reason: string },
): Promise<bigint> {
  if (less <= 0n) return 0n;
  const days = await q<{ day: string }>(
    `select doc_date::text as day from inventory_adjustments where lot_id = $1 and reversed_on is null
      group by doc_date having sum(bags_delta) < 0 order by doc_date`,
    [lotId],
  );
  const inStore = async () => parseScaled((await loadHeld(q, lotId)).remaining, 3);
  let need = less;
  for (const { day } of days) {
    const before = await inStore();
    await undoCounts(q, [lotId], source, day);
    need -= (await inStore()) - before;
    if (need < 0n) {
      // The rest of them is still missing on that day.
      const on = await correctionDay(q, day.slice(0, 10));
      const doc = { docDate: on.date, reason: "Recount", userId: source.createdBy };
      const rest = await missingFrom(q, lotId, -need);
      await withSetting(q, "app.corrects_on", on.correctsOn ?? "", () => adjustLot(q, doc, rest));
      need = 0n;
    }
    if (need === 0n) break;
  }
  return less - need;
}

/** What the last count of this charcoal still holds in each lot, at its cost of today. See undoLastCount for wood. */
async function lastCountLines(q: Q, args: { gradeId: number; bagKg: string; docDate: string }) {
  const rows = await q<{ lot_id: number; bags: string; cost: string; internal: string }>(
    `with counts as (
       select m.lot_id, m.doc_date, m.bags, m.cost_piastres, m.internal_piastres
         from internal_moves m join charcoal_lots l on l.id = m.lot_id
        where m.kind = 'Count' and l.grade_id = $1 and l.bag_weight_kg = $2::numeric
          and l.cancelled_on is null and m.doc_date <= $3::date),
     last as (select max(doc_date) as day from counts),
     held as (
       select lot_id, bags, cost_piastres, internal_piastres from counts join last on day = doc_date
       union all
       select c.lot_id, 0, -c.amount_piastres, c.internal_piastres
         from late_costs c join inventory_adjustments a on a.id = c.adjustment_id join last on day = a.doc_date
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
