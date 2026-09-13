import {
  type Cents,
  bagsTimesPrice,
  bagsToTons,
  costPerBag6,
  formatCents,
  formatKg,
  formatPct4,
  formatRate6,
  formatTons,
  parseCents,
  parseKg,
  parseRate6,
  parseTons,
  tonsTimesPrice,
  yieldPercent,
} from "./decimal.ts";
import { PlantError } from "./errors.ts";
import { consumeCharcoalFifo, consumeWoodFifo } from "./fifo.ts";
import { normalizeCutAge, type AgeInputUnit } from "./wood-age.ts";
import {
  ACCOUNTS,
  ATTENDANCE_FACTOR,
  BATCH_FLOW,
  type Attendance,
  type BatchStatus,
  type ChamberStatus,
  type Direction,
  type LedgerSide,
  type PaymentMethod,
  type Role,
  type Wallet,
  EXPORT_EXPENSE_CODES,
  paymentWallet,
  walletAccount,
} from "./types.ts";

export type Json =
  | string
  | number
  | boolean
  | null
  | Json[]
  | { [key: string]: Json };

export type Q = <T = { [key: string]: Json }>(
  text: string,
  params?: unknown[],
) => Promise<T[]>;

export type JournalLine = {
  account: string;
  debit: Cents;
  credit: Cents;
  memo?: string;
};

export function money(v: unknown): Cents {
  return parseCents(String(v ?? "0"));
}
export function tons(v: unknown): bigint {
  return parseTons(String(v ?? "0"));
}
export function kg(v: unknown): bigint {
  return parseKg(String(v ?? "0"));
}
export function rate6(v: unknown): bigint {
  return parseRate6(String(v ?? "0"));
}
export function asInt(v: unknown): number {
  return Number(v);
}
export function asStr(v: unknown): string {
  return String(v ?? "");
}

export async function one<T>(q: Q, text: string, params: unknown[] = []): Promise<T> {
  const rows = await q<T>(text, params);
  if (!rows[0]) throw new PlantError("NOT_FOUND", "Record not found.", 404);
  return rows[0];
}

const NONCE_TABLE = {
  wood_deliveries: "wood_deliveries",
  supplier_payments: "supplier_payments",
  sales_transactions: "sales_transactions",
  customer_payments: "customer_payments",
  expenses_ledger: "expenses_ledger",
  charcoal_purchases: "charcoal_purchases",
  payroll_payouts: "payroll_payouts",
  sale_payments: "sale_payments",
  sift_documents: "sift_documents",
  export_shipments: "export_shipments",
  export_container_costs: "export_container_costs",
  export_payments: "export_payments",
} as const;

export async function findNonceId(
  q: Q,
  table: keyof typeof NONCE_TABLE,
  nonce?: string | null,
): Promise<number | null> {
  if (!nonce) return null;
  const rows = await q<{ id: number }>(
    `select id from ${NONCE_TABLE[table]} where client_nonce = $1`,
    [nonce],
  );
  return rows[0]?.id ?? null;
}

export function requireNonce(nonce?: string | null): string {
  const n = (nonce ?? "").trim();
  if (!n) throw new PlantError("VALIDATION", "Client nonce is required.", 400);
  return n;
}

export async function audit(
  q: Q,
  userId: string,
  entity: string,
  entityId: string | number,
  action: string,
  before: unknown,
  after: unknown,
  reason?: string,
) {
  await q(
    `insert into audit_log (user_id, entity, entity_id, action, before_json, after_json, reason)
     values ($1,$2,$3,$4,$5,$6,$7)`,
    [
      userId,
      entity,
      String(entityId),
      action,
      before == null ? null : JSON.stringify(before),
      after == null ? null : JSON.stringify(after),
      reason ?? null,
    ],
  );
}

export function assertBalanced(lines: JournalLine[]) {
  let dr = 0n;
  let cr = 0n;
  for (const l of lines) {
    if (l.debit < 0n || l.credit < 0n) {
      throw new PlantError("NEGATIVE_LINE", "Ledger lines must be non-negative.");
    }
    if (l.debit > 0n && l.credit > 0n) {
      throw new PlantError("MIXED_LINE", "A line cannot be both debit and credit.");
    }
    dr += l.debit;
    cr += l.credit;
  }
  if (dr !== cr) {
    throw new PlantError(
      "UNBALANCED",
      `Journal does not balance: Dr ${formatCents(dr)} Cr ${formatCents(cr)}`,
    );
  }
}

