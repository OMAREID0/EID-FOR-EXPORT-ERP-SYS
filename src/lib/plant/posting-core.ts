import {
  type Cents,
  allocateByWeight,
  bagsTimesPrice,
  bagsToTons,
  costPerBag6,
  formatCents,
  formatKg,
  formatRate6,
  formatTons,
  parseCents,
  parseKg,
  parseRate6,
  parseTons,
  tonsTimesPrice,
} from "./decimal.ts";
import { assertDocumentDate } from "./dates.ts";
import { assertPeriodOpen } from "./periods.ts";
import { writeAudit } from "./audit.ts";
import { PlantError } from "./errors.ts";
import { supplierBalanceCents } from "./party-balance.ts";
import { normalizeCutAge, type AgeInputUnit } from "./wood-age.ts";
import {
  ACCOUNTS,
  type Direction,
  type LedgerSide,
  type PaymentMethod,
  type Role,
  type Wallet,
  isCashMethod,
  isWallet,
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
  /** Overrides the account's own cost center. Leave empty to use the account's. */
  center?: "Factory" | "Trading" | "Admin" | null;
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
  owner_moves: "owner_moves",
  wood_settlements: "wood_settlements",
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
    reversalOfId?: number | null;
    /** Only for steps that can happen again to the same document, such as closing a reopened
     * kiln run. The caller must have checked the document's status in the same transaction. */
    repeatable?: boolean;
  },
) {
  assertDocumentDate(args.docDate);
  await assertPeriodOpen(q, args.docDate);
  assertBalanced(args.lines);
  const entry = await one<{ id: number }>(
    q,
    `insert into journal_entries
       (source_type, source_id, doc_date, memo, created_by, reversal_of_id, revision)
     values ($1,$2,$3,$4,$5,$6,
       case when $7::boolean
         then (select coalesce(max(revision), 0) + 1 from journal_entries where source_type = $1 and source_id = $2)
         else 1 end) returning id`,
    [
      args.sourceType,
      args.sourceId,
      args.docDate,
      args.memo,
      args.createdBy,
      args.reversalOfId ?? null,
      args.repeatable ?? false,
    ],
  );
  for (const line of args.lines) {
    if (line.debit === 0n && line.credit === 0n) continue;
    await q(
      `insert into journal_lines (entry_id, account_code, debit, credit, memo, cost_center)
       values ($1,$2,$3,$4,$5,$6)`,
      [
        entry.id,
        line.account,
        formatCents(line.debit),
        formatCents(line.credit),
        line.memo ?? "",
        line.center ?? null,
      ],
    );
  }
  await writeAudit(q, {
    userId: args.createdBy,
    entity: "JournalEntry",
    entityId: String(entry.id),
    action: args.reversalOfId ? "Reverse" : "Post",
    after: {
      sourceType: args.sourceType,
      sourceId: args.sourceId,
      docDate: args.docDate,
      memo: args.memo,
      reversalOfId: args.reversalOfId ?? null,
    },
  });
  return entry.id;
}

