import {
  type Cents,
  allocateByWeight,
  formatCents,
  parseCents,
} from "./decimal.ts";
import { countedSince, expenseCost, loadContainer, oneCost } from "./container-books.ts";
import { assertDocumentDate } from "./dates.ts";
import { PlantError } from "./errors.ts";
import {
  formatLaborTargets,
  KILN_LINES,
  LABOR_KINDS,
  type LaborKind,
  type LaborTarget,
  NEEDS_ID,
  parseLaborTargets,
} from "./labor-targets.ts";
import { signedLine } from "./late-cost.ts";
import { correctionDay } from "./periods.ts";
import { spreadSortingWages } from "./posting-sort.ts";
import {
  ACCOUNTS,
  type Attendance,
  type PaymentMethod,
  isCashMethod,
  paymentWallet,
} from "./types.ts";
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
  requireNonce,
  withSetting,
} from "./posting-core.ts";

/* ─────────────── what a day's pay was spent on ─────────────── */

type ShareTarget = Exclude<LaborKind, "Line">;
export type LaborShare = { target: ShareTarget; id: number | null; amount: string };
type Share = { target: ShareTarget; id: number | null; amount: Cents };

function checkTargets(targets: LaborTarget[]): LaborTarget[] {
  const list = targets.length ? targets : [{ kind: "General" as const }];
  for (const t of list) {
    if (!LABOR_KINDS.includes(t.kind)) throw new PlantError("VALIDATION", "Unknown work.");
    if (NEEDS_ID.includes(t.kind) && !t.id) {
      throw new PlantError("VALIDATION", "Choose the kiln, the line or the container.");
    }
  }
  const seen = new Set(list.map((t) => formatLaborTargets([t])));
  if (seen.size !== list.length) {
    throw new PlantError("VALIDATION", "The same work is chosen twice.");
  }
  return list;
}

const shareKey = (target: ShareTarget, id: number | null) => `${target}:${id ?? ""}`;

class Shares {
  private readonly map = new Map<string, Share>();

  add(target: ShareTarget, id: number | null, amount: Cents) {
    const key = shareKey(target, id);
    const held = this.map.get(key);
    if (held) held.amount += amount;
    else this.map.set(key, { target, id, amount });
  }

  get(target: ShareTarget, id: number | null): Cents {
    return this.map.get(shareKey(target, id))?.amount ?? 0n;
  }

  /** Works on a copy, so the list can change while it is read. */
  list(): Share[] {
    return [...this.map.values()].map((share) => ({ ...share }));
  }
}

function kilnsOfLine(line: number) {
  const range = KILN_LINES[line];
  if (!range) throw new PlantError("VALIDATION", "Unknown line.");
  return range;
}

/** Runs of the line that were open on that day. A run closed on the day itself counts. */
async function runsOfLine(q: Q, line: number, docDate: string, without?: number): Promise<number[]> {
  const range = kilnsOfLine(line);
  const rows = await q<{ id: number }>(
    `select id from production_batches
      where chamber_id between $1 and $2
        and start_doc_date <= $3::date
        and ((status <> 'Closed' and not reopened) or end_doc_date >= $3::date)
        and id is distinct from $4::int
      order by chamber_id, id`,
    [range.first, range.last, docDate, without ?? null],
  );
  return rows.map((r) => Number(r.id));
}

/** The pay split equally over the chosen work, before looking at what is already closed. */
type Wanted = {
  shares: Shares;
  /** What each run gets as one of its line, for every line that was chosen. A kiln can also be work of its own. */
  lines: Map<number, Cents>[];
};

