/**
 * Empty bags are a stock of their own, held at cost in account 1410. They never count as
 * charcoal. Bags leave at their average cost, and the last ones take all that is left.
 */
import { changeCost } from "./container-books.ts";
import { firstCountSince, giveBackMissed, sacksOf } from "./counts.ts";
import { type Cents, divAway, formatCents, parseCents, parseScaled, shareOfValue } from "./decimal.ts";
import { assertDocumentDate } from "./dates.ts";
import { PlantError } from "./errors.ts";
import { type CountedOn, addSharedCostToRun, matchDay, signedLine } from "./late-cost.ts";
import { correctionDay } from "./periods.ts";
import { type InPlaceOf, postSupplierPayment } from "./posting-buy.ts";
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
 * The books hold `change` more on the evening of a count than he counted, so the count misses as
 * much more, or finds as much less. Below zero it is the other way. Returns what the count took:
 * bags that are not on the shelf any more cannot be missed. See bagsAtCount for charcoal.
 */
export async function sacksAtCount(
  q: Q,
  at: { itemId: number; day: string },
  change: bigint,
  entry: PurchaseEntry,
): Promise<bigint> {
  const shelf = BigInt((await loadItem(q, at.itemId)).quantity);
  const took = change > shelf ? shelf : change;
  if (took === 0n) return 0n;
  const [count] = await q<{ id: number }>(
    `select source_id as id from packing_moves
      where item_id = $1 and source_type = 'PackingCount' and coalesce(corrects_on, doc_date) = $2::date order by id desc limit 1`,
    [at.itemId, at.day],
  );
  const id = count?.id ?? (await nextCountId(q));
  const on = await correctionDay(q, at.day);
  await withSetting(q, "app.corrects_on", on.correctsOn ?? "", () =>
    moveItem(q, { docDate: on.date, sourceType: "PackingCount", sourceId: id }, { itemId: at.itemId, kind: "Count", quantity: Number(-took), value: 0n }),
  );
  await revalueItem(q, at.itemId, entry);
  return took;
}

const nextCountId = async (q: Q) => (await one<{ id: number }>(q, `select nextval('packing_moves_id_seq')::int as id`)).id;

/**
 * Bags leave the shelf that never came, and more of them were used. A count since then saw bags
 * that the books would not hold: he had them all the same, so that count finds them. What was used
 * before it has to be there without them. Returns false when it was not.
 */