/** Linked reversal. The original stays. A second reversal of the same entry is rejected. */
export async function reverseJournal(
  q: Q,
  args: { entryId: number; docDate: string; createdBy: string; reason: string },
): Promise<number> {
  const reason = args.reason.trim();
  if (!reason) {
    throw new PlantError("REASON_REQUIRED", "A reason is required to reverse a journal.");
  }
  const entry = await one<{
    id: number;
    reversal_of_id: number | null;
    reversed_by_id: number | null;
  }>(
    q,
    `select id, reversal_of_id, reversed_by_id from journal_entries where id = $1`,
    [args.entryId],
  );
  if (entry.reversal_of_id != null) {
    throw new PlantError(
      "CANNOT_REVERSE_REVERSAL",
      "A reversal journal cannot itself be reversed.",
    );
  }
  if (entry.reversed_by_id != null) {
    throw new PlantError("ALREADY_REVERSED", "This journal is already reversed.");
  }
  const lines = await q<{
    account_code: string;
    debit: string;
    credit: string;
    memo: string;
    cost_center: JournalLine["center"];
  }>(
    `select account_code, debit::text, credit::text, memo, cost_center
     from journal_lines where entry_id = $1 order by id`,
    [args.entryId],
  );
  if (!lines.length) throw new PlantError("NOT_FOUND", "Journal has no lines.", 404);
  const revId = await postJournal(q, {
    sourceType: "reversal",
    sourceId: args.entryId,
    docDate: args.docDate,
    createdBy: args.createdBy,
    memo: `Reversal of #${args.entryId}: ${reason}`,
    reversalOfId: args.entryId,
    lines: lines.map((line) => ({
      account: line.account_code,
      debit: money(line.credit),
      credit: money(line.debit),
      memo: line.memo,
      center: line.cost_center,
    })),
  });
  await q(
    `update journal_entries set reversed_by_id = $2 where id = $1 and reversed_by_id is null`,
    [args.entryId, revId],
  );
  return revId;
}

const REVERSIBLE_SOURCES = ["WoodDelivery", "Sale", "SupplierPayment", "CustomerPayment"] as const;
export type ReversibleSource = (typeof REVERSIBLE_SOURCES)[number];

