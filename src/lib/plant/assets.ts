/**
 * Trucks, scales, buildings, land. Their cost reaches the profit a little every month, for as
 * long as they last. The month close posts it. Land has no life and keeps its value.
 */
import { type Cents, divAway, formatCents, parseCents } from "./decimal.ts";
import { assertDocumentDate } from "./dates.ts";
import { PlantError } from "./errors.ts";
import { signedLine } from "./late-cost.ts";
import {
  type JournalLine,
  type Q,
  assertWalletCovers,
  audit,
  cashBankLines,
  findNonceId,
  money,
  one,
  postJournal,
  postTreasury,
  requireNonce,
  reverseEntries,
} from "./posting-core.ts";
import { correctionDay } from "./periods.ts";
import { ACCOUNTS, type PaymentMethod, type Wallet, isWallet, paymentWallet, walletAccount } from "./types.ts";

export const ASSET_CENTERS = ["Factory", "Trading"] as const;
export type AssetCenter = (typeof ASSET_CENTERS)[number];

export type AssetArgs = {
  docDate: string;
  name: string;
  center: AssetCenter;
  /** What was paid, or what it is worth today when he had it before. */
  value: string;
  /** First month that carries a part of the cost, as 2026-03. */
  startMonth: string;
  /** Months it will last from there. Left out for land. */
  lifeMonths: number | null;
  /** Owned: he had it before these books. */
  paymentMethod: PaymentMethod | "Owned";
  supplierId?: number | null;
  notes: string;
  createdBy: string;
  clientNonce?: string;
};

const DEPRECIATION: Record<AssetCenter, string> = {
  Factory: ACCOUNTS.DepreciationFactory,
  Trading: ACCOUNTS.DepreciationTrading,
};

export async function postAsset(q: Q, args: AssetArgs) {
  const nonce = args.clientNonce ? requireNonce(args.clientNonce) : undefined;
  if (nonce) {
    const replay = await findNonceId(q, "fixed_assets", nonce);
    if (replay != null) return { id: replay };
  }
  assertDocumentDate(args.docDate);
  const name = args.name.trim();
  if (!name) throw new PlantError("VALIDATION", "Type the name of the asset.");
  if (!ASSET_CENTERS.includes(args.center)) throw new PlantError("VALIDATION", "Choose Factory or Trading.");
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(args.startMonth)) throw new PlantError("VALIDATION", "Choose the first month.");
  if (args.lifeMonths != null && !(Number.isInteger(args.lifeMonths) && args.lifeMonths > 0)) {
    throw new PlantError("VALIDATION", "Type how many months it will last.");
  }
  const value = parseCents(args.value);
  if (value <= 0n) throw new PlantError("INVALID_AMOUNT", "Amount must be greater than zero.");
  const credit = args.paymentMethod === "CreditOnAccount";
  if (credit && !args.supplierId) throw new PlantError("VALIDATION", "Credit on account requires a supplier.", 400);
  if (args.paymentMethod === "Mixed") throw new PlantError("INVALID_METHOD", "Pay from one cash box or bank, or on credit.");
  const wallet = args.paymentMethod === "Owned" ? null : paymentWallet(args.paymentMethod);
  if (wallet) await assertWalletCovers(q, wallet, value);
  const row = await one<{ id: number }>(
    q,
    `insert into fixed_assets
      (doc_date, name, center, value, start_month, life_months, payment_method, supplier_id, notes, client_nonce, created_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`,
    [
      args.docDate,
      name,
      args.center,
      formatCents(value),
      `${args.startMonth}-01`,
      args.lifeMonths,
      args.paymentMethod,
      credit ? args.supplierId : null,
      args.notes,
      nonce ?? null,
      args.createdBy,
    ],
  );
  const source = { sourceType: "Asset", sourceId: row.id, docDate: args.docDate, createdBy: args.createdBy };
  const from: JournalLine[] = wallet
    ? cashBankLines(args.paymentMethod as PaymentMethod, value, "pay").lines
    : [{ account: credit ? ACCOUNTS.AP : ACCOUNTS.EquityOpen, debit: 0n, credit: value }];
  await postJournal(q, { ...source, memo: name, lines: [{ account: ACCOUNTS.FixedAssets, debit: value, credit: 0n }, ...from] });
  if (wallet) await postTreasury(q, { ...source, direction: "Outflow", wallet, amount: value, description: name });
  return { id: row.id };
}

