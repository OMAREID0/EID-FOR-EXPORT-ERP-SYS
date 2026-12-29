/** Cash boxes and banks: movements, transfers, bank fees, the owner's money, counts, and the asset list. */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { z } from "zod";
import { actor, fail } from "./api-shared";
import { type AssetCenter, ASSET_CENTERS, depreciationOf } from "./assets";
import { CASH_ABOUT } from "./cash-about";
import { heldOn, postCashCount } from "./cash-count";
import { localTodayISO } from "./dates";
import { formatCents, parseCents } from "./decimal";
import type { Name } from "./doc-names";
import {
  correctAsset,
  correctBankFee,
  correctPlain,
  disposeAsset,
  postAsset,
  OWNER_MOVES,
  postOwnerMove,
  postTransfer,
  taxYearToEnd,
  undoDisposal,
  walletBalance,
} from "./posting";
import { paperDay } from "./month-list";
import { getQ, withTx } from "./tx";
import { CASH_METHODS, type CashMethod, type Wallet, WALLETS } from "./types";

const walletZ = z.enum(WALLETS);
const correctsZ = { corrects: z.number().int().positive().optional() };

export const saveTransfer = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      docDate: z.string(),
      fromWallet: walletZ,
      toWallet: walletZ,
      amount: z.string(),
      notes: z.string(),
      clientNonce: z.string(),
      ...correctsZ,
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "treasury");
        const { corrects, ...typed } = data;
        const args = { ...typed, createdBy: s.userId };
        return corrects ? correctPlain(q, "Transfer", corrects, args, postTransfer) : postTransfer(q, args);
      });
    } catch (e) {
      fail(e);
    }
  });

/** The bank took another amount than its usual percent. */
export const saveBankFee = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ corrects: z.number().int().positive(), docDate: z.string(), amount: z.string() }))
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "treasury");
        return correctBankFee(q, data.corrects, { docDate: data.docDate, amount: data.amount, createdBy: s.userId });
      });
    } catch (e) {
      fail(e);
    }
  });

export const saveOwnerMove = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      docDate: z.string(),
      direction: z.enum(OWNER_MOVES),
      wallet: walletZ,
      amount: z.string(),
      notes: z.string().optional(),
      lastOfYear: z.boolean(),
      clientNonce: z.string(),
      ...correctsZ,
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "treasury");
        const { corrects, ...typed } = data;
        const args = { ...typed, notes: data.notes ?? "", createdBy: s.userId };
        return corrects ? correctPlain(q, "OwnerMove", corrects, args, postOwnerMove) : postOwnerMove(q, args);
      });
    } catch (e) {
      fail(e);
    }
  });

export const saveReconcile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ docDate: z.string(), wallet: walletZ, countedCash: z.string(), notes: z.string().optional() }))
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "treasury");
        return postCashCount(q, { ...data, notes: data.notes ?? "", createdBy: s.userId });
      });
    } catch (e) {
      fail(e);
    }
  });

type Movement = {
  id: number;
  doc_date: string;
  direction: "Inflow" | "Outflow";
  wallet: Wallet;
  amount: string;
  source_type: string;
  about: Name | null;
  /** What this screen can correct. Empty for the documents of other screens, and for lines that were taken back. */
  doc:
    | { id: number; replaces_id: number | null; from_wallet?: Wallet; to_wallet?: Wallet; direction?: (typeof OWNER_MOVES)[number]; last_of_year?: boolean; notes?: string }
    | null;
};

