import {
  type Cents,
  allocateByWeight,
  bagsToTons,
  charcoalCogsLines,
  costPerBag6,
  dustBagsFor,
  formatCents,
  formatKg,
  formatPrice,
  formatRate6,
  formatScaled,
  formatTons,
  parseCents,
  parseKg,
  parsePrice,
  parseScaled,
  splitCutDust,
  timesPrice,
} from "./decimal.ts";
import { assertDocumentDate } from "./dates.ts";
import { PlantError } from "./errors.ts";
import {
  applyCharcoalGives,
  applyCharcoalTakes,
  leftTooEarly,
  logCharcoalMoves,
  movesOf,
} from "./charcoal-stock.ts";
import { consumeCharcoalFifo } from "./fifo.ts";
import { refreshLotRate, returnLateCosts, signedLine, undoCounts } from "./late-cost.ts";
import { customerBalanceCents, owedBesideContainers } from "./party-balance.ts";
import { lotsFor } from "./posting-ops.ts";
import { type PackingUse, returnPacking, takePacking } from "./posting-packing.ts";
import {
  ACCOUNTS,
  KILO_BAG,
  type PaymentMethod,
  SALE_COST_KINDS,
  type SaleChannel,
  type SaleCostKind,
  type Wallet,
  isCashMethod,
  isSortedGrade,
  isWallet,
  paymentWallet,
  walletAccount,
} from "./types.ts";
import {
  type JournalLine,
  type Q,
  assertWalletCovers,
  cashBankLines,
  findNonceId,
  money,
  one,
  postJournal,
  postTreasury,
  rate6,
  requireNonce,
  reverseEntries,
  reverseOnOwnDay,
} from "./posting-core.ts";


export async function loadSiftPercent(q: Q): Promise<string> {
  const rows = await q<{ sift_percent: string }>(
    `select coalesce(sift_percent, 15)::text as sift_percent from company_settings where id = 1`,
  );
  return rows[0]?.sift_percent ?? "15.00";
}

/** @deprecated name — returns sift percent (15.00), not per-10. */
export async function loadSiftPer10(q: Q): Promise<string> {
  return loadSiftPercent(q);
}

function scaleCogsToTarget(
  lines: { lotId: number; bags: number; cogsCents: Cents }[],
  target: Cents,
): { lotId: number; bags: number; cogsCents: Cents }[] {
  if (!lines.length) return [];
  if (target < 0n) throw new PlantError("INVALID_AMOUNT", "COGS target cannot be negative.");
  const weights = lines.map((l) => (l.cogsCents < 0n ? 0n : l.cogsCents));
  const shares = allocateByWeight(weights, target);
  return lines.map((l, i) => ({ ...l, cogsCents: shares[i]! }));
}

