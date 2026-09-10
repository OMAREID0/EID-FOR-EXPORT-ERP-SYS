import {
  type Cents,
  bagsTimesCostPerBag,
  bagsTimesPrice,
  bagsToTons,
  costPerBag6,
  formatCents,
  formatKg,
  formatRate6,
  formatTons,
  parseCents,
  parseKg,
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
  findNonceId,
  kg,
  money,
  one,
  postJournal,
  postTreasury,
  rate6,
  requireNonce,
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
      nonce ?? null,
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

export async function postSift(
  q: Q,
  args: {
    docDate: string;
    sourceGradeId: number;
    sourceBagWeightKg: string;
    bagsIn: number;
    bagsGood: number;
    bagsFines: number;
    notes: string;
    createdBy: string;
    clientNonce?: string;
  },
) {
  const nonce = args.clientNonce ? requireNonce(args.clientNonce) : undefined;
  if (nonce) {
    const replay = await findNonceId(q, "sift_documents", nonce);
    if (replay != null) return { id: replay };
  }
  if (!Number.isInteger(args.bagsIn) || args.bagsIn < 1) {
    throw new PlantError("INVALID_QTY", "Bags in must be at least 1.");
  }
  if (!Number.isInteger(args.bagsGood) || args.bagsGood < 0) {
    throw new PlantError("INVALID_QTY", "Good bags cannot be negative.");
  }
  if (!Number.isInteger(args.bagsFines) || args.bagsFines < 0) {
    throw new PlantError("INVALID_QTY", "Fines bags cannot be negative.");
  }
  if (args.bagsGood + args.bagsFines !== args.bagsIn) {
    throw new PlantError("VALIDATION", "Good bags + fines must equal bags in.");
  }
  const sourceKg = parseKg(args.sourceBagWeightKg);
  const finesGrade = (
    await q<{ id: number }>(`select id from charcoal_grades where code = 'fines' and is_active`)
  )[0];
  if (!finesGrade) throw new PlantError("VALIDATION", "Fines grade is missing from the catalog.");
  const dust = (
    await q<{ id: number; weight_kg: string }>(
      `select id, weight_kg from bag_types where code = 'small_dust' and is_active`,
    )
  )[0];
  if (!dust) throw new PlantError("VALIDATION", "Small / dust bag type is missing from the catalog.");
  const finesKg = parseKg(dust.weight_kg);

  const lots = await loadCharcoalLots(q, args.sourceGradeId, formatKg(sourceKg));
  const { lines, totalCogs } = consumeCharcoalFifo(lots, args.bagsIn);

  const doc = await one<{ id: number }>(
    q,
    `insert into sift_documents
      (doc_date, source_grade_id, source_bag_weight_kg, bags_in, bags_good, bags_fines,
       fines_grade_id, fines_bag_weight_kg, consumed_value, notes, client_nonce, created_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id`,
    [
      args.docDate,
      args.sourceGradeId,
      formatKg(sourceKg),
      args.bagsIn,
      args.bagsGood,
      args.bagsFines,
      finesGrade.id,
      formatKg(finesKg),
      formatCents(totalCogs),
      args.notes,
      nonce ?? null,
      args.createdBy,
    ],
  );
  for (const l of lines) {
    await q(
      `insert into sift_lines_consumed (sift_id, charcoal_lot_id, bags, cost_amount)
       values ($1,$2,$3,$4)`,
      [doc.id, l.lotId, l.bags, formatCents(l.cogsCents)],
    );
  }
  await applyCharcoalTakes(q, lines);

  const cpb = costPerBag6(totalCogs, args.bagsIn);
  let goodValue = 0n;
  let finesValue = 0n;
  if (args.bagsFines === 0) {
    goodValue = totalCogs;
  } else if (args.bagsGood === 0) {
    finesValue = totalCogs;
  } else {
    goodValue = bagsTimesCostPerBag(args.bagsGood, cpb);
    finesValue = totalCogs - goodValue;
  }

  if (args.bagsGood > 0) {
    const tonsOut = bagsToTons(args.bagsGood, sourceKg);
    const goodCpb = costPerBag6(goodValue, args.bagsGood);
    await q(
      `insert into charcoal_lots
        (batch_id, purchase_id, grade_id, bag_weight_kg, bags_original, bags_remaining,
         tons_original, tons_remaining, cost_per_bag, closed_doc_date)
       values (null,null,$1,$2,$3,$3,$4,$4,$5,$6)`,
      [
        args.sourceGradeId,
        formatKg(sourceKg),
        args.bagsGood,
        formatTons(tonsOut),
        formatRate6(goodCpb),
        args.docDate,
      ],
    );
  }
  if (args.bagsFines > 0) {
    const tonsOut = bagsToTons(args.bagsFines, finesKg);
    const finesCpb = costPerBag6(finesValue, args.bagsFines);
    await q(`insert into bag_weights (kg) values ($1) on conflict (kg) do nothing`, [formatKg(finesKg)]);
    await q(
      `insert into charcoal_lots
        (batch_id, purchase_id, grade_id, bag_weight_kg, bags_original, bags_remaining,
         tons_original, tons_remaining, cost_per_bag, closed_doc_date)
       values (null,null,$1,$2,$3,$3,$4,$4,$5,$6)`,
      [
        finesGrade.id,
        formatKg(finesKg),
        args.bagsFines,
        formatTons(tonsOut),
        formatRate6(finesCpb),
        args.docDate,
      ],
    );
  }

  if (totalCogs > 0n) {
    await postJournal(q, {
      sourceType: "Sift",
      sourceId: doc.id,
      docDate: args.docDate,
      createdBy: args.createdBy,
      memo: `Sift ${args.bagsIn} bags`,
      lines: [
        { account: ACCOUNTS.CharcoalInventory, debit: totalCogs, credit: 0n, memo: "Sift out lots" },
        { account: ACCOUNTS.CharcoalInventory, debit: 0n, credit: totalCogs, memo: "Sift consumed" },
      ],
    });
  }

  return {
    id: doc.id,
    consumedValue: formatCents(totalCogs),
    bagsGood: args.bagsGood,
    bagsFines: args.bagsFines,
  };
}


