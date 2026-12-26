import {
  type Cents,
  allocateByWeight,
  bagsTimesPrice,
  bagsToTons,
  formatCents,
  formatKg,
  formatScaled,
  formatTons,
  parseCents,
  parseKg,
  parseScaled,
  tonsTimesPrice,
} from "./decimal.ts";
import { assertDocumentDate } from "./dates.ts";
import { PlantError } from "./errors.ts";
import { consumeCharcoalFifo } from "./fifo.ts";
import { planPack, formatBags3, yardBagsFromNetKg } from "./pack-math.ts";
import {
  CONTAINER_FILE_TYPES,
  assertContainerFile,
  removeContainerFile,
  removeShipmentFiles,
  writeContainerFile,
} from "./container-files.ts";
import {
  ACCOUNTS,
  ATTENDANCE_FACTOR,
  type Attendance,
  type PaymentMethod,
  type Role,
  type Wallet,
  EXPORT_EXPENSE_CODES,
  CONTAINER_COST_KINDS,
  paymentWallet,
  walletAccount,
} from "./types.ts";
import {
  type JournalLine,
  type Q,
  assertWalletCovers,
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
  walletBalance,
} from "./posting-core.ts";

export { assertWalletCovers, walletBalance };
import {
  applyCharcoalTakes,
  applyCharcoalGives,
  bookAutoSift,
  tieTakesToLotValue,
  loadCharcoalLots,
  loadSiftPercent,
  loadYardLots,
} from "./posting-sales.ts";

export { planPack, yardBagsFromNetKg };