async function wantedShares(
  q: Q,
  { targets, docDate, pay, without, coming = [] }: {
    targets: LaborTarget[];
    docDate: string;
    pay: Cents;
    /** A run that is being taken away. */
    without?: number;
    /** Kilns that are filled later on the same page of the day. */
    coming?: number[];
  },
): Promise<Wanted> {
  const out = new Shares();
  const lines: Map<number, Cents>[] = [];
  const parts = allocateByWeight(targets.map(() => 1n), pay);
  for (const [i, t] of targets.entries()) {
    const part = parts[i]!;
    if (t.kind === "Line") {
      const runs = await runsOfLine(q, t.id!, docDate, without);
      const { first, last } = kilnsOfLine(t.id!);
      const later = coming.filter((kiln) => kiln >= first && kiln <= last);
      const each = allocateByWeight([...runs, ...later].map(() => 1n), part);
      for (const [n, run] of runs.entries()) out.add("Kiln", run, each[n]!);
      // What belongs to kilns that are still empty waits in factory expense until they start.
      out.add("General", null, part - each.slice(0, runs.length).reduce((sum, share) => sum + share, 0n));
      lines.push(new Map(runs.map((run, n) => [run, each[n]!])));
    } else if (t.kind === "Kiln" || t.kind === "Container") {
      out.add(t.kind, t.id!, part);
    } else {
      out.add(t.kind, null, part);
    }
  }
  return { shares: out, lines };
}

async function isClosedRun(q: Q, id: number): Promise<boolean> {
  const rows = await q<{ status: string }>(`select status from production_batches where id = $1`, [id]);
  if (!rows[0]) throw new PlantError("NOT_FOUND", "Kiln run not found.", 404);
  return rows[0].status === "Closed";
}

/**
 * A closed run keeps the wages it already has. What the new pay adds to it goes to Factory expense.
 * What it has too much comes off the other kilns of its line first: taken off Factory expense it
 * would look like a profit.
 */
async function keepClosedShares(q: Q, { shares: wanted, lines }: Wanted, held: Shares, sameWork: boolean): Promise<Shares> {
  const out = new Shares();
  const tooMuch = new Map<number, Cents>();
  const both = new Map<string, Share>();
  for (const share of [...held.list(), ...wanted.list()]) both.set(shareKey(share.target, share.id), share);
  for (const { target, id } of both.values()) {
    const now = held.get(target, id);
    const next = wanted.get(target, id);
    const chosen = wanted.list().some((s) => s.target === target && s.id === id);
    if (target === "Kiln" && (await isClosedRun(q, id!))) {
      if (now !== 0n && !chosen && !sameWork) {
        throw new PlantError(
          "IMMUTABLE",
          `Kiln run ${id} is closed, so this wage cannot be moved off it. Reopen the run first.`,
        );
      }
      if (now !== 0n) out.add(target, id, now);
      out.add("General", null, next - now);
      if (chosen && now > next) tooMuch.set(id!, now - next);
    } else {
      out.add(target, id, next);
    }
  }
  for (const line of lines) {
    const over = [...line.keys()].reduce((sum, run) => sum + (tooMuch.get(run) ?? 0n), 0n);
    if (over === 0n) continue;
    const open: [run: number, part: Cents][] = [];
    for (const [run, part] of line) if (!(await isClosedRun(q, run))) open.push([run, part]);
    const room = open.reduce((sum, [, part]) => sum + part, 0n);
    const left = allocateByWeight(open.map(() => 1n), room > over ? room - over : 0n);
    for (const [n, [run, part]] of open.entries()) out.add("Kiln", run, left[n]! - part);
    out.add("General", null, room > over ? over : room);
  }
  return out;
}

function shareLine(share: Share, delta: Cents): JournalLine {
  const debit = delta > 0n ? delta : 0n;
  const credit = delta < 0n ? -delta : 0n;
  if (share.target === "Kiln") {
    return { account: ACCOUNTS.WIP, debit, credit, memo: `Kiln run ${share.id}` };
  }
  return {
    account: ACCOUNTS.LaborPeriod,
    debit,
    credit,
    memo: share.target,
    center: share.target === "General" ? "Factory" : "Trading",
  };
}

