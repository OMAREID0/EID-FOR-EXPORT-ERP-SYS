import {
  type Cents,
  bagsTimesPrice,
  bagsToTons,
  formatCents,
  formatKg,
  formatRate6,
  formatTons,
  parseCents,
  parseKg,
  parseTons,
  tonsTimesPrice,
} from "./decimal.ts";
import { PlantError } from "./errors.ts";
import { consumeCharcoalFifo } from "./fifo.ts";
import {
  ACCOUNTS,
  ATTENDANCE_FACTOR,
  type Attendance,
  type Direction,
  type PaymentMethod,
  type Role,
  type Wallet,
  EXPORT_EXPENSE_CODES,
  paymentWallet,
  walletAccount,
} from "./types.ts";
import {
  type JournalLine,
  type Q,
  asInt,
  asStr,
  audit,
  cashBankLines,
  findNonceId,
  kg,
  money,
  one,
  postJournal,
  postTreasury,
  rate6,
  requireNonce,
  tons,
} from "./posting-core.ts";
import { applyCharcoalTakes, loadCharcoalLots } from "./posting-sales.ts";

/* ─────────────── labor ─────────────── */

export async function postLaborLog(
  q: Q,
  args: {
    docDate: string;
    workerId: number;
    attendance: Attendance;
    bonus: string | undefined;
    deduction: string | undefined;
    chamberId: number | null;
    batchId: number | null;
    notes: string;
    createdBy: string;
  },
) {
  const worker = await one<{ base_daily_rate: string; default_bonus: string; is_active: boolean }>(
    q,
    `select base_daily_rate, coalesce(default_bonus,0) as default_bonus, is_active from workers where id = $1`,
    [args.workerId],
  );
  if (!worker.is_active) throw new PlantError("INACTIVE", "Worker is inactive.");
  const factor = args.attendance === "Full" ? 1n : args.attendance === "Half" ? 1n : 0n;
  const base = money(worker.base_daily_rate);
  const earned =
    args.attendance === "Full" ? base : args.attendance === "Half" ? roundHalfPay(base) : 0n;
  void factor;
  void ATTENDANCE_FACTOR;
  const existing = (
    await q<{ id: number; computed_pay: string; batch_id: number | null; bonus: string }>(
      `select id, computed_pay, batch_id, bonus from daily_labor_logs where doc_date = $1 and worker_id = $2`,
      [args.docDate, args.workerId],
    )
  )[0];

  const bonus = parseCents(args.bonus ?? existing?.bonus ?? worker.default_bonus ?? "0");
  const deduction = parseCents(args.deduction ?? "0");
  const pay = earned + bonus - deduction;
  if (pay < 0n) throw new PlantError("NEGATIVE_PAY", "Computed pay cannot be negative.");

  const batchId = args.batchId ?? existing?.batch_id ?? null;
  let allocateWip = false;
  if (batchId) {
    const b = await q<{ status: string }>(`select status from production_batches where id = $1`, [
      batchId,
    ]);
    if (!b[0]) throw new PlantError("NOT_FOUND", "Batch not found.", 404);
    allocateWip = b[0].status !== "Closed";
  }

  const drAccount = allocateWip ? ACCOUNTS.WIP : ACCOUNTS.LaborPeriod;

  if (!existing) {
    const row = await one<{ id: number }>(
      q,
      `insert into daily_labor_logs
        (doc_date, worker_id, attendance, earned_rate, bonus, deduction, computed_pay,
         chamber_id, batch_id, notes, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`,
      [
        args.docDate,
        args.workerId,
        args.attendance,
        formatCents(earned),
        formatCents(bonus),
        formatCents(deduction),
        formatCents(pay),
        args.chamberId,
        batchId,
        args.notes,
        args.createdBy,
      ],
    );
    if (pay > 0n) {
      await postJournal(q, {
        sourceType: "LaborAccrual",
        sourceId: row.id,
        docDate: args.docDate,
        createdBy: args.createdBy,
        memo: "Daily labor",
        lines: [
          { account: drAccount, debit: pay, credit: 0n },
          { account: ACCOUNTS.WagesPayable, debit: 0n, credit: pay },
        ],
      });
      if (allocateWip && batchId) {
        await q(
          `insert into batch_direct_costs
            (batch_id, category_id, amount, payment_method, doc_date, description, source_type, source_id, created_by)
           values ($1, (select id from expense_categories where code = 'Other' limit 1),
                   $2, 'CreditOnAccount', $3, 'Labor allocated to batch', 'Labor', $4, $5)`,
          [batchId, formatCents(pay), args.docDate, row.id, args.createdBy],
        );
        await q(
          `update production_batches set total_direct_cost = total_direct_cost + $2::numeric where id = $1`,
          [batchId, formatCents(pay)],
        );
      }
    }
    return { id: row.id, computedPay: formatCents(pay) };
  }

  const oldPay = money(existing.computed_pay);
  const delta = pay - oldPay;
  await q(
    `update daily_labor_logs
        set attendance = $2, earned_rate = $3, bonus = $4, deduction = $5, computed_pay = $6,
            chamber_id = $7, batch_id = $8, notes = $9
      where id = $1`,
    [
      existing.id,
      args.attendance,
      formatCents(earned),
      formatCents(bonus),
      formatCents(deduction),
      formatCents(pay),
      args.chamberId,
      batchId,
      args.notes,
    ],
  );
  if (delta !== 0n) {
    const abs = delta < 0n ? -delta : delta;
    await postJournal(q, {
      sourceType: "LaborAccrual",
      sourceId: existing.id,
      docDate: args.docDate,
      createdBy: args.createdBy,
      memo: "Daily labor adjustment",
      lines:
        delta > 0n
          ? [
              { account: drAccount, debit: abs, credit: 0n },
              { account: ACCOUNTS.WagesPayable, debit: 0n, credit: abs },
            ]
          : [
              { account: ACCOUNTS.WagesPayable, debit: abs, credit: 0n },
              { account: drAccount, debit: 0n, credit: abs },
            ],
    });
    if (allocateWip && batchId) {
      await q(
        `update production_batches set total_direct_cost = total_direct_cost + $2::numeric where id = $1`,
        [batchId, formatCents(delta)],
      );
      const laborCost = await q<{ id: number }>(
        `select id from batch_direct_costs where source_type = 'Labor' and source_id = $1`,
        [existing.id],
      );
      if (laborCost[0]) {
        await q(`update batch_direct_costs set amount = amount + $2::numeric where id = $1`, [
          laborCost[0].id,
          formatCents(delta),
        ]);
      } else if (delta > 0n) {
        await q(
          `insert into batch_direct_costs
            (batch_id, category_id, amount, payment_method, doc_date, description, source_type, source_id, created_by)
           values ($1, (select id from expense_categories where code = 'Other' limit 1),
                   $2, 'CreditOnAccount', $3, 'Labor allocated to batch', 'Labor', $4, $5)`,
          [batchId, formatCents(delta), args.docDate, existing.id, args.createdBy],
        );
      }
    }
  }
  return { id: existing.id, computedPay: formatCents(pay) };
}