export async function postJournal(
  q: Q,
  args: {
    sourceType: string;
    sourceId: number;
    docDate: string;
    createdBy: string;
    memo: string;
    lines: JournalLine[];
  },
) {
  assertBalanced(args.lines);
  const entry = await one<{ id: number }>(
    q,
    `insert into journal_entries (source_type, source_id, doc_date, memo, created_by)
     values ($1,$2,$3,$4,$5) returning id`,
    [args.sourceType, args.sourceId, args.docDate, args.memo, args.createdBy],
  );
  for (const line of args.lines) {
    if (line.debit === 0n && line.credit === 0n) continue;
    await q(
      `insert into journal_lines (entry_id, account_code, debit, credit, memo)
       values ($1,$2,$3,$4,$5)`,
      [entry.id, line.account, formatCents(line.debit), formatCents(line.credit), line.memo ?? ""],
    );
  }
  return entry.id;
}

export async function postTreasury(
  q: Q,
  args: {
    docDate: string;
    direction: Direction;
    wallet: Wallet;
    amount: Cents;
    sourceType: string;
    sourceId: number;
    description: string;
  },
) {
  if (args.amount <= 0n) return;
  await q(
    `insert into treasury_ledger
      (doc_date, direction, wallet, amount, source_type, source_id, description)
     values ($1,$2,$3,$4,$5,$6,$7)`,
    [
      args.docDate,
      args.direction,
      args.wallet,
      formatCents(args.amount),
      args.sourceType,
      args.sourceId,
      args.description,
    ],
  );
}

export function cashBankLines(
  method: PaymentMethod,
  amount: Cents,
  side: "pay" | "receive",
): { lines: JournalLine[]; wallet: Wallet | null } {
  const wallet = paymentWallet(method);
  if (method === "CreditOnAccount") return { lines: [], wallet: null };
  if (!wallet) {
    throw new PlantError("MIXED_SPLIT", "Mixed payments require explicit splits.");
  }
  const acct = walletAccount(wallet);
  if (side === "pay") {
    return { lines: [{ account: acct, debit: 0n, credit: amount }], wallet };
  }
  return { lines: [{ account: acct, debit: amount, credit: 0n }], wallet };
}

export async function requireRole(q: Q, userId: string, allowed: Role[]): Promise<{
  userId: string;
  role: Role;
  language: string;
  displayName: string;
  email: string | null;
  isActive: boolean;
}> {
  const rows = await q<{
    role: string;
    language: string;
    display_name: string;
    email: string | null;
    is_active: boolean;
  }>(
    `select role, language, display_name, email, is_active from plant_staff where user_id = $1`,
    [userId],
  );
  const s = rows[0];
  if (!s || !s.is_active) throw new PlantError("FORBIDDEN", "Inactive or unknown staff.", 403);
  if (!allowed.includes(s.role as Role)) {
    throw new PlantError("FORBIDDEN", "You do not have permission for this action.", 403);
  }
  return {
    userId,
    role: s.role as Role,
    language: s.language,
    displayName: s.display_name,
    email: s.email,
    isActive: s.is_active,
  };
}

export async function ensureStaff(
  q: Q,
  userId: string,
  displayName: string,
  email: string | null,
) {
  const existing = await q<{ user_id: string }>(
    `select user_id from plant_staff where user_id = $1`,
    [userId],
  );
  if (existing[0]) return;
  const count = await one<{ n: number }>(q, `select count(*)::int as n from plant_staff`);
  const role: Role = count.n === 0 ? "Admin" : "SiteSupervisor";
  await q(
    `insert into plant_staff (user_id, display_name, email, role, language, is_active)
     values ($1,$2,$3,$4,'en', true)`,
    [userId, displayName || email || "User", email, role],
  );
}

/* ─────────────── openings ─────────────── */

export async function postOpening(
  q: Q,
  args: {
    partyType: string;
    partyId: number | null;
    accountCode: string;
    docDate: string;
    amount: Cents;
    direction: LedgerSide;
    createdBy: string;
  },
) {
  if (args.amount < 0n) throw new PlantError("INVALID_AMOUNT", "Opening amount cannot be negative.");
  const row = await one<{ id: number }>(
    q,
    `insert into opening_balances
      (party_type, party_id, account_code, doc_date, amount, direction, created_by)
     values ($1,$2,$3,$4,$5,$6,$7) returning id`,
    [
      args.partyType,
      args.partyId,
      args.accountCode,
      args.docDate,
      formatCents(args.amount),
      args.direction,
      args.createdBy,
    ],
  );
  const dr: JournalLine[] = [];
  if (args.amount > 0n) {
    if (args.direction === "Debit") {
      dr.push(
        { account: args.accountCode, debit: args.amount, credit: 0n },
        { account: ACCOUNTS.EquityOpen, debit: 0n, credit: args.amount },
      );
    } else {
      dr.push(
        { account: args.accountCode, debit: 0n, credit: args.amount },
        { account: ACCOUNTS.EquityOpen, debit: args.amount, credit: 0n },
      );
    }
    await postJournal(q, {
      sourceType: "Opening",
      sourceId: row.id,
      docDate: args.docDate,
      createdBy: args.createdBy,
      memo: `Opening ${args.partyType}`,
      lines: dr,
    });
    if (args.accountCode === ACCOUNTS.CashVault || args.accountCode === ACCOUNTS.Bank) {
      await postTreasury(q, {
        docDate: args.docDate,
        direction: args.direction === "Debit" ? "Inflow" : "Outflow",
        wallet: args.accountCode === ACCOUNTS.CashVault ? "Vault" : "Bank",
        amount: args.amount,
        sourceType: "Opening",
        sourceId: row.id,
        description: "Opening balance",
      });
    }
  }
  return row.id;
}

