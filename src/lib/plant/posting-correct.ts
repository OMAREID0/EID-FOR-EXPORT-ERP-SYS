/**
 * Putting a posted document right. The document itself is never edited: it is taken back in
 * full, and a new one stands in its place. Ledger, stock, cash and the party's statement move
 * together, in one transaction.
 *
 * A document of a closed month is put right on the first day of the oldest open month. Its
 * profit effect is then marked as a correction, so it does not move the markup of this month.
 */
import { type AssetArgs, assertAssetFree, moveDepreciation, postAsset } from "./assets.ts";
import { letCashCountsStand } from "./cash-count.ts";
import { letCountsStand } from "./counts.ts";
import { type Cents, formatCents, parseCents } from "./decimal.ts";
import { PlantError } from "./errors.ts";
import { undoCounts } from "./late-cost.ts";
import { correctionDay } from "./periods.ts";
import {
  type DeliveryArgs,
  type InPlaceOf,
  type PurchaseArgs,
  charcoalIsUsed,
  correctUsedDelivery,
  correctUsedPurchase,
  deliveryIsUsed,
  neverCame,
  postCharcoalPurchase,
  postWoodDelivery,
  purchaseIsUsed,
  repriceFoundWood,
  repriceLikeFirstDay,
  reverseCharcoalPurchase,
  reverseWoodDelivery,
  takeBackPurchaseCost,
  usersOfCharcoal,
} from "./posting-buy.ts";
import {
  type Q,
  assertNoWalletBelowZero,
  audit,
  feesOf,
  findNonceId,
  money,
  one,
  postOpening,
  reverseEntries,
  withSetting,
} from "./posting-core.ts";
import { type BankFeeArgs, postOtherBankFee } from "./posting-cash.ts";
import {
  type ExportInvoiceArgs,
  postExportInvoice,
  takeBackContainerCost,
  takeBackExportInvoice,
  takeBackExportPayment,
} from "./posting-export.ts";
import {
  type PackingPurchaseArgs,
  correctPackingPurchase,
  reversePackingPurchase,
  takeBackOpeningBags,
} from "./posting-packing.ts";
import { takeBackFullKiln } from "./posting-prod.ts";
import { type SaleArgs, dustPercentOf, postSale, refreshSalePaid, reverseSale } from "./posting-sales.ts";
import { type SortingArgs, bagsStandingIn, postSortingOrder, reverseSortingOrder } from "./posting-sort.ts";
import type { LedgerSide } from "./types.ts";

const TABLES = {
  WoodDelivery: "wood_deliveries",
  CharcoalPurchase: "charcoal_purchases",
  PurchaseCost: "purchase_costs",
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
  ExportInvoice: "export_invoices",
  ExportPayment: "export_payments",
  ContainerCost: "export_container_costs",
  Rebate: "export_rebates",
  Transfer: "cash_transfers",
  BankFee: "bank_fees",
  Asset: "fixed_assets",
  Opening: "opening_balances",
  OpeningStock: "opening_items",
} as const;

export type CorrectKind = keyof typeof TABLES;
export const CORRECT_KINDS = Object.keys(TABLES) as [CorrectKind, ...CorrectKind[]];

type Entry = { docDate: string; createdBy: string; reason: string };
type TakeBack = Entry & { id: number };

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

/**
 * A document that was itself posted as a correction of a closed month is still about that month.
 * Correcting it again, or cancelling it, must not touch the profit of the month it sits in. Its own
 * entry comes first: the last tax payment of a year writes a second one, about that year.
 */
async function correctedDate(q: Q, kind: CorrectKind, id: number): Promise<string | null> {
  const rows = await q<{ d: string | null }>(
    `select corrects_on::text as d from journal_entries
      where source_type = $1 and source_id = $2 and reversal_of_id is null order by id limit 1`,
    [LEDGER_NAME[kind] ?? kind, id],
  );
  return rows[0]?.d?.slice(0, 10) ?? null;
}

/** Take the document back: its ledger entries, its cash, and whatever it did to the stock. */
async function undo(q: Q, kind: CorrectKind, id: number, entry: Entry, cancelling: boolean) {
  const args = { ...entry, id };
  switch (kind) {
    case "WoodDelivery":
      return reverseWoodDelivery(q, args);
    case "CharcoalPurchase":
      return reverseCharcoalPurchase(q, args);
    case "PurchaseCost":
      return takeBackPurchaseCost(q, args);
    case "PackingPurchase":
      return reversePackingPurchase(q, args);
    case "Sale":
      return reverseSale(q, args);
    case "Sorting":
      return reverseSortingOrder(q, args);
    case "ExportInvoice":
      return takeBackExportInvoice(q, args);
    case "ExportPayment":
      return takeBackExportPayment(q, args);
    case "ContainerCost":
      return takeBackContainerCost(q, args);
    case "Asset":
      await assertAssetFree(q, id, cancelling);
      return reverseEntries(q, { ...entry, sourceType: kind, sourceId: id });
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
    case "OpeningStock":
      return takeBackOpeningItem(q, args);
    case "Opening":
    case "CustomerPayment":
    case "Payroll":
    case "OwnerMove":
    case "Rebate":
    case "Transfer":
    case "BankFee":
      return reverseEntries(q, { ...entry, sourceType: kind, sourceId: id });
  }
}

