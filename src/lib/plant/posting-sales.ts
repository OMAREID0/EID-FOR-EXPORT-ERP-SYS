import {
  type Cents,
  allocateByWeight,
  bagsTimesPrice,
  bagsToTons,
  charcoalCogsLines,
  costPerBag6,
  dustBagsFor,
  formatCents,
  formatKg,
  formatRate6,
  formatScaled,
  formatTons,
  parseCents,
  parseKg,
  parseScaled,
  splitCutDust,
} from "./decimal.ts";
import { assertDocumentDate } from "./dates.ts";
import { PlantError } from "./errors.ts";
import { consumeCharcoalFifo } from "./fifo.ts";
import { customerBalanceCents } from "./party-balance.ts";
import {
  ACCOUNTS,
  type PaymentMethod,
  type Wallet,
  walletAccount,
} from "./types.ts";
import {
  type JournalLine,
  type Q,
  asInt,
  asStr,
  cashBankLines,
  findNonceId,
  kg,
  money,
  one,
  postJournal,
  postTreasury,
  rate6,
  requireNonce,
} from "./posting-core.ts";


export async function loadCharcoalLots(q: Q, gradeId: number, bagKg: string) {
  const rows = await q<{
    id: number;
    bags_remaining: number;
    cost_per_bag: string;
    closed_doc_date: string;
  }>(
    `select id, bags_remaining, cost_per_bag, closed_doc_date from charcoal_lots
     where grade_id = $1 and bag_weight_kg = $2::numeric and bags_remaining > 0
     order by closed_doc_date, id`,
    [gradeId, bagKg],
  );
  return rows.map((r) => ({
    id: asInt(r.id),
    bagsRemaining: Number(r.bags_remaining),
    costPerBag6: rate6(r.cost_per_bag),
    closedDocDate: asStr(r.closed_doc_date).slice(0, 10),
  }));
}

export async function loadYardLots(q: Q, bagKg: string) {
  const rows = await q<{
    id: number;
    bags_remaining: number;
    cost_per_bag: string;
    closed_doc_date: string;
  }>(
    `select l.id, l.bags_remaining, l.cost_per_bag, l.closed_doc_date
       from charcoal_lots l
       join charcoal_grades g on g.id = l.grade_id
      where l.bag_weight_kg = $1::numeric
        and l.bags_remaining > 0
        and g.code <> 'fines'
      order by l.closed_doc_date, l.id`,
    [bagKg],
  );
  return rows.map((r) => ({
    id: asInt(r.id),
    bagsRemaining: Number(r.bags_remaining),
    costPerBag6: rate6(r.cost_per_bag),
    closedDocDate: asStr(r.closed_doc_date).slice(0, 10),
  }));
}

/**
 * A take that empties a lot uses the stored piastres, so the lot value hits zero
 * and matches the journal. Earlier takes keep the rounded line.
 */
export async function tieTakesToLotValue(
  q: Q,
  lines: { lotId: number; bags: number; cogsCents: Cents }[],
): Promise<{ lotId: number; bags: number; cogsCents: Cents }[]> {
  const out: { lotId: number; bags: number; cogsCents: Cents }[] = [];
  for (const line of lines) {
    const lot = await one<{ bags_remaining: string; value_piastres: string }>(
      q,
      `select bags_remaining::text as bags_remaining, value_piastres::text as value_piastres
         from charcoal_lots where id = $1`,
      [line.lotId],
    );
    const left = parseScaled(String(lot.bags_remaining), 3);
    const take = parseScaled(String(line.bags), 3);
    const stored = BigInt(lot.value_piastres);
    if (left === take && stored >= 0n) out.push({ ...line, cogsCents: stored });
    else out.push(line);
  }
  return out;
}

export async function applyCharcoalTakes(
  q: Q,
  takes: { lotId: number; bags: number; cogsCents: Cents }[],
) {
  for (const t of takes) {
    const lot = await one<{ bag_weight_kg: string }>(
      q,
      `select bag_weight_kg from charcoal_lots where id = $1`,
      [t.lotId],
    );
    const tns = bagsToTons(t.bags, kg(lot.bag_weight_kg));
    const bagsText = formatScaled(parseScaled(String(t.bags), 3), 3);
    await q(
      `update charcoal_lots
          set bags_remaining = bags_remaining - $2::numeric,
              tons_remaining = tons_remaining - $3::numeric,
              value_piastres = value_piastres - $4::bigint
        where id = $1`,
      [t.lotId, bagsText, formatTons(tns), t.cogsCents.toString()],
    );
  }
  const neg = await q<{ id: number }>(`select id from charcoal_lots where bags_remaining < 0`);
  if (neg.length) throw new PlantError("NEGATIVE_BAGS", "Bags on hand would go negative.");
}