/* ─────────────── wood ─────────────── */

export type WoodAgePatch = {
  weightTons: string;
  ageUnit?: AgeInputUnit | string;
  ageValue?: number | null;
  notes?: string;
  adminOverride?: boolean;
};

export async function postWoodDelivery(
  q: Q,
  args: {
    docDate: string;
    supplierId: number;
    woodTypeId: number;
    weightTons: string;
    pricePerTon: string;
    notes: string;
    createdBy: string;
    clientNonce?: string;
    ageUnit?: AgeInputUnit | string;
    ageValue?: number | null;
    adminOverride?: boolean;
    patches?: WoodAgePatch[];
  },
) {
  const nonce = args.clientNonce ? requireNonce(args.clientNonce) : undefined;
  if (nonce) {
    const replay = await findNonceId(q, "wood_deliveries", nonce);
    if (replay != null) {
      const prev = await one<{ id: number; total_amount: string }>(
        q,
        `select id, total_amount from wood_deliveries where id = $1`,
        [replay],
      );
      return { id: prev.id, totalAmount: String(prev.total_amount) };
    }
  }
  const p = parseCents(args.pricePerTon);
  const rawPatches = args.patches?.length
    ? args.patches
    : [{
        weightTons: args.weightTons,
        ageUnit: args.ageUnit,
        ageValue: args.ageValue,
        notes: args.notes,
        adminOverride: args.adminOverride,
      }];
  const assumed = !args.patches?.length && args.ageUnit == null;
  const parts: { tons: bigint; age: ReturnType<typeof normalizeCutAge>; notes: string; assumed: boolean }[] = [];
  let totalW = 0n;
  for (const patch of rawPatches) {
    const w = parseTons(patch.weightTons);
    if (w <= 0n) throw new PlantError("INVALID_QTY", "Weight must be greater than zero.");
    const age = normalizeCutAge({
      receiptDate: args.docDate,
      unit: patch.ageUnit ?? args.ageUnit ?? "NOW",
      value: patch.ageValue ?? args.ageValue ?? 0,
      adminOverride: patch.adminOverride ?? args.adminOverride,
    });
    parts.push({
      tons: w,
      age,
      notes: (patch.notes ?? "").trim(),
      assumed: assumed && patch.ageUnit == null,
    });
    totalW += w;
  }
  if (args.patches?.length) {
    const header = args.weightTons ? parseTons(args.weightTons) : totalW;
    if (header !== totalW) {
      throw new PlantError("INVALID_QTY", "Patch weights must add up to the delivery weight.");
    }
  }
  if (totalW <= 0n) throw new PlantError("INVALID_QTY", "Weight must be greater than zero.");
  const totalR = tonsTimesPrice(totalW, p);
  const row = await one<{ id: number }>(
    q,
    `insert into wood_deliveries
      (doc_date, supplier_id, wood_type_id, weight_tons, price_per_ton, total_amount, notes, client_nonce, created_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
    [
      args.docDate,
      args.supplierId,
      args.woodTypeId,
      formatTons(totalW),
      formatCents(p),
      formatCents(totalR),
      args.notes,
      nonce ?? null,
      args.createdBy,
    ],
  );
  for (const part of parts) {
    await q(
      `insert into wood_lots
        (delivery_id, wood_type_id, unit_cost, tons_original, tons_remaining, doc_date,
         age_input_unit, age_input_value, cut_date, age_days_at_receipt, age_assumed, notes)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [
        row.id,
        args.woodTypeId,
        formatCents(p),
        formatTons(part.tons),
        formatTons(part.tons),
        args.docDate,
        part.age.unit,
        part.age.value,
        part.age.cutDate,
        part.age.ageDaysAtReceipt,
        part.assumed,
        part.notes,
      ],
    );
  }
  await postJournal(q, {
    sourceType: "WoodDelivery",
    sourceId: row.id,
    docDate: args.docDate,
    createdBy: args.createdBy,
    memo: "Wood delivery",
    lines: [
      { account: ACCOUNTS.WoodInventory, debit: totalR, credit: 0n, memo: "Wood in" },
      { account: ACCOUNTS.AP, debit: 0n, credit: totalR, memo: "Supplier AP" },
    ],
  });
  return { id: row.id, totalAmount: formatCents(totalR) };
}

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
  },
) {
  const nonce = args.clientNonce ? requireNonce(args.clientNonce) : undefined;
  if (nonce) {
    const replay = await findNonceId(q, "supplier_payments", nonce);
    if (replay != null) return { id: replay };
  }
  const amt = parseCents(args.amount);
  if (amt <= 0n) throw new PlantError("INVALID_AMOUNT", "Amount must be greater than zero.");
  if (args.paymentMethod === "CreditOnAccount" || args.paymentMethod === "Mixed") {
    throw new PlantError("INVALID_METHOD", "Supplier payment must be CashVault or Bank.");
  }
  const row = await one<{ id: number }>(
    q,
    `insert into supplier_payments
      (doc_date, supplier_id, amount, payment_method, notes, client_nonce, created_by)
     values ($1,$2,$3,$4,$5,$6,$7) returning id`,
    [
      args.docDate,
      args.supplierId,
      formatCents(amt),
      args.paymentMethod,
      args.notes,
      nonce ?? null,
      args.createdBy,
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
  if (cb.wallet) {
    await postTreasury(q, {
      docDate: args.docDate,
      direction: "Outflow",
      wallet: cb.wallet,
      amount: amt,
      sourceType: "SupplierPayment",
      sourceId: row.id,
      description: "Supplier payment",
    });
  }
  return { id: row.id };
}

export async function postCharcoalPurchase(
  q: Q,
  args: {
    docDate: string;
    supplierId: number;
    gradeId: number;
    bagWeightKg: string;
    bags: number;
    pricePerBag: string;
    paymentMethod: PaymentMethod;
    notes: string;
    createdBy: string;
    clientNonce?: string;
  },
) {
  const nonce = args.clientNonce ? requireNonce(args.clientNonce) : undefined;
  if (nonce) {
    const replay = await findNonceId(q, "charcoal_purchases", nonce);
    if (replay != null) return { id: replay };
  }
  if (args.bags < 1) throw new PlantError("INVALID_QTY", "Bags must be at least 1.");
  const bw = parseKg(args.bagWeightKg);
  if (bw <= 0n) throw new PlantError("INVALID_QTY", "Bag weight must be greater than zero.");
  const price = parseCents(args.pricePerBag);
  if (price < 0n) throw new PlantError("INVALID_AMOUNT", "Price cannot be negative.");
  const total = bagsTimesPrice(args.bags, price);
  if (total <= 0n) throw new PlantError("INVALID_AMOUNT", "Purchase total must be greater than zero.");
  if (args.paymentMethod === "Mixed") {
    throw new PlantError("INVALID_METHOD", "Purchase must be CashVault, Bank, or CreditOnAccount.");
  }
  await one<{ id: number }>(q, `select id from charcoal_grades where id = $1 and is_active`, [
    args.gradeId,
  ]);
  const supplier = await one<{ id: number; is_active: boolean }>(
    q,
    `select id, is_active from suppliers where id = $1`,
    [args.supplierId],
  );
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
      formatKg(bw),
      args.bags,
      formatCents(price),
      formatCents(total),
      args.paymentMethod,
      args.notes,
      nonce ?? null,
      args.createdBy,
    ],
  );
  const output = bagsToTons(args.bags, bw);
  const cpb = costPerBag6(total, args.bags);
  await q(`insert into bag_weights (kg) values ($1) on conflict (kg) do nothing`, [formatKg(bw)]);
  await q(
    `insert into charcoal_lots
      (batch_id, purchase_id, grade_id, bag_weight_kg, bags_original, bags_remaining,
       tons_original, tons_remaining, cost_per_bag, closed_doc_date)
     values (null,$1,$2,$3,$4,$4,$5,$5,$6,$7)`,
    [row.id, args.gradeId, formatKg(bw), args.bags, formatTons(output), formatRate6(cpb), args.docDate],
  );
  await postJournal(q, {
    sourceType: "CharcoalPurchase",
    sourceId: row.id,
    docDate: args.docDate,
    createdBy: args.createdBy,
    memo: "Charcoal bag purchase",
    lines: [
      { account: ACCOUNTS.CharcoalInventory, debit: total, credit: 0n, memo: "Bags in" },
      { account: ACCOUNTS.AP, debit: 0n, credit: total, memo: "Supplier AP" },
    ],
  });
  if (args.paymentMethod === "CashVault" || args.paymentMethod === "Bank") {
    await postSupplierPayment(q, {
      docDate: args.docDate,
      supplierId: args.supplierId,
      amount: formatCents(total),
      paymentMethod: args.paymentMethod,
      notes: "Bag purchase",
      createdBy: args.createdBy,
      clientNonce: args.clientNonce ? `${args.clientNonce}:pay` : undefined,
    });
  }
  return { id: row.id, totalAmount: formatCents(total) };
}


