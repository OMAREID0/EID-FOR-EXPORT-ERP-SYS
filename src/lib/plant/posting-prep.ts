import {
  costPerBag6,
  formatCents,
  formatRate6,
  parseCents,
  parseScaled,
} from "./decimal.ts";
import { assertDocumentDate } from "./dates.ts";
import { PlantError } from "./errors.ts";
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

const STAGES = ["Wood", "Kiln", "Packing", "Export", "General"] as const;
export type LaborStage = (typeof STAGES)[number];


async function hourlyCents(q: Q, workerId: number): Promise<bigint> {
  const worker = await one<{ base_daily_rate: string; is_active: boolean }>(
    q,
    `select base_daily_rate, is_active from workers where id = $1`,
    [workerId],
  );
  if (!worker.is_active) throw new PlantError("INACTIVE", "Worker is inactive.");
  const daily = money(worker.base_daily_rate);
  return daily / 8n;
}

function payFor(hourly: bigint, hours: string, overtime: string): bigint {
  const h = parseScaled(hours || "0", 2);
  const ot = parseScaled(overtime || "0", 2);
  if (h < 0n || ot < 0n) throw new PlantError("INVALID_QTY", "Hours cannot be negative.");
  if (h + ot <= 0n) throw new PlantError("INVALID_QTY", "Enter the hours worked.");
  return (h * hourly + (ot * hourly * 3n) / 2n) / 100n;
}

async function insertLabor(
  q: Q,
  args: {
    docDate: string;
    workerId: number;
    stage: LaborStage;
    hours: string;
    overtimeHours: string;
    account: string;
    createdBy: string;
    batchId?: number | null;
    shipmentId?: number | null;
    purchaseId?: number | null;
  },
): Promise<bigint> {
  const hourly = await hourlyCents(q, args.workerId);
  const pay = payFor(hourly, args.hours, args.overtimeHours);
  const row = await one<{ id: number }>(
    q,
    `insert into labor_allocations
      (doc_date, worker_id, stage, hours, overtime_hours, amount, batch_id, preparation_id,
       shipment_id, purchase_id, account_code, created_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id`,
    [
      args.docDate,
      args.workerId,
      args.stage,
      args.hours,
      args.overtimeHours,
      formatCents(pay),
      args.batchId ?? null,
      null,
      args.shipmentId ?? null,
      args.purchaseId ?? null,
      args.account,
      args.createdBy,
    ],
  );
  await postJournal(q, {
    sourceType: "LaborAlloc",
    sourceId: row.id,
    docDate: args.docDate,
    createdBy: args.createdBy,
    memo: `${args.stage} labor`,
    lines: [
      { account: args.account, debit: pay, credit: 0n },
      { account: ACCOUNTS.WagesPayable, debit: 0n, credit: pay },
    ],
  });
  return pay;
}

export async function postStageLabor(
  q: Q,
  args: {
    docDate: string;
    workerId: number;
    stage: LaborStage;
    hours: string;
    overtimeHours?: string;
    batchId?: number | null;
    shipmentId?: number | null;
    purchaseId?: number | null;
    createdBy: string;
  },
) {
  assertDocumentDate(args.docDate);
  if (!(STAGES as readonly string[]).includes(args.stage)) {
    throw new PlantError("VALIDATION", "Unknown labor stage.");
  }
  const ot = args.overtimeHours ?? "0";
  if (args.stage === "Kiln" && args.batchId) {
    const batch = await one<{ status: string }>(
      q,
      `select status from production_batches where id = $1`,
      [args.batchId],
    );
    if (batch.status === "Closed") {
      throw new PlantError("IMMUTABLE", "The kiln is closed and the wage cannot be changed.");
    }
    const pay = await insertLabor(q, {
      ...args,
      overtimeHours: ot,
      account: ACCOUNTS.WIP,
      batchId: args.batchId,
    });
    await q(
      `update production_batches set total_direct_cost = total_direct_cost + $2::numeric where id = $1`,
      [args.batchId, formatCents(pay)],
    );
    return { amount: formatCents(pay), account: ACCOUNTS.WIP };
  }
  if (args.stage === "Export" && args.shipmentId) {
    const ship = await one<{ status: string }>(
      q,
      `select status from export_shipments where id = $1`,
      [args.shipmentId],
    );
    if (ship.status !== "Preparing") {
      throw new PlantError("IMMUTABLE", "Add packing labor before the container ships.");
    }
    const pay = await insertLabor(q, {
      ...args,
      overtimeHours: ot,
      account: ACCOUNTS.WIP,
      shipmentId: args.shipmentId,
    });
    await q(
      `insert into export_container_costs
        (shipment_id, kind, doc_date, amount, payment_method, notes, created_by)
       values ($1,'Labor',$2,$3,'CreditOnAccount','Packing labor',$4)`,
      [args.shipmentId, args.docDate, formatCents(pay), args.createdBy],
    );
    return { amount: formatCents(pay), account: ACCOUNTS.WIP };
  }
  if (args.purchaseId) {
    const lot = await one<{ id: number }>(
      q,
      `select id from charcoal_lots where purchase_id = $1 order by id limit 1`,
      [args.purchaseId],
    );
    const pay = await insertLabor(q, {
      ...args,
      overtimeHours: ot,
      account: ACCOUNTS.CharcoalInventory,
      purchaseId: args.purchaseId,
    });
    await addLotValue(q, lot.id, pay);
    await q(
      `insert into purchase_costs (purchase_id, lot_id, doc_date, amount, payment_method, description, created_by)
       values ($1,$2,$3,$4,'CreditOnAccount','Labor on purchased charcoal',$5)`,
      [args.purchaseId, lot.id, args.docDate, formatCents(pay), args.createdBy],
    );
    return { amount: formatCents(pay), account: ACCOUNTS.CharcoalInventory };
  }
  const pay = await insertLabor(q, {
    ...args,
    overtimeHours: ot,
    account: ACCOUNTS.LaborPeriod,
  });
  return { amount: formatCents(pay), account: ACCOUNTS.LaborPeriod };
}

