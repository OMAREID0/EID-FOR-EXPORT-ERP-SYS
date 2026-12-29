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
import { charcoalOf, giveBackMissed } from "./counts.ts";
import { assertDocumentDate } from "./dates.ts";
import { PlantError } from "./errors.ts";
import { consumeCharcoalFifo } from "./fifo.ts";
import { type CostSource, signedLine, undoCounts } from "./late-cost.ts";
import { correctionDay, firstDay, openMonths } from "./periods.ts";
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
 * The books hold `change` more on the evening of a count than he counted, so the count misses as
 * much more, or finds as much less. Below zero it is the other way. `lotId` takes it all to one
 * lot. Returns what the count took: bags that are not there any more cannot be missed.
 */
export async function bagsAtCount(
  q: Q,
  at: { gradeId: number; bagKg: string; day: string; lotId?: number },
  change: bigint,
  source: CostSource & { reason: string },
): Promise<bigint> {
  const fewer = change < 0n;
  const all = fewer ? -change : change;
  let rest = all;
  const least = (a: bigint, b: bigint) => (a < b ? a : b);
  const on = await correctionDay(q, at.day);
  const adjust = (lot: LotChange) =>
    withSetting(q, "app.corrects_on", on.correctsOn ?? "", () =>
      adjustLot(q, { docDate: on.date, reason: "Recount", userId: source.createdBy }, lot),
    );
  // A count takes what is missing from the oldest bags, so the youngest come back first.
  const lines = await q<{ lot: number; off: string; here: string }>(
    `select l.id as lot, sum(a.bags_delta)::text as off, l.bags_remaining::text as here
       from inventory_adjustments a join charcoal_lots l on l.id = a.lot_id
      where l.grade_id = $1 and l.bag_weight_kg = $2::numeric and l.cancelled_on is null and a.reversed_on is null
        and coalesce(a.corrects_on, a.doc_date) = $3::date and ($4::int is null or l.id = $4)
      group by l.id having sum(a.bags_delta) <> 0 order by l.closed_doc_date desc, l.id desc`,
    [at.gradeId, at.bagKg, at.day, at.lotId ?? null],
  );
  for (const line of lines) {
    const off = parseScaled(line.off, 3);
    if (off < 0n !== fewer) continue;
    const size = fewer ? -off : off;
    const here = parseScaled(line.here, 3);
    const part = least(rest, fewer ? size : least(size, here));
    if (part === 0n) continue;
    if (fewer || size <= here) {
      await undoCounts(q, [line.lot], source, at.day);
      if (size > part) await adjust(await (fewer ? missingFrom : foundIn)(q, line.lot, size - part));
    } else {
      // Some of the bags that it found were sold since.
      await adjust(await missingFrom(q, line.lot, part));
    }
    rest -= part;
  }
  const lots = await q<{ id: number; here: string; there: boolean }>(
    `select id, bags_remaining::text as here, closed_doc_date <= $3::date as there from charcoal_lots
      where grade_id = $1 and bag_weight_kg = $2::numeric and cancelled_on is null and ($4::int is null or id = $4)
      order by closed_doc_date > $3::date, closed_doc_date, id`,
    [at.gradeId, at.bagKg, at.day, at.lotId ?? null],
  );
  // Found bags join the newest that were there on that day.
  const newest = lots.filter((l) => l.there).at(-1) ?? lots[0];
  if (fewer && newest && rest > 0n) {
    await adjust(await foundIn(q, newest.id, rest));
    rest = 0n;
  }
  // Newer ones stand in for bags of that day that the books sold since.
  for (const lot of fewer ? [] : lots) {
    const part = least(rest, parseScaled(lot.here, 3));
    if (part > 0n) await adjust(await missingFrom(q, lot.id, part));
    rest -= part;
  }
  return fewer ? rest - all : all - rest;
}

