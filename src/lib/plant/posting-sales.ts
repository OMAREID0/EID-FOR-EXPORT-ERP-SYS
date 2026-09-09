import {
  type Cents,
  bagsTimesPrice,
  bagsToTons,
  formatCents,
  formatKg,
  formatRate6,
  formatTons,
  parseCents,
  parseKg,
  parseTons,
  tonsTimesPrice,
} from "./decimal.ts";
import { PlantError } from "./errors.ts";
import { consumeCharcoalFifo } from "./fifo.ts";
import {
  ACCOUNTS,
  ATTENDANCE_FACTOR,
  type Attendance,
  type Direction,
  type PaymentMethod,
  type Role,
  type Wallet,
  EXPORT_EXPENSE_CODES,
  paymentWallet,
  walletAccount,
} from "./types.ts";
import {
  type JournalLine,
  type Q,
  asInt,
  asStr,
  audit,
  cashBankLines,
  kg,
  money,
  one,
  postJournal,
  postTreasury,
  rate6,
  tons,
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
    bagsRemaining: asInt(r.bags_remaining),
    costPerBag6: rate6(r.cost_per_bag),
    closedDocDate: asStr(r.closed_doc_date).slice(0, 10),
  }));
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
    await q(
      `update charcoal_lots
          set bags_remaining = bags_remaining - $2,
              tons_remaining = tons_remaining - $3::numeric
        where id = $1`,
      [t.lotId, t.bags, formatTons(tns)],
    );
  }
  const neg = await q<{ id: number }>(`select id from charcoal_lots where bags_remaining < 0`);
  if (neg.length) throw new PlantError("NEGATIVE_BAGS", "Bags on hand would go negative.");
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
  const bw = parseKg(args.bagWeightKg);
  const price = parseCents(args.unitPrice);
  const paid = parseCents(args.amountPaid);
  const revenue = bagsTimesPrice(args.quantityBags, price);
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
  const weight = bagsToTons(args.quantityBags, bw);
  const lots = await loadCharcoalLots(q, args.gradeId, formatKg(bw));
  const { lines: cogsLines, totalCogs } = consumeCharcoalFifo(lots, args.quantityBags);

  const sale = await one<{ id: number }>(
    q,
    `insert into sales_transactions
      (doc_date, customer_id, grade_id, bag_weight_kg, quantity_bags, total_weight_tons,
       unit_price, revenue, amount_paid, payment_method, notes, client_nonce, created_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) returning id`,
    [
      args.docDate,
      args.customerId,
      args.gradeId,
      formatKg(bw),
      args.quantityBags,
      formatTons(weight),
      formatCents(price),
      formatCents(revenue),
      formatCents(paid),
      args.paymentMethod,
      args.notes,
      args.clientNonce ?? null,
      args.createdBy,
    ],
  );
  for (const l of cogsLines) {
    await q(
      `insert into sale_lines_consumed (sale_id, charcoal_lot_id, bags, cogs_amount)
       values ($1,$2,$3,$4)`,
      [sale.id, l.lotId, l.bags, formatCents(l.cogsCents)],
    );
  }
  await applyCharcoalTakes(q, cogsLines);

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
  const amt = parseCents(args.amount);
  if (amt <= 0n) throw new PlantError("INVALID_AMOUNT", "Amount must be greater than zero.");
  if (args.paymentMethod !== "CashVault" && args.paymentMethod !== "Bank") {
    throw new PlantError("INVALID_METHOD", "Customer receipt must be CashVault or Bank.");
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
      args.clientNonce ?? null,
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