export async function bookAutoSift(
  q: Q,
  args: {
    yardBags: number;
    bagWeightKg: string;
    consumedValue: Cents;
    fifoTakes: { lotId: number; bags: number }[];
    docDate: string;
    createdBy: string;
    sourceType: string;
    sourceId: number;
    dustBags?: number;
  },
): Promise<{
  saleCogs: Cents;
  dustBags: number;
  dustKg: string;
  goodBags: number;
  goodKg: string;
  yardKg: string;
  dustValue: Cents;
  costEach: ReturnType<typeof costPerBag6>;
  cogsLines: { lotId: number; bags: number; cogsCents: Cents }[];
}> {
  const rate = await loadSiftPercent(q);
  const bw = parseKg(args.bagWeightKg);
  const dustQ =
    args.dustBags != null ? args.dustBags : dustBagsFor(args.yardBags, rate);
  const split = splitCutDust(args.consumedValue, args.yardBags, dustQ);
  const snaps = [];
  for (const t of args.fifoTakes) {
    const lot = await one<{ cost_per_bag: string }>(
      q,
      `select cost_per_bag from charcoal_lots where id = $1`,
      [t.lotId],
    );
    snaps.push({ lotId: t.lotId, bags: t.bags, costPerBag6: rate6(lot.cost_per_bag) });
  }
  const fullLines = charcoalCogsLines(snaps);
  const cogsLines = scaleCogsToTarget(fullLines, split.goodCogs);

  const dustKg = (parseScaled(String(dustQ), 3) * bw) / 1000n;
  const yardKg = (parseScaled(String(args.yardBags), 3) * bw) / 1000n;
  const goodKg = yardKg - dustKg;

  let dustLotId: number | null = null;
  if (dustQ > 0 && split.dustValue >= 0n) {
    const finesGrade = (
      await q<{ id: number }>(`select id from charcoal_grades where code = 'fines' and is_active`)
    )[0];
    if (!finesGrade) throw new PlantError("VALIDATION", "Fines grade is missing from the catalog.");
    const tonsOut = bagsToTons(dustQ, bw);
    const finesCpb = dustQ > 0 && split.dustValue > 0n ? costPerBag6(split.dustValue, dustQ) : 0n;
    await q(`insert into bag_weights (kg) values ($1) on conflict (kg) do nothing`, [formatKg(bw)]);
    const lot = await one<{ id: number }>(
      q,
      `insert into charcoal_lots
        (batch_id, purchase_id, grade_id, bag_weight_kg, bags_original, bags_remaining,
         tons_original, tons_remaining, cost_per_bag, closed_doc_date, value_piastres)
       values (null,null,$1,$2,$3,$3,$4,$4,$5,$6,$7) returning id`,
      [
        finesGrade.id,
        formatKg(bw),
        formatScaled(parseScaled(String(dustQ), 3), 3),
        formatTons(tonsOut),
        formatRate6(finesCpb),
        args.docDate,
        split.dustValue.toString(),
      ],
    );
    dustLotId = lot.id;
  }

  await q(
    `insert into auto_sift_events
      (source_type, source_id, doc_date, yard_bags, dust_bags, consumed_value, cogs_amount, dust_value, cost_each, dust_lot_id, created_by,
       dust_kg, good_bags, yard_kg, good_kg)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
     on conflict (source_type, source_id) do nothing`,
    [
      args.sourceType,
      args.sourceId,
      args.docDate,
      args.yardBags,
      dustQ,
      formatCents(args.consumedValue),
      formatCents(split.goodCogs),
      formatCents(split.dustValue),
      formatRate6(split.costEach),
      dustLotId,
      args.createdBy,
      formatKg(dustKg),
      split.goodBags,
      formatKg(yardKg),
      formatKg(goodKg),
    ],
  );

  return {
    saleCogs: split.goodCogs,
    dustBags: dustQ,
    dustKg: formatKg(dustKg),
    goodBags: split.goodBags,
    goodKg: formatKg(goodKg),
    yardKg: formatKg(yardKg),
    dustValue: split.dustValue,
    costEach: split.costEach,
    cogsLines,
  };
}

/* ─────────────── sales ─────────────── */

export type SaleCostArg = {
  kind: SaleCostKind;
  amount: string;
  paymentMethod: PaymentMethod;
  supplierId?: number | null;
};

export type SaleArgs = {
  docDate: string;
  customerId: number;
  gradeId: number;
  /** Raw charcoal and old dust: the listed bag size, the number of bags and the price of a bag. */
  bagWeightKg: string;
  /** Sorted charcoal is sold by weight: here in kilograms, and unitPrice is per kilogram. */
  quantityBags: number;
  unitPrice: string;
  /** How sorted charcoal was packed. With both, they decide the kilograms. */
  bagCount?: number | null;
  averageBagKg?: string | null;
  bagTypeId?: number | null;
  amountPaid: string;
  paymentMethod: PaymentMethod;
  /** Where the cash part of a Mixed sale goes. The vault when not given. */
  paidWallet?: Wallet;
  channel?: SaleChannel;
  /** Empty bags used from stock. */
  packing?: PackingUse[];
  /** Transport, loading, commission: paid for this invoice only. */
  costs?: SaleCostArg[];
  notes: string;
  createdBy: string;
  clientNonce?: string;
  /** Set when this corrects a sale of raw charcoal: the percent it lost as dust, whatever it is today. */
  dustPercent?: string;
};