async function assertContainerNumberFree(q: Q, containerNo: string, exceptId?: number) {
  const no = containerNo.trim();
  if (!no) return;
  const rows = await q<{ id: number }>(
    `select id from export_shipments
      where container_number = $1
        and status <> 'Void'
        and ($2::int is null or id <> $2)
      limit 1`,
    [no, exceptId ?? null],
  );
  if (rows[0]) {
    throw new PlantError("DUPLICATE_CONTAINER", "That container number is already in use.");
  }
}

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
  assertDocumentDate(args.docDate);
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
    if (existing && b[0].status === "Closed") {
      throw new PlantError("IMMUTABLE", "Cannot edit labor after the linked batch is closed.");
    }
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
    const adj = await one<{ id: number }>(
      q,
      `select nextval('journal_entries_id_seq')::int as id`,
    );
    await postJournal(q, {
      sourceType: "LaborAdjust",
      sourceId: adj.id,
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

/** Wages still accrued for this worker. Credit opening plus labor, minus payouts. */
export async function workerWagesAccrued(q: Q, workerId: number): Promise<Cents> {
  const rows = await q<{ v: string }>(
    `select (
        coalesce((select sum(case when direction = 'Credit' then amount else -amount end)
                  from opening_balances o
                  where o.party_type = 'Worker' and o.party_id = $1), 0)
      + coalesce((select sum(computed_pay) from daily_labor_logs l where l.worker_id = $1), 0)
      - coalesce((select sum(amount) from payroll_payouts p where p.worker_id = $1), 0)
    )::text as v`,
    [workerId],
  );
  return money(rows[0]?.v);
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
  assertDocumentDate(args.docDate);
  const amt = parseCents(args.amount);
  if (amt <= 0n) throw new PlantError("INVALID_AMOUNT", "Amount must be greater than zero.");
  if (args.paymentMethod !== "CashVault" && args.paymentMethod !== "Bank") {
    throw new PlantError("INVALID_METHOD", "Payroll must be CashVault or Bank.");
  }
  const accrued = await workerWagesAccrued(q, args.workerId);
  if (amt > accrued) {
    throw new PlantError("INSUFFICIENT_WAGES", "Payroll is above wages still accrued for this worker.");
  }
  const payWallet = paymentWallet(args.paymentMethod);
  if (!payWallet) throw new PlantError("INVALID_METHOD", "Payroll must be CashVault or Bank.");
  await assertWalletCovers(q, payWallet, amt);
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
  _q: Q,
  _args: {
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
): Promise<{ id: number; cogs: string | null }> {
  throw new PlantError(
    "RETIRED",
    "Legacy shipment posting is retired. Pack a container, then ship and invoice it.",
  );
}

/* ─────────────── export containers ─────────────── */

type PackLineArg = { packSizeKg: string; bags: number; unitPrice?: string };

function formatBagsQty(bags: number): string {
  return formatBags3(parseScaled(String(bags), 3));
}

export async function previewContainerTake(
  q: Q,
  args: { lines: { packSizeKg: string; bags: number }[]; sourceBagWeightKg: string },
) {
  const usable = args.lines.filter((l) => l.bags > 0);
  const rate = await loadSiftPercent(q);
  if (!usable.length) {
    return {
      packBags: 0,
      netKg: "0.000",
      goodKg: "0.000",
      yardKg: "0.000",
      dustKg: "0.000",
      yardBags: 0,
      dustBags: 0,
      sourceKg: formatKg(parseKg(args.sourceBagWeightKg || "20")),
      siftPercent: rate,
      siftPer10: rate,
      onHand: 0,
      short: false,
    };
  }
  const plan = planPack({
    lines: usable,
    sourceBagWeightKg: args.sourceBagWeightKg,
    siftPercent: rate,
  });
  const lots = await loadYardLots(q, plan.sourceKgText);
  const onHand3 = lots.reduce((n, l) => n + parseScaled(String(l.bagsRemaining), 3), 0n);
  return {
    packBags: plan.packBags,
    netKg: plan.netKgText,
    goodKg: plan.goodKgText,
    yardKg: plan.yardKgText,
    dustKg: plan.dustKgText,
    yardBags: plan.yardBags,
    dustBags: plan.dustBags,
    sourceKg: plan.sourceKgText,
    siftPercent: rate,
    siftPer10: rate,
    onHand: Number(formatScaled(onHand3, 3)),
    short: plan.yardBags3 > onHand3,
  };
}

export async function replacePackLines(q: Q, shipmentId: number, lines: PackLineArg[]) {
  const ship = await one<{ status: string; source_bag_weight_kg: string }>(
    q,
    `select status, source_bag_weight_kg from export_shipments where id = $1`,
    [shipmentId],
  );
  if (ship.status === "Shipped" || ship.status === "Void") {
    throw new PlantError("IMMUTABLE", "Shipped container pack lines cannot be changed.");
  }
  const plan = planPack({
    lines: lines.map((l) => ({ packSizeKg: l.packSizeKg, bags: l.bags })),
    sourceBagWeightKg: String(ship.source_bag_weight_kg),
  });
  await q(`delete from export_pack_lines where shipment_id = $1`, [shipmentId]);
  for (const l of lines) {
    const pk = parseKg(l.packSizeKg);
    const net = pk * BigInt(l.bags);
    await q(
      `insert into export_pack_lines (shipment_id, pack_size_kg, bags, line_net_kg, unit_price)
       values ($1,$2,$3,$4,$5)`,
      [
        shipmentId,
        formatKg(pk),
        l.bags,
        formatKg(net),
        formatCents(parseCents(l.unitPrice ?? "0")),
      ],
    );
  }
  return plan;
}

export async function createContainer(
  q: Q,
  args: {
    customerId: number;
    docDate: string;
    containerNo: string;
    containerType: string;
    sealNo: string;
    booking: string;
    vesselBl: string;
    loadingPort: string;
    dischargePort: string;
    incoterm: string;
    sourceBagWeightKg: string;
    laborNotes: string;
    notes: string;
    lines: PackLineArg[];
    createdBy: string;
    clientNonce?: string;
  },
) {
  await one<{ id: number }>(q, `select id from customers where id = $1`, [args.customerId]);
  const nonce = args.clientNonce ? requireNonce(args.clientNonce) : undefined;
  if (nonce) {
    const replay = await findNonceId(q, "export_shipments", nonce);
    if (replay != null) return { id: replay };
  }
  assertDocumentDate(args.docDate);
  const containerNo = args.containerNo.trim();
  await assertContainerNumberFree(q, containerNo);
  planPack({
    lines: args.lines.map((l) => ({ packSizeKg: l.packSizeKg, bags: l.bags })),
    sourceBagWeightKg: args.sourceBagWeightKg,
  });
  const sourceKg = formatKg(parseKg(args.sourceBagWeightKg));
  const row = await one<{ id: number }>(
    q,
    `insert into export_shipments
      (customer_id, doc_date, container_type, container_number, loading_port, discharge_port,
       booking_ref, incoterm, currency_usd, revenue_egp, notes, created_by,
       status, seal_no, vessel_bl, source_bag_weight_kg, labor_notes, client_nonce)
     values ($1,$2,$3,$4,$5,$6,$7,$8,null,0,$9,$10,'Preparing',$11,$12,$13,$14,$15)
     returning id`,
    [
      args.customerId,
      args.docDate,
      args.containerType,
      containerNo,
      args.loadingPort,
      args.dischargePort,
      args.booking,
      args.incoterm,
      args.notes,
      args.createdBy,
      args.sealNo,
      args.vesselBl,
      sourceKg,
      args.laborNotes,
      nonce ?? null,
    ],
  );
  await replacePackLines(q, row.id, args.lines);
  return { id: row.id };
}

export async function postContainerCost(
  q: Q,
  args: {
    shipmentId: number;
    kind: string;
    docDate: string;
    amount: string;
    paymentMethod: PaymentMethod;
    supplierId?: number | null;
    notes: string;
    createdBy: string;
    clientNonce?: string;
  },
) {
  const nonce = args.clientNonce ? requireNonce(args.clientNonce) : undefined;
  if (nonce) {
    const replay = await findNonceId(q, "export_container_costs", nonce);
    if (replay != null) return { id: replay };
  }
  assertDocumentDate(args.docDate);
  const ship = await one<{ status: string }>(
    q,
    `select status from export_shipments where id = $1`,
    [args.shipmentId],
  );
  if (ship.status === "Shipped") {
    throw new PlantError("IMMUTABLE", "Cannot add costs after the container has shipped.");
  }
  if (!(CONTAINER_COST_KINDS as readonly string[]).includes(args.kind)) {
    throw new PlantError("VALIDATION", "Unknown container cost kind.");
  }
  const amt = parseCents(args.amount);
  if (amt <= 0n) throw new PlantError("INVALID_AMOUNT", "Amount must be greater than zero.");
  if (args.paymentMethod === "CreditOnAccount" && !args.supplierId) {
    throw new PlantError("VALIDATION", "Credit on account requires a supplier.", 400);
  }
  const costWallet = paymentWallet(args.paymentMethod);
  if (costWallet) await assertWalletCovers(q, costWallet, amt);
  const row = await one<{ id: number }>(
    q,
    `insert into export_container_costs
      (shipment_id, kind, doc_date, amount, payment_method, supplier_id, notes, client_nonce, created_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
    [
      args.shipmentId,
      args.kind,
      args.docDate,
      formatCents(amt),
      args.paymentMethod,
      args.supplierId ?? null,
      args.notes,
      nonce ?? null,
      args.createdBy,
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
        sourceType: "ContainerCost",
        sourceId: row.id,
        description: `Container ${args.kind}`,
      });
    }
  }
  await postJournal(q, {
    sourceType: "ContainerCost",
    sourceId: row.id,
    docDate: args.docDate,
    createdBy: args.createdBy,
    memo: `Container ${args.kind}`,
    lines,
  });
  return { id: row.id };
}

export async function shipContainer(
  q: Q,
  args: { shipmentId: number; shipDate: string; createdBy: string },
) {
  assertDocumentDate(args.shipDate);
  const ship = await one<{
    status: string;
    source_bag_weight_kg: string;
    container_number: string;
  }>(
    q,
    `select status, source_bag_weight_kg, container_number from export_shipments where id = $1`,
    [args.shipmentId],
  );
  if (ship.status === "Shipped" || ship.status === "Void") {
    throw new PlantError("IMMUTABLE", "Container is already shipped.");
  }
  const packRows = await q<{ pack_size_kg: string; bags: number }>(
    `select pack_size_kg, bags from export_pack_lines where shipment_id = $1 order by id`,
    [args.shipmentId],
  );
  const rate = await loadSiftPercent(q);
  const plan = planPack({
    lines: packRows.map((l) => ({ packSizeKg: String(l.pack_size_kg), bags: Number(l.bags) })),
    sourceBagWeightKg: String(ship.source_bag_weight_kg),
    siftPercent: rate,
  });
  const lots = await loadYardLots(q, plan.sourceKgText);
  const fifo = consumeCharcoalFifo(lots, plan.yardBags);
  const fifoLines = await tieTakesToLotValue(q, fifo.lines);
  const consumedValue = fifoLines.reduce((sum, line) => sum + line.cogsCents, 0n);
  await applyCharcoalTakes(q, fifoLines);
  const sifted = await bookAutoSift(q, {
    yardBags: plan.yardBags,
    bagWeightKg: plan.sourceKgText,
    consumedValue,
    fifoTakes: fifoLines.map((l) => ({ lotId: l.lotId, bags: l.bags })),
    docDate: args.shipDate,
    createdBy: args.createdBy,
    sourceType: "Shipment",
    sourceId: args.shipmentId,
    dustBags: plan.dustBags,
  });

  const firstLot = fifoLines[0];
  if (firstLot) {
    const meta = await one<{ grade_id: number }>(
      q,
      `select grade_id from charcoal_lots where id = $1`,
      [firstLot.lotId],
    );
    await q(
      `insert into shipment_loads (shipment_id, grade_id, bag_weight_kg, bags) values ($1,$2,$3,$4)`,
      [args.shipmentId, meta.grade_id, plan.sourceKgText, formatBagsQty(plan.yardBags)],
    );
  }
  const fullByLot = new Map(fifoLines.map((line) => [line.lotId, line.cogsCents]));
  for (const l of sifted.cogsLines) {
    await q(
      `insert into shipment_load_consumed
        (shipment_id, charcoal_lot_id, bags, cogs_amount, consumed_value)
       values ($1,$2,$3,$4,$5)`,
      [
        args.shipmentId,
        l.lotId,
        formatBagsQty(l.bags),
        formatCents(l.cogsCents),
        formatCents(fullByLot.get(l.lotId) ?? l.cogsCents),
      ],
    );
  }

  const costRow = (
    await q<{ v: string }>(
      `select coalesce(sum(amount),0)::text as v from export_container_costs where shipment_id = $1`,
      [args.shipmentId],
    )
  )[0]!;
  const logistics = money(costRow.v);
  const j: JournalLine[] = [];
  if (sifted.saleCogs > 0n) {
    j.push({ account: ACCOUNTS.SalesCOGS, debit: sifted.saleCogs, credit: 0n });
    j.push({ account: ACCOUNTS.CharcoalInventory, debit: 0n, credit: sifted.saleCogs });
  }
  if (logistics > 0n) {
    j.push({ account: ACCOUNTS.ShippingExport, debit: logistics, credit: 0n });
    j.push({ account: ACCOUNTS.WIP, debit: 0n, credit: logistics });
  }
  if (j.length) {
    await postJournal(q, {
      sourceType: "Shipment",
      repeatable: true,
      sourceId: args.shipmentId,
      docDate: args.shipDate,
      createdBy: args.createdBy,
      memo: `Export container ${ship.container_number || args.shipmentId}`,
      lines: j,
    });
  }
  await q(
    `update export_shipments
        set status = 'Shipped',
            ship_date = $2,
            product_cogs = $3,
            logistics_cogs = $4
      where id = $1`,
    [args.shipmentId, args.shipDate, formatCents(sifted.saleCogs), formatCents(logistics)],
  );
  return {
    id: args.shipmentId,
    yardBags: plan.yardBags,
    yardKg: plan.yardKgText,
    dustBags: sifted.dustBags,
    dustKg: sifted.dustKg,
    cogs: formatCents(sifted.saleCogs),
    logistics: formatCents(logistics),
  };
}

export async function invoiceContainer(
  q: Q,
  args: {
    shipmentId: number;
    invoiceDate: string;
    pricePerTon?: string | null;
    createdBy: string;
  },
) {
  assertDocumentDate(args.invoiceDate);
  const ship = await one<{ status: string; invoice_date: string | null; source_bag_weight_kg: string }>(
    q,
    `select status, invoice_date, source_bag_weight_kg from export_shipments where id = $1`,
    [args.shipmentId],
  );
  if (ship.status !== "Shipped") {
    throw new PlantError("IMMUTABLE", "Invoice after the container is shipped.");
  }
  if (ship.invoice_date) {
    throw new PlantError("IMMUTABLE", "Export invoice already issued.");
  }
  const packs = await q<{ bags: number; unit_price: string; line_net_kg: string }>(
    `select bags, unit_price, line_net_kg from export_pack_lines where shipment_id = $1`,
    [args.shipmentId],
  );
  let revenue = 0n;
  let netKg = 0n;
  for (const p of packs) {
    revenue += bagsTimesPrice(Number(p.bags), parseCents(p.unit_price));
    netKg += parseKg(String(p.line_net_kg));
  }
  if (args.pricePerTon != null && String(args.pricePerTon).trim() !== "") {
    const perTon = parseCents(args.pricePerTon);
    if (perTon > 0n) {
      const tns = netKg / 100n;
      revenue = tonsTimesPrice(tns, perTon);
    }
  }
  if (revenue > 0n) {
    await postJournal(q, {
      sourceType: "ShipmentInvoice",
      repeatable: true,
      sourceId: args.shipmentId,
      docDate: args.invoiceDate,
      createdBy: args.createdBy,
      memo: `Export invoice ${args.shipmentId}`,
      lines: [
        { account: ACCOUNTS.AR, debit: revenue, credit: 0n },
        { account: ACCOUNTS.SalesRevenue, debit: 0n, credit: revenue },
      ],
    });
  }
  await q(
    `update export_shipments set revenue_egp = $2, invoice_date = $3 where id = $1`,
    [args.shipmentId, formatCents(revenue), args.invoiceDate],
  );
  return { id: args.shipmentId, revenue: formatCents(revenue) };
}

export async function refreshExportPaid(q: Q, shipmentId: number) {
  const row = await one<{ v: string }>(
    q,
    `select coalesce(sum(amount),0)::text as v from export_payments where shipment_id = $1`,
    [shipmentId],
  );
  await q(`update export_shipments set amount_paid = $2 where id = $1`, [shipmentId, row.v]);
  return money(row.v);
}

export async function postExportPayment(
  q: Q,
  args: {
    shipmentId: number;
    docDate: string;
    amount: string;
    wallet: Wallet;
    notes: string;
    createdBy: string;
    clientNonce?: string;
  },
) {
  const nonce = args.clientNonce ? requireNonce(args.clientNonce) : undefined;
  if (nonce) {
    const replay = await findNonceId(q, "export_payments", nonce);
    if (replay != null) return { id: replay };
  }
  assertDocumentDate(args.docDate);
  const ship = await one<{ id: number; revenue_egp: string; amount_paid: string; status: string }>(
    q,
    `select id, revenue_egp, amount_paid, status from export_shipments where id = $1`,
    [args.shipmentId],
  );
  if (ship.status !== "Shipped") {
    throw new PlantError("IMMUTABLE", "Pay after the container is shipped.");
  }
  const amt = parseCents(args.amount);
  if (amt <= 0n) throw new PlantError("INVALID_AMOUNT", "Amount must be greater than zero.");
  if (args.wallet !== "Vault" && args.wallet !== "Bank") {
    throw new PlantError("INVALID_METHOD", "Payment wallet must be Vault or Bank.");
  }
  const invoice = money(ship.revenue_egp);
  const paid = money(ship.amount_paid);
  const remaining = invoice - paid;
  if (amt > remaining) {
    throw new PlantError("OVERPAY", "Amount cannot exceed remaining.");
  }
  const row = await one<{ id: number }>(
    q,
    `insert into export_payments (shipment_id, doc_date, amount, wallet, notes, client_nonce, created_by)
     values ($1,$2,$3,$4,$5,$6,$7) returning id`,
    [
      args.shipmentId,
      args.docDate,
      formatCents(amt),
      args.wallet,
      args.notes,
      nonce ?? null,
      args.createdBy,
    ],
  );
  await refreshExportPaid(q, args.shipmentId);
  await postJournal(q, {
    sourceType: "ExportPayment",
    sourceId: row.id,
    docDate: args.docDate,
    createdBy: args.createdBy,
    memo: `Export ${args.shipmentId} payment`,
    lines: [
      { account: walletAccount(args.wallet), debit: amt, credit: 0n },
      { account: ACCOUNTS.AR, debit: 0n, credit: amt },
    ],
  });
  await postTreasury(q, {
    docDate: args.docDate,
    direction: "Inflow",
    wallet: args.wallet,
    amount: amt,
    sourceType: "ExportPayment",
    sourceId: row.id,
    description: `Export ${args.shipmentId} installment`,
  });
  return { id: row.id, remaining: formatCents(remaining - amt) };
}

export async function reverseContainer(
  q: Q,
  args: {
    shipmentId: number;
    docDate: string;
    userId: string;
    role: Role;
    reverseLogistics?: boolean;
    resetStatus?: boolean;
  },
) {
  assertDocumentDate(args.docDate);
  if (args.role !== "Admin") {
    throw new PlantError("FORBIDDEN", "Reverse container is Admin only.", 403);
  }
  const ship = await one<{
    status: string;
    product_cogs: string;
    logistics_cogs: string;
    revenue_egp: string;
    invoice_date: string | null;
    container_number: string;
  }>(
    q,
    `select status, product_cogs, logistics_cogs, revenue_egp, invoice_date, container_number
       from export_shipments where id = $1`,
    [args.shipmentId],
  );
  if (ship.status !== "Shipped") {
    throw new PlantError("IMMUTABLE", "Only a shipped container can be reversed.");
  }
  const pays = await q<{ id: number }>(`select id from export_payments where shipment_id = $1`, [
    args.shipmentId,
  ]);
  if (pays.length) {
    throw new PlantError("BAGS_SOLD", "Reverse rejected: export payments already posted.");
  }
  const consumed = await q<{
    charcoal_lot_id: number;
    bags: string;
    consumed_value: string;
    cogs_amount: string;
  }>(
    `select charcoal_lot_id, bags::text as bags,
            consumed_value::text as consumed_value, cogs_amount::text as cogs_amount
       from shipment_load_consumed where shipment_id = $1`,
    [args.shipmentId],
  );
  const ev = (
    await q<{ dust_lot_id: number | null; dust_bags: number }>(
      `select dust_lot_id, dust_bags from auto_sift_events
        where source_type = 'Shipment' and source_id = $1`,
      [args.shipmentId],
    )
  )[0];
  let dustCents = 0n;
  if (ev?.dust_lot_id) {
    const dust = await one<{
      bags_original: string;
      bags_remaining: string;
      value_piastres: string;
    }>(
      q,
      `select bags_original::text as bags_original, bags_remaining::text as bags_remaining,
              value_piastres::text as value_piastres
         from charcoal_lots where id = $1`,
      [ev.dust_lot_id],
    );
    if (Number(dust.bags_remaining) !== Number(dust.bags_original)) {
      throw new PlantError("BAGS_SOLD", "Reverse rejected: dust from this pack has been sold.");
    }
    dustCents = BigInt(dust.value_piastres);
  }
  const storedFull = consumed.reduce((sum, row) => sum + money(row.consumed_value), 0n);
  const gives =
    storedFull > 0n
      ? consumed.map((row) => ({
          lotId: row.charcoal_lot_id,
          bags: Number(row.bags),
          valueCents: money(row.consumed_value),
        }))
      : consumed.map((row, index) => ({
          lotId: row.charcoal_lot_id,
          bags: Number(row.bags),
          valueCents:
            money(row.cogs_amount) +
            allocateByWeight(
              consumed.map((line) => money(line.cogs_amount)),
              dustCents,
            )[index]!,
        }));
  await applyCharcoalGives(q, gives);
  await q(`delete from auto_sift_events where source_type = 'Shipment' and source_id = $1`, [
    args.shipmentId,
  ]);
  if (ev?.dust_lot_id) {
    await q(`delete from charcoal_lots where id = $1`, [ev.dust_lot_id]);
  }
  await q(`delete from shipment_load_consumed where shipment_id = $1`, [args.shipmentId]);
  await q(`delete from shipment_loads where shipment_id = $1`, [args.shipmentId]);

  const product = money(ship.product_cogs);
  const logistics = money(ship.logistics_cogs);
  const revenue = money(ship.revenue_egp);
  const reverseLogistics = args.reverseLogistics !== false;
  const resetStatus = args.resetStatus !== false;
  const lines: JournalLine[] = [];
  if (product > 0n) {
    lines.push({ account: ACCOUNTS.CharcoalInventory, debit: product, credit: 0n });
    lines.push({ account: ACCOUNTS.SalesCOGS, debit: 0n, credit: product });
  }
  if (reverseLogistics && logistics > 0n) {
    lines.push({ account: ACCOUNTS.WIP, debit: logistics, credit: 0n });
    lines.push({ account: ACCOUNTS.ShippingExport, debit: 0n, credit: logistics });
  }
  if (revenue > 0n) {
    lines.push({ account: ACCOUNTS.SalesRevenue, debit: revenue, credit: 0n });
    lines.push({ account: ACCOUNTS.AR, debit: 0n, credit: revenue });
  }
  if (lines.length) {
    await postJournal(q, {
      sourceType: "ShipmentReverse",
      repeatable: true,
      sourceId: args.shipmentId,
      docDate: args.docDate,
      createdBy: args.userId,
      memo: `Reverse container ${ship.container_number || args.shipmentId}`,
      lines,
    });
  }
  if (resetStatus) {
    await q(
      `update export_shipments
          set status = 'Preparing',
              ship_date = null,
              invoice_date = null,
              product_cogs = 0,
              logistics_cogs = 0,
              revenue_egp = 0,
              amount_paid = 0
        where id = $1`,
      [args.shipmentId],
    );
  }
  await audit(
    q,
    args.userId,
    "ExportShipment",
    args.shipmentId,
    "Reverse",
    ship,
    { status: resetStatus ? "Preparing" : ship.status },
  );
  return { id: args.shipmentId };
}

export async function updateContainerHeader(
  q: Q,
  args: {
    shipmentId: number;
    customerId?: number;
    containerNo?: string;
    containerType?: string;
    sealNo?: string;
    booking?: string;
    vesselBl?: string;
    loadingPort?: string;
    dischargePort?: string;
    incoterm?: string;
    notes?: string;
    laborNotes?: string;
    role: Role;
  },
) {
  const ship = await one<{ status: string; customer_id: number }>(
    q,
    `select status, customer_id from export_shipments where id = $1`,
    [args.shipmentId],
  );
  if (ship.status === "Void") throw new PlantError("IMMUTABLE", "Void container cannot be edited.");
  if (
    ship.status === "Shipped" &&
    args.customerId != null &&
    Number(args.customerId) !== Number(ship.customer_id)
  ) {
    throw new PlantError("IMMUTABLE", "A shipped container cannot change customer.");
  }
  if (args.containerNo !== undefined) await assertContainerNumberFree(q, args.containerNo, args.shipmentId);
  if (ship.status === "Shipped" && args.role !== "Admin") {
    throw new PlantError("FORBIDDEN", "Only Admin may edit a shipped container header.", 403);
  }
  if (args.customerId != null) {
    await one<{ id: number }>(q, `select id from customers where id = $1`, [args.customerId]);
  }
  await q(
    `update export_shipments set
        customer_id = coalesce($2, customer_id),
        container_number = coalesce($3, container_number),
        container_type = coalesce($4, container_type),
        seal_no = coalesce($5, seal_no),
        booking_ref = coalesce($6, booking_ref),
        vessel_bl = coalesce($7, vessel_bl),
        loading_port = coalesce($8, loading_port),
        discharge_port = coalesce($9, discharge_port),
        incoterm = coalesce($10, incoterm),
        notes = coalesce($11, notes),
        labor_notes = coalesce($12, labor_notes)
      where id = $1`,
    [
      args.shipmentId,
      args.customerId ?? null,
      args.containerNo !== undefined ? args.containerNo.trim() : null,
      args.containerType ?? null,
      args.sealNo ?? null,
      args.booking ?? null,
      args.vesselBl ?? null,
      args.loadingPort ?? null,
      args.dischargePort ?? null,
      args.incoterm ?? null,
      args.notes ?? null,
      args.laborNotes ?? null,
    ],
  );
  return { id: args.shipmentId };
}

async function reverseContainerCosts(
  q: Q,
  args: { shipmentId: number; docDate: string; createdBy: string },
) {
  const costs = await q<{ id: number; amount: string; payment_method: string }>(
    `select id, amount, payment_method from export_container_costs where shipment_id = $1 order by id`,
    [args.shipmentId],
  );
  for (const c of costs) {
    const amt = money(c.amount);
    const lines: JournalLine[] = [{ account: ACCOUNTS.WIP, debit: 0n, credit: amt }];
    if (c.payment_method === "CreditOnAccount") {
      lines.push({ account: ACCOUNTS.AP, debit: amt, credit: 0n });
    } else {
      const cb = cashBankLines(c.payment_method as PaymentMethod, amt, "receive");
      lines.push(...cb.lines);
      if (cb.wallet) {
        await postTreasury(q, {
          docDate: args.docDate,
          direction: "Inflow",
          wallet: cb.wallet,
          amount: amt,
          sourceType: "ContainerCostReverse",
          sourceId: c.id,
          description: "Reverse container cost",
        });
      }
    }
    await postJournal(q, {
      sourceType: "ContainerCostReverse",
      sourceId: c.id,
      docDate: args.docDate,
      createdBy: args.createdBy,
      memo: "Reverse container cost",
      lines,
    });
  }
}

export async function deleteContainer(
  q: Q,
  args: {
    shipmentId: number;
    docDate: string;
    userId: string;
    role: Role;
    reverseCosts?: boolean;
    writeOff?: boolean;
  },
) {
  const ship = await one<{
    status: string;
    container_number: string;
    product_cogs: string;
    logistics_cogs: string;
    revenue_egp: string;
    invoice_date: string | null;
    voided_at: string | null;
  }>(
    q,
    `select status, container_number, product_cogs, logistics_cogs, revenue_egp, invoice_date, voided_at
       from export_shipments where id = $1`,
    [args.shipmentId],
  );
  if (args.role !== "Admin") {
    throw new PlantError("FORBIDDEN", "Delete container is Admin only.", 403);
  }
  if (ship.status === "Void" || ship.voided_at) {
    return { id: args.shipmentId, already: true };
  }
  assertDocumentDate(args.docDate);

  if (ship.status === "Preparing") {
    await reverseContainerCosts(q, {
      shipmentId: args.shipmentId,
      docDate: args.docDate,
      createdBy: args.userId,
    });
    removeShipmentFiles(args.shipmentId);
    await q(`delete from export_container_files where shipment_id = $1`, [args.shipmentId]);
    await q(`delete from export_pack_lines where shipment_id = $1`, [args.shipmentId]);
    await q(`delete from export_container_costs where shipment_id = $1`, [args.shipmentId]);
    await q(`delete from export_shipments where id = $1`, [args.shipmentId]);
    await audit(q, args.userId, "ExportShipment", args.shipmentId, "Delete", ship, { status: "Deleted" });
    return { id: args.shipmentId, deleted: true };
  }

  if (args.role !== "Admin") {
    throw new PlantError("FORBIDDEN", "Delete a shipped container is Admin only.", 403);
  }
  const pays = await q<{ id: number; amount: string; wallet: string }>(
    `select id, amount, wallet from export_payments where shipment_id = $1`,
    [args.shipmentId],
  );
  if (pays.length && !args.writeOff) {
    throw new PlantError("HAS_PAYMENTS", "Invoice has payments. Admin must confirm write-off to delete.");
  }
  if (pays.length && args.writeOff) {
    let vaultNeed = 0n;
    let bankNeed = 0n;
    for (const p of pays) {
      const piece = money(p.amount);
      if (p.wallet === "Bank") bankNeed += piece;
      else vaultNeed += piece;
    }
    await assertWalletCovers(q, "Vault", vaultNeed);
    await assertWalletCovers(q, "Bank", bankNeed);
    for (const p of pays) {
      const amt = money(p.amount);
      await postJournal(q, {
        sourceType: "ExportPaymentReverse",
        sourceId: p.id,
        docDate: args.docDate,
        createdBy: args.userId,
        memo: "Write-off export payment",
        lines: [
          { account: ACCOUNTS.AR, debit: amt, credit: 0n },
          { account: walletAccount(p.wallet as Wallet), debit: 0n, credit: amt },
        ],
      });
      await postTreasury(q, {
        docDate: args.docDate,
        direction: "Outflow",
        wallet: p.wallet as Wallet,
        amount: amt,
        sourceType: "ExportPaymentReverse",
        sourceId: p.id,
        description: "Write-off export payment",
      });
    }
    await q(`delete from export_payments where shipment_id = $1`, [args.shipmentId]);
  }

  await reverseContainer(q, {
    shipmentId: args.shipmentId,
    docDate: args.docDate,
    userId: args.userId,
    role: args.role,
    reverseLogistics: Boolean(args.reverseCosts),
    resetStatus: false,
  });

  if (args.reverseCosts) {
    await reverseContainerCosts(q, {
      shipmentId: args.shipmentId,
      docDate: args.docDate,
      createdBy: args.userId,
    });
    await q(`delete from export_container_costs where shipment_id = $1`, [args.shipmentId]);
  }

  removeShipmentFiles(args.shipmentId);
  await q(`delete from export_container_files where shipment_id = $1`, [args.shipmentId]);
  await q(
    `update export_shipments
        set status = 'Void', voided_at = now(),
            ship_date = null, invoice_date = null,
            product_cogs = 0, logistics_cogs = 0, revenue_egp = 0, amount_paid = 0
      where id = $1`,
    [args.shipmentId],
  );
  await audit(q, args.userId, "ExportShipment", args.shipmentId, "Void", ship, { status: "Void" });
  return { id: args.shipmentId, voided: true };
}

export async function addContainerFile(
  q: Q,
  args: {
    shipmentId: number;
    fileType: string;
    originalName: string;
    mime: string;
    base64: string;
    uploadedBy: string;
  },
) {
  const ship = await one<{ status: string }>(
    q,
    `select status from export_shipments where id = $1`,
    [args.shipmentId],
  );
  if (ship.status === "Void") throw new PlantError("IMMUTABLE", "Void container cannot take files.");
  if (!(CONTAINER_FILE_TYPES as readonly string[]).includes(args.fileType)) {
    throw new PlantError("VALIDATION", "Unknown file type.");
  }
  const raw = args.base64.includes(",") ? args.base64.slice(args.base64.indexOf(",") + 1) : args.base64;
  const bytes = Buffer.from(raw, "base64");
  assertContainerFile({ mime: args.mime, size: bytes.length, name: args.originalName });
  const row = await one<{ id: number }>(
    q,
    `insert into export_container_files
      (shipment_id, file_type, original_name, stored_name, mime, size_bytes, uploaded_by)
     values ($1,$2,$3,'pending',$4,$5,$6) returning id`,
    [
      args.shipmentId,
      args.fileType,
      args.originalName,
      args.mime,
      bytes.length,
      args.uploadedBy,
    ],
  );
  const stored = writeContainerFile(args.shipmentId, row.id, bytes);
  await q(`update export_container_files set stored_name = $2 where id = $1`, [row.id, stored]);
  return { id: row.id };
}

export async function deleteContainerFile(q: Q, args: { fileId: number }) {
  const row = await one<{ id: number; shipment_id: number; stored_name: string }>(
    q,
    `select id, shipment_id, stored_name from export_container_files where id = $1`,
    [args.fileId],
  );
  removeContainerFile(row.shipment_id, row.stored_name);
  await q(`delete from export_container_files where id = $1`, [args.fileId]);
  return { ok: true };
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
  assertDocumentDate(args.docDate);
  const lot = await one<{
    bags_remaining: string;
    cost_per_bag: string;
    bag_weight_kg: string;
    value_piastres: string;
  }>(
    q,
    `select bags_remaining::text as bags_remaining, cost_per_bag, bag_weight_kg,
            value_piastres::text as value_piastres
       from charcoal_lots where id = $1`,
    [args.lotId],
  );
  const delta3 = parseScaled(String(args.bagsDelta), 3);
  if (delta3 === 0n) throw new PlantError("INVALID_QTY", "Bags delta cannot be zero.");
  if (delta3 > 0n && args.role !== "Admin") {
    throw new PlantError("FORBIDDEN", "Recount increase is Admin only.", 403);
  }
  const remaining3 = parseScaled(String(lot.bags_remaining), 3);
  if (remaining3 + delta3 < 0n) {
    throw new PlantError("INSUFFICIENT_BAGS", "Not enough bags on the lot.");
  }
  const abs3 = delta3 < 0n ? -delta3 : delta3;
  const absBags = Number(formatScaled(abs3, 3));
  const stored = BigInt(lot.value_piastres);
  let cogs = (await import("./decimal.ts")).bagsTimesCostPerBag(absBags, rate6(lot.cost_per_bag));
  if (delta3 < 0n && remaining3 + delta3 === 0n && stored >= 0n) cogs = stored;
  const tns = bagsToTons(absBags, kg(lot.bag_weight_kg));
  const deltaText = formatScaled(delta3, 3);
  const signed = delta3 < 0n ? -cogs : cogs;
  await q(
    `update charcoal_lots
        set bags_remaining = bags_remaining + $2::numeric,
            tons_remaining = tons_remaining + $3::numeric,
            value_piastres = value_piastres + $4::bigint
      where id = $1`,
    [args.lotId, deltaText, delta3 < 0n ? `-${formatTons(tns)}` : formatTons(tns), signed.toString()],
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