/** Something he had on the first day. It can only go back while nothing of it was used. */
async function takeBackOpeningItem(q: Q, args: TakeBack) {
  const item = await one<{ kind: "Wood" | "Kiln" | "Charcoal" | "Bags"; ref_id: number; quantity: string; value: string }>(
    q,
    `select kind, ref_id, quantity::text as quantity, value::text as value from opening_items where id = $1`,
    [args.id],
  );
  const value = money(item.value);
  if (item.kind === "Wood") {
    const lot = await one<{ id: number; woodTypeId: number; day: string; used: boolean }>(
      q,
      `select id, wood_type_id as "woodTypeId", doc_date::text as day, (tons_remaining <> tons_original or value_piastres <> $2::bigint) as used
         from wood_lots where id = $1 for update`,
      [item.ref_id, value.toString()],
    );
    const source = { sourceType: "OpeningCorrection", sourceId: args.id, docDate: args.docDate, createdBy: args.createdBy };
    if (!(await neverCame(q, source, args.reason, [lot]))) {
      throw new PlantError("STOCK_USED", "The kilns burned this wood, and there is not enough other wood.");
    }
    await q(`update wood_lots set tons_remaining = 0, value_piastres = 0, cancelled_on = $2 where id = $1`, [item.ref_id, args.docDate]);
  } else if (item.kind === "Charcoal") {
    // What the counts missed or found of these bags goes back. They stand, and take it from the others.
    await undoCounts(q, [item.ref_id], { ...args, sourceType: "OpeningCorrection", sourceId: args.id });
    if (await charcoalIsUsed(q, item.ref_id, value)) {
      throw new PlantError("STOCK_USED", `These bags were already used by ${await usersOfCharcoal(q, [item.ref_id])}.`);
    }
    await q(
      `update charcoal_lots set bags_remaining = 0, tons_remaining = 0, value_piastres = 0, cancelled_on = $2 where id = $1`,
      [item.ref_id, args.docDate],
    );
  } else if (item.kind === "Kiln") {
    await takeBackFullKiln(q, { batchId: item.ref_id, docDate: args.docDate, userId: args.createdBy });
  } else {
    await takeBackOpeningBags(q, { ...args, documentId: args.id, itemId: item.ref_id, quantity: Number(item.quantity), value });
  }
  await reverseEntries(q, { ...args, sourceType: "OpeningStock", sourceId: args.id });
  await repriceLikeFirstDay(q, args);
}

/** These come into the stock or leave it, so the counts since then have to stand. */
const MOVES_GOODS = new Set<CorrectKind>(["WoodDelivery", "CharcoalPurchase", "PackingPurchase", "Sale", "Sorting", "ContainerCost", "OpeningStock"]);

type Posted = { id: number };
type NewArgs = { docDate: string; createdBy: string; clientNonce?: string };

/**
 * Take a document back, and post `post` in its place when it is given. The cash boxes are
 * checked once at the end, so moving a payment to another box is not refused halfway.
 */