/** Bags, or kilograms for sorted charcoal, that leave the stock and that the customer pays for. */
async function readQuantity(q: Q, args: SaleArgs) {
  const grade = await one<{ code: string }>(q, `select code from charcoal_grades where id = $1`, [args.gradeId]);
  if (!isSortedGrade(grade.code)) {
    if (!(args.quantityBags > 0)) throw new PlantError("INVALID_QTY", "Quantity must be greater than zero.");
    // Until the go-live date a fixed percent of raw bags is cut as dust.
    const percent = grade.code === "fines" ? null : (args.dustPercent ?? (await loadSiftPercent(q)));
    const dust = percent == null ? 0 : dustBagsFor(args.quantityBags, percent);
    return { sorted: false, bagKg: parseKg(args.bagWeightKg), taken: args.quantityBags, dust, percent, average: null };
  }
  const average = args.averageBagKg?.trim() ? parseKg(args.averageBagKg) : null;
  const count = args.bagCount ?? null;
  if (count != null && (!Number.isInteger(count) || count < 1)) {
    throw new PlantError("INVALID_QTY", "The number of bags must be a whole number, at least 1.");
  }
  const kilos = count != null && average != null ? BigInt(count) * average : parseKg(String(args.quantityBags));
  if (kilos <= 0n) throw new PlantError("INVALID_QTY", "Type the bags and their average weight, or the kilograms.");
  return { sorted: true, bagKg: parseKg(KILO_BAG), taken: Number(formatKg(kilos)), dust: 0, percent: null, average };
}

