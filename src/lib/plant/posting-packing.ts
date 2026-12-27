/**
 * Empty bags are a stock of their own, held at cost in account 1410. They never count as
 * charcoal. Bags leave at their average cost, and the last ones take all that is left.
 */
import { type Cents, formatCents, parseCents, parseScaled, shareOfValue } from "./decimal.ts";
import { assertDocumentDate } from "./dates.ts";
import { PlantError } from "./errors.ts";
import { signedLine } from "./late-cost.ts";
import { postSupplierPayment } from "./posting-buy.ts";
import {
  type Q,
  assertWalletCovers,
  findNonceId,
  one,
  postJournal,
  requireNonce,
  reverseEntries,
} from "./posting-core.ts";
import { ACCOUNTS, type PaymentMethod, isCashMethod, paymentWallet } from "./types.ts";

type MoveKind = "Bought" | "Kiln" | "Sale" | "Container" | "Count" | "FromCharcoal" | "Reversal";
type MoveSource = { docDate: string; sourceType: string; sourceId: number };

async function loadItem(q: Q, itemId: number) {
  const row = await one<{ id: number; name: string; quantity: number; value: string }>(
    q,
    `select id, name, quantity, value_piastres::text as value from packing_items where id = $1 for update`,
    [itemId],
  );
  return { id: row.id, name: row.name, quantity: Number(row.quantity), value: BigInt(row.value) };
}

async function moveItem(
  q: Q,
  source: MoveSource,
  args: { itemId: number; kind: MoveKind; quantity: number; value: Cents },
) {
  await q(
    `update packing_items set quantity = quantity + $2, value_piastres = value_piastres + $3::bigint where id = $1`,
    [args.itemId, args.quantity, args.value.toString()],
  );
  await q(
    `insert into packing_moves (doc_date, item_id, kind, quantity, value_piastres, source_type, source_id)
     values ($1,$2,$3,$4,$5,$6,$7)`,
    [source.docDate, args.itemId, args.kind, args.quantity, args.value.toString(), source.sourceType, source.sourceId],
  );
}

export async function savePackingItem(
  q: Q,
  args: { id?: number; name: string; bagTypeId: number | null; isActive?: boolean },
) {
  const name = args.name.trim();
  if (!name) throw new PlantError("VALIDATION", "Name is required.");
  const clash = await q<{ id: number }>(`select id from packing_items where name = $1 and id <> $2`, [name, args.id ?? 0]);
  if (clash[0]) throw new PlantError("VALIDATION", "A bag with that name already exists.");
  const row = args.id
    ? await one<{ id: number }>(
        q,
        `update packing_items set name = $2, bag_type_id = $3, is_active = $4 where id = $1 returning id`,
        [args.id, name, args.bagTypeId, args.isActive ?? true],
      )
    : await one<{ id: number }>(
        q,
        `insert into packing_items (name, bag_type_id) values ($1,$2) returning id`,
        [name, args.bagTypeId],
      );
  return { id: row.id };
}

export type PackingUse = { itemId: number; quantity: number };

function wholeBags(quantity: number): number {
  if (!Number.isInteger(quantity) || quantity < 1) {
    throw new PlantError("INVALID_QTY", "The number of empty bags must be a whole number, at least 1.");
  }
  return quantity;
}

async function priceOf(q: Q, use: PackingUse) {
  const quantity = wholeBags(use.quantity);
  const item = await loadItem(q, use.itemId);
  if (item.quantity < quantity) {
    throw new PlantError(
      "INSUFFICIENT_PACKING",
      `Only ${item.quantity} empty bags of ${item.name} are in stock, and ${quantity} are needed.`,
    );
  }
  return { item, quantity, value: shareOfValue(item.value, BigInt(quantity), BigInt(item.quantity)) };
}

/** What these empty bags would cost now. Nothing is taken. */
export async function quotePacking(q: Q, uses: PackingUse[]): Promise<Cents> {
  let cost = 0n;
  for (const use of uses) cost += (await priceOf(q, use)).value;
  return cost;
}