/** Reverse the journal of a posted plant document. The source row is not edited. */
export async function reversePostedDocument(
  q: Q,
  args: { sourceType: ReversibleSource; sourceId: number; docDate: string; createdBy: string; reason: string },
): Promise<number> {
  if (!REVERSIBLE_SOURCES.includes(args.sourceType)) {
    throw new PlantError("VALIDATION", "That document cannot be reversed here.");
  }
  const rows = await q<{ id: number }>(
    `select id from journal_entries where source_type = $1 and source_id = $2`,
    [args.sourceType, args.sourceId],
  );
  const entry = rows[0];
  if (!entry) throw new PlantError("NOT_FOUND", "No posted journal for that document.", 404);
  return reverseJournal(q, {
    entryId: entry.id,
    docDate: args.docDate,
    createdBy: args.createdBy,
    reason: args.reason,
  });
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

/** Refuse a vault or bank outflow the wallet cannot cover. No override document. */
export async function assertWalletCovers(q: Q, wallet: Wallet, amount: Cents): Promise<void> {
  if (amount <= 0n) return;
  const bal = await walletBalance(q, wallet);
  if (amount > bal) {
    throw new PlantError("INSUFFICIENT_FUNDS", "This outflow is above the wallet balance.");
  }
}

/** Open payable from the same party lines the screen, CSV, and movements use. */
export async function supplierOpenPayable(q: Q, supplierId: number): Promise<Cents> {
  return supplierBalanceCents(q, supplierId);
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
  if (args.direction === "Outflow") await assertWalletCovers(q, args.wallet, args.amount);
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
  const { SOLE_ADMIN_EMAIL } = await import("../auth/sole-admin.ts");
  if ((email ?? "").trim().toLowerCase() !== SOLE_ADMIN_EMAIL) {
    throw new PlantError("FORBIDDEN", "This plant has one admin. New accounts are closed.", 403);
  }
  await q(
    `insert into plant_staff (user_id, display_name, email, role, language, is_active)
     values ($1,$2,$3,'Admin','en', true)`,
    [userId, displayName || email || "Admin", email],
  );
}

/* ─────────────── openings ─────────────── */

/** Control account for an opening. Callers do not choose a code. */
export function openingControlAccount(partyType: string): string {
  switch (partyType) {
    case "Customer":
      return ACCOUNTS.AR;
    case "Supplier":
      return ACCOUNTS.AP;
    case "Worker":
      return ACCOUNTS.WagesPayable;
    default:
      if (isWallet(partyType)) return walletAccount(partyType);
      throw new PlantError("OPENING_ACCOUNT", "That party is not on the opening map.");
  }
}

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
  assertDocumentDate(args.docDate);
  await assertPeriodOpen(q, args.docDate);
  if (args.amount < 0n) throw new PlantError("INVALID_AMOUNT", "Opening amount cannot be negative.");
  const account = openingControlAccount(args.partyType);
  if (args.accountCode !== account) {
    throw new PlantError(
      "OPENING_ACCOUNT",
      "An opening posts to the control account for that party.",
    );
  }
  const named = args.partyType === "Customer" || args.partyType === "Supplier" || args.partyType === "Worker";
  if (named && (args.partyId == null || args.partyId <= 0)) {
    throw new PlantError("OPENING_ACCOUNT", "That opening needs the party.");
  }
  if (!named && args.partyId != null) {
    throw new PlantError("OPENING_ACCOUNT", "Vault and bank openings have no party.");
  }
  const wallet = isWallet(args.partyType) ? args.partyType : null;
  if (args.amount > 0n && args.direction === "Credit" && wallet) {
    await assertWalletCovers(q, wallet, args.amount);
  }
  const row = await one<{ id: number }>(
    q,
    `insert into opening_balances
      (party_type, party_id, account_code, doc_date, amount, direction, created_by)
     values ($1,$2,$3,$4,$5,$6,$7) returning id`,
    [
      args.partyType,
      args.partyId,
      account,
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
        { account, debit: args.amount, credit: 0n },
        { account: ACCOUNTS.EquityOpen, debit: 0n, credit: args.amount },
      );
    } else {
      dr.push(
        { account, debit: 0n, credit: args.amount },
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
    if (wallet) {
      await postTreasury(q, {
        docDate: args.docDate,
        direction: args.direction === "Debit" ? "Inflow" : "Outflow",
        wallet,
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
      return { id: prev.id, totalAmount: String(prev.total_amount), countAgain: false };
    }
  }
  assertDocumentDate(args.docDate);
  await assertPeriodOpen(q, args.docDate);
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
  const unloading = parseCents(args.unloadingCost?.trim() || "0");
  if (unloading < 0n) throw new PlantError("INVALID_AMOUNT", "Unloading cost cannot be negative.");
  const unloadingMethod = unloading > 0n ? (args.unloadingMethod ?? "CashVault") : null;
  if (unloadingMethod === "Mixed") {
    throw new PlantError("INVALID_METHOD", "Pay the unloading from one cash box, or owe it.");
  }
  const lotValues = allocateByWeight(parts.map((part) => part.tons), totalR + unloading);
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
      formatTons(totalW),
      formatCents(p),
      formatCents(totalR),
      args.notes,
      nonce ?? null,
      args.createdBy,
      formatCents(unloading),
      unloadingMethod,
    ],
  );
  const stage = args.stage ?? "Ready";
  if (stage !== "Stock" && stage !== "Drying" && stage !== "Ready") {
    throw new PlantError("VALIDATION", "Wood stage must be stock, drying, or ready.");
  }
  for (const [index, part] of parts.entries()) {
    await q(
      `insert into wood_lots
        (delivery_id, wood_type_id, unit_cost, tons_original, tons_remaining, doc_date,
         age_input_unit, age_input_value, cut_date, age_days_at_receipt, age_assumed, notes,
         stage, moisture_note, storage_location, drying_started_on, ready_on, value_piastres)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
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
        stage,
        args.moistureNote ?? "",
        args.storageLocation ?? "",
        stage === "Drying" ? args.docDate : null,
        stage === "Ready" ? args.docDate : null,
        lotValues[index]!.toString(),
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
      { account: ACCOUNTS.WoodInventory, debit: totalR + unloading, credit: 0n, memo: "Wood in" },
      { account: ACCOUNTS.AP, debit: 0n, credit: totalR, memo: "Supplier AP" },
      ...(unloadingMethod === "CreditOnAccount"
        ? [{ account: ACCOUNTS.AP, debit: 0n, credit: unloading, memo: "Unloading" }]
        : unloadingMethod
          ? cashBankLines(unloadingMethod, unloading, "pay").lines
          : []),
    ],
  });
  const unloadingWallet = unloadingMethod ? paymentWallet(unloadingMethod) : null;
  if (unloadingWallet) {
    await postTreasury(q, {
      docDate: args.docDate,
      direction: "Outflow",
      wallet: unloadingWallet,
      amount: unloading,
      sourceType: "WoodDelivery",
      sourceId: row.id,
      description: "Truck unloading",
    });
  }
  const count = await lastWoodCount(q, args.woodTypeId);
  return {
    id: row.id,
    totalAmount: formatCents(totalR),
    unloading: formatCents(unloading),
    countAgain: count != null && count.docDate >= args.docDate,
  };
}

/**
 * The last time this species was counted. Wood typed later with the same or an earlier date was
 * already in that count, so the pile must be counted again to put the books right.
 */
export async function lastWoodCount(q: Q, woodTypeId: number) {
  const rows = await q<{ doc_date: string; tons_to_load: string }>(
    `select doc_date::text as doc_date, tons_to_load::text as tons_to_load from wood_settlements
      where wood_type_id = $1 order by doc_date desc, id desc limit 1`,
    [woodTypeId],
  );
  const row = rows[0];
  return row ? { docDate: row.doc_date.slice(0, 10), toLoad: tons(row.tons_to_load) } : null;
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
  assertDocumentDate(args.docDate);
  await assertPeriodOpen(q, args.docDate);
  const amt = parseCents(args.amount);
  if (amt <= 0n) throw new PlantError("INVALID_AMOUNT", "Amount must be greater than zero.");
  if (args.paymentMethod === "CreditOnAccount" || args.paymentMethod === "Mixed") {
    throw new PlantError("INVALID_METHOD", "Pay the supplier from a cash box or a bank.");
  }
  const open = await supplierOpenPayable(q, args.supplierId);
  if (amt > open) {
    throw new PlantError("INSUFFICIENT_PAYABLE", "Supplier payment is above the open payable.");
  }
  const payWallet = paymentWallet(args.paymentMethod);
  if (payWallet) await assertWalletCovers(q, payWallet, amt);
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
  assertDocumentDate(args.docDate);
  await assertPeriodOpen(q, args.docDate);
  if (args.bags < 1) throw new PlantError("INVALID_QTY", "Bags must be at least 1.");
  const bw = parseKg(args.bagWeightKg);
  if (bw <= 0n) throw new PlantError("INVALID_QTY", "Bag weight must be greater than zero.");
  const price = parseCents(args.pricePerBag);
  if (price < 0n) throw new PlantError("INVALID_AMOUNT", "Price cannot be negative.");
  const total = bagsTimesPrice(args.bags, price);
  if (total <= 0n) throw new PlantError("INVALID_AMOUNT", "Purchase total must be greater than zero.");
  if (args.paymentMethod === "Mixed") {
    throw new PlantError("INVALID_METHOD", "Pay from one cash box or bank, or buy on credit.");
  }
  const buyWallet = paymentWallet(args.paymentMethod);
  if (buyWallet) await assertWalletCovers(q, buyWallet, total);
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
       tons_original, tons_remaining, cost_per_bag, closed_doc_date, value_piastres, origin, wood_type_id)
     values (null,$1,$2,$3,$4,$4,$5,$5,$6,$7,$8,'Purchase',
       (select w.id from wood_types w join charcoal_grades g on g.code = w.code where g.id = $2))`,
    [
      row.id,
      args.gradeId,
      formatKg(bw),
      args.bags,
      formatTons(output),
      formatRate6(cpb),
      args.docDate,
      total.toString(),
    ],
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
  if (isCashMethod(args.paymentMethod)) {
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