export async function postSale(q: Q, args: SaleArgs) {
  const nonce = args.clientNonce ? requireNonce(args.clientNonce) : undefined;
  if (nonce) {
    const replay = await findNonceId(q, "sales_transactions", nonce);
    if (replay != null) {
      const prev = await one<{ id: number; revenue: string; total_weight_tons: string }>(
        q,
        `select id, revenue, total_weight_tons from sales_transactions where id = $1`,
        [replay],
      );
      const cogsRow = await q<{ v: string }>(
        `select coalesce(sum(cogs_amount),0)::text as v from sale_lines_consumed where sale_id = $1`,
        [replay],
      );
      return {
        id: prev.id,
        tooEarly: false,
        revenue: String(prev.revenue),
        cogs: cogsRow[0]?.v ?? "0.00",
        weightTons: String(prev.total_weight_tons),
      };
    }
  }
  assertDocumentDate(args.docDate);
  const price = parsePrice(args.unitPrice);
  if (price < 0n) throw new PlantError("INVALID_AMOUNT", "Price cannot be negative.");
  const paid = parseCents(args.amountPaid);
  const { sorted, bagKg, taken, dust, percent, average } = await readQuantity(q, args);
  const invoiced = Number(formatScaled(parseScaled(String(taken), 3) - parseScaled(String(dust), 3), 3));
  if (invoiced < 0) throw new PlantError("INVALID_QTY", "Dust cut cannot exceed yard bags.");
  const revenue = timesPrice(invoiced, price);
  if (paid > revenue) {
    throw new PlantError("OVERPAY", "Amount paid cannot exceed invoice revenue. Post extra as a receipt.");
  }
  if (paid < 0n) throw new PlantError("INVALID_AMOUNT", "Amount paid cannot be negative.");
  if (args.paymentMethod === "CreditOnAccount" && paid !== 0n) {
    throw new PlantError("INVALID_METHOD", "Credit on account must have amount paid = 0.");
  }
  if (isCashMethod(args.paymentMethod) && paid !== revenue) {
    throw new PlantError(
      "USE_MIXED",
      "Partial cash with remainder on account must use payment method Mixed.",
    );
  }
  if (args.paymentMethod === "Mixed" && paid === 0n) {
    throw new PlantError("INVALID_METHOD", "Mixed requires a cash/bank amount greater than zero.");
  }
  const paidWallet = paymentWallet(args.paymentMethod) ?? args.paidWallet ?? "Vault";
  const weight = bagsToTons(invoiced, bagKg);
  const { lots } = await lotsFor(q, {
    docDate: args.docDate, createdBy: args.createdBy, gradeId: args.gradeId, bagKg: formatKg(bagKg), need: String(taken),
  });
  const fifo = consumeCharcoalFifo(lots, taken);
  const consumedValue = fifo.totalCogs;

  const sale = await one<{ id: number }>(
    q,
    `insert into sales_transactions
      (doc_date, customer_id, grade_id, bag_weight_kg, quantity_bags, total_weight_tons,
       unit_price, revenue, amount_paid, payment_method, notes, client_nonce, created_by, yard_bags,
       channel, bag_type_id, bag_count, average_bag_kg, dust_percent)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) returning id`,
    [
      args.docDate,
      args.customerId,
      args.gradeId,
      formatKg(bagKg),
      invoiced,
      formatTons(weight),
      formatPrice(price),
      formatCents(revenue),
      formatCents(paid),
      args.paymentMethod,
      args.notes,
      nonce ?? null,
      args.createdBy,
      taken,
      args.channel ?? "Local",
      args.bagTypeId ?? null,
      sorted ? (args.bagCount ?? null) : null,
      average == null ? null : formatKg(average),
      percent,
    ],
  );
  const left = await applyCharcoalTakes(q, fifo.lines);

  let cogsLines = fifo.lines;
  let totalCogs = consumedValue;
  if (dust > 0) {
    const sifted = await bookAutoSift(q, {
      yardBags: taken,
      bagWeightKg: formatKg(bagKg),
      consumedValue,
      fifoTakes: fifo.lines.map((l) => ({ lotId: l.lotId, bags: l.bags })),
      docDate: args.docDate,
      createdBy: args.createdBy,
      sourceType: "Sale",
      sourceId: sale.id,
      dustBags: dust,
    });
    cogsLines = sifted.cogsLines;
    totalCogs = sifted.saleCogs;
  }

  for (const l of cogsLines) {
    await q(
      `insert into sale_lines_consumed (sale_id, charcoal_lot_id, bags, cogs_amount)
       values ($1,$2,$3,$4)`,
      [sale.id, l.lotId, l.bags, formatCents(l.cogsCents)],
    );
  }
  const source = { docDate: args.docDate, sourceType: "Sale", sourceId: sale.id };
  await logCharcoalMoves(
    q,
    { kind: "Sold", ...source },
    left.map((t, i) => ({
      lotId: t.lotId,
      bags: -t.bags,
      costCents: -cogsLines[i]!.cogsCents,
      internalCents: -t.internalCents,
    })),
  );
  const packing = await takePacking(q, { ...source, createdBy: args.createdBy }, "Sale", args.packing ?? []);

  const onAccount = revenue - paid;
  const j: JournalLine[] = [];
  if (paid > 0n) {
    j.push({ account: walletAccount(paidWallet), debit: paid, credit: 0n });
  }
  if (onAccount > 0n) j.push({ account: ACCOUNTS.AR, debit: onAccount, credit: 0n });
  if (revenue > 0n) j.push({ account: ACCOUNTS.SalesRevenue, debit: 0n, credit: revenue });
  if (totalCogs !== 0n) {
    j.push(signedLine(ACCOUNTS.SalesCOGS, totalCogs), signedLine(ACCOUNTS.CharcoalInventory, -totalCogs));
  }
  if (packing !== 0n) {
    j.push(signedLine(ACCOUNTS.SellingCosts, packing, "Empty bags"), signedLine(ACCOUNTS.PackingMaterials, -packing));
  }
  if (j.length) {
    await postJournal(q, { ...source, createdBy: args.createdBy, memo: `Sale ${sale.id}`, lines: j });
  }
  if (paid > 0n) {
    await postTreasury(q, {
      ...source,
      direction: "Inflow",
      wallet: paidWallet,
      amount: paid,
      description: "Local sale cash",
      createdBy: args.createdBy,
    });
    await q(
      `insert into sale_payments (sale_id, doc_date, amount, wallet, notes, client_nonce, created_by, with_sale)
       values ($1,$2,$3,$4,$5,$6,$7,true)`,
      [
        sale.id,
        args.docDate,
        formatCents(paid),
        paidWallet,
        args.notes || "Invoice payment",
        nonce ? `${nonce}:pay` : null,
        args.createdBy,
      ],
    );
  }
  for (const cost of args.costs ?? []) {
    await postSaleCost(q, {
      saleId: sale.id,
      docDate: args.docDate,
      kind: cost.kind,
      amount: cost.amount,
      method: cost.paymentMethod,
      supplierId: cost.supplierId,
      createdBy: args.createdBy,
    });
  }
  return {
    id: sale.id,
    tooEarly: await leftTooEarly(q, left.map((t) => t.lotId), args.docDate),
    revenue: formatCents(revenue),
    cogs: formatCents(totalCogs),
    weightTons: formatTons(weight),
  };
}