/** Take empty bags out. Returns what they cost. The caller posts it. */
export async function takePacking(
  q: Q,
  source: MoveSource,
  kind: "Kiln" | "Sale" | "Container",
  uses: PackingUse[],
): Promise<Cents> {
  let cost = 0n;
  for (const use of uses) {
    const { item, quantity, value } = await priceOf(q, use);
    await moveItem(q, source, { itemId: item.id, kind, quantity: -quantity, value: -value });
    cost += value;
  }
  return cost;
}

/** Put back every empty bag a document still holds. Returns what they cost. */
export async function returnPacking(q: Q, source: MoveSource): Promise<Cents> {
  const rows = await q<{ item_id: number; quantity: number; value: string }>(
    `select item_id, sum(quantity)::int as quantity, sum(value_piastres)::text as value from packing_moves
      where source_type = $1 and source_id = $2
      group by item_id having sum(quantity) <> 0 or sum(value_piastres) <> 0 order by item_id`,
    [source.sourceType, source.sourceId],
  );
  let cost = 0n;
  for (const row of rows) {
    await moveItem(q, source, {
      itemId: row.item_id,
      kind: "Reversal",
      quantity: -Number(row.quantity),
      value: -BigInt(row.value),
    });
    cost -= BigInt(row.value);
  }
  return cost;
}

export type PackingPurchaseArgs = {
  docDate: string;
  itemId: number;
  quantity: number;
  /** For the whole lot. Empty bags are often bought by the bundle. */
  totalAmount: string;
  paymentMethod: PaymentMethod;
  supplierId: number | null;
  notes: string;
  createdBy: string;
  clientNonce?: string;
};

function readPurchase(args: PackingPurchaseArgs) {
  const quantity = wholeBags(args.quantity);
  const total = parseCents(args.totalAmount);
  if (total <= 0n) throw new PlantError("INVALID_AMOUNT", "Amount must be greater than zero.");
  if (!isCashMethod(args.paymentMethod) && args.paymentMethod !== "CreditOnAccount") {
    throw new PlantError("INVALID_METHOD", "Pay from one cash box or bank, or buy on credit.");
  }
  if (!args.supplierId) throw new PlantError("VALIDATION", "Choose the supplier.");
  return { quantity, total, supplierId: args.supplierId };
}

