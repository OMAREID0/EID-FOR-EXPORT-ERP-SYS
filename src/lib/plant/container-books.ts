/**
 * What a container holds in the ledger.
 *
 * Until its invoice, everything it cost waits in account 1420: its own costs from the day they
 * are paid, and its charcoal from the day it ships. The invoice moves all of it to the profit
 * together with the sale, so a sale and its cost are always in the same month.
 *
 * Containers shipped before this rule put their cost in the profit on the shipping day. They
 * have cost_held = false, and keep that way.
 */
import { type Cents, formatCents, parseRate6, toEgp } from "./decimal.ts";
import { PlantError } from "./errors.ts";
import { type CountedOn, expenseLateCost, matchDay, signedLine } from "./late-cost.ts";
import { type Q, money, one, postJournal, reverseOnOwnDay, withSetting } from "./posting-core.ts";
import { ACCOUNTS, type ContainerStatus, type Currency } from "./types.ts";

export type ContainerInvoice = {
  id: number;
  docDate: string;
  rate: string;
  totalFc: Cents;
  revenue: Cents;
  correctsOn: string | null;
};

export type Container = {
  id: number;
  status: ContainerStatus;
  customerId: number;
  number: string;
  currency: Currency;
  costHeld: boolean;
  shipDate: string | null;
  /** The day of a closed month being put right, after the container or its invoice was taken back. */
  correctsOn: string | null;
  invoice: ContainerInvoice | null;
};

const day = (v: string | null) => (v == null ? null : v.slice(0, 10));

export async function loadContainer(q: Q, id: number): Promise<Container> {
  const row = await one<{
    status: ContainerStatus;
    customer_id: number;
    container_number: string;
    currency: Currency;
    cost_held: boolean;
    ship_date: string | null;
    corrects_on: string | null;
  }>(
    q,
    `select status, customer_id, container_number, currency, cost_held,
            ship_date::text as ship_date, corrects_on::text as corrects_on
       from export_shipments where id = $1 for update`,
    [id],
  );
  const invoice = (
    await q<{ id: number; doc_date: string; rate: string; total: string; revenue: string; corrects_on: string | null }>(
      `select id, doc_date::text as doc_date, fx_rate::text as rate, total_fc::text as total,
              revenue_egp::text as revenue, corrects_on::text as corrects_on
         from export_invoices where shipment_id = $1 and reversed_on is null`,
      [id],
    )
  )[0];
  return {
    id,
    status: row.status,
    customerId: row.customer_id,
    number: row.container_number,
    currency: row.currency,
    costHeld: row.cost_held,
    shipDate: day(row.ship_date),
    correctsOn: day(row.corrects_on),
    invoice: invoice
      ? {
          id: invoice.id,
          docDate: day(invoice.doc_date)!,
          rate: invoice.rate,
          totalFc: money(invoice.total),
          revenue: money(invoice.revenue),
          correctsOn: day(invoice.corrects_on),
        }
      : null,
  };
}

/** Since when what a container costs counts in the profit. Null while it waits for the invoice. */
export function countedSince(box: Container): CountedOn | null {
  if (box.status !== "Shipped") return null;
  if (!box.costHeld) return { date: box.shipDate!, correctsOn: null };
  return box.invoice ? { date: box.invoice.docDate, correctsOn: box.invoice.correctsOn } : null;
}

/* ─────────────── its own costs ─────────────── */

export type ContainerCost = {
  id: number;
  docDate: string;
  amount: Cents;
  /** How much of it is an expense already. */
  expensed: Cents;
  /** The balance account it waits in: 1420, or 1350 when it was typed before this rule. */
  account: string;
  method: string;
};

export async function liveCosts(q: Q, containerId: number): Promise<ContainerCost[]> {
  return readCosts(q, "shipment_id = $1 and reversed_on is null", containerId);
}

export async function oneCost(q: Q, costId: number): Promise<ContainerCost> {
  const [cost] = await readCosts(q, "id = $1", costId);
  if (!cost) throw new PlantError("NOT_FOUND", "Record not found.", 404);
  return cost;
}

async function readCosts(q: Q, where: string, id: number): Promise<ContainerCost[]> {
  const rows = await q<{
    id: number; doc_date: string; amount: string; expensed: string; account: string; method: string;
  }>(
    `select id, plant_day_of('ContainerCost', id, doc_date)::text as doc_date, amount::text as amount, expensed_piastres::text as expensed,
            asset_account as account, payment_method as method
       from export_container_costs where ${where} order by id for update`,
    [id],
  );
  return rows.map((r) => ({
    id: r.id,
    docDate: day(r.doc_date)!,
    amount: money(r.amount),
    expensed: BigInt(r.expensed),
    account: r.account,
    method: r.method,
  }));
}

/**
 * Bring the expense of a cost to its amount. For a wage that changed, this posts only the change.
 * An amount of 0 takes the cost off its container.
 */