async function moveKilnWage(
  q: Q,
  args: { logId: number; batchId: number; from: Cents; to: Cents; docDate: string; createdBy: string },
) {
  if (args.to === 0n) {
    await q(`delete from batch_direct_costs where source_type = 'Labor' and source_id = $1 and batch_id = $2`, [
      args.logId,
      args.batchId,
    ]);
  } else if (args.from === 0n) {
    await q(
      `insert into batch_direct_costs
        (batch_id, category_id, amount, payment_method, doc_date, description, source_type, source_id, created_by)
       values ($1, (select id from expense_categories where code = 'Other' limit 1),
               $2, 'Wages', $3, 'Wages', 'Labor', $4, $5)`,
      [args.batchId, formatCents(args.to), args.docDate, args.logId, args.createdBy],
    );
  } else {
    await q(
      `update batch_direct_costs set amount = $3
        where source_type = 'Labor' and source_id = $1 and batch_id = $2`,
      [args.logId, args.batchId, formatCents(args.to)],
    );
  }
  await q(`update production_batches set total_direct_cost = total_direct_cost + $2::numeric where id = $1`, [
    args.batchId,
    formatCents(args.to - args.from),
  ]);
}

/**
 * The wage as a cost of its container. Returns the balance account it waits in. When the container
 * has its invoice, the change goes on to the profit at once.
 */
async function moveContainerWage(
  q: Q,
  args: { logId: number; shipmentId: number; to: Cents; docDate: string; entryDate: string; createdBy: string },
): Promise<string> {
  const box = await loadContainer(q, args.shipmentId);
  if (box.status === "Void") {
    throw new PlantError("IMMUTABLE", "This container was cancelled. Choose other work for this wage.");
  }
  const held = await q<{ id: number }>(
    `select id from export_container_costs where labor_log_id = $1 and shipment_id = $2 and reversed_on is null`,
    [args.logId, args.shipmentId],
  );
  const { id } = held[0] ?? (await one<{ id: number }>(
    q,
    `insert into export_container_costs
      (shipment_id, kind, doc_date, amount, payment_method, notes, created_by, labor_log_id, asset_account)
     values ($1,'Labor',$2,$3,'Wages','',$4,$5,$6) returning id`,
    [
      args.shipmentId, args.docDate, formatCents(args.to), args.createdBy, args.logId, ACCOUNTS.ContainersNotInvoiced,
    ],
  ));
  const cost = await oneCost(q, id);
  await expenseCost(q, cost, countedSince(box), { docDate: args.entryDate, createdBy: args.createdBy, amount: args.to });
  if (args.to === 0n) {
    await q(`update export_container_costs set reversed_on = $2 where id = $1`, [id, args.entryDate]);
  } else {
    await q(`update export_container_costs set amount = $2 where id = $1`, [id, formatCents(args.to)]);
  }
  return cost.account;
}

/** Write the shares of one day and post what changed. Returns the shares that hold money. */
async function applyShares(
  q: Q,
  args: {
    logId: number;
    docDate: string;
    /** The day of the ledger entry. Later than the work when the month of the work is closed. */
    entryDate: string;
    createdBy: string;
    held: Shares;
    next: Shares;
    isNew: boolean;
  },
): Promise<Share[]> {
  const all = new Map<string, Share>();
  for (const share of [...args.held.list(), ...args.next.list()]) all.set(shareKey(share.target, share.id), share);
  const lines: JournalLine[] = [];
  let owed = 0n;
  for (const share of all.values()) {
    const from = args.held.get(share.target, share.id);
    const to = args.next.get(share.target, share.id);
    if (from === to) continue;
    owed += to - from;
    const move = { logId: args.logId, from, to, docDate: args.docDate, createdBy: args.createdBy };
    if (share.target === "Container") {
      const account = await moveContainerWage(q, { ...move, entryDate: args.entryDate, shipmentId: share.id! });
      lines.push(signedLine(account, to - from, `Container ${share.id}`));
      continue;
    }
    lines.push(shareLine(share, to - from));
    if (share.target === "Kiln") await moveKilnWage(q, { ...move, batchId: share.id! });
  }
  if (owed !== 0n) {
    lines.push({
      account: ACCOUNTS.WagesPayable,
      debit: owed < 0n ? -owed : 0n,
      credit: owed > 0n ? owed : 0n,
    });
  }
  const kept = args.next.list().filter((share) => share.amount !== 0n);
  await q(`delete from labor_shares where log_id = $1`, [args.logId]);
  for (const share of kept) {
    await q(
      `insert into labor_shares (log_id, target, batch_id, shipment_id, amount) values ($1,$2,$3,$4,$5)`,
      [
        args.logId,
        share.target,
        share.target === "Kiln" ? share.id : null,
        share.target === "Container" ? share.id : null,
        formatCents(share.amount),
      ],
    );
  }
  if (lines.length) {
    await postJournal(q, {
      sourceType: args.isNew ? "LaborAccrual" : "LaborChange",
      repeatable: !args.isNew,
      sourceId: args.logId,
      docDate: args.entryDate,
      createdBy: args.createdBy,
      memo: args.isNew ? "Daily labor" : "Daily labor changed",
      lines,
    });
  }
  return kept;
}