export async function buyPacking(q: Q, args: PackingPurchaseArgs) {
  const nonce = args.clientNonce ? requireNonce(args.clientNonce) : undefined;
  if (nonce) {
    const replay = await findNonceId(q, "packing_purchases", nonce);
    if (replay != null) return { id: replay };
  }
  assertDocumentDate(args.docDate);
  const { quantity, total, supplierId } = readPurchase(args);
  const item = await loadItem(q, args.itemId);
  const wallet = paymentWallet(args.paymentMethod);
  if (wallet) await assertWalletCovers(q, wallet, total);
  const row = await one<{ id: number }>(
    q,
    `insert into packing_purchases
      (doc_date, supplier_id, item_id, quantity, total_amount, payment_method, notes, client_nonce, created_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
    [
      args.docDate,
      supplierId,
      item.id,
      quantity,
      formatCents(total),
      args.paymentMethod,
      args.notes,
      nonce ?? null,
      args.createdBy,
    ],
  );
  const source = { docDate: args.docDate, sourceType: "PackingPurchase", sourceId: row.id };
  await moveItem(q, source, { itemId: item.id, kind: "Bought", quantity, value: total });
  await postJournal(q, {
    ...source,
    createdBy: args.createdBy,
    memo: `Empty bags: ${item.name}`,
    lines: [
      { account: ACCOUNTS.PackingMaterials, debit: total, credit: 0n },
      { account: ACCOUNTS.AP, debit: 0n, credit: total },
    ],
  });
  if (isCashMethod(args.paymentMethod)) {
    await postSupplierPayment(q, {
      docDate: args.docDate,
      supplierId,
      amount: formatCents(total),
      paymentMethod: args.paymentMethod,
      notes: "Empty bags",
      createdBy: args.createdBy,
      clientNonce: nonce ? `${nonce}:pay` : undefined,
      packingPurchaseId: row.id,
    });
  }
  return { id: row.id };
}

type PurchaseEntry = { docDate: string; createdBy: string; reason: string };

/** The ledger side of a purchase and of the payment made with it. */
async function reversePurchaseEntries(q: Q, id: number, entry: PurchaseEntry) {
  await reverseEntries(q, { ...entry, sourceType: "PackingPurchase", sourceId: id });
  const payments = await q<{ id: number }>(
    `update supplier_payments set reversed_on = $2 where packing_purchase_id = $1 and reversed_on is null returning id`,
    [id, entry.docDate],
  );
  for (const row of payments) await reverseEntries(q, { ...entry, sourceType: "SupplierPayment", sourceId: row.id });
}

/**
 * Take a purchase of empty bags back. They are held at an average cost, so what matters is that
 * enough bags are left. Value of bags that were already used at the old price cannot come out of
 * the stock: it goes to cost of sales.
 */
export async function reversePackingPurchase(q: Q, args: { id: number } & PurchaseEntry) {
  const p = await loadPurchase(q, args.id);
  const item = await loadItem(q, p.itemId);
  if (item.quantity < p.quantity) {
    throw new PlantError(
      "STOCK_USED",
      `${p.quantity} bags were bought and only ${item.quantity} of ${item.name} are left. You can still correct the price, supplier and count.`,
    );
  }
  await reversePurchaseEntries(q, args.id, args);
  const source = { docDate: args.docDate, sourceType: "PackingPurchase", sourceId: args.id };
  await moveItem(q, source, { itemId: item.id, kind: "Reversal", quantity: -p.quantity, value: -p.total });
  await settleItem(q, source, args, 0n);
}

/** Put a purchase right while its bags are in use: supplier, price, payment, count. */
export async function correctPackingPurchase(
  q: Q,
  id: number,
  args: PackingPurchaseArgs,
  entry: { docDate: string; reason: string },
) {
  const p = await loadPurchase(q, id);
  const next = readPurchase(args);
  const back = { ...entry, createdBy: args.createdBy };
  if (args.itemId !== p.itemId) {
    await reversePackingPurchase(q, { ...back, id });
    return buyPacking(q, args);
  }
  const item = await loadItem(q, p.itemId);
  if (item.quantity + next.quantity < p.quantity) {
    throw new PlantError("STOCK_USED", `${p.quantity - item.quantity} of these bags were already used.`);
  }
  await reversePurchaseEntries(q, id, back);
  // The new bags come in first, so the stock never passes below zero.
  const made = await buyPacking(q, args);
  const source = { docDate: entry.docDate, sourceType: "PackingPurchase", sourceId: id };
  await moveItem(q, source, { itemId: item.id, kind: "Reversal", quantity: -p.quantity, value: -p.total });
  // Bags of this purchase that are gone were charged at the old price.
  const gone = BigInt(Math.max(0, p.quantity - item.quantity));
  await settleItem(q, source, back, shareOfValue(next.total - p.total, gone, BigInt(p.quantity)));
  return made;
}

async function loadPurchase(q: Q, id: number) {
  const row = await one<{ item_id: number; quantity: number; total: string }>(
    q,
    `select item_id, quantity, round(total_amount * 100)::bigint::text as total from packing_purchases where id = $1`,
    [id],
  );
  return { itemId: row.item_id, quantity: Number(row.quantity), total: BigInt(row.total) };
}

/** Charge the change of price of used bags, and never leave value without bags, or below zero. */
async function settleItem(q: Q, source: MoveSource, entry: PurchaseEntry, used: Cents) {
  const { item_id } = await one<{ item_id: number }>(q, `select item_id from packing_purchases where id = $1`, [source.sourceId]);
  const item = await loadItem(q, item_id);
  let out = used;
  if (item.quantity === 0) out = item.value;
  else if (item.value - out < 0n) out = item.value;
  if (out === 0n) return;
  await moveItem(q, source, { itemId: item.id, kind: "Count", quantity: 0, value: -out });
  await postJournal(q, {
    sourceType: "PackingAverage",
    sourceId: source.sourceId,
    docDate: source.docDate,
    createdBy: entry.createdBy,
    memo: entry.reason,
    lines: [signedLine(ACCOUNTS.SalesCOGS, out, "Empty bags already used"), signedLine(ACCOUNTS.PackingMaterials, -out)],
  });
}

/** The empty bags really on the shelf. Missing ones are a cost, found ones a gain at average cost. */
export async function countPacking(
  q: Q,
  args: { docDate: string; itemId: number; counted: number; createdBy: string },
) {
  assertDocumentDate(args.docDate);
  if (!Number.isInteger(args.counted) || args.counted < 0) {
    throw new PlantError("INVALID_QTY", "The count must be a whole number.");
  }
  const item = await loadItem(q, args.itemId);
  const change = args.counted - item.quantity;
  if (change === 0) return { quantityDifference: 0, valueDifference: "0.00" };
  let value: Cents;
  if (change < 0) {
    value = -shareOfValue(item.value, BigInt(-change), BigInt(item.quantity));
  } else {
    const last = await q<{ quantity: number; value: string }>(
      `select quantity, value_piastres::text as value from packing_moves
        where item_id = $1 and quantity > 0 and value_piastres > 0 order by id desc limit 1`,
      [item.id],
    );
    const base = item.quantity > 0 ? { quantity: item.quantity, value: item.value } : last[0];
    if (!base) throw new PlantError("PRICE_NEEDED", "These bags were never bought. Type them as a purchase.");
    value = (BigInt(base.value) * BigInt(change)) / BigInt(base.quantity);
  }
  const row = await one<{ id: number }>(q, `select nextval('packing_moves_id_seq')::int as id`);
  const source = { docDate: args.docDate, sourceType: "PackingCount", sourceId: row.id };
  await moveItem(q, source, { itemId: item.id, kind: "Count", quantity: change, value });
  if (value !== 0n) {
    await postJournal(q, {
      ...source,
      createdBy: args.createdBy,
      memo: `Count of empty bags: ${item.name}`,
      lines: [signedLine(ACCOUNTS.PackingMaterials, value), signedLine(ACCOUNTS.StockCount, -value)],
    });
  }
  return { quantityDifference: change, valueDifference: formatCents(value) };
}

/**
 * Before this version the only way to buy empty bags was a screen that added full bags of
 * charcoal. This moves such a lot to the empty bags, at what it cost, without touching profit.
 */
export async function moveLotToPacking(
  q: Q,
  args: { lotId: number; itemId: number; docDate: string; createdBy: string },
) {
  assertDocumentDate(args.docDate);
  const lot = await one<{ origin: string; remaining: string; original: string; value: string }>(
    q,
    `select origin, bags_remaining::text as remaining, bags_original::text as original, value_piastres::text as value
       from charcoal_lots where id = $1 for update`,
    [args.lotId],
  );
  const left = parseScaled(lot.remaining, 3);
  if (lot.origin !== "Purchase" || left <= 0n) {
    throw new PlantError("VALIDATION", "Only bought bags that are still in stock can be moved.");
  }
  if (left % 1000n !== 0n) {
    throw new PlantError("INVALID_QTY", "Part of a bag was used as charcoal. Count this lot first.");
  }
  const quantity = Number(left / 1000n);
  const value = BigInt(lot.value);
  await q(
    `update charcoal_lots set bags_remaining = 0, tons_remaining = 0, value_piastres = 0, internal_piastres = 0 where id = $1`,
    [args.lotId],
  );
  const source = { docDate: args.docDate, sourceType: "PackingFromCharcoal", sourceId: args.lotId };
  await moveItem(q, source, { itemId: args.itemId, kind: "FromCharcoal", quantity, value });
  if (value !== 0n) {
    await postJournal(q, {
      ...source,
      createdBy: args.createdBy,
      memo: "Empty bags that were entered as charcoal",
      lines: [signedLine(ACCOUNTS.PackingMaterials, value), signedLine(ACCOUNTS.CharcoalInventory, -value)],
    });
  }
  return { quantity, value: formatCents(value) };
}