export async function applyCharcoalGives(
  q: Q,
  gives: { lotId: number; bags: number; valueCents?: Cents }[],
) {
  for (const t of gives) {
    const lot = await one<{ bag_weight_kg: string }>(
      q,
      `select bag_weight_kg from charcoal_lots where id = $1`,
      [t.lotId],
    );
    const tns = bagsToTons(t.bags, kg(lot.bag_weight_kg));
    const bagsText = formatScaled(parseScaled(String(t.bags), 3), 3);
    const add = (t.valueCents ?? 0n).toString();
    await q(
      `update charcoal_lots
          set bags_remaining = bags_remaining + $2::numeric,
              tons_remaining = tons_remaining + $3::numeric,
              value_piastres = value_piastres + $4::bigint
        where id = $1`,
      [t.lotId, bagsText, formatTons(tns), add],
    );
  }
}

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

export async function isFinesGrade(q: Q, gradeId: number): Promise<boolean> {
  const rows = await q<{ code: string }>(`select code from charcoal_grades where id = $1`, [gradeId]);
  return rows[0]?.code === "fines";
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

export async function postSale(
  q: Q,
  args: {
    docDate: string;
    customerId: number;
    gradeId: number;
    bagWeightKg: string;
    quantityBags: number;
    unitPrice: string;
    amountPaid: string;
    paymentMethod: PaymentMethod;
    notes: string;
    createdBy: string;
    clientNonce?: string;
  },
) {
  if (args.quantityBags < 1) throw new PlantError("INVALID_QTY", "Quantity must be at least 1 bag.");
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
        revenue: String(prev.revenue),
        cogs: cogsRow[0]?.v ?? "0.00",
        weightTons: String(prev.total_weight_tons),
      };
    }
  }
  assertDocumentDate(args.docDate);
  const bw = parseKg(args.bagWeightKg);
  const price = parseCents(args.unitPrice);
  const paid = parseCents(args.amountPaid);
  const dustSale = await isFinesGrade(q, args.gradeId);
  const rate = dustSale ? "0" : await loadSiftPercent(q);
  const dustQ = dustSale ? 0 : dustBagsFor(args.quantityBags, rate);
  const goodBags = args.quantityBags - dustQ;
  if (goodBags < 0) throw new PlantError("INVALID_QTY", "Dust cut cannot exceed yard bags.");
  const invoiceBags = dustSale ? args.quantityBags : goodBags;
  const revenue = bagsTimesPrice(invoiceBags, price);
  if (paid > revenue) {
    throw new PlantError("OVERPAY", "Amount paid cannot exceed invoice revenue. Post extra as a receipt.");
  }
  if (paid < 0n) throw new PlantError("INVALID_AMOUNT", "Amount paid cannot be negative.");
  if (args.paymentMethod === "CreditOnAccount" && paid !== 0n) {
    throw new PlantError("INVALID_METHOD", "Credit on account must have amount paid = 0.");
  }
  if ((args.paymentMethod === "CashVault" || args.paymentMethod === "Bank") && paid !== revenue) {
    throw new PlantError(
      "USE_MIXED",
      "Partial cash with remainder on account must use payment method Mixed.",
    );
  }
  if (args.paymentMethod === "Mixed" && paid === 0n) {
    throw new PlantError("INVALID_METHOD", "Mixed requires a cash/bank amount greater than zero.");
  }
  const weight = bagsToTons(invoiceBags, bw);
  const lots = await loadCharcoalLots(q, args.gradeId, formatKg(bw));
  const fifo = consumeCharcoalFifo(lots, args.quantityBags);
  const fifoLines = await tieTakesToLotValue(q, fifo.lines);
  const consumedValue = fifoLines.reduce((sum, line) => sum + line.cogsCents, 0n);

  const sale = await one<{ id: number }>(
    q,
    `insert into sales_transactions
      (doc_date, customer_id, grade_id, bag_weight_kg, quantity_bags, total_weight_tons,
       unit_price, revenue, amount_paid, payment_method, notes, client_nonce, created_by, yard_bags)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) returning id`,
    [
      args.docDate,
      args.customerId,
      args.gradeId,
      formatKg(bw),
      invoiceBags,
      formatTons(weight),
      formatCents(price),
      formatCents(revenue),
      formatCents(paid),
      args.paymentMethod,
      args.notes,
      nonce ?? null,
      args.createdBy,
      args.quantityBags,
    ],
  );
  await applyCharcoalTakes(q, fifoLines);

  let cogsLines = fifoLines;
  let totalCogs = consumedValue;
  if (!dustSale) {
    const sifted = await bookAutoSift(q, {
      yardBags: args.quantityBags,
      bagWeightKg: formatKg(bw),
      consumedValue,
      fifoTakes: fifoLines.map((l) => ({ lotId: l.lotId, bags: l.bags })),
      docDate: args.docDate,
      createdBy: args.createdBy,
      sourceType: "Sale",
      sourceId: sale.id,
      dustBags: dustQ,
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

  const onAccount = revenue - paid;
  const j: JournalLine[] = [];
  if (paid > 0n) {
    if (args.paymentMethod === "Bank") {
      j.push({ account: ACCOUNTS.Bank, debit: paid, credit: 0n });
    } else {
      j.push({ account: ACCOUNTS.CashVault, debit: paid, credit: 0n });
    }
  }
  if (onAccount > 0n) j.push({ account: ACCOUNTS.AR, debit: onAccount, credit: 0n });
  j.push({ account: ACCOUNTS.SalesRevenue, debit: 0n, credit: revenue });
  j.push({ account: ACCOUNTS.SalesCOGS, debit: totalCogs, credit: 0n });
  j.push({ account: ACCOUNTS.CharcoalInventory, debit: 0n, credit: totalCogs });

  await postJournal(q, {
    sourceType: "Sale",
    sourceId: sale.id,
    docDate: args.docDate,
    createdBy: args.createdBy,
    memo: `Sale ${sale.id}`,
    lines: j,
  });
  if (paid > 0n) {
    await postTreasury(q, {
      docDate: args.docDate,
      direction: "Inflow",
      wallet: args.paymentMethod === "Bank" ? "Bank" : "Vault",
      amount: paid,
      sourceType: "Sale",
      sourceId: sale.id,
      description: "Local sale cash",
    });
    await q(
      `insert into sale_payments (sale_id, doc_date, amount, wallet, notes, client_nonce, created_by)
       values ($1,$2,$3,$4,$5,$6,$7)`,
      [
        sale.id,
        args.docDate,
        formatCents(paid),
        args.paymentMethod === "Bank" ? "Bank" : "Vault",
        args.notes || "Invoice payment",
        nonce ? `${nonce}:pay` : null,
        args.createdBy,
      ],
    );
  }
  return {
    id: sale.id,
    revenue: formatCents(revenue),
    cogs: formatCents(totalCogs),
    weightTons: formatTons(weight),
  };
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
  if (args.paymentMethod !== "CashVault" && args.paymentMethod !== "Bank") {
    throw new PlantError("INVALID_METHOD", "Customer receipt must be CashVault or Bank.");
  }
  const open = await customerBalanceCents(q, args.customerId);
  if (amt > open) {
    throw new PlantError("OVERPAY", "Amount cannot exceed the open balance.");
  }
  const row = await one<{ id: number }>(
    q,
    `insert into customer_payments
      (doc_date, customer_id, amount, payment_method, notes, client_nonce, created_by)
     values ($1,$2,$3,$4,$5,$6,$7) returning id`,
    [
      args.docDate,
      args.customerId,
      formatCents(amt),
      args.paymentMethod,
      args.notes,
      nonce ?? null,
      args.createdBy,
    ],
  );
  const cb = cashBankLines(args.paymentMethod, amt, "receive");
  await postJournal(q, {
    sourceType: "CustomerPayment",
    sourceId: row.id,
    docDate: args.docDate,
    createdBy: args.createdBy,
    memo: "Customer receipt",
    lines: [...cb.lines, { account: ACCOUNTS.AR, debit: 0n, credit: amt }],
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
    });
  }
  return { id: row.id };
}

export async function refreshSalePaid(q: Q, saleId: number) {
  const row = await one<{ v: string }>(
    q,
    `select coalesce(sum(amount),0)::text as v from sale_payments where sale_id = $1`,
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
  const sale = await one<{ id: number; revenue: string; amount_paid: string; customer_id: number }>(
    q,
    `select id, revenue, amount_paid, customer_id from sales_transactions where id = $1`,
    [args.saleId],
  );
  const amt = parseCents(args.amount);
  if (amt <= 0n) throw new PlantError("INVALID_AMOUNT", "Amount must be greater than zero.");
  if (args.wallet !== "Vault" && args.wallet !== "Bank") {
    throw new PlantError("INVALID_METHOD", "Payment wallet must be Vault or Bank.");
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
  });
  return { id: row.id, remaining: formatCents(remaining - amt) };
}