/** A cost paid for one invoice. It is taken off that invoice's profit. */
export async function postSaleCost(
  q: Q,
  args: {
    saleId: number;
    docDate: string;
    kind: SaleCostKind;
    amount: string;
    method: PaymentMethod;
    supplierId?: number | null;
    createdBy: string;
  },
) {
  const amt = parseCents(args.amount);
  if (amt <= 0n) throw new PlantError("INVALID_AMOUNT", "Amount must be greater than zero.");
  if (!SALE_COST_KINDS.includes(args.kind)) throw new PlantError("VALIDATION", "Unknown selling cost.");
  if (args.method === "CreditOnAccount" && !args.supplierId) {
    throw new PlantError("VALIDATION", "Credit on account requires a supplier.", 400);
  }
  if (args.method === "Mixed") throw new PlantError("INVALID_METHOD", "Pay from one cash box or bank, or on credit.");
  const wallet = paymentWallet(args.method);
  if (wallet) await assertWalletCovers(q, wallet, amt);
  const row = await one<{ id: number }>(
    q,
    `insert into sale_costs (sale_id, kind, amount, payment_method, supplier_id, doc_date, created_by)
     values ($1,$2,$3,$4,$5,$6,$7) returning id`,
    [
      args.saleId,
      args.kind,
      formatCents(amt),
      args.method,
      args.method === "CreditOnAccount" ? args.supplierId : null,
      args.docDate,
      args.createdBy,
    ],
  );
  await postJournal(q, {
    sourceType: "SaleCost",
    sourceId: row.id,
    docDate: args.docDate,
    createdBy: args.createdBy,
    memo: `${args.kind} of sale ${args.saleId}`,
    lines: [
      { account: ACCOUNTS.SellingCosts, debit: amt, credit: 0n },
      ...(wallet ? cashBankLines(args.method, amt, "pay").lines : [{ account: ACCOUNTS.AP, debit: 0n, credit: amt }]),
    ],
  });
  if (wallet) {
    await postTreasury(q, {
      docDate: args.docDate,
      direction: "Outflow",
      wallet,
      amount: amt,
      sourceType: "SaleCost",
      sourceId: row.id,
      description: `${args.kind} of sale ${args.saleId}`,
      createdBy: args.createdBy,
    });
  }
  return { id: row.id };
}

/** The percent of dust of a sale. A correction cuts the same part. */
export async function dustPercentOf(q: Q, saleId: number): Promise<string | undefined> {
  const [sale] = await q<{ p: string | null }>(`select dust_percent::text as p from sales_transactions where id = $1`, [saleId]);
  return sale?.p ?? undefined;
}

/**
 * Take a sale back in full: the bags return to their lots at the cost they left with, the empty
 * bags to their stock, and the money received with the invoice goes back out. Payments received
 * later stay, for the invoice that replaces this one.
 */