/** Months between two first days of a month. */
function monthsFrom(start: string, month: string): number {
  const [y1, m1] = start.split("-").map(Number);
  const [y2, m2] = month.split("-").map(Number);
  return (y2! - y1!) * 12 + (m2! - m1!);
}

/**
 * What one month takes of an asset: what is left of its cost, over the months it still lasts.
 * The last month takes all that is left. Changing the value or the life spreads the rest again.
 */
export function monthShare(asset: { left: Cents; startMonth: string; lifeMonths: number | null }, month: string): Cents {
  const gone = monthsFrom(asset.startMonth, month);
  if (asset.lifeMonths == null || gone < 0 || asset.left <= 0n) return 0n;
  const monthsLeft = asset.lifeMonths - gone;
  return monthsLeft <= 1 ? asset.left : divAway(asset.left, BigInt(monthsLeft));
}

type AssetRow = {
  id: number;
  name: string;
  center: AssetCenter;
  value: Cents;
  taken: Cents;
  startMonth: string;
  lifeMonths: number | null;
  disposedOn: string | null;
};

async function assetRows(q: Q, where: string, params: unknown[]): Promise<AssetRow[]> {
  const rows = await q<{
    id: number; name: string; center: AssetCenter; value: string; taken: string;
    start_month: string; life_months: number | null; disposed_on: string | null;
  }>(
    `select a.id, a.name, a.center, a.value::text as value, a.start_month::text as start_month, a.life_months,
            a.disposed_on::text as disposed_on,
            (select coalesce(sum(d.amount), 0) from asset_depreciation d where d.asset_id = a.id)::text as taken
       from fixed_assets a where ${where} order by a.id`,
    params,
  );
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    center: r.center,
    value: money(r.value),
    taken: money(r.taken),
    startMonth: r.start_month.slice(0, 10),
    lifeMonths: r.life_months,
    disposedOn: r.disposed_on?.slice(0, 10) ?? null,
  }));
}

/** The shares of one month, for the assets he had at its end. `month` is its first day. */
export async function depreciationOf(q: Q, month: string) {
  const rows = await assetRows(
    q,
    `a.reversed_on is null and a.doc_date < $1::date + interval '1 month'
     and (a.disposed_on is null or a.disposed_on >= $1::date + interval '1 month')`,
    [month],
  );
  return rows
    .map((a) => ({
      assetId: a.id,
      name: a.name,
      center: a.center,
      disposedOn: a.disposedOn,
      amount: monthShare({ left: a.value - a.taken, startMonth: a.startMonth, lifeMonths: a.lifeMonths }, month),
    }))
    .filter((a) => a.amount > 0n);
}

/** Post one month for every asset. Called once, by the month close. */
export async function postDepreciation(
  q: Q,
  args: { month: string; periodId: number; docDate: string; createdBy: string; /** Only so many days of the month. */ part?: { days: number; of: number } },
) {
  const { days, of } = args.part ?? { days: 1, of: 1 };
  const shares = (await depreciationOf(q, args.month))
    .map((s) => ({ ...s, amount: divAway(s.amount * BigInt(days), BigInt(of)) }))
    .filter((s) => s.amount > 0n);
  const lines: JournalLine[] = [];
  for (const center of ASSET_CENTERS) {
    const sum = shares.filter((s) => s.center === center).reduce((total, s) => total + s.amount, 0n);
    if (sum > 0n) lines.push({ account: DEPRECIATION[center], debit: sum, credit: 0n });
  }
  const total = shares.reduce((sum, s) => sum + s.amount, 0n);
  if (total === 0n) return { total };
  for (const s of shares) {
    await q(`insert into asset_depreciation (asset_id, month, amount) values ($1,$2,$3)`, [
      s.assetId,
      args.month,
      formatCents(s.amount),
    ]);
  }
  await postJournal(q, {
    sourceType: "Depreciation",
    sourceId: args.periodId,
    docDate: args.docDate,
    createdBy: args.createdBy,
    memo: `Depreciation ${args.month.slice(0, 7)}`,
    lines: [...lines, { account: ACCOUNTS.AccumulatedDepreciation, debit: 0n, credit: total }],
  });
  // An asset sold later than this month was already charged in full when it left. This month
  // now carries its share, so the month of the sale carries that much less.
  for (const s of shares) {
    if (!s.disposedOn) continue;
    await postJournal(q, {
      sourceType: "AssetOut",
      sourceId: s.assetId,
      repeatable: true,
      docDate: s.disposedOn,
      createdBy: args.createdBy,
      memo: `${s.name}: the share of ${args.month.slice(0, 7)}`,
      lines: [
        { account: ACCOUNTS.AccumulatedDepreciation, debit: s.amount, credit: 0n },
        { account: DEPRECIATION[s.center], debit: 0n, credit: s.amount },
      ],
    });
  }
  return { total };
}

