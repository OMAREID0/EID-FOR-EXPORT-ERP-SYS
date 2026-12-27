import {
  type Cents,
  formatCents,
  parseCents,
  parseKg,
  parseRate6,
  parseTons,
} from "./decimal.ts";
import { assertDocumentDate } from "./dates.ts";
import { assertPeriodOpen, correctionDay } from "./periods.ts";
import { percentOf, rateOn } from "./rates.ts";
import { writeAudit } from "./audit.ts";
import { PlantError } from "./errors.ts";
import { supplierBalanceCents } from "./party-balance.ts";
import {
  ACCOUNTS,
  type Direction,
  type LedgerSide,
  type PaymentMethod,
  type Role,
  type Wallet,
  WALLETS,
  WALLET_NAMES,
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
  purchase_costs: "purchase_costs",
  payroll_payouts: "payroll_payouts",
  sale_payments: "sale_payments",
  sift_documents: "sift_documents",
  export_shipments: "export_shipments",
  export_container_costs: "export_container_costs",
  export_payments: "export_payments",
  owner_moves: "owner_moves",
  packing_purchases: "packing_purchases",
  preparation_batches: "preparation_batches",
  wood_settlements: "wood_settlements",
  export_invoices: "export_invoices",
  export_rebates: "export_rebates",
  cash_transfers: "cash_transfers",
  fixed_assets: "fixed_assets",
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

/** For a query on journal_entries e: an entry that brings in what the factory had on its first day. */
export const OF_THE_FIRST_DAY = `exists (select 1 from journal_lines o where o.entry_id = e.id and o.account_code = '${ACCOUNTS.EquityOpen}')`;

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

/**
 * Linked reversal. The original stays. A second reversal of the same entry is rejected.
 * The reversal of a correction is a correction too, or it would count in this month's profit.
 */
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
    corrects_on: string | null;
  }>(
    q,
    `select id, reversal_of_id, reversed_by_id, corrects_on::text as corrects_on from journal_entries where id = $1`,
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
  const heldFor = entry.corrects_on ?? (await correctsOn(q)) ?? "";
  const revId = await withSetting(q, "app.corrects_on", heldFor, async () => {
    const id = await postJournal(q, {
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
    // The internal profit that counted as earned with this entry.
    await q(
      `insert into internal_moves
        (doc_date, kind, lot_id, batch_id, source_type, source_id, bags, cost_piastres, internal_piastres)
       select $2, case kind when 'Sold' then 'Reversal' else kind end, lot_id, batch_id, source_type, source_id,
              -bags, -cost_piastres, -internal_piastres
         from internal_moves where source_type = 'Journal' and source_id = $1 and kind in ('Sold', 'Count')`,
      [args.entryId, args.docDate],
    );
    return id;
  });
  await q(
    `update journal_entries set reversed_by_id = $2 where id = $1 and reversed_by_id is null`,
    [args.entryId, revId],
  );
  return revId;
}

/**
 * Settings of the database session that last for one piece of work:
 * app.corrects_on    marks its entries as corrections of that date (see migration 0020)
 * app.defer_wallets  checks the cash boxes once at the end instead of at every payment
 * app.source_note    the notebook and page that every new document keeps (see migration 0022)
 * app.fees_before    what the bank took for the payments that are being typed again
 */
export async function withSetting<T>(
  q: Q,
  name: "app.corrects_on" | "app.defer_wallets" | "app.source_note" | "app.fees_before",
  value: string,
  work: () => Promise<T>,
): Promise<T> {
  const before = await readSetting(q, name);
  await q(`select set_config($1, $2, false)`, [name, value]);
  try {
    return await work();
  } finally {
    // After a database error the transaction is dead, and its rollback clears the setting too.
    await q(`select set_config($1, $2, false)`, [name, before]).catch(() => undefined);
  }
}

async function readSetting(q: Q, name: string): Promise<string> {
  return (await q<{ v: string | null }>(`select current_setting($1, true) as v`, [name]))[0]?.v ?? "";
}

/** The date being put right by the work in progress, or null in normal work. */
export async function correctsOn(q: Q): Promise<string | null> {
  return (await readSetting(q, "app.corrects_on")) || null;
}

/** Take back every live entry of a document. Its cash rows are taken back the same way. */
export async function reverseEntries(
  q: Q,
  args: { sourceType: string; sourceId: number; docDate: string; createdBy: string; reason: string },
) {
  const entries = await q<{ id: number }>(
    `select id from journal_entries
      where source_type = $1 and source_id = $2 and reversed_by_id is null and reversal_of_id is null order by id`,
    [args.sourceType, args.sourceId],
  );
  for (const entry of entries) await reverseJournal(q, { ...args, entryId: entry.id });
  // What is still there: a document posted twice had its first rows taken back already, and old
  // versions could reverse the ledger without the cash.
  const cash = await q<{ wallet: Wallet; net: string }>(
    `select wallet, sum(case direction when 'Inflow' then amount else -amount end)::text as net
       from treasury_ledger where source_type in ($1, $1 || 'Reversal') and source_id = $2
      group by wallet having sum(case direction when 'Inflow' then amount else -amount end) <> 0 order by wallet`,
    [args.sourceType, args.sourceId],
  );
  for (const row of cash) {
    const net = money(row.net);
    await postTreasury(q, {
      docDate: args.docDate,
      direction: net > 0n ? "Outflow" : "Inflow",
      wallet: row.wallet,
      amount: net > 0n ? net : -net,
      sourceType: `${args.sourceType}Reversal`,
      sourceId: args.sourceId,
      description: args.reason,
      createdBy: args.createdBy,
    });
  }
  const fees = await q<{ id: number }>(
    `update bank_fees set reversed_on = $3 where source_type = $1 and source_id = $2 and reversed_on is null returning id`,
    [args.sourceType, args.sourceId, args.docDate],
  );
  for (const fee of fees) await reverseEntries(q, { ...args, sourceType: "BankFee", sourceId: fee.id });
}

/**
 * Take back every live entry of a document on the entry's own day, so each month gets back what
 * it was given. In a closed month: the first day of the oldest open one, as a correction.
 */
export async function reverseOnOwnDay(
  q: Q,
  args: { sourceType: string; sourceId: number; createdBy: string; reason: string },
) {
  const entries = await q<{ id: number; doc_date: string }>(
    `select id, doc_date::text as doc_date from journal_entries
      where source_type = $1 and source_id = $2 and reversed_by_id is null and reversal_of_id is null order by id`,
    [args.sourceType, args.sourceId],
  );
  for (const entry of entries) {
    const day = await correctionDay(q, entry.doc_date.slice(0, 10));
    await withSetting(q, "app.corrects_on", day.correctsOn ?? "", () =>
      reverseJournal(q, { ...args, entryId: entry.id, docDate: day.date }),
    );
  }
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
  if ((await readSetting(q, "app.defer_wallets")) === "on") return;
  const bal = await walletBalance(q, wallet);
  if (amount > bal) {
    throw new PlantError("INSUFFICIENT_FUNDS", "This outflow is above the wallet balance.");
  }
}

/** The check at the end of work that ran with app.defer_wallets. */
export async function assertNoWalletBelowZero(q: Q): Promise<void> {
  for (const wallet of WALLETS) {
    const balance = await walletBalance(q, wallet);
    if (balance < 0n) {
      throw new PlantError(
        "INSUFFICIENT_FUNDS",
        `${WALLET_NAMES[wallet]} would end ${formatCents(-balance)} EGP below zero.`,
      );
    }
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
    createdBy: string;
    /** Money taken out of the bank by hand, or a charge of the bank itself. */
    noFee?: boolean;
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
  const byTransfer = args.direction === "Outflow" && (args.wallet === "Bank" || args.wallet === "Bank2");
  if (byTransfer && !args.noFee && PAYMENT_SOURCES.includes(args.sourceType)) {
    const percent = await rateOn(q, "BankFee", "", args.docDate);
    const before = (JSON.parse((await readSetting(q, "app.fees_before")) || "[]") as FeeBefore[]).find(
      (p) => p.wallet === args.wallet && money(p.amount) === args.amount,
    );
    const fee = before ? money(before.fee) : percent ? percentOf(args.amount, percent) : 0n;
    if (fee > 0n) {
      const deferred = (await readSetting(q, "app.defer_wallets")) === "on";
      if (!deferred && fee > (await walletBalance(q, args.wallet))) {
        throw new PlantError(
          "INSUFFICIENT_FUNDS",
          `The bank also takes ${Number(percent)}% for a transfer, ${formatCents(fee)} EGP, and there is not enough left for it.`,
        );
      }
      await postBankFee(q, { ...args, amount: fee });
    }
  }
}

type FeeBefore = { wallet: Wallet; amount: string; fee: string };

/** Payments of a document from a bank, with what the bank took for each. The same payment typed again keeps it. */
export async function feesOf(q: Q, docs: { sourceType: string; id: number }[]): Promise<string> {
  const rows: FeeBefore[] = [];
  for (const doc of docs) {
    rows.push(...(await q<FeeBefore>(
      `select t.wallet, t.amount::text as amount,
              (select coalesce(sum(f.amount), 0) from bank_fees f
                where f.source_type = t.source_type and f.source_id = t.source_id and f.reversed_on is null)::text as fee
         from treasury_ledger t
        where t.source_type = $1 and t.source_id = $2 and t.direction = 'Outflow' and t.wallet in ('Bank', 'Bank2')`,
      [doc.sourceType, doc.id],
    )));
  }
  return JSON.stringify(rows);
}

/** Money paid to somebody. From a bank it goes by transfer, and the bank takes a percent. */
const PAYMENT_SOURCES = [
  "WoodDelivery",
  "SupplierPayment",
  "PurchaseCost",
  "BatchDirectCost",
  "Expense",
  "Payroll",
  "SaleCost",
  "ContainerCost",
  "Asset",
  "Transfer",
];

/** What the bank took for one payment. It is an Admin cost, with a row of its own to put right. */
export async function postBankFee(
  q: Q,
  args: { docDate: string; wallet: Wallet; amount: Cents; sourceType: string; sourceId: number; createdBy: string },
): Promise<{ id: number }> {
  const row = await one<{ id: number }>(
    q,
    `insert into bank_fees (doc_date, wallet, amount, source_type, source_id, created_by)
     values ($1,$2,$3,$4,$5,$6) returning id`,
    [args.docDate, args.wallet, formatCents(args.amount), args.sourceType, args.sourceId, args.createdBy],
  );
  const fee = { docDate: args.docDate, sourceType: "BankFee", sourceId: row.id, createdBy: args.createdBy };
  await postJournal(q, {
    ...fee,
    memo: "Bank fee",
    lines: [
      { account: ACCOUNTS.BankFees, debit: args.amount, credit: 0n },
      { account: walletAccount(args.wallet), debit: 0n, credit: args.amount },
    ],
  });
  await postTreasury(q, { ...fee, direction: "Outflow", wallet: args.wallet, amount: args.amount, description: "Bank fee" });
  return row;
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
  const [typed] = await q<{ id: number; earlier: boolean; nothing: boolean }>(
    `select o.id, o.amount = 0 as nothing, o.doc_date < c.go_live_date as earlier
       from opening_balances o cross join company_settings c
      where o.party_type = $1 and o.party_id is not distinct from $2::int and o.reversed_on is null`,
    [args.partyType, args.partyId],
  );
  // The program before this one wrote down that somebody had nothing.
  if (typed?.nothing) await q(`update opening_balances set reversed_on = $2 where id = $1`, [typed.id, args.docDate]);
  else if (typed?.earlier) {
    throw new PlantError("VALIDATION", "The books know this one from before the first day, so what he had that morning is in them already.");
  } else if (typed) {
    throw new PlantError("VALIDATION", "What this one had on the first day is in the books already. Cancel that line first.");
  }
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
        createdBy: args.createdBy,
      });
    }
  }
  return row.id;
}

/**
 * The last time this species was counted. Wood typed later with the same or an earlier date was
 * already in that count, so the pile must be counted again to put the books right.
 */
export async function lastWoodCount(q: Q, woodTypeId: number) {
  const rows = await q<{ doc_date: string; tons_to_load: string; typed_at: string }>(
    `select doc_date::text as doc_date, tons_to_load::text as tons_to_load, created_at_utc::text as typed_at
       from wood_settlements where wood_type_id = $1 order by doc_date desc, id desc limit 1`,
    [woodTypeId],
  );
  const row = rows[0];
  return row ? { docDate: row.doc_date.slice(0, 10), toLoad: tons(row.tons_to_load), typedAt: row.typed_at } : null;
}