export async function reverseSale(
  q: Q,
  args: { id: number; docDate: string; createdBy: string; reason: string },
) {
  const [cut] = await q<{ lot: number }>(
    `select dust_lot_id as lot from auto_sift_events where source_type = 'Sale' and source_id = $1 and dust_lot_id is not null`,
    [args.id],
  );
  // What the counts missed or found of its dust goes back. They stand, and take it from the others.
  // Under another name than the sale, which takes its own moves back below.
  if (cut) await undoCounts(q, [cut.lot], { ...args, sourceType: "SaleReversal", sourceId: args.id });
  const [dust] = await q<{ id: number; value: string; original: string; remaining: string }>(
    `select id, value_piastres::text as value, bags_original::text as original, bags_remaining::text as remaining
       from charcoal_lots where id = $1`,
    [cut?.lot ?? null],
  );
  if (dust && parseScaled(dust.original, 3) !== parseScaled(dust.remaining, 3)) {
    throw new PlantError("STOCK_USED", "The dust cut from this sale was already sold, so the sale cannot be taken back.");
  }
  const lines = await q<{ lot_id: number; bags: string; cogs: string }>(
    `select charcoal_lot_id as lot_id, bags::text as bags, cogs_amount::text as cogs
       from sale_lines_consumed where sale_id = $1 order by id`,
    [args.id],
  );
  const cogs = lines.map((l) => money(l.cogs));
  const dustBack = allocateByWeight(cogs, dust ? BigInt(dust.value) : 0n);
  const sold = await movesOf(q, "Sale", args.id);
  const source = { docDate: args.docDate, sourceType: "Sale", sourceId: args.id };
  await applyCharcoalGives(
    q,
    lines.map((l, i) => ({
      lotId: l.lot_id,
      bags: Number(l.bags),
      valueCents: cogs[i]! + dustBack[i]!,
      internalCents: -(sold.find((m) => m.lotId === l.lot_id)?.internalCents ?? 0n),
    })),
  );
  await logCharcoalMoves(
    q,
    { kind: "Reversal", ...source },
    sold.map((m) => ({
      lotId: m.lotId, bags: -m.bags, costCents: -m.costCents, internalCents: -m.internalCents,
    })),
  );
  for (const l of lines) await refreshLotRate(q, l.lot_id);
  if (dust) {
    await q(`delete from auto_sift_events where source_type = 'Sale' and source_id = $1`, [args.id]);
    await q(
      `update charcoal_lots set bags_remaining = 0, tons_remaining = 0, value_piastres = 0, cancelled_on = $2 where id = $1`,
      [dust.id, args.docDate],
    );
  }
  await returnPacking(q, source);
  await reverseEntries(q, { ...args, sourceType: "Sale", sourceId: args.id });
  await reverseOnOwnDay(q, { ...args, sourceType: "SalePacking", sourceId: args.id });
  await returnLateCosts(q, { ...source, createdBy: args.createdBy, reason: args.reason }, { saleId: args.id });
  for (const cost of await q<{ id: number }>(`select id from sale_costs where sale_id = $1 order by id`, [args.id])) {
    await reverseEntries(q, { ...args, sourceType: "SaleCost", sourceId: cost.id });
  }
  await q(`update sale_payments set reversed_on = $2 where sale_id = $1 and with_sale and reversed_on is null`, [
    args.id,
    args.docDate,
  ]);
}

