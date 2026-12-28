/**
 * Empty bags are a stock of their own, held at cost in account 1410. They never count as
 * charcoal. Bags leave at their average cost, and the last ones take all that is left.
 */
import { changeCost } from "./container-books.ts";
import { type Cents, divAway, formatCents, parseCents, parseScaled, shareOfValue } from "./decimal.ts";
import { assertDocumentDate } from "./dates.ts";
import { PlantError } from "./errors.ts";
import { type CountedOn, addSharedCostToRun, matchDay, signedLine } from "./late-cost.ts";
import { correctionDay } from "./periods.ts";
import { postSupplierPayment } from "./posting-buy.ts";
import {
  type JournalLine,
  type Q,
  assertWalletCovers,
  findNonceId,
  one,
  postJournal,
  requireNonce,
  reverseEntries,
  withSetting,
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

/**
 * The counts since a day saw the bags as they were. When the books hold more or less on that day,
 * they found or missed as much less, the first count first. The caller works out the values again.
 * See letCountsStand for wood. Returns whether a count changed.
 */
async function letBagCountsStand(q: Q, itemId: number, since: string, change: number): Promise<boolean> {
  const counts = await q<{ id: number; day: string; off: number }>(
    `select * from (select source_id as id, min(coalesce(corrects_on, doc_date))::text as day, sum(quantity)::int as off, min(id) as first
                      from packing_moves where item_id = $1 and source_type = 'PackingCount' group by source_id) c
      where off <> 0 and day >= $2 order by first`,
    [itemId, since.slice(0, 10)],
  );
  let need = change;
  for (const { id, day, off } of counts) {
    if (need === 0) break;
    if (off < 0 !== need < 0) continue;
    const part = need < 0 ? Math.min(-need, -off) : -Math.min(need, off);
    const on = await correctionDay(q, day);
    await withSetting(q, "app.corrects_on", on.correctsOn ?? "", () =>
      moveItem(q, { docDate: on.date, sourceType: "PackingCount", sourceId: id }, { itemId, kind: "Count", quantity: part, value: 0n }),
    );
    need += part;
  }
  return need !== change;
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
  /** It takes the place of another purchase, which looks after the counts. */
  instead?: boolean;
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
  // They were there when the shelf was counted, so the count did not find these bags.
  if (!args.instead && (await letBagCountsStand(q, item.id, args.docDate, quantity))) {
    await revalueItem(q, item.id, { docDate: args.docDate, createdBy: args.createdBy, reason: "Typed after the count" });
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
 * enough bags are left. Bags that were used at the wrong average get their right cost.
 */
export async function reversePackingPurchase(q: Q, args: { id: number } & PurchaseEntry) {
  const p = await loadPurchase(q, args.id);
  await letBagCountsStand(q, p.itemId, p.day, -p.quantity);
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
  await revalueItem(q, item.id, args);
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
  const replace = async () => {
    const made = await buyPacking(q, { ...args, instead: args.itemId === p.itemId });
    // The bags take the place of the first ones, so uses since then get their price.
    await q(`update packing_purchases set replaces_id = $2 where id = $1`, [made.id, id]);
    return made;
  };
  if (args.itemId !== p.itemId) {
    const made = await replace();
    await reversePackingPurchase(q, { ...back, id });
    await revalueItem(q, args.itemId, back);
    return made;
  }
  await letBagCountsStand(q, p.itemId, p.day, next.quantity - p.quantity);
  const item = await loadItem(q, p.itemId);
  if (item.quantity + next.quantity < p.quantity) {
    throw new PlantError(
      "STOCK_USED",
      `${p.quantity - item.quantity} of these bags were already used. Keep the number ${p.quantity} and correct the amount instead: the cost is right then.`,
    );
  }
  await reversePurchaseEntries(q, id, back);
  // The new bags come in first, so the stock never passes below zero.
  const made = await replace();
  const source = { docDate: entry.docDate, sourceType: "PackingPurchase", sourceId: id };
  await moveItem(q, source, { itemId: item.id, kind: "Reversal", quantity: -p.quantity, value: -p.total });
  await revalueItem(q, item.id, back);
  return made;
}

async function loadPurchase(q: Q, id: number) {
  const row = await one<{ item_id: number; quantity: number; total: string; day: string }>(
    q,
    `select item_id, quantity, round(total_amount * 100)::bigint::text as total,
            plant_day_of('PackingPurchase', id, doc_date)::text as day from packing_purchases where id = $1`,
    [id],
  );
  return { itemId: row.item_id, quantity: Number(row.quantity), total: BigInt(row.total), day: row.day };
}

/* ─────────────── bags he had on the first day ─────────────── */

export async function addOpeningBags(
  q: Q,
  args: { docDate: string; documentId: number; itemId: number; quantity: number; value: Cents; createdBy: string },
) {
  if (!Number.isInteger(args.quantity) || args.quantity <= 0) {
    throw new PlantError("INVALID_QTY", "Type a whole number of bags.");
  }
  const item = await loadItem(q, args.itemId);
  const source = { docDate: args.docDate, sourceType: "OpeningStock", sourceId: args.documentId };
  await moveItem(q, source, { itemId: item.id, kind: "Bought", quantity: args.quantity, value: args.value });
  if (await letBagCountsStand(q, item.id, args.docDate, args.quantity)) {
    await revalueItem(q, item.id, { docDate: args.docDate, createdBy: args.createdBy, reason: "Bags of the first day were added" });
  }
}

export async function takeBackOpeningBags(
  q: Q,
  args: { docDate: string; documentId: number; itemId: number; quantity: number; value: Cents; createdBy: string; reason: string },
) {
  await letBagCountsStand(q, args.itemId, args.docDate, -args.quantity);
  const item = await loadItem(q, args.itemId);
  if (item.quantity < args.quantity) {
    throw new PlantError("STOCK_USED", `${args.quantity - item.quantity} of these bags were already used.`);
  }
  const source = { docDate: args.docDate, sourceType: "OpeningStock", sourceId: args.documentId };
  await moveItem(q, source, { itemId: item.id, kind: "Reversal", quantity: -args.quantity, value: -args.value });
  await revalueItem(q, item.id, args);
}

/* ─────────────── a price put right after bags were used ─────────────── */

type Lot = { quantity: number; value: Cents };
/** The shelf while its history is read, one move after the other. */
type Shelf = Lot & {
  /** What the last bags that came in cost. */
  lastPrice: Lot | null;
  /** What the last count took off, while nothing else has moved since. */
  missed: Lot | null;
};

const atPrice = (lot: Lot, quantity: number): Cents =>
  lot.quantity === 0 ? 0n : divAway(lot.value * BigInt(quantity), BigInt(lot.quantity));

/**
 * The value of bags that leave (below zero) or that a count finds. They have the average cost of
 * the shelf. A count typed again first gives back what the last one took, at the price it took.
 */
function valueOf(shelf: Shelf, change: number): Cents {
  if (shelf.quantity + change === 0) return -shelf.value;
  const price = shelf.quantity > 0 ? shelf : (shelf.lastPrice ?? { quantity: 0, value: 0n });
  if (change < 0) return -atPrice(price, -change);
  const back = Math.min(change, shelf.missed?.quantity ?? 0);
  return (back > 0 ? atPrice(shelf.missed!, back) : 0n) + atPrice(price, change - back);
}

/** Documents that bring bags in. What they cost is their own. */
const CAME_IN = new Set(["PackingPurchase", "PackingFromCharcoal", "OpeningStock"]);

type HeldBags = Lot & { sourceType: string; sourceId: number; kind: MoveKind; day: string; was: Cents };

/**
 * Work out again what every document paid for its empty bags, as if each purchase had been typed
 * right from the start. The difference goes to the kiln runs, sales, containers and counts that
 * took them, in their own months.
 */
async function revalueItem(q: Q, itemId: number, entry: PurchaseEntry) {
  const moves = await q<{
    kind: MoveKind; quantity: number; value: string; source_type: string; source_id: number; day: string; dropped: boolean;
  }>(
    `with recursive chain as (
       select id, id as first from packing_purchases where replaces_id is null
       union all
       select p.id, c.first from packing_purchases p join chain c on p.replaces_id = c.id)
     select m.kind, m.quantity, m.value_piastres::text as value, m.source_type, m.source_id, m.doc_date::text as day,
            coalesce(p.reversed_on is not null, false) as dropped
       from packing_moves m
       left join packing_purchases p on m.source_type = 'PackingPurchase' and p.id = m.source_id
       left join chain c on c.id = p.id
      where m.item_id = $1
      -- A corrected purchase stands where the first one stood, and what a count gave back at its count.
      order by coalesce((select min(b.id) from packing_moves b
                          where b.source_type = 'PackingPurchase' and b.source_id = c.first and b.kind = 'Bought'),
                        (select min(b.id) from packing_moves b
                          where m.source_type = 'PackingCount' and b.source_type = m.source_type and b.source_id = m.source_id), m.id), m.id`,
    [itemId],
  );
  const held = new Map<string, HeldBags>();
  for (const m of moves) {
    const key = `${m.source_type}:${m.source_id}`;
    const doc = held.get(key) ?? {
      sourceType: m.source_type, sourceId: m.source_id, kind: m.kind, day: m.day.slice(0, 10), quantity: 0, value: 0n, was: 0n,
    };
    doc.was += BigInt(m.value);
    held.set(key, doc);
  }

  const shelf: Shelf = { quantity: 0, value: 0n, lastPrice: null, missed: null };
  let lastUser: HeldBags | null = null;
  for (const m of moves) {
    if (m.quantity === 0 || m.dropped) continue;
    const doc = held.get(`${m.source_type}:${m.source_id}`)!;
    const cameIn = m.kind === "Bought" || m.kind === "FromCharcoal";
    const back = doc.quantity !== 0 && Math.sign(doc.quantity) !== Math.sign(m.quantity);
    const value = cameIn
      ? doc.was
      : back
        ? -shareOfValue(doc.value, BigInt(Math.abs(m.quantity)), BigInt(Math.abs(doc.quantity)))
        : valueOf(shelf, m.quantity);
    shelf.quantity += m.quantity;
    shelf.value += value;
    if (cameIn) shelf.lastPrice = { quantity: m.quantity, value };
    doc.quantity += m.quantity;
    doc.value += value;
    shelf.missed = m.kind === "Count" && doc.quantity < 0 ? { quantity: -doc.quantity, value: -doc.value } : null;
    if (!cameIn) lastUser = doc;
  }
  // No bags left, but some of their cost: it belongs to the last ones that were used.
  if (lastUser && (shelf.quantity <= 0 || shelf.value < 0n)) lastUser.value -= shelf.value;

  for (const doc of held.values()) {
    const cost = doc.was - doc.value;
    if (cost === 0n || CAME_IN.has(doc.sourceType)) continue;
    const source = { docDate: entry.docDate, sourceType: doc.sourceType, sourceId: doc.sourceId };
    await moveItem(q, source, { itemId, kind: doc.kind, quantity: 0, value: -cost });
    await chargeBags(q, doc, cost, entry);
  }
}

/** Empty bags cost a document more than it was charged, or less when `cost` is below zero. */
async function chargeBags(q: Q, doc: HeldBags, cost: Cents, entry: PurchaseEntry) {
  const from = signedLine(ACCOUNTS.PackingMaterials, -cost);
  const post = async (sourceType: string, lines: JournalLine[], on: CountedOn | null) => {
    const day = on && (await matchDay(q, entry.docDate, on));
    const journal = () =>
      postJournal(q, {
        sourceType, sourceId: doc.sourceId, repeatable: true, docDate: day?.date ?? entry.docDate, createdBy: entry.createdBy,
        memo: "Empty bags at their right price", lines: [...lines, from],
      });
    if (day) await withSetting(q, "app.corrects_on", day.correctsOn ?? "", journal);
    else await journal();
  };
  switch (doc.sourceType) {
    case "BatchPacking": {
      await q(`update batch_direct_costs set amount = amount + $2::numeric where batch_id = $1 and source_type = 'Packing'`, [
        doc.sourceId, formatCents(cost),
      ]);
      const source = { sourceType: "PackingPrice", sourceId: doc.sourceId, docDate: entry.docDate, createdBy: entry.createdBy };
      return post("PackingPrice", await addSharedCostToRun(q, source, { batchId: doc.sourceId, amount: cost }), null);
    }
    case "ContainerCost": {
      const account = await changeCost(q, doc.sourceId, cost, entry);
      return post("ContainerCost", [signedLine(account, cost)], null);
    }
    case "Sale": {
      const sale = await one<{ date: string; corrects_on: string | null }>(
        q,
        `select s.doc_date::text as date, (select e.corrects_on::text from journal_entries e
                                            where e.source_type = 'Sale' and e.source_id = s.id order by e.id limit 1) as corrects_on
           from sales_transactions s where s.id = $1`,
        [doc.sourceId],
      );
      const on = { date: sale.date.slice(0, 10), correctsOn: sale.corrects_on?.slice(0, 10) ?? null };
      return post("SalePacking", [signedLine(ACCOUNTS.SellingCosts, cost, "Empty bags")], on);
    }
    default:
      return post("PackingCountValue", [signedLine(ACCOUNTS.StockCount, cost)], { date: doc.day, correctsOn: null });
  }
}

/** The item that holds bags which were once entered as a lot of charcoal. */
export async function movedToPacking(q: Q, lotId: number): Promise<number | null> {
  const [moved] = await q<{ item_id: number }>(
    `select item_id from packing_moves where source_type = 'PackingFromCharcoal' and source_id = $1 limit 1`,
    [lotId],
  );
  return moved?.item_id ?? null;
}

/** Such bags turn out to have cost something else. */
export async function repriceMovedLot(q: Q, lotId: number, change: Cents, entry: PurchaseEntry) {
  const itemId = (await movedToPacking(q, lotId))!;
  const source = { docDate: entry.docDate, sourceType: "PackingFromCharcoal", sourceId: lotId };
  await moveItem(q, source, { itemId, kind: "FromCharcoal", quantity: 0, value: change });
  await postJournal(q, {
    ...source,
    repeatable: true,
    createdBy: entry.createdBy,
    memo: entry.reason,
    lines: [signedLine(ACCOUNTS.PackingMaterials, change), signedLine(ACCOUNTS.CharcoalInventory, -change)],
  });
  await revalueItem(q, itemId, entry);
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
  const [later] = await q<{ day: string | null }>(
    `select max(coalesce(corrects_on, doc_date))::text as day from packing_moves where item_id = $1 and quantity <> 0`,
    [item.id],
  );
  if (later?.day && later.day.slice(0, 10) > args.docDate) {
    throw new PlantError("LATER_STOCK", `These bags already moved on ${later.day.slice(0, 10)}. Count them with that date or later.`);
  }
  await q(`insert into stock_counts (doc_date, item_id, counted, created_by) values ($1,$2,$3,$4)`, [
    args.docDate, item.id, args.counted, args.createdBy,
  ]);
  const change = args.counted - item.quantity;
  if (change === 0) return { quantityDifference: 0, valueDifference: "0.00" };
  const last = async (where: string) => {
    const [row] = await q<{ quantity: number; value: string }>(
      `select abs(quantity)::int as quantity, abs(value_piastres)::text as value from packing_moves
        where item_id = $1 and ${where} order by id desc limit 1`,
      [item.id],
    );
    return row ? { quantity: Number(row.quantity), value: BigInt(row.value) } : null;
  };
  const lastPrice = await last("quantity > 0 and value_piastres > 0");
  if (change > 0 && item.quantity === 0 && !lastPrice) {
    throw new PlantError("PRICE_NEEDED", "These bags were never bought. Type them as a purchase.");
  }
  const newest = "id = (select max(id) from packing_moves where item_id = $1)";
  const missed = await last(`${newest} and kind = 'Count' and quantity < 0`);
  const value = valueOf({ quantity: item.quantity, value: item.value, lastPrice, missed }, change);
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