export const listTreasury = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      from: z.string().optional(),
      to: z.string().optional(),
      wallet: walletZ.optional(),
      countDate: z.string().optional(),
      countWallet: walletZ.optional(),
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      const q = await getQ();
      await actor(q, context.userId, "treasury");
      const balances: { wallet: Wallet; balance: string }[] = [];
      for (const wallet of WALLETS) balances.push({ wallet, balance: formatCents(await walletBalance(q, wallet)) });
      const rows = await q<Movement>(
        `select r.id, r.doc_date::text as doc_date, r.direction, r.wallet, r.amount::text as amount, r.source_type, a.about,
                case r.source_type
                  when 'Transfer' then (select to_jsonb(d) from cash_transfers d where d.id = r.source_id and d.reversed_on is null)
                  when 'BankFee' then (select to_jsonb(d) from bank_fees d where d.id = r.source_id and d.reversed_on is null)
                  when 'OwnerMove' then (select to_jsonb(d) from owner_moves d where d.id = r.source_id and d.reversed_on is null)
                end as doc
           from treasury_ledger r ${CASH_ABOUT}
          where r.doc_date between $1::date and $2::date and ($3::text is null or r.wallet = $3)
          order by r.doc_date desc, r.id desc limit case when $4::boolean then 300 end`,
        [data.from ?? "1900-01-01", data.to ?? "9999-12-31", data.wallet ?? null, !data.from],
      );
      const book = await heldOn(q, data.countWallet ?? "Vault", data.countDate ?? localTodayISO());
      return { balances, rows, book: formatCents(book), taxYear: await taxYearToEnd(q, localTodayISO()) };
    } catch (e) {
      fail(e);
    }
  });

/* ─────────────── the asset list ─────────────── */

export const saveAsset = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      docDate: z.string(),
      name: z.string(),
      center: z.enum(ASSET_CENTERS),
      value: z.string(),
      startMonth: z.string(),
      lifeMonths: z.number().int().nullable(),
      paymentMethod: z.enum([...CASH_METHODS, "CreditOnAccount", "Owned"]),
      supplierId: z.number().nullable(),
      notes: z.string(),
      clientNonce: z.string(),
      ...correctsZ,
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "treasury");
        const { corrects, ...typed } = data;
        const args = { ...typed, createdBy: s.userId };
        return corrects ? correctAsset(q, corrects, args) : postAsset(q, args);
      });
    } catch (e) {
      fail(e);
    }
  });

export const saveAssetOut = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.number(), docDate: z.string(), amount: z.string(), wallet: walletZ }))
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "treasury");
        return disposeAsset(q, { ...data, createdBy: s.userId });
      });
    } catch (e) {
      fail(e);
    }
  });

export const saveAssetBack = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.number() }))
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "treasury");
        return undoDisposal(q, { id: data.id, createdBy: s.userId });
      });
    } catch (e) {
      fail(e);
    }
  });

export const listAssets = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      const q = await getQ();
      await actor(q, context.userId, "treasury");
      const month = `${localTodayISO().slice(0, 7)}-01`;
      const shares = await depreciationOf(q, month);
      const rows = await q<{
        id: number;
        doc_date: string;
        name: string;
        center: AssetCenter;
        value: string;
        taken: string;
        start_month: string;
        life_months: number | null;
        payment_method: CashMethod | "CreditOnAccount" | "Owned";
        supplier_id: number | null;
        notes: string;
        disposed_on: string | null;
        disposal_amount: string | null;
        replaces_id: number | null;
      }>(
        `select a.id, ${paperDay("Asset", "a")}::text as doc_date, a.name, a.center, a.value::text as value, a.start_month::text as start_month,
                a.life_months, a.payment_method, a.supplier_id, a.notes, a.disposed_on::text as disposed_on,
                a.disposal_amount::text as disposal_amount, a.replaces_id,
                (select coalesce(sum(d.amount), 0) from asset_depreciation d where d.asset_id = a.id)::text as taken
           from fixed_assets a where a.reversed_on is null order by a.disposed_on is not null, a.id`,
      );
      return rows.map((a) => ({
        ...a,
        left: formatCents(parseCents(a.value) - parseCents(a.taken)),
        month: formatCents(shares.find((s) => s.assetId === a.id)?.amount ?? 0n),
      }));
    } catch (e) {
      fail(e);
    }
  });