export async function postCustomerPayment(
  q: Q,
  args: {
    docDate: string;
    customerId: number;
    amount: string;
    paymentMethod: PaymentMethod;
    notes: string;
    createdBy: string;
    clientNonce?: string;
    /** More than he owes: the rest is money in advance, for what he takes later. */
    advance?: boolean;
    /** Of an export customer: all of it is for his debt of the first day, so what is above that is exchange profit. */
    forOldDebt?: boolean;
  },
) {
  const nonce = args.clientNonce ? requireNonce(args.clientNonce) : undefined;
  if (nonce) {
    const replay = await findNonceId(q, "customer_payments", nonce);
    if (replay != null) return { id: replay };
  }
  assertDocumentDate(args.docDate);
  const amt = parseCents(args.amount);
  if (amt <= 0n) throw new PlantError("INVALID_AMOUNT", "Amount must be greater than zero.");
  if (!isCashMethod(args.paymentMethod)) {
    throw new PlantError("INVALID_METHOD", "Receive the money into a cash box or a bank.");
  }
  const beside = await owedBesideContainers(q, args.customerId);
  // Dollars he owed on the first day have no container. The bank pays them at the rate of today, and
  // more than double is no exchange rate. Money for a container would be profit here, so he has to say it is not.
  // With his word an open sale to him stays open.
  const old = beside ? (args.forOldDebt && beside.firstDay - beside.received < beside.owed ? beside.firstDay - beside.received : beside.owed) : 0n;
  const debt = old > 0n ? old : 0n;
  const exchange = beside && amt > debt ? amt - debt : 0n;
  if (exchange > 0n) {
    if (beside!.exchange + exchange > beside!.firstDay) {
      throw new PlantError("EXPORT_MONEY", "Type the money of an export customer on his container, on the Export page. If there is no container yet, add it first.");
    }
    if (!args.forOldDebt) {
      throw new PlantError(
        "OVERPAY",
        "This is more than he owes from the first day. Type money for a container on that container. If all of it is for the old debt, type it on the Sales page and tick that.",
      );
    }
  } else if (!beside && !args.advance && amt > (await customerBalanceCents(q, args.customerId))) {
    throw new PlantError("OVERPAY", "This is more than he owes. Mark it as an advance to take it anyway.");
  }
  const row = await one<{ id: number }>(
    q,
    `insert into customer_payments
      (doc_date, customer_id, amount, payment_method, notes, client_nonce, created_by, exchange)
     values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
    [
      args.docDate,
      args.customerId,
      formatCents(amt - exchange),
      args.paymentMethod,
      args.notes,
      nonce ?? null,
      args.createdBy,
      formatCents(exchange),
    ],
  );
  const cb = cashBankLines(args.paymentMethod, amt, "receive");
  await postJournal(q, {
    sourceType: "CustomerPayment",
    sourceId: row.id,
    docDate: args.docDate,
    createdBy: args.createdBy,
    memo: "Customer receipt",
    lines: [
      ...cb.lines,
      { account: ACCOUNTS.AR, debit: 0n, credit: amt - exchange },
      ...(exchange > 0n ? [{ account: ACCOUNTS.FxRealised, debit: 0n, credit: exchange }] : []),
    ],
  });
  if (cb.wallet) {
    await postTreasury(q, {
      docDate: args.docDate,
      direction: "Inflow",
      wallet: cb.wallet,
      amount: amt,
      sourceType: "CustomerPayment",
      sourceId: row.id,
      description: "Customer receipt",
      createdBy: args.createdBy,
    });
  }
  return { id: row.id, exchange: exchange > 0n ? formatCents(exchange) : null };
}

export async function refreshSalePaid(q: Q, saleId: number) {
  const row = await one<{ v: string }>(
    q,
    `select coalesce(sum(amount),0)::text as v from sale_payments where sale_id = $1 and reversed_on is null`,
    [saleId],
  );
  await q(`update sales_transactions set amount_paid = $2 where id = $1`, [saleId, row.v]);
  return money(row.v);
}

export async function postSalePayment(
  q: Q,
  args: {
    saleId: number;
    docDate: string;
    amount: string;
    wallet: Wallet;
    notes: string;
    createdBy: string;
    clientNonce?: string;
  },
) {
  const nonce = args.clientNonce ? requireNonce(args.clientNonce) : undefined;
  if (nonce) {
    const replay = await findNonceId(q, "sale_payments", nonce);
    if (replay != null) return { id: replay };
  }
  assertDocumentDate(args.docDate);
  const sale = await one<{ id: number; revenue: string; amount_paid: string; reversed_on: string | null }>(
    q,
    `select id, revenue, amount_paid, reversed_on::text as reversed_on from sales_transactions where id = $1`,
    [args.saleId],
  );
  if (sale.reversed_on) throw new PlantError("ALREADY_REVERSED", "This sale was corrected or cancelled.");
  const amt = parseCents(args.amount);
  if (amt <= 0n) throw new PlantError("INVALID_AMOUNT", "Amount must be greater than zero.");
  if (!isWallet(args.wallet)) {
    throw new PlantError("INVALID_METHOD", "Choose a cash box or a bank.");
  }
  const invoice = money(sale.revenue);
  const paid = money(sale.amount_paid);
  const remaining = invoice - paid;
  if (amt > remaining) {
    throw new PlantError("OVERPAY", "Amount cannot exceed remaining.");
  }
  const row = await one<{ id: number }>(
    q,
    `insert into sale_payments (sale_id, doc_date, amount, wallet, notes, client_nonce, created_by)
     values ($1,$2,$3,$4,$5,$6,$7) returning id`,
    [
      args.saleId,
      args.docDate,
      formatCents(amt),
      args.wallet,
      args.notes,
      nonce ?? null,
      args.createdBy,
    ],
  );
  await refreshSalePaid(q, args.saleId);
  await postJournal(q, {
    sourceType: "SalePayment",
    sourceId: row.id,
    docDate: args.docDate,
    createdBy: args.createdBy,
    memo: `Sale ${args.saleId} payment`,
    lines: [
      { account: walletAccount(args.wallet), debit: amt, credit: 0n },
      { account: ACCOUNTS.AR, debit: 0n, credit: amt },
    ],
  });
  await postTreasury(q, {
    docDate: args.docDate,
    direction: "Inflow",
    wallet: args.wallet,
    amount: amt,
    sourceType: "SalePayment",
    sourceId: row.id,
    description: `Sale ${args.saleId} installment`,
    createdBy: args.createdBy,
  });
  return { id: row.id, remaining: formatCents(remaining - amt) };
}