async function heldShares(q: Q, logId: number): Promise<Shares> {
  const rows = await q<{ target: ShareTarget; batch_id: number | null; shipment_id: number | null; amount: string }>(
    `select target, batch_id, shipment_id, amount::text as amount from labor_shares where log_id = $1 order by id`,
    [logId],
  );
  const out = new Shares();
  for (const r of rows) out.add(r.target, r.batch_id ?? r.shipment_id, money(r.amount));
  return out;
}

function halfPay(base: Cents): Cents {
  return base / 2n + (base % 2n);
}

const sortingPart = (shares: Shares) => shares.get("Sorting", null);

/**
 * Wages typed on a line before its kilns were started went to factory expense. When the kilns
 * start, the days from then on are shared again, so the order of typing does not matter.
 * Days of closed months are left alone, unless they are on the run that is taken away.
 */
export async function shareLineWages(q: Q, args: { from: string; createdBy: string; without?: number }) {
  const days = await q<{ id: number; doc_date: string; targets: string; pay: string }>(
    `select l.id, l.doc_date::text as doc_date, l.targets, l.computed_pay::text as pay
       from daily_labor_logs l
      where l.doc_date >= $1::date and l.targets like '%Line:%'
        and (not exists (select 1 from fiscal_periods p
                          where l.doc_date between p.start_date and p.end_date and p.status <> 'Open')
             or exists (select 1 from labor_shares s where s.log_id = l.id and s.batch_id = $2::int))
      order by l.doc_date, l.id`,
    [args.from, args.without ?? null],
  );
  for (const day of days) {
    const docDate = day.doc_date.slice(0, 10);
    const held = await heldShares(q, day.id);
    const wanted = await wantedShares(q, {
      targets: parseLaborTargets(day.targets), docDate, pay: money(day.pay), without: args.without,
    });
    const next = await keepClosedShares(q, wanted, held, true);
    const entry = await correctionDay(q, docDate);
    await withSetting(q, "app.corrects_on", entry.correctsOn ?? "", () =>
      applyShares(q, {
        logId: day.id, docDate, entryDate: entry.date, createdBy: args.createdBy, held, next, isNew: false,
      }),
    );
  }
}