/**
 * Sold, broken or thrown away. What is left of its cost, less the money received, is a cost of
 * that month. Money above it lowers the cost.
 */
export async function disposeAsset(
  q: Q,
  args: { id: number; docDate: string; amount: string; wallet: Wallet | null; createdBy: string },
) {
  assertDocumentDate(args.docDate);
  const [asset] = await assetRows(q, "a.id = $1 and a.reversed_on is null", [args.id]);
  if (!asset) throw new PlantError("NOT_FOUND", "Record not found.", 404);
  if (asset.disposedOn) throw new PlantError("ALREADY_REVERSED", "This asset already left the list.");
  const got = parseCents(args.amount.trim() || "0");
  if (got < 0n) throw new PlantError("INVALID_AMOUNT", "Amount cannot be negative.");
  if (got > 0n && !(args.wallet && isWallet(args.wallet))) {
    throw new PlantError("INVALID_METHOD", "Choose a cash box or a bank.");
  }
  const loss = asset.value - asset.taken - got;
  const source = { sourceType: "AssetOut", sourceId: asset.id, docDate: args.docDate, createdBy: args.createdBy };
  await postJournal(q, {
    ...source,
    repeatable: true,
    memo: `${asset.name} sold or written off`,
    lines: [
      ...(asset.taken > 0n ? [{ account: ACCOUNTS.AccumulatedDepreciation, debit: asset.taken, credit: 0n }] : []),
      ...(got > 0n ? [{ account: walletAccount(args.wallet!), debit: got, credit: 0n }] : []),
      ...(loss !== 0n ? [signedLine(DEPRECIATION[asset.center], loss)] : []),
      { account: ACCOUNTS.FixedAssets, debit: 0n, credit: asset.value },
    ],
  });
  if (got > 0n) {
    await postTreasury(q, { ...source, direction: "Inflow", wallet: args.wallet!, amount: got, description: asset.name });
  }
  await q(`update fixed_assets set disposed_on = $2, disposal_amount = $3, disposal_wallet = $4 where id = $1`, [
    asset.id,
    args.docDate,
    formatCents(got),
    got > 0n ? args.wallet : null,
  ]);
  await audit(q, args.createdBy, "Asset", asset.id, "Dispose", null, { docDate: args.docDate, amount: formatCents(got) });
  return { loss: formatCents(loss) };
}

/** Put an asset back on the list when it was taken off by mistake. */
export async function undoDisposal(q: Q, args: { id: number; createdBy: string }) {
  const [asset] = await assetRows(q, "a.id = $1 and a.reversed_on is null", [args.id]);
  if (!asset?.disposedOn) throw new PlantError("NOT_FOUND", "This asset is still on the list.", 404);
  const day = await correctionDay(q, asset.disposedOn);
  if (day.correctsOn) {
    throw new PlantError("PERIOD_HARD_CLOSED", "The month it left is closed. Put it on the list again as an asset he owns.");
  }
  await reverseEntries(q, {
    sourceType: "AssetOut", sourceId: asset.id, docDate: day.date, createdBy: args.createdBy, reason: "Put back on the list",
  });
  await q(
    `update fixed_assets set disposed_on = null, disposal_amount = null, disposal_wallet = null where id = $1`,
    [asset.id],
  );
  await audit(q, args.createdBy, "Asset", asset.id, "UndoDispose", { disposedOn: asset.disposedOn }, null);
  return { id: asset.id };
}

/** An asset that lost value in closed months can be put right, or sold. It cannot vanish. */
export async function assertAssetFree(q: Q, id: number, cancelling: boolean) {
  const [asset] = await assetRows(q, "a.id = $1", [id]);
  if (!asset) return;
  if (asset.disposedOn) throw new PlantError("IMMUTABLE", "This asset already left the list. Put it back first.");
  if (cancelling && asset.taken > 0n) {
    throw new PlantError("IMMUTABLE", "Closed months already carry a part of this asset. Mark it as sold or written off.");
  }
}

/** The corrected asset takes over what closed months already took. */
export async function moveDepreciation(q: Q, from: number, to: number) {
  await q(`update asset_depreciation set asset_id = $2 where asset_id = $1`, [from, to]);
}
