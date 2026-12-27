/**
 * Putting a posted document right. The document itself is never edited: it is taken back in
 * full, and a new one stands in its place. Ledger, stock, cash and the party's statement move
 * together, in one transaction.
 *
 * A document of a closed month is put right on the first day of the oldest open month. Its
 * profit effect is then marked as a correction, so it does not move the markup of this month.
 */
import type { Cents } from "./decimal.ts";
import { formatCents } from "./decimal.ts";
import { PlantError } from "./errors.ts";
import { correctionDay } from "./periods.ts";
import {
  type DeliveryArgs,
  type PurchaseArgs,
  correctUsedDelivery,
  correctUsedPurchase,
  deliveryIsUsed,
  postCharcoalPurchase,
  postWoodDelivery,
  purchaseIsUsed,
  reverseCharcoalPurchase,
  reverseWoodDelivery,
} from "./posting-buy.ts";
import {
  type Q,
  assertNoWalletBelowZero,
  audit,
  findNonceId,
  money,
  one,
  reverseEntries,
  withSetting,
} from "./posting-core.ts";
import { type PackingPurchaseArgs, correctPackingPurchase, reversePackingPurchase } from "./posting-packing.ts";
import { type SaleArgs, postSale, refreshSalePaid, reverseSale } from "./posting-sales.ts";
import { reverseSortingOrder } from "./posting-sort.ts";

const TABLES = {
  WoodDelivery: "wood_deliveries",
  CharcoalPurchase: "charcoal_purchases",
  PackingPurchase: "packing_purchases",
  Sale: "sales_transactions",
  SalePayment: "sale_payments",
  CustomerPayment: "customer_payments",
  SupplierPayment: "supplier_payments",
  Expense: "expenses_ledger",
  RunCost: "batch_direct_costs",
  Payroll: "payroll_payouts",
  OwnerMove: "owner_moves",
  Sorting: "preparation_batches",
} as const;

export type CorrectKind = keyof typeof TABLES;
export const CORRECT_KINDS = Object.keys(TABLES) as [CorrectKind, ...CorrectKind[]];

type Entry = { docDate: string; createdBy: string; reason: string };

/** Money received with an invoice, or paid with a purchase, belongs to that document. */
function partOfAnother(what: string): never {
  throw new PlantError("VALIDATION", `This money belongs to ${what}. Correct that one instead.`);
}

async function laterPayments(q: Q, saleId: number): Promise<Cents> {
  const row = await one<{ v: string }>(
    q,
    `select coalesce(sum(amount), 0)::text as v from sale_payments
      where sale_id = $1 and not with_sale and reversed_on is null`,
    [saleId],
  );
  return money(row.v);
}

/** A cost inside a closed kiln run is in the price of its bags already. */
async function takeOutOfRun(q: Q, cost: { id: number; batch_id: number; amount: string }, on: string) {
  const run = await one<{ status: string }>(q, `select status from production_batches where id = $1`, [cost.batch_id]);
  if (run.status === "Closed") {
    throw new PlantError("IMMUTABLE", `This cost is inside kiln run ${cost.batch_id}, which is closed. Reopen the run first.`);
  }
  await q(`update batch_direct_costs set reversed_on = $2 where id = $1`, [cost.id, on]);
  await q(`update production_batches set total_direct_cost = total_direct_cost - $2::numeric where id = $1`, [
    cost.batch_id,
    cost.amount,
  ]);
}

const LEDGER_NAME: Partial<Record<CorrectKind, string>> = { RunCost: "BatchDirectCost" };