/** One row per worker per day. Typing the day again replaces it, and posts only the change. */
export async function postLaborLog(
  q: Q,
  args: {
    docDate: string;
    workerId: number;
    attendance: Attendance;
    /** Adds the worker's night rate to the day. */
    nightShift?: boolean;
    /** The rates of this day only. Left out: the ones it was typed with, or the worker's own. */
    dayRate?: string;
    nightRate?: string;
    bonus?: string;
    deduction?: string;
    /** What the worker did. Left out: as typed before, or general work. */
    targets?: LaborTarget[];
    /** Kilns that are filled later on the same page. They get their part of a line's pay then. */
    coming?: number[];
    notes: string;
    createdBy: string;
  },
) {
  assertDocumentDate(args.docDate);
  const worker = await one<{
    base_daily_rate: string;
    night_rate: string;
    default_bonus: string;
    is_active: boolean;
  }>(
    q,
    `select base_daily_rate, night_rate, coalesce(default_bonus,0) as default_bonus, is_active
       from workers where id = $1`,
    [args.workerId],
  );
  const existing = (
    await q<{
      id: number;
      attendance: Attendance;
      night_shift: boolean;
      day_rate: string;
      night_rate: string;
      bonus: string;
      deduction: string;
      targets: string;
    }>(
      `select id, attendance, night_shift, day_rate, night_rate, bonus, deduction, targets
         from daily_labor_logs where doc_date = $1 and worker_id = $2`,
      [args.docDate, args.workerId],
    )
  )[0];
  if (!worker.is_active && !existing) throw new PlantError("INACTIVE", "Worker is inactive.");

  const night = args.nightShift ?? existing?.night_shift ?? false;
  // A raise must not change a day that was already typed, so every day keeps its own rates.
  const dayRate = parseCents(args.dayRate ?? existing?.day_rate ?? worker.base_daily_rate);
  const usualNight = existing && money(existing.night_rate) > 0n ? existing.night_rate : worker.night_rate;
  const nightRate = parseCents(args.nightRate ?? usualNight);
  if (dayRate < 0n || nightRate < 0n) throw new PlantError("INVALID_AMOUNT", "Rates cannot be negative.");
  const day = args.attendance === "Full" ? dayRate : args.attendance === "Half" ? halfPay(dayRate) : 0n;
  const earned = day + (night ? nightRate : 0n);
  // The usual bonus is for coming to work. One that is typed always counts.
  const usualBonus = existing && existing.attendance !== "Absent" ? existing.bonus : worker.default_bonus;
  const bonus = parseCents(args.bonus ?? (args.attendance === "Absent" ? "0" : usualBonus));
  const deduction = parseCents(args.deduction ?? existing?.deduction ?? "0");
  const pay = earned + bonus - deduction;
  if (pay < 0n) throw new PlantError("NEGATIVE_PAY", "Computed pay cannot be negative.");

  const targets = checkTargets(args.targets ?? parseLaborTargets(existing?.targets ?? ""));
  const held = existing ? await heldShares(q, existing.id) : new Shares();
  const sameWork = existing != null && formatLaborTargets(targets) === existing.targets;
  const wanted = await wantedShares(q, { targets, docDate: args.docDate, pay, coming: args.coming });
  const next = await keepClosedShares(q, wanted, held, sameWork);
  // A new day cannot be added to a closed month. A day that is there can still be put right.
  const entry = existing ? await correctionDay(q, args.docDate) : { date: args.docDate, correctsOn: null };
  const kilns = targets.filter((t) => t.kind === "Kiln");
  const values = [
    args.attendance,
    night,
    formatCents(earned),
    formatCents(bonus),
    formatCents(deduction),
    formatCents(pay),
    kilns.length === 1 ? kilns[0]!.id! : null,
    formatLaborTargets(targets),
    args.notes,
    formatCents(dayRate),
    night ? formatCents(nightRate) : "0.00",
  ];
  let logId = existing?.id;
  if (logId === undefined) {
    const row = await one<{ id: number }>(
      q,
      `insert into daily_labor_logs
        (attendance, night_shift, earned_rate, bonus, deduction, computed_pay, batch_id, targets, notes,
         day_rate, night_rate, doc_date, worker_id, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) returning id`,
      [...values, args.docDate, args.workerId, args.createdBy],
    );
    logId = row.id;
  } else {
    await q(
      `update daily_labor_logs
          set attendance = $1, night_shift = $2, earned_rate = $3, bonus = $4, deduction = $5,
              computed_pay = $6, batch_id = $7, targets = $8, notes = $9, day_rate = $10, night_rate = $11
        where id = $12`,
      [...values, logId],
    );
  }
  const log = { logId, docDate: args.docDate, entryDate: entry.date, createdBy: args.createdBy };
  const shares = await withSetting(q, "app.corrects_on", entry.correctsOn ?? "", async () => {
    const kept = await applyShares(q, { ...log, held, next, isNew: !existing });
    if (sortingPart(held) !== sortingPart(next)) await spreadSortingWages(q, log);
    return kept;
  });
  return {
    id: logId,
    computedPay: formatCents(pay),
    shares: shares.map((s): LaborShare => ({ target: s.target, id: s.id, amount: formatCents(s.amount) })),
  };
}

