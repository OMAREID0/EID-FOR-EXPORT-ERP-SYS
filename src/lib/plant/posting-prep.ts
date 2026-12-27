import { formatCents, parseCents, parseScaled, shareOfValue } from "./decimal.ts";
import { assertDocumentDate } from "./dates.ts";
import { PlantError } from "./errors.ts";
import { chargeTakenBags, refreshLotRate, signedLine } from "./late-cost.ts";
import { ACCOUNTS, type PaymentMethod, paymentWallet } from "./types.ts";
import {
  type JournalLine,
  type Q,
  assertWalletCovers,
  audit,
  cashBankLines,
  money,
  one,
  postJournal,
  postTreasury,
} from "./posting-core.ts";

/**
 * A cost paid for bought charcoal after it came in, such as its transport. Bags still in the lot
 * take their part. The part of bags already sold or sorted goes to cost of sales.
 */
export async function addPurchaseCost(
  q: Q,
  args: {
    purchaseId: number;
    docDate: string;
    amount: string;
    paymentMethod: PaymentMethod;
    description: string;
    createdBy: string;
  },
) {
  assertDocumentDate(args.docDate);
  const amt = parseCents(args.amount);
  if (amt <= 0n) throw new PlantError("INVALID_AMOUNT", "Amount must be greater than zero.");
  const lot = await one<{ id: number; original: string; remaining: string }>(
    q,
    `select id, bags_original::text as original, bags_remaining::text as remaining
       from charcoal_lots where purchase_id = $1 and cancelled_on is null order by id limit 1 for update`,
    [args.purchaseId],
  );
  const wallet = paymentWallet(args.paymentMethod);
  if (!wallet && args.paymentMethod !== "CreditOnAccount") {
    throw new PlantError("INVALID_METHOD", "Pay from a cash box or bank, or on account.");
  }
  if (wallet) await assertWalletCovers(q, wallet, amt);
  const row = await one<{ id: number }>(
    q,
    `insert into purchase_costs
      (purchase_id, lot_id, doc_date, amount, payment_method, description, created_by)
     values ($1,$2,$3,$4,$5,$6,$7) returning id`,
    [args.purchaseId, lot.id, args.docDate, formatCents(amt), args.paymentMethod, args.description, args.createdBy],
  );
  const source = { docDate: args.docDate, sourceType: "PurchaseCost", sourceId: row.id };
  const made = parseScaled(lot.original, 3);
  const left = parseScaled(lot.remaining, 3);
  const kept = shareOfValue(amt, left < made ? left : made, made);
  await q(`update charcoal_lots set value_piastres = value_piastres + $2::bigint where id = $1`, [lot.id, kept.toString()]);
  await refreshLotRate(q, lot.id);
  const lines: JournalLine[] = [
    ...(kept !== 0n ? [signedLine(ACCOUNTS.CharcoalInventory, kept)] : []),
    ...(await chargeTakenBags(q, source, { lotId: lot.id, amount: amt - kept, fromFactory: false })),
  ];
  if (args.paymentMethod === "CreditOnAccount") {
    lines.push({ account: ACCOUNTS.AP, debit: 0n, credit: amt });
  } else {
    const cb = cashBankLines(args.paymentMethod, amt, "pay");
    lines.push(...cb.lines);
    if (cb.wallet) {
      await postTreasury(q, {
        ...source,
        direction: "Outflow",
        wallet: cb.wallet,
        amount: amt,
        description: args.description || "Cost on purchased charcoal",
      });
    }
  }
  await postJournal(q, {
    ...source,
    createdBy: args.createdBy,
    memo: "Cost on purchased charcoal",
    lines,
  });
  return { id: row.id, lotId: lot.id };
}

export async function moveWoodStage(
  q: Q,
  args: { lotId: number; stage: "Stock" | "Drying" | "Ready"; docDate: string; moistureNote?: string; createdBy: string },
) {
  assertDocumentDate(args.docDate);
  if (args.stage !== "Stock" && args.stage !== "Drying" && args.stage !== "Ready") {
    throw new PlantError("VALIDATION", "Wood stage must be stock, drying, or ready.");
  }
  await one(q, `select id from wood_lots where id = $1`, [args.lotId]);
  await q(
    `update wood_lots
        set stage = $2,
            moisture_note = coalesce($3, moisture_note),
            drying_started_on = case when $2 = 'Drying' then coalesce(drying_started_on, $4::date) else drying_started_on end,
            ready_on = case when $2 = 'Ready' then $4::date else ready_on end
      where id = $1`,
    [args.lotId, args.stage, args.moistureNote ?? null, args.docDate],
  );
  await audit(q, args.createdBy, "WoodLot", args.lotId, "Update", null, { stage: args.stage });
  return { id: args.lotId, stage: args.stage };
}

export async function plantAlerts(q: Q) {
  const settings = await one<{ idle: string; wood: string; yield: string }>(
    q,
    `select idle_cash_egp::text as idle, low_wood_tons::text as wood, low_yield_percent::text as yield
       from company_settings where id = 1`,
  );
  const wood = await q<{ code: string; name_en: string; name_ar: string; tons: string; stage: string }>(
    `select t.code, t.name_en, t.name_ar, coalesce(sum(l.tons_remaining),0)::text as tons, l.stage
       from wood_lots l
       join wood_types t on t.id = l.wood_type_id
      where l.tons_remaining > 0
      group by t.code, t.name_en, t.name_ar, l.stage
      order by t.code, l.stage`,
  );
  const lowWood = wood.filter(
    (row) => row.stage === "Ready" && Number(row.tons) < Number(settings.wood) && Number(row.tons) > 0,
  );
  const cash = await q<{ wallet: string; bal: string }>(
    `select wallet,
            (coalesce(sum(case when direction = 'Inflow' then amount else -amount end),0))::text as bal
       from treasury_ledger
      group by wallet`,
  );
  const idleLimit = money(settings.idle);
  const cashTotal = cash.reduce((s, row) => s + money(row.bal), 0n);
  const yields = await q<{ id: number; chamber_id: number; yield_percent: string }>(
    `select id, chamber_id, yield_percent::text as yield_percent
       from production_batches
      where status = 'Closed' and yield_percent < $1::numeric
        and (select count(*) from batch_species s where s.batch_id = production_batches.id) = 1
      order by id desc
      limit 8`,
    [settings.yield],
  );
  const suppliers = await q<{ name: string; deliveries: number; avg_price: string }>(
    `select s.name, count(d.id)::int as deliveries,
            coalesce(avg(d.price_per_ton),0)::text as avg_price
       from suppliers s
       join wood_deliveries d on d.supplier_id = s.id and d.reversed_on is null
      group by s.id, s.name
      order by s.name`,
  );
  return {
    uninvested: formatCents(cashTotal),
    idleCash: idleLimit > 0n && cashTotal > idleLimit,
    lowWood,
    wood,
    lowYield: yields,
    suppliers,
  };
}