/** Take the document back: its ledger entries, its cash, and whatever it did to the stock. */
async function undo(q: Q, kind: CorrectKind, id: number, entry: Entry) {
  const args = { ...entry, id };
  switch (kind) {
    case "WoodDelivery":
      return reverseWoodDelivery(q, args);
    case "CharcoalPurchase":
      return reverseCharcoalPurchase(q, args);
    case "PackingPurchase":
      return reversePackingPurchase(q, args);
    case "Sale":
      return reverseSale(q, args);
    case "Sorting":
      return reverseSortingOrder(q, args);
    case "SalePayment": {
      const row = await one<{ sale_id: number; with_sale: boolean }>(
        q,
        `select sale_id, with_sale from sale_payments where id = $1`,
        [id],
      );
      if (row.with_sale) partOfAnother(`invoice ${row.sale_id}`);
      await reverseEntries(q, { ...entry, sourceType: kind, sourceId: id });
      await refreshSalePaid(q, row.sale_id);
      return;
    }
    case "SupplierPayment": {
      const row = await one<{ purchase_id: number | null; packing_purchase_id: number | null }>(
        q,
        `select purchase_id, packing_purchase_id from supplier_payments where id = $1`,
        [id],
      );
      if (row.purchase_id) partOfAnother(`the purchase of charcoal ${row.purchase_id}`);
      if (row.packing_purchase_id) partOfAnother(`the purchase of empty bags ${row.packing_purchase_id}`);
      return reverseEntries(q, { ...entry, sourceType: kind, sourceId: id });
    }
    case "Expense": {
      const costs = await q<{ id: number; batch_id: number; amount: string }>(
        `select id, batch_id, amount::text as amount from batch_direct_costs
          where source_type = 'Expense' and source_id = $1 and reversed_on is null`,
        [id],
      );
      for (const cost of costs) await takeOutOfRun(q, cost, entry.docDate);
      return reverseEntries(q, { ...entry, sourceType: kind, sourceId: id });
    }
    case "RunCost": {
      const cost = await one<{ id: number; batch_id: number; amount: string; source_type: string }>(
        q,
        `select id, batch_id, amount::text as amount, source_type from batch_direct_costs where id = $1`,
        [id],
      );
      if (cost.source_type !== "Direct") partOfAnother("another document");
      await takeOutOfRun(q, cost, entry.docDate);
      return reverseEntries(q, { ...entry, sourceType: LEDGER_NAME.RunCost!, sourceId: id });
    }
    case "CustomerPayment":
    case "Payroll":
    case "OwnerMove":
      return reverseEntries(q, { ...entry, sourceType: kind, sourceId: id });
  }
}

type Posted = { id: number };
type NewArgs = { docDate: string; createdBy: string; clientNonce?: string };

/**
 * Take a document back, and post `post` in its place when it is given. The cash boxes are
 * checked once at the end, so moving a payment to another box is not refused halfway.
 */
async function replace<A extends NewArgs, R extends Posted>(
  q: Q,
  args: { kind: CorrectKind; id: number; createdBy: string; reason?: string },
  next: { args: A; post: (q: Q, args: A, entry: Entry) => Promise<R>; ownUndo?: boolean } | null,
): Promise<R | null> {
  const { kind, id, createdBy } = args;
  const table = TABLES[kind];
  const nonce = next?.args.clientNonce?.trim();
  if (nonce && kind !== "RunCost" && kind !== "Sorting") {
    const replay = await findNonceId(q, table as Parameters<typeof findNonceId>[1], nonce);
    if (replay != null) return { id: replay } as R;
  }
  const old = await one<{ doc_date: string; reversed_on: string | null }>(
    q,
    `select doc_date::text as doc_date, reversed_on::text as reversed_on from ${table} where id = $1 for update`,
    [id],
  );
  if (old.reversed_on) throw new PlantError("ALREADY_REVERSED", "This document was already corrected or cancelled.");
  const day = await correctionDay(q, old.doc_date.slice(0, 10));
  const reason = args.reason?.trim() || (next ? "Typed wrong" : "Cancelled");
  const entry: Entry = { docDate: day.date, createdBy, reason };
  const made = await withSetting(q, "app.defer_wallets", "on", async () => {
    // Marked first, so balances read while the new one posts leave the old one out.
    if (kind !== "Sorting") await q(`update ${table} set reversed_on = $2 where id = $1`, [id, day.date]);
    if (!next?.ownUndo) {
      await withSetting(q, "app.corrects_on", day.correctsOn ?? "", () => undo(q, kind, id, entry));
    }
    if (!next) return null;
    const newDay = await correctionDay(q, next.args.docDate);
    const correctsOn = next.ownUndo ? day.correctsOn : newDay.correctsOn;
    const posted = await withSetting(q, "app.corrects_on", correctsOn ?? "", () =>
      next.post(q, { ...next.args, docDate: newDay.date }, entry),
    );
    await q(`update ${table} set replaces_id = $2 where id = $1`, [posted.id, id]);
    return posted;
  });
  await assertNoWalletBelowZero(q);
  await audit(q, createdBy, kind, id, next ? "Correct" : "Cancel", null, made ? { replacedBy: made.id } : null, reason);
  return made;
}