async function roomOnShelf(q: Q, p: { itemId: number; day: string }, gone: number, entry: PurchaseEntry): Promise<boolean> {
  const item = await loadItem(q, p.itemId);
  if (item.quantity >= gone) return true;
  const count = await firstCountSince(q, sacksOf(p.itemId), p.day);
  // What the books held before that count. Its amounts have four decimals.
  if (!count || count.counted + count.gap - count.off < BigInt(gone) * 10_000n) return false;
  await sacksAtCount(q, { itemId: p.itemId, day: count.day }, BigInt(item.quantity - gone), entry);
  return true;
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

/** Empty bags for a document of a day, with what a count gives back for it. */
async function readyPacking(q: Q, use: PackingUse, on: { docDate: string; createdBy: string }) {
  await giveBackMissed(q, sacksOf(use.itemId), { ...on, need: String(wholeBags(use.quantity)) });
  return priceOf(q, use);
}

/** What these empty bags would cost. A count can give some back for it, so the caller undoes the work. */
export async function quotePacking(q: Q, uses: PackingUse[], docDate: string): Promise<Cents> {
  let cost = 0n;
  for (const use of uses) cost += (await readyPacking(q, use, { docDate, createdBy: "preview" })).value;
  return cost;
}

/** Take empty bags out. Returns what they cost. The caller posts it. */
export async function takePacking(
  q: Q,
  { createdBy, ...source }: MoveSource & { createdBy: string },
  kind: "Kiln" | "Sale" | "Container",
  uses: PackingUse[],
): Promise<Cents> {
  let cost = 0n;
  for (const use of uses) {
    const { item, quantity, value } = await readyPacking(q, use, { docDate: source.docDate, createdBy });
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
      // Exactly what these goods cost, also when he still has money in advance.
      advance: true,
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
 * enough bags are left. Bags that were used at the wrong average get their right cost.
 */
export async function reversePackingPurchase(q: Q, args: { id: number } & PurchaseEntry) {
  const p = await loadPurchase(q, args.id);
  if (!(await roomOnShelf(q, p, p.quantity, args))) {
    const item = await loadItem(q, p.itemId);
    throw new PlantError(
      "STOCK_USED",
      `${p.quantity} bags were bought and only ${item.quantity} of ${item.name} are left. You can still correct the price, supplier and count.`,
    );
  }
  const item = await loadItem(q, p.itemId);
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
  entry: InPlaceOf,
) {
  const p = await loadPurchase(q, id);
  const next = readPurchase(args);
  const back = { ...entry, createdBy: args.createdBy };
  const replace = async () => {
    const made = await entry.asNew(() => buyPacking(q, args));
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
  if (!(await roomOnShelf(q, p, p.quantity - next.quantity, back))) {
    throw new PlantError(
      "STOCK_USED",
      `${await usedOf(q, p)} of these bags were already used. Keep the number ${p.quantity} and correct the amount instead: the cost is right then.`,
    );
  }
  await reversePurchaseEntries(q, id, back);
  // The new bags come in first, so the stock never passes below zero.
  const made = await replace();
  const source = { docDate: entry.docDate, sourceType: "PackingPurchase", sourceId: id };
  await moveItem(q, source, { itemId: p.itemId, kind: "Reversal", quantity: -p.quantity, value: -p.total });
  await revalueItem(q, p.itemId, back);
  return made;
}

/** How many of these bags documents used. The ones that a count missed were not used. */
async function usedOf(q: Q, p: { itemId: number; quantity: number }): Promise<number> {
  const { left, counted } = await one<{ left: number; counted: number }>(
    q,
    `select i.quantity as left, coalesce((select sum(m.quantity) from packing_moves m
                                           where m.item_id = i.id and m.source_type = 'PackingCount'), 0)::int as counted
       from packing_items i where i.id = $1`,
    [p.itemId],
  );
  return p.quantity - left + counted;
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
}

type OpeningBags = { documentId: number; quantity: number; value: Cents };

/** Empty bags of the first day go back. `instead` is what he really had, when some were used already. */
export async function takeBackOpeningBags(
  q: Q,
  args: OpeningBags & { itemId: number; instead?: OpeningBags } & PurchaseEntry,
) {
  const { itemId, instead } = args;
  if (!(await roomOnShelf(q, { itemId, day: args.docDate }, args.quantity - (instead?.quantity ?? 0), args))) {
    throw new PlantError("STOCK_USED", `${await usedOf(q, args)} of these bags were already used.`);
  }
  // The right ones come in first, so the stock never passes below zero.
  if (instead) await addOpeningBags(q, { ...args, ...instead });
  const source = { docDate: args.docDate, sourceType: "OpeningStock", sourceId: args.documentId };
  await moveItem(q, source, { itemId, kind: "Reversal", quantity: -args.quantity, value: -args.value });
  await revalueItem(q, itemId, args);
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

/** What a document holds, while its moves are read. `all` is what they add up to, and `day` its real day. */
type HeldBags = Lot & { sourceType: string; sourceId: number; kind: MoveKind; day: string; was: Cents; all: number };

/** The order in time. On one day first what came, then what was used, and what was counted in the evening. */
const timeOf = (m: string) => `coalesce(${m}.corrects_on, ${m}.doc_date),
  case when ${m}.kind in ('Bought', 'FromCharcoal') then 0 when ${m}.source_type = 'PackingCount' then 2 else 1 end`;

/**
 * Work out again what every document paid for its empty bags, as if each purchase had been typed
 * right from the start. The difference goes to the kiln runs, sales, containers and counts that
 * took them, in their own months.
 */
async function revalueItem(q: Q, itemId: number, entry: PurchaseEntry) {
  const moves = await q<{
    kind: MoveKind; quantity: number; value: string; source_type: string; source_id: number; day: string; dropped: boolean;
  }>(
    `select m.kind, m.quantity, m.value_piastres::text as value, m.source_type, m.source_id,
            coalesce(m.corrects_on, m.doc_date)::text as day, coalesce(p.reversed_on, o.reversed_on) is not null as dropped
       from packing_moves m
       left join packing_purchases p on m.source_type = 'PackingPurchase' and p.id = m.source_id
       left join opening_items o on m.source_type = 'OpeningStock' and o.id = m.source_id
      where m.item_id = $1 order by ${timeOf("m")}, m.id`,
    [itemId],
  );
  const held = new Map<string, HeldBags>();
  for (const m of moves) {
    const key = `${m.source_type}:${m.source_id}`;
    const doc = held.get(key) ?? {
      sourceType: m.source_type, sourceId: m.source_id, kind: m.kind, day: m.day.slice(0, 10), quantity: 0, value: 0n, was: 0n, all: 0,
    };
    doc.was += BigInt(m.value);
    if (!m.dropped) doc.all += m.quantity;
    held.set(key, doc);
  }

  // Bags can be used on a day before they came. They cost like the first ones that did.
  const first = moves.find((m) => !m.dropped && m.quantity > 0 && (m.kind === "Bought" || m.kind === "FromCharcoal"));
  const came = first && held.get(`${first.source_type}:${first.source_id}`);
  const shelf: Shelf = { quantity: 0, value: 0n, lastPrice: came ? { quantity: came.all, value: came.was } : null, missed: null };
  let lastUser: HeldBags | null = null;
  for (const m of moves) {
    const doc = held.get(`${m.source_type}:${m.source_id}`)!;
    const counted = m.source_type === "PackingCount";
    // A count is one difference, whatever changed it since.
    const quantity = counted ? doc.all - doc.quantity : m.quantity;
    if (quantity === 0 || m.dropped) continue;
    const cameIn = m.kind === "Bought" || m.kind === "FromCharcoal";
    const back = doc.quantity !== 0 && Math.sign(doc.quantity) !== Math.sign(quantity);
    const value = cameIn
      ? shareOfValue(doc.was - doc.value, BigInt(quantity), BigInt(doc.all - doc.quantity))
      : back
        ? -shareOfValue(doc.value, BigInt(Math.abs(quantity)), BigInt(Math.abs(doc.quantity)))
        : valueOf(shelf, quantity);
    shelf.quantity += quantity;
    shelf.value += value;
    if (cameIn) shelf.lastPrice = { quantity, value };
    doc.quantity += quantity;
    doc.value += value;
    shelf.missed = m.kind === "Count" && doc.quantity < 0 ? { quantity: -doc.quantity, value: -doc.value } : null;
    if (!cameIn) lastUser = doc;
  }
  // No bags left, but some of their cost: it belongs to the last ones that were used.
  if (lastUser && (shelf.quantity <= 0 || shelf.value < 0n)) lastUser.value -= shelf.value;

  for (const doc of held.values()) {
    const cost = doc.was - doc.value;
    if (cost === 0n || CAME_IN.has(doc.sourceType)) continue;
    const on = await correctionDay(q, doc.day);
    const source = { docDate: on.date, sourceType: doc.sourceType, sourceId: doc.sourceId };
    await withSetting(q, "app.corrects_on", on.correctsOn ?? "", () =>
      moveItem(q, source, { itemId, kind: doc.kind, quantity: 0, value: -cost }),
    );
    await chargeBags(q, doc, cost, entry);
  }
}

/**
 * Empty bags that are typed after others, and moved before them, pay the price of that time. The
 * ones after them are priced again. Call it before the work, and what it returns after the work.
 */
export async function watchLateBags(q: Q): Promise<(createdBy: string) => Promise<void>> {
  const { last } = await one<{ last: number }>(q, `select coalesce(max(id), 0) as last from packing_moves`);
  return async (createdBy) => {
    const late = await q<{ item_id: number; day: string }>(
      `select m.item_id, min(coalesce(m.corrects_on, m.doc_date))::text as day from packing_moves m
        where m.id > $1 and m.quantity <> 0
          and exists (select 1 from packing_moves o where o.item_id = m.item_id and o.id <= $1 and (${timeOf("o")}) > (${timeOf("m")}))
        group by m.item_id`,
      [last],
    );
    for (const { item_id, day } of late) {
      const on = await correctionDay(q, day.slice(0, 10));
      await withSetting(q, "app.corrects_on", on.correctsOn ?? "", () =>
        revalueItem(q, item_id, { docDate: on.date, createdBy, reason: "Empty bags typed late" }),
      );
    }
  };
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
      return post("PackingCountValue", [signedLine(ACCOUNTS.StockCount, cost)], await correctionDay(q, doc.day));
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
  const lot = async (sql: string): Promise<Lot | null> => {
    const [row] = await q<{ quantity: number; value: string }>(sql, [item.id]);
    return row ? { quantity: Number(row.quantity), value: BigInt(row.value) } : null;
  };
  const lastPrice = await lot(
    `select quantity, value_piastres::text as value from packing_moves
      where item_id = $1 and quantity > 0 and value_piastres > 0 order by id desc limit 1`,
  );
  if (change > 0 && item.quantity === 0 && !lastPrice) {
    throw new PlantError("PRICE_NEEDED", "These bags were never bought. Type them as a purchase.");
  }
  // What the last count took off, while nothing else has moved since.
  const missed = await lot(
    `select -sum(quantity)::int as quantity, (-sum(value_piastres))::text as value from packing_moves
      where item_id = $1 and source_type = 'PackingCount'
        and source_id = (select case source_type when 'PackingCount' then source_id end from packing_moves
                          where item_id = $1 and quantity <> 0 order by id desc limit 1)
      having sum(quantity) < 0`,
  );
  const value = valueOf({ quantity: item.quantity, value: item.value, lastPrice, missed }, change);
  // A count that fits is written down too: it can miss or find something when an earlier day is put right.
  const source = { docDate: args.docDate, sourceType: "PackingCount", sourceId: await nextCountId(q) };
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
      // Bags can come back to the lot, from a sale that is cancelled.
      repeatable: true,
      createdBy: args.createdBy,
      memo: "Empty bags that were entered as charcoal",
      lines: [signedLine(ACCOUNTS.PackingMaterials, value), signedLine(ACCOUNTS.CharcoalInventory, -value)],
    });
  }
  return { quantity, value: formatCents(value) };
}