async function replace<A extends NewArgs, R extends Posted>(
  q: Q,
  args: { kind: CorrectKind; id: number; createdBy: string; reason?: string },
  /** With `ownUndo` it takes the old one back itself, and posts only the new one with `asNew`. */
  next: { args: A; post: (q: Q, args: A, entry: Entry & InPlaceOf) => Promise<R>; ownUndo?: boolean } | null,
): Promise<R | null> {
  const { kind, id, createdBy } = args;
  const table = TABLES[kind];
  const nonce = next?.args.clientNonce?.trim();
  if (nonce && kind !== "RunCost" && kind !== "BankFee") {
    const replay = await findNonceId(q, table as Parameters<typeof findNonceId>[1], nonce);
    if (replay != null) return { id: replay } as R;
  }
  const old = await one<{ doc_date: string; reversed_on: string | null; notebook: string | null }>(
    q,
    `select doc_date::text as doc_date, reversed_on::text as reversed_on, to_jsonb(d) ->> 'source_note' as notebook
       from ${table} d where id = $1 for update`,
    [id],
  );
  if (old.reversed_on) throw new PlantError("ALREADY_REVERSED", "This document was already corrected or cancelled.");
  const day = await correctionDay(q, old.doc_date.slice(0, 10));
  const heldFor = (await correctedDate(q, kind, id)) ?? day.correctsOn;
  const reason = args.reason?.trim() || (next ? "Typed wrong" : "Cancelled");
  const entry: Entry = { docDate: day.date, createdBy, reason };
  const paid = kind === "CharcoalPurchase" || kind === "PackingPurchase" || kind === "Sale"
    ? await q<{ sourceType: string; id: number }>(
        kind === "Sale"
          ? `select 'SaleCost' as "sourceType", id from sale_costs where sale_id = $1`
          : `select 'SupplierPayment' as "sourceType", id from supplier_payments
              where ${kind === "CharcoalPurchase" ? "purchase_id" : "packing_purchase_id"} = $1 and reversed_on is null`,
        [id],
      )
    : [{ sourceType: LEDGER_NAME[kind] ?? kind, id }];
  const feesBefore = await feesOf(q, paid);
  const asOld = <T>(post: () => Promise<T>) => withSetting(q, "app.corrects_on", heldFor ?? "", post);
  const work = () => withSetting(q, "app.defer_wallets", "on", async () => {
    // Marked first, so balances read while the new one posts leave the old one out.
    if (kind !== "Sorting") await q(`update ${table} set reversed_on = $2 where id = $1`, [id, day.date]);
    const takeBack = () => asOld(() => undo(q, kind, id, entry, !next));
    if (!next) {
      await takeBack();
      return { made: null };
    }
    const newDay = await correctionDay(q, next.args.docDate);
    // The day the books have it on is not always its real day. As long as it is not typed again, the real one stays.
    const correctsOn = (next.args.docDate === old.doc_date.slice(0, 10) ? heldFor : null) ?? newDay.correctsOn;
    if (!next.ownUndo) {
      // On another day the counts in between take the goods back first, before the new one uses them.
      const moved = MOVES_GOODS.has(kind) && (correctsOn ?? newDay.date) !== (heldFor ?? old.doc_date.slice(0, 10));
      await (moved ? letCountsStand(q, createdBy, async () => ((await takeBack()), {})) : takeBack());
    }
    const asNew = <T>(post: () => Promise<T>) => withSetting(q, "app.corrects_on", correctsOn ?? "", post);
    const post = () => next.post(q, { ...next.args, docDate: newDay.date }, { ...entry, asNew });
    // It stands on the same page of the same notebook.
    const made = await withSetting(q, "app.source_note", old.notebook ?? "", () =>
      withSetting(q, "app.fees_before", feesBefore, () => (next.ownUndo ? asOld(post) : asNew(post))),
    );
    await q(`update ${table} set replaces_id = $2 where id = $1`, [made.id, id]);
    return { made };
  });
  const made = await letCashCountsStand(q, createdBy, async () => {
    const done = await (MOVES_GOODS.has(kind) ? letCountsStand(q, createdBy, work) : work());
    if (kind === "WoodDelivery") await asOld(() => repriceFoundWood(q, id, entry));
    return done.made;
  });
  await assertNoWalletBelowZero(q);
  await audit(q, createdBy, kind, id, next ? "Correct" : "Cancel", null, made ? { replacedBy: made.id } : null, reason);
  return made;
}

type PlainKind =
  | "PurchaseCost"
  | "SalePayment"
  | "CustomerPayment"
  | "SupplierPayment"
  | "Expense"
  | "RunCost"
  | "Payroll"
  | "OwnerMove"
  | "ExportPayment"
  | "ContainerCost"
  | "Rebate"
  | "Transfer";

/**
 * Money or a debt of the first day, with another amount. The cash boxes are looked at once at the
 * end, so money that was spent since does not stand in the way.
 */
export async function correctOpening(q: Q, args: { id: number; amount: string; createdBy: string }): Promise<Posted> {
  const old = await one<{ partyType: string; partyId: number | null; accountCode: string; docDate: string; direction: LedgerSide }>(
    q,
    `select party_type as "partyType", party_id as "partyId", account_code as "accountCode", doc_date::text as "docDate", direction
       from opening_balances where id = $1`,
    [args.id],
  );
  const next = { ...old, docDate: old.docDate.slice(0, 10), amount: parseCents(args.amount), createdBy: args.createdBy };
  const post = async (t: Q, typed: typeof next) => ({ id: await postOpening(t, typed) });
  return (await replace(q, { kind: "Opening", id: args.id, createdBy: args.createdBy }, { args: next, post }))!;
}