function roundHalfPay(base: Cents): Cents {
  // Round(base * 0.5, 2) — already cents so /2 midpoint away
  const qv = base / 2n;
  const r = base % 2n;
  return r === 1n ? qv + 1n : qv;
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
  },
) {
  const nonce = args.clientNonce ? requireNonce(args.clientNonce) : undefined;
  if (nonce) {
    const replay = await findNonceId(q, "payroll_payouts", nonce);
    if (replay != null) return { id: replay };
  }
  const amt = parseCents(args.amount);
  if (amt <= 0n) throw new PlantError("INVALID_AMOUNT", "Amount must be greater than zero.");
  if (args.paymentMethod !== "CashVault" && args.paymentMethod !== "Bank") {
    throw new PlantError("INVALID_METHOD", "Payroll must be CashVault or Bank.");
  }
  const row = await one<{ id: number }>(
    q,
    `insert into payroll_payouts
      (period_from, period_to, worker_id, amount, payment_method, doc_date, created_by, client_nonce)
     values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
    [
      args.periodFrom,
      args.periodTo,
      args.workerId,
      formatCents(amt),
      args.paymentMethod,
      args.docDate,
      args.createdBy,
      nonce ?? null,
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
    });
  }
  return { id: row.id };
}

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
  const amt = parseCents(args.amount);
  if (amt <= 0n) throw new PlantError("INVALID_AMOUNT", "Amount must be greater than zero.");
  if (args.paymentMethod === "CreditOnAccount" && !args.supplierId) {
    throw new PlantError("VALIDATION", "Credit on account requires a supplier.", 400);
  }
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
  } else if (args.paymentMethod === "CashVault" || args.paymentMethod === "Bank") {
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
  void EXPORT_EXPENSE_CODES;
  return { id: row.id };
}

/* ─────────────── export ─────────────── */

export async function postExportShipment(
  q: Q,
  args: {
    customerId: number;
    docDate: string;
    containerType: string;
    containerNumber: string;
    loadingPort: string;
    dischargePort: string;
    bookingRef: string;
    incoterm: string;
    currencyUsd: string | null;
    revenueEgp: string;
    notes: string;
    loads: { gradeId: number; bagWeightKg: string; bags: number }[];
    costs: { kind: string; amount: string; paymentMethod: PaymentMethod; docDate: string }[];
    createdBy: string;
  },
) {
  const revenue = parseCents(args.revenueEgp);
  if (revenue < 0n) throw new PlantError("INVALID_AMOUNT", "Revenue cannot be negative.");
  if (!args.loads.length) throw new PlantError("NO_LOADS", "Shipment needs at least one load line.");

  const ship = await one<{ id: number }>(
    q,
    `insert into export_shipments
      (customer_id, doc_date, container_type, container_number, loading_port, discharge_port,
       booking_ref, incoterm, currency_usd, revenue_egp, notes, created_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id`,
    [
      args.customerId,
      args.docDate,
      args.containerType,
      args.containerNumber,
      args.loadingPort,
      args.dischargePort,
      args.bookingRef,
      args.incoterm,
      args.currencyUsd,
      formatCents(revenue),
      args.notes,
      args.createdBy,
    ],
  );

  let totalCogs = 0n;
  for (const load of args.loads) {
    if (load.bags < 1) throw new PlantError("INVALID_QTY", "Load bags must be at least 1.");
    const bw = parseKg(load.bagWeightKg);
    await q(
      `insert into shipment_loads (shipment_id, grade_id, bag_weight_kg, bags) values ($1,$2,$3,$4)`,
      [ship.id, load.gradeId, formatKg(bw), load.bags],
    );
    const lots = await loadCharcoalLots(q, load.gradeId, formatKg(bw));
    const { lines, totalCogs: cogs } = consumeCharcoalFifo(lots, load.bags);
    for (const l of lines) {
      await q(
        `insert into shipment_load_consumed (shipment_id, charcoal_lot_id, bags, cogs_amount)
         values ($1,$2,$3,$4)`,
        [ship.id, l.lotId, l.bags, formatCents(l.cogsCents)],
      );
    }
    await applyCharcoalTakes(q, lines);
    totalCogs += cogs;
  }

  const j: JournalLine[] = [];
  if (revenue > 0n) {
    j.push({ account: ACCOUNTS.AR, debit: revenue, credit: 0n });
    j.push({ account: ACCOUNTS.SalesRevenue, debit: 0n, credit: revenue });
  }
  if (totalCogs > 0n) {
    j.push({ account: ACCOUNTS.SalesCOGS, debit: totalCogs, credit: 0n });
    j.push({ account: ACCOUNTS.CharcoalInventory, debit: 0n, credit: totalCogs });
  }
  if (j.length) {
    await postJournal(q, {
      sourceType: "Shipment",
      sourceId: ship.id,
      docDate: args.docDate,
      createdBy: args.createdBy,
      memo: `Export shipment ${ship.id}`,
      lines: j,
    });
  }

  for (const c of args.costs) {
    const amt = parseCents(c.amount);
    if (amt <= 0n) continue;
    const row = await one<{ id: number }>(
      q,
      `insert into shipping_costs (shipment_id, kind, amount, payment_method, doc_date, created_by)
       values ($1,$2,$3,$4,$5,$6) returning id`,
      [ship.id, c.kind, formatCents(amt), c.paymentMethod, c.docDate, args.createdBy],
    );
    const lines: JournalLine[] = [{ account: ACCOUNTS.ShippingExport, debit: amt, credit: 0n }];
    if (c.paymentMethod === "CreditOnAccount") {
      lines.push({ account: ACCOUNTS.AP, debit: 0n, credit: amt });
    } else {
      const cb = cashBankLines(c.paymentMethod, amt, "pay");
      lines.push(...cb.lines);
      if (cb.wallet) {
        await postTreasury(q, {
          docDate: c.docDate,
          direction: "Outflow",
          wallet: cb.wallet,
          amount: amt,
          sourceType: "ShippingCost",
          sourceId: row.id,
          description: `Shipping ${c.kind}`,
        });
      }
    }
    await postJournal(q, {
      sourceType: "ShippingCost",
      sourceId: row.id,
      docDate: c.docDate,
      createdBy: args.createdBy,
      memo: `Shipping ${c.kind}`,
      lines,
    });
  }

  return { id: ship.id, cogs: formatCents(totalCogs) };
}

/* ─────────────── adjustments ─────────────── */

export async function postAdjustment(
  q: Q,
  args: {
    docDate: string;
    lotId: number;
    bagsDelta: number;
    reason: string;
    userId: string;
    role: Role;
  },
) {
  const lot = await one<{
    bags_remaining: number;
    cost_per_bag: string;
    bag_weight_kg: string;
  }>(q, `select bags_remaining, cost_per_bag, bag_weight_kg from charcoal_lots where id = $1`, [
    args.lotId,
  ]);
  if (args.bagsDelta === 0) throw new PlantError("INVALID_QTY", "Bags delta cannot be zero.");
  if (args.bagsDelta > 0 && args.role !== "Admin") {
    throw new PlantError("FORBIDDEN", "Recount increase is Admin only.", 403);
  }
  if (args.bagsDelta < 0 && asInt(lot.bags_remaining) + args.bagsDelta < 0) {
    throw new PlantError("INSUFFICIENT_BAGS", "Not enough bags on the lot.");
  }
  const abs = Math.abs(args.bagsDelta);
  const cogs = (await import("./decimal.ts")).bagsTimesCostPerBag(abs, rate6(lot.cost_per_bag));
  const tns = bagsToTons(abs, kg(lot.bag_weight_kg));
  await q(
    `update charcoal_lots
        set bags_remaining = bags_remaining + $2,
            tons_remaining = tons_remaining + $3::numeric
      where id = $1`,
    [args.lotId, args.bagsDelta, args.bagsDelta < 0 ? `-${formatTons(tns)}` : formatTons(tns)],
  );
  const row = await one<{ id: number }>(
    q,
    `insert into inventory_adjustments (doc_date, lot_id, bags_delta, reason, cogs_amount, user_id)
     values ($1,$2,$3,$4,$5,$6) returning id`,
    [args.docDate, args.lotId, args.bagsDelta, args.reason, formatCents(cogs), args.userId],
  );
  if (args.bagsDelta < 0) {
    await postJournal(q, {
      sourceType: "Adjustment",
      sourceId: row.id,
      docDate: args.docDate,
      createdBy: args.userId,
      memo: args.reason,
      lines: [
        { account: ACCOUNTS.FactoryExpenses, debit: cogs, credit: 0n },
        { account: ACCOUNTS.CharcoalInventory, debit: 0n, credit: cogs },
      ],
    });
  } else {
    await postJournal(q, {
      sourceType: "Adjustment",
      sourceId: row.id,
      docDate: args.docDate,
      createdBy: args.userId,
      memo: args.reason,
      lines: [
        { account: ACCOUNTS.CharcoalInventory, debit: cogs, credit: 0n },
        { account: ACCOUNTS.FactoryExpenses, debit: 0n, credit: cogs },
      ],
    });
  }
  return { id: row.id };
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

export async function walletBalance(q: Q, wallet: Wallet): Promise<Cents> {
  const rows = await q<{ inflow: string; outflow: string }>(
    `select
        coalesce(sum(case when direction = 'Inflow' then amount else 0 end),0) as inflow,
        coalesce(sum(case when direction = 'Outflow' then amount else 0 end),0) as outflow
     from treasury_ledger where wallet = $1`,
    [wallet],
  );
  const r = rows[0]!;
  return money(r.inflow) - money(r.outflow);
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
