/** Money between the owner's own cash boxes and banks, and what the bank takes. */
import { formatCents, parseCents } from "./decimal.ts";
import { assertDocumentDate } from "./dates.ts";
import { PlantError } from "./errors.ts";
import {
  type Q,
  assertWalletCovers,
  findNonceId,
  one,
  postBankFee,
  postJournal,
  postTreasury,
  requireNonce,
} from "./posting-core.ts";
import { type Wallet, isWallet, walletAccount } from "./types.ts";

export type TransferArgs = {
  docDate: string;
  fromWallet: Wallet;
  toWallet: Wallet;
  amount: string;
  notes: string;
  createdBy: string;
  clientNonce?: string;
};

const isBank = (wallet: Wallet) => wallet === "Bank" || wallet === "Bank2";

/** Never profit, and never cash in or out of the business. From one bank to the other, the bank takes its fee. */
export async function postTransfer(q: Q, args: TransferArgs) {
  const nonce = args.clientNonce ? requireNonce(args.clientNonce) : undefined;
  if (nonce) {
    const replay = await findNonceId(q, "cash_transfers", nonce);
    if (replay != null) return { id: replay };
  }
  assertDocumentDate(args.docDate);
  if (!isWallet(args.fromWallet) || !isWallet(args.toWallet)) {
    throw new PlantError("INVALID_METHOD", "Choose a cash box or a bank.");
  }
  if (args.fromWallet === args.toWallet) {
    throw new PlantError("INVALID_METHOD", "Choose two different cash boxes or banks.");
  }
  const amount = parseCents(args.amount);
  if (amount <= 0n) throw new PlantError("INVALID_AMOUNT", "Amount must be greater than zero.");
  await assertWalletCovers(q, args.fromWallet, amount);
  const row = await one<{ id: number }>(
    q,
    `insert into cash_transfers (doc_date, from_wallet, to_wallet, amount, notes, client_nonce, created_by)
     values ($1,$2,$3,$4,$5,$6,$7) returning id`,
    [args.docDate, args.fromWallet, args.toWallet, formatCents(amount), args.notes, nonce ?? null, args.createdBy],
  );
  const source = { sourceType: "Transfer", sourceId: row.id, docDate: args.docDate, createdBy: args.createdBy };
  await postJournal(q, {
    ...source,
    memo: args.notes || "Transfer",
    lines: [
      { account: walletAccount(args.toWallet), debit: amount, credit: 0n },
      { account: walletAccount(args.fromWallet), debit: 0n, credit: amount },
    ],
  });
  const move = { ...source, amount, description: args.notes || "Transfer" };
  await postTreasury(q, { ...move, direction: "Inflow", wallet: args.toWallet });
  await postTreasury(q, { ...move, direction: "Outflow", wallet: args.fromWallet, noFee: !isBank(args.toWallet) });
  return { id: row.id };
}

export type BankFeeArgs = { docDate: string; amount: string; createdBy: string };

/** The bank took another amount than its usual percent. The fee stays with the same payment. */
export async function postOtherBankFee(q: Q, oldId: number, args: BankFeeArgs) {
  const amount = parseCents(args.amount);
  if (amount <= 0n) throw new PlantError("INVALID_AMOUNT", "Amount must be greater than zero. To take the fee off, cancel it.");
  const old = await one<{ wallet: Wallet; source_type: string; source_id: number }>(
    q,
    `select wallet, source_type, source_id from bank_fees where id = $1`,
    [oldId],
  );
  return postBankFee(q, {
    docDate: args.docDate,
    wallet: old.wallet,
    amount,
    sourceType: old.source_type,
    sourceId: old.source_id,
    createdBy: args.createdBy,
  });
}