/** Documents that touch no stock: payments, expenses, run costs, the owner's money. */
export async function correctPlain<A extends NewArgs, R extends Posted>(
  q: Q,
  kind: "SalePayment" | "CustomerPayment" | "SupplierPayment" | "Expense" | "RunCost" | "Payroll" | "OwnerMove",
  id: number,
  args: A,
  post: (q: Q, args: A) => Promise<R>,
): Promise<R> {
  return (await replace(q, { kind, id, createdBy: args.createdBy }, { args, post }))!;
}

export async function correctWoodDelivery(q: Q, id: number, args: DeliveryArgs) {
  const typed = { ...args, receivedOn: args.docDate };
  const used = await deliveryIsUsed(q, id);
  return (await replace(q, { kind: "WoodDelivery", id, createdBy: args.createdBy }, {
    args: typed,
    ownUndo: used,
    post: (_, a, entry) => (used ? correctUsedDelivery(q, id, a, entry) : postWoodDelivery(q, a)),
  }))!;
}

export async function correctCharcoalPurchase(q: Q, id: number, args: PurchaseArgs) {
  const typed = { ...args, receivedOn: args.docDate };
  const own = (await purchaseIsUsed(q, id)) || (await hasExtraCosts(q, id));
  return (await replace(q, { kind: "CharcoalPurchase", id, createdBy: args.createdBy }, {
    args: typed,
    ownUndo: own,
    post: (_, a, entry) => (own ? correctUsedPurchase(q, id, a, entry) : postCharcoalPurchase(q, a)),
  }))!;
}

async function hasExtraCosts(q: Q, purchaseId: number): Promise<boolean> {
  return (await q(`select 1 from purchase_costs where purchase_id = $1 limit 1`, [purchaseId])).length > 0;
}

export async function correctPacking(q: Q, id: number, args: PackingPurchaseArgs) {
  return (await replace(q, { kind: "PackingPurchase", id, createdBy: args.createdBy }, {
    args,
    ownUndo: true,
    post: (_, a, entry) => correctPackingPurchase(q, id, a, entry),
  }))!;
}

/** Later payments of the customer stay, and belong to the new invoice. */
export async function correctSale(q: Q, id: number, args: SaleArgs) {
  const later = await laterPayments(q, id);
  return (await replace(q, { kind: "Sale", id, createdBy: args.createdBy }, {
    args,
    post: async (_, a) => {
      const sale = await postSale(q, a);
      if (later === 0n) return sale;
      const open = money(sale.revenue) - money(a.amountPaid);
      if (later > open) {
        throw new PlantError(
          "OVERPAY",
          `The customer already paid ${formatCents(later)} EGP later on this invoice, which is more than the new one leaves open. Correct those payments first.`,
        );
      }
      await q(`update sale_payments set sale_id = $2 where sale_id = $1 and not with_sale and reversed_on is null`, [
        id,
        sale.id,
      ]);
      await refreshSalePaid(q, sale.id);
      return sale;
    },
  }))!;
}

/** Take a document back without a new one. */
export async function cancelDocument(
  q: Q,
  args: { kind: CorrectKind; id: number; createdBy: string; reason: string },
) {
  if (args.kind === "Sale" && (await laterPayments(q, args.id)) !== 0n) {
    throw new PlantError("HAS_PAYMENTS", "The customer paid on this invoice later. Cancel those payments first.");
  }
  await replace(q, args, null);
  return { ok: true };
}