async function addLotValue(q: Q, lotId: number, cents: bigint) {
  const lot = await one<{ bags_remaining: string; value_piastres: string }>(
    q,
    `select bags_remaining::text as bags_remaining, value_piastres::text as value_piastres
       from charcoal_lots where id = $1`,
    [lotId],
  );
  const next = BigInt(lot.value_piastres) + cents;
  const bags = Number(lot.bags_remaining);
  const cpb = bags > 0 && next > 0n ? costPerBag6(next, bags) : 0n;
  await q(
    `update charcoal_lots set value_piastres = $2, cost_per_bag = $3 where id = $1`,
    [lotId, next.toString(), formatRate6(cpb)],
  );
}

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
  const lot = await one<{ id: number }>(
    q,
    `select id from charcoal_lots where purchase_id = $1 order by id limit 1`,
    [args.purchaseId],
  );
  const wallet = paymentWallet(args.paymentMethod);
  if (!wallet && args.paymentMethod !== "CreditOnAccount") {
    throw new PlantError("INVALID_METHOD", "Cost must be vault, bank, or on account.");
  }
  if (wallet) await assertWalletCovers(q, wallet, amt);
  const row = await one<{ id: number }>(
    q,
    `insert into purchase_costs
      (purchase_id, lot_id, doc_date, amount, payment_method, description, created_by)
     values ($1,$2,$3,$4,$5,$6,$7) returning id`,
    [args.purchaseId, lot.id, args.docDate, formatCents(amt), args.paymentMethod, args.description, args.createdBy],
  );
  const lines: JournalLine[] = [{ account: ACCOUNTS.CharcoalInventory, debit: amt, credit: 0n }];
  if (args.paymentMethod === "CreditOnAccount") {
    lines.push({ account: ACCOUNTS.AP, debit: 0n, credit: amt });
  } else {
    const cb = cashBankLines(args.paymentMethod, amt, "pay");
    lines.push(...cb.lines);
    if (cb.wallet) {
      await postTreasury(q, {
        docDate: args.docDate,
        direction: "Outflow",
        wallet: cb.wallet,
        amount: amt,
        sourceType: "PurchaseCost",
        sourceId: row.id,
        description: args.description || "Cost on purchased charcoal",
      });
    }
  }
  await postJournal(q, {
    sourceType: "PurchaseCost",
    sourceId: row.id,
    docDate: args.docDate,
    createdBy: args.createdBy,
    memo: "Cost on purchased charcoal",
    lines,
  });
  await addLotValue(q, lot.id, amt);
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
      order by id desc
      limit 8`,
    [settings.yield],
  );
  const suppliers = await q<{ name: string; deliveries: number; avg_price: string }>(
    `select s.name, count(d.id)::int as deliveries,
            coalesce(avg(d.price_per_ton),0)::text as avg_price
       from suppliers s
       join wood_deliveries d on d.supplier_id = s.id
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