/** The lots that a document can take its bags from, with what a count gives back for it. Oldest first. */
export async function lotsFor(q: Q, of: { docDate: string; createdBy: string; gradeId: number; bagKg: string; need: string }) {
  await giveBackMissed(q, charcoalOf(of.gradeId, of.bagKg), of);
  const lots = await loadCharcoalLots(q, of.gradeId, of.bagKg);
  return { lots, have: lots.reduce((sum, l) => sum + parseScaled(String(l.bagsRemaining), 3), 0n) };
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

export const OWNER_MOVES = ["Took", "PutIn", "Tax"] as const;

/** What each move is called, and the account on the other side of the cash. */
const OWNER_MOVE = {
  Took: { memo: "Owner took money", account: ACCOUNTS.OwnerDrawings },
  PutIn: { memo: "Owner put money in", account: ACCOUNTS.OwnerCapital },
  Tax: { memo: "Income tax paid", account: ACCOUNTS.IncomeTaxPayable },
} as const;

/** The year before `day`, when its last tax payment can be typed: the books hold all of it, and it is closed. */
export async function taxYearToEnd(q: Q, day: string): Promise<number | null> {
  const year = Number(day.slice(0, 4)) - 1;
  const first = await firstDay(q);
  const [open] = await openMonths(q, day);
  return first && first <= `${year}-01-31` && (!open || open.from > `${year}-12-31`) ? year : null;
}

/**
 * The real tax of a year is known with its last payment. What its estimate was too high or too low
 * is tax of that year: it stands with the corrections, outside the percent of this month. The
 * months of this year keep their own estimate.
 */
async function endTaxYear(q: Q, move: { sourceType: string; sourceId: number; docDate: string; createdBy: string }) {
  const year = await taxYearToEnd(q, move.docDate);
  if (year == null) throw new PlantError("VALIDATION", "A last payment is for a year that the books hold from its start, after its December is closed.");
  const { since } = await one<{ since: string }>(
    q,
    `select coalesce(sum(l.credit - l.debit), 0)::text as since from journal_lines l join journal_entries e on e.id = l.entry_id
      where l.account_code = $1 and e.source_type = 'IncomeTax' and e.doc_date > $2::date`,
    [ACCOUNTS.IncomeTaxPayable, `${year}-12-31`],
  );
  const left = -(await accountBalance(q, ACCOUNTS.IncomeTaxPayable)) - money(since);
  if (left === 0n) return;
  await withSetting(q, "app.corrects_on", `${year}-12-31`, () =>
    postJournal(q, {
      ...move,
      repeatable: true,
      memo: `Income tax of ${year}: the estimate was too ${left > 0n ? "high" : "low"}`,
      lines: [signedLine(ACCOUNTS.IncomeTaxPayable, left), signedLine(ACCOUNTS.IncomeTax, -left)],
    }),
  );
}

/**
 * Money the owner takes out or puts in, and the income tax he pays. It is never profit or loss, so
 * tax above what the closed months estimated would be in no profit at all: `over` says how much.
 */
export async function postOwnerMove(
  q: Q,
  args: {
    docDate: string;
    direction: (typeof OWNER_MOVES)[number];
    wallet: Wallet;
    amount: string;
    notes: string;
    /** A tax payment that ends the year before. */
    lastOfYear?: boolean;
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
  const lastOfYear = args.direction === "Tax" && Boolean(args.lastOfYear);
  const over = args.direction === "Tax" && !lastOfYear ? amt + (await accountBalance(q, account)) : 0n;
  const row = await one<{ id: number }>(
    q,
    `insert into owner_moves (doc_date, direction, wallet, amount, notes, client_nonce, created_by, last_of_year)
     values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
    [args.docDate, args.direction, args.wallet, formatCents(amt), args.notes, nonce ?? null, args.createdBy, lastOfYear],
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
  if (lastOfYear) await endTaxYear(q, { sourceType: "OwnerMove", sourceId: row.id, docDate: args.docDate, createdBy: args.createdBy });
  const above = over > 0n ? formatCents(over < amt ? over : amt) : null;
  return { id: row.id, over: above && { amount: above, canEnd: (await taxYearToEnd(q, args.docDate)) != null } };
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