export async function expenseCost(
  q: Q,
  cost: ContainerCost,
  since: CountedOn | null,
  doc: { docDate: string; createdBy: string; amount?: Cents },
) {
  const change = (doc.amount ?? cost.amount) - cost.expensed;
  if (!since || change === 0n) return;
  const on = await matchDay(q, doc.docDate, since);
  await withSetting(q, "app.corrects_on", on.correctsOn ?? "", () =>
    postJournal(q, {
      sourceType: "ContainerCostOut",
      sourceId: cost.id,
      repeatable: true,
      docDate: on.date,
      createdBy: doc.createdBy,
      memo: "Cost of an invoiced container",
      lines: [signedLine(ACCOUNTS.ShippingExport, change), signedLine(cost.account, -change)],
    }),
  );
  await q(`update export_container_costs set expensed_piastres = expensed_piastres + $2::bigint where id = $1`, [
    cost.id,
    change.toString(),
  ]);
}

/**
 * Another amount for a cost that is already there, such as empty bags whose price was put right.
 * The caller moves the money into the account the cost waits in. A cost that was kept when its
 * container was cancelled counts on the day it was charged.
 */
export async function changeCost(q: Q, costId: number, change: Cents, doc: { docDate: string; createdBy: string }) {
  const cost = await oneCost(q, costId);
  const { shipment_id } = await one<{ shipment_id: number }>(
    q,
    `update export_container_costs set amount = amount + $2::numeric where id = $1 returning shipment_id`,
    [costId, formatCents(change)],
  );
  const box = await loadContainer(q, shipment_id);
  const [charged] = await q<{ date: string; corrects_on: string | null }>(
    `select doc_date::text as date, corrects_on::text as corrects_on from journal_entries
      where source_type = 'ContainerCostOut' and source_id = $1 and reversed_by_id is null and reversal_of_id is null
      order by id limit 1`,
    [costId],
  );
  const kept = charged ? { date: day(charged.date)!, correctsOn: day(charged.corrects_on) } : null;
  const since = countedSince(box) ?? kept;
  // A cost that came after the invoice counted on its own day, and so does its change.
  const on = since && cost.docDate > since.date ? { date: cost.docDate, correctsOn: null } : since;
  await expenseCost(q, cost, on, { ...doc, amount: cost.amount + change });
  return cost.account;
}

/**
 * The cost waits again. Returns the part that became an expense inside the shipping entry of the
 * older rule. That part has no entry of its own, so the caller takes it back.
 */
export async function holdCost(q: Q, cost: ContainerCost, doc: { createdBy: string; reason: string }): Promise<Cents> {
  const own = await one<{ v: string }>(
    q,
    `select coalesce(sum(l.debit - l.credit), 0)::text as v
       from journal_lines l join journal_entries e on e.id = l.entry_id
      where e.source_type = 'ContainerCostOut' and e.source_id = $1 and l.account_code = $2
        and e.reversed_by_id is null and e.reversal_of_id is null`,
    [cost.id, ACCOUNTS.ShippingExport],
  );
  await reverseOnOwnDay(q, { ...doc, sourceType: "ContainerCostOut", sourceId: cost.id });
  await q(`update export_container_costs set expensed_piastres = 0 where id = $1`, [cost.id]);
  return cost.expensed - money(own.v);
}

/* ─────────────── its charcoal ─────────────── */

/** Bags, real cost and internal profit of the charcoal it took. Late costs are not in it. */
export async function charcoalOf(q: Q, containerId: number) {
  const row = await one<{ bags: string; cost: string; internal: string }>(
    q,
    `select coalesce(sum(bags), 0)::text as bags, coalesce(sum(cogs_amount), 0)::text as cost,
            coalesce(sum(internal_piastres), 0)::text as internal
       from shipment_load_consumed where shipment_id = $1`,
    [containerId],
  );
  return { bags: Number(row.bags), cost: money(row.cost), internal: BigInt(row.internal) };
}

/** Costs of its charcoal that were corrected while it waited for the invoice. */
export async function expenseWaitingLateCosts(q: Q, box: Container, createdBy: string) {
  const since = countedSince(box);
  if (!since) return;
  const rows = await q<{ id: number; doc_date: string; amount: string; internal: string; account: string }>(
    `select id, doc_date::text as doc_date, amount_piastres::text as amount, internal_piastres::text as internal,
            asset_account as account
       from late_costs where shipment_id = $1 and not returned and not expensed order by id`,
    [box.id],
  );
  for (const r of rows) {
    await expenseLateCost(
      q,
      { id: r.id, docDate: day(r.doc_date)!, amount: BigInt(r.amount), internal: BigInt(r.internal), account: r.account },
      since,
      createdBy,
    );
  }
}

export async function holdLateCosts(q: Q, containerId: number, doc: { createdBy: string; reason: string }) {
  const rows = await q<{ id: number }>(
    `update late_costs set expensed = false
      where shipment_id = $1 and not returned and expensed and asset_account = $2 returning id`,
    [containerId, ACCOUNTS.ContainersNotInvoiced],
  );
  for (const row of rows) await reverseOnOwnDay(q, { ...doc, sourceType: "LateCost", sourceId: row.id });
}