/** Wood or charcoal of the first day. `post` writes the new one, and moves the cost of what was used since. */
export async function correctOpeningItem<R extends Posted>(
  q: Q,
  args: { id: number; createdBy: string },
  post: (q: Q, entry: Entry) => Promise<R>,
): Promise<R> {
  const { day } = await one<{ day: string }>(q, `select doc_date::text as day from opening_items where id = $1`, [args.id]);
  return (await replace(q, { kind: "OpeningStock", id: args.id, createdBy: args.createdBy }, {
    args: { docDate: day.slice(0, 10), createdBy: args.createdBy },
    ownUndo: true,
    post: (t, _, entry) => post(t, entry),
  }))!;
}

/** Documents that move no wood, charcoal or bags: payments, expenses, later costs, the owner's money. */
export async function correctPlain<A extends NewArgs, R extends Posted>(
  q: Q,
  kind: PlainKind,
  id: number,
  args: A,
  post: (q: Q, args: A) => Promise<R>,
): Promise<R> {
  return (await replace(q, { kind, id, createdBy: args.createdBy }, { args, post }))!;
}

/**
 * The day the goods came. A document that was put right after its month closed sits on the first
 * day of the next month, so the real day is kept as long as that date is not typed again.
 */
async function cameOn(q: Q, kind: "WoodDelivery" | "CharcoalPurchase", id: number, typed: string): Promise<string> {
  const real = await correctedDate(q, kind, id);
  const { d } = await one<{ d: string }>(q, `select doc_date::text as d from ${TABLES[kind]} where id = $1`, [id]);
  return real && typed === d.slice(0, 10) ? real : typed;
}

export async function correctWoodDelivery(q: Q, id: number, args: DeliveryArgs) {
  const typed = { ...args, receivedOn: await cameOn(q, "WoodDelivery", id, args.docDate) };
  const used = await deliveryIsUsed(q, id, typed.receivedOn);
  return (await replace(q, { kind: "WoodDelivery", id, createdBy: args.createdBy }, {
    args: typed,
    ownUndo: used,
    post: (_, a, entry) => (used ? correctUsedDelivery(q, id, a, entry) : postWoodDelivery(q, a)),
  }))!;
}

export async function correctCharcoalPurchase(q: Q, id: number, args: PurchaseArgs) {
  const typed = { ...args, receivedOn: await cameOn(q, "CharcoalPurchase", id, args.docDate) };
  const own = (await purchaseIsUsed(q, id)) || (await hasExtraCosts(q, id));
  return (await replace(q, { kind: "CharcoalPurchase", id, createdBy: args.createdBy }, {
    args: typed,
    ownUndo: own,
    post: (_, a, entry) => (own ? correctUsedPurchase(q, id, a, entry) : postCharcoalPurchase(q, a)),
  }))!;
}

async function hasExtraCosts(q: Q, purchaseId: number): Promise<boolean> {
  return (await q(`select 1 from purchase_costs where purchase_id = $1 and reversed_on is null limit 1`, [purchaseId])).length > 0;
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
    args: { ...args, dustPercent: await dustPercentOf(q, id) },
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

/** Other bags, kilograms or another day. Refused once some of its sorted charcoal was used. */
export async function correctSorting(q: Q, id: number, args: SortingArgs) {
  const had = await q<SortingArgs["inputs"][number]>(
    `select lot_id as "lotId", bags::float8 as bags from preparation_inputs where batch_id = $1`,
    [id],
  );
  return (await replace(q, { kind: "Sorting", id, createdBy: args.createdBy }, {
    args,
    post: async (_, a) => postSortingOrder(q, { ...a, inputs: await bagsStandingIn(q, a, had) }),
  }))!;
}

/** New prices, another rate or another day for the invoice of a container. The container stays shipped. */
export async function correctExportInvoice(q: Q, id: number, args: ExportInvoiceArgs) {
  return (await replace(q, { kind: "ExportInvoice", id, createdBy: args.createdBy }, {
    args,
    post: async (_, a) => {
      // The day typed on the form says which month it belongs to.
      await q(`update export_shipments set corrects_on = null where id = $1`, [a.shipmentId]);
      return postExportInvoice(q, a);
    },
  }))!;
}

export async function correctBankFee(q: Q, id: number, args: BankFeeArgs) {
  return (await replace(q, { kind: "BankFee", id, createdBy: args.createdBy }, {
    args,
    post: (_, a) => postOtherBankFee(q, id, a),
  }))!;
}

export async function correctAsset(q: Q, id: number, args: AssetArgs) {
  return (await replace(q, { kind: "Asset", id, createdBy: args.createdBy }, {
    args,
    post: async (_, a) => {
      const asset = await postAsset(q, a);
      await moveDepreciation(q, id, asset.id);
      return asset;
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