/** A cancelled container gives its wages back to Trading. They stay owed or paid as they were. */
export async function releaseContainerWages(q: Q, shipmentId: number) {
  await q(
    `update daily_labor_logs
        set targets = array_to_string(
              array_replace(string_to_array(targets, ','), 'Container:' || $1::int::text, 'Trading'), ',')
      where id in (select log_id from labor_shares where shipment_id = $1::int)`,
    [shipmentId],
  );
  await q(`update labor_shares set target = 'Trading', shipment_id = null where shipment_id = $1`, [shipmentId]);
}

/* ─────────────── paying wages ─────────────── */

/** Wages still accrued for this worker. Credit opening plus labor, minus payouts. */
export async function workerWagesAccrued(q: Q, workerId: number): Promise<Cents> {
  return money((await workerBalances(q, workerId))[0]?.balance);
}

/** What is owed to each worker. Below zero he has an advance. */
export async function workerBalances(q: Q, workerId?: number): Promise<{ id: number; name: string; balance: string }[]> {
  return q(
    `select w.id, w.name,
            ((select coalesce(sum(case direction when 'Credit' then amount else -amount end), 0) from opening_balances
               where party_type = 'Worker' and party_id = w.id and reversed_on is null)
           + (select coalesce(sum(computed_pay), 0) from daily_labor_logs where worker_id = w.id)
           - (select coalesce(sum(amount), 0) from payroll_payouts where worker_id = w.id and reversed_on is null)
            )::numeric(18,2)::text as balance
       from workers w where $1::int is null or w.id = $1 order by w.name`,
    [workerId ?? null],
  );
}

export async function postPayroll(
  q: Q,
  args: {
    periodFrom: string;
    periodTo: string;
    workerId: number;
    amount: string;
    paymentMethod: PaymentMethod;
    docDate: string;
    createdBy: string;
    clientNonce?: string;
    /** Money given before it is earned. The next wages pay it back. */
    advance?: boolean;
  },
) {
  const nonce = args.clientNonce ? requireNonce(args.clientNonce) : undefined;
  if (nonce) {
    const replay = await findNonceId(q, "payroll_payouts", nonce);
    if (replay != null) return { id: replay };
  }
  assertDocumentDate(args.docDate);
  const amt = parseCents(args.amount);
  if (amt <= 0n) throw new PlantError("INVALID_AMOUNT", "Amount must be greater than zero.");
  if (!isCashMethod(args.paymentMethod)) {
    throw new PlantError("INVALID_METHOD", "Pay wages from a cash box or a bank.");
  }
  const accrued = await workerWagesAccrued(q, args.workerId);
  if (amt > accrued && !args.advance) {
    throw new PlantError(
      "INSUFFICIENT_WAGES",
      "This is more than the worker is owed. Mark it as an advance to pay it anyway.",
    );
  }
  await assertWalletCovers(q, paymentWallet(args.paymentMethod)!, amt);
  const row = await one<{ id: number }>(
    q,
    `insert into payroll_payouts
      (period_from, period_to, worker_id, amount, payment_method, doc_date, created_by, client_nonce, is_advance)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
    [
      args.periodFrom,
      args.periodTo,
      args.workerId,
      formatCents(amt),
      args.paymentMethod,
      args.docDate,
      args.createdBy,
      nonce ?? null,
      amt > accrued,
    ],
  );
  const cb = cashBankLines(args.paymentMethod, amt, "pay");
  await postJournal(q, {
    sourceType: "Payroll",
    sourceId: row.id,
    docDate: args.docDate,
    createdBy: args.createdBy,
    memo: "Payroll payout",
    lines: [{ account: ACCOUNTS.WagesPayable, debit: amt, credit: 0n }, ...cb.lines],
  });
  if (cb.wallet) {
    await postTreasury(q, {
      docDate: args.docDate,
      direction: "Outflow",
      wallet: cb.wallet,
      amount: amt,
      sourceType: "Payroll",
      sourceId: row.id,
      description: "Payroll payout",
      createdBy: args.createdBy,
    });
  }
  return { id: row.id };
}