/* ─────────────── the customer's money ─────────────── */

type Payment = { id: number; docDate: string; amountFc: Cents; cash: Cents; cleared: Cents };

export async function livePayments(q: Q, containerId: number): Promise<Payment[]> {
  const rows = await q<{ id: number; doc_date: string; fc: string; cash: string; cleared: string }>(
    `select id, plant_day_of('ExportPayment', id, doc_date)::text as doc_date, amount_fc::text as fc, cash_egp::text as cash,
            amount::text as cleared
       from export_payments where shipment_id = $1 and reversed_on is null order by doc_date, id for update`,
    [containerId],
  );
  return rows.map((r) => ({
    id: r.id,
    docDate: day(r.doc_date)!,
    amountFc: money(r.fc),
    cash: money(r.cash),
    cleared: money(r.cleared),
  }));
}

/**
 * A payment takes its foreign amount off the invoice, at the rate of the invoice. The bank
 * changed the money at another rate: that difference is realised exchange profit or loss.
 * The last payment clears what is left to the piastre.
 */
export async function clearPayment(q: Q, box: Container, payment: Payment, others: Payment[], createdBy: string) {
  if (!box.invoice) return;
  const rate = parseRate6(box.invoice.rate);
  const paidFc = others.reduce((sum, p) => sum + p.amountFc, payment.amountFc);
  const cleared = toEgp(paidFc, rate) - others.reduce((sum, p) => sum + p.cleared, 0n);
  const loss = cleared - payment.cash;
  if (loss !== 0n) {
    const on = await matchDay(q, payment.docDate, { date: box.invoice.docDate, correctsOn: box.invoice.correctsOn });
    await withSetting(q, "app.corrects_on", on.correctsOn ?? "", () =>
      postJournal(q, {
        sourceType: "ExportFx",
        sourceId: payment.id,
        repeatable: true,
        docDate: on.date,
        createdBy,
        memo: `Exchange difference of container ${box.number || box.id}`,
        lines: [signedLine(ACCOUNTS.FxRealised, loss), signedLine(ACCOUNTS.AR, -loss)],
      }),
    );
  }
  await q(`update export_payments set amount = $2::numeric / 100 where id = $1`, [payment.id, cleared.toString()]);
  payment.cleared = cleared;
}

/** Without an invoice a payment is money the customer gave in advance, at what arrived. */
export async function unclearPayments(q: Q, containerId: number, doc: { createdBy: string; reason: string }) {
  for (const payment of await livePayments(q, containerId)) {
    await reverseOnOwnDay(q, { ...doc, sourceType: "ExportFx", sourceId: payment.id });
  }
  await q(`update export_payments set amount = cash_egp where shipment_id = $1 and reversed_on is null`, [containerId]);
}

/* ─────────────── what a container earned ─────────────── */

export type ContainerFigures = {
  revenue: Cents;
  /** What the bank paid above the rate of the invoice. Below zero is a loss. */
  exchange: Cents;
  goods: Cents;
  costs: Cents;
  /** Rebates that arrived. An expected one is never in here. */
  rebates: Cents;
  profit: Cents;
};

/**
 * Profit of each container: invoice, exchange difference and rebates received, less its charcoal
 * and every cost of its own, also the ones that came after the invoice.
 */
export async function containerFigures(q: Q, ids?: number[]): Promise<Map<number, ContainerFigures>> {
  const rows = await q<{
    id: number; revenue: string; exchange: string; goods: string; late: string; costs: string; rebates: string;
  }>(
    `select e.id,
            (select coalesce(sum(i.revenue_egp), 0) from export_invoices i
              where i.shipment_id = e.id and i.reversed_on is null)::text as revenue,
            (select coalesce(sum(p.cash_egp - p.amount), 0) from export_payments p
              where p.shipment_id = e.id and p.reversed_on is null)::text as exchange,
            (select coalesce(sum(c.cogs_amount), 0) from shipment_load_consumed c where c.shipment_id = e.id)::text as goods,
            (select coalesce(sum(l.amount_piastres), 0) from late_costs l
              where l.shipment_id = e.id and not l.returned)::text as late,
            (select coalesce(sum(c.amount), 0) from export_container_costs c
              where c.shipment_id = e.id and c.reversed_on is null)::text as costs,
            (select coalesce(sum(r.amount), 0) from export_rebates r
              where r.shipment_id = e.id and r.reversed_on is null)::text as rebates
       from export_shipments e where $1::int[] is null or e.id = any($1::int[])`,
    [ids ?? null],
  );
  return new Map(
    rows.map((r) => {
      const revenue = money(r.revenue);
      const exchange = money(r.exchange);
      const goods = money(r.goods) + BigInt(r.late);
      const costs = money(r.costs);
      const rebates = money(r.rebates);
      return [r.id, { revenue, exchange, goods, costs, rebates, profit: revenue + exchange + rebates - goods - costs }];
    }),
  );
}
