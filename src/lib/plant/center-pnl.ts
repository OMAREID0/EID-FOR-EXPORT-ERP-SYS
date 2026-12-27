/**
 * Profit of the Factory and of Trading. The Factory hands its charcoal over at the market
 * price of the day the kiln closed. That price is never posted: the difference to the real
 * cost travels with the bags as internal profit (internal_moves), and is taken out again here.
 *
 *   Factory + Trading − Admin − change in internal profit = company operating profit
 */
import { type CompanyPnl, companyPnl } from "./company-pnl.ts";
import type { Cents } from "./decimal.ts";
import { localTodayISO } from "./dates.ts";
import { type Q, money } from "./posting-core.ts";
import { percentOf, rateOn } from "./rates.ts";
import { ACCOUNTS } from "./types.ts";

export type CenterPnl = {
  factory: {
    handOver: Cents;
    realCost: Cents;
    /** What the factory spent in the period, kiln costs left out. */
    expenses: Cents;
    /** The part of it charged to the runs that closed. It is in their real cost already. */
    overheadCharged: Cents;
    profit: Cents;
    afterAdmin: Cents;
  };
  trading: { sales: Cents; goods: Cents; counts: Cents; expenses: Cents; profit: Cents; afterAdmin: Cents };
  admin: Cents;
  /** Percent of the Admin costs carried by the Factory. Trading carries the rest. */
  factoryAdminPercent: string;
  /** Hand-over value less real cost, on charcoal not sold yet: this period's change. */
  internalChange: Cents;
  company: Cents;
  pnl: CompanyPnl;
};

export async function centerPnl(
  q: Q,
  range: { from: string | null; to: string | null },
): Promise<CenterPnl> {
  const pnl = await companyPnl(q, range);
  const rows = await q<{ kind: string; cost: string; internal: string }>(
    `select kind, sum(cost_piastres)::text as cost, sum(internal_piastres)::text as internal
       from internal_moves
      where corrects_on is null
        and ($1::date is null or doc_date >= $1::date) and ($2::date is null or doc_date <= $2::date)
      group by kind`,
    [range.from, range.to],
  );
  const of = (kinds: string[], field: "cost" | "internal") =>
    rows.filter((r) => kinds.includes(r.kind)).reduce((sum, r) => sum + BigInt(r[field]), 0n);
  const accounts = await q<{ code: string; v: string }>(
    `select jl.account_code as code, sum(jl.debit - jl.credit)::text as v
       from journal_lines jl join journal_entries je on je.id = jl.entry_id
      where jl.account_code = any($3::text[]) and je.corrects_on is null
        and ($1::date is null or je.doc_date >= $1::date) and ($2::date is null or je.doc_date <= $2::date)
      group by jl.account_code`,
    [range.from, range.to, [ACCOUNTS.StockCount, ACCOUNTS.OverheadVariance]],
  );
  const spent = (code: string) => money(accounts.find((a) => a.code === code)?.v);
  const countCost = spent(ACCOUNTS.StockCount);
  const overheadCharged = -spent(ACCOUNTS.OverheadVariance);

  const realCost = of(["HandOver", "Reopen"], "cost");
  const handOver = realCost + of(["HandOver", "Reopen"], "internal");
  const factoryProfit = handOver - realCost - pnl.expensesByCenter.Factory;
  // Bags that left have a minus sign, so their internal profit is added to the cost of what was sold.
  const goods = pnl.cogs - of(["Sold", "Reversal"], "internal");
  const counts = countCost - of(["Count"], "internal");
  const tradingExpenses = pnl.expensesByCenter.Trading - countCost;
  const tradingProfit = pnl.revenue - goods - counts - tradingExpenses;

  const admin = pnl.expensesByCenter.Admin;
  const percent = (await rateOn(q, "AdminShare", "Factory", range.to ?? localTodayISO())) ?? "50";
  const factoryAdmin = percentOf(admin, percent);
  return {
    factory: {
      handOver,
      realCost,
      expenses: pnl.expensesByCenter.Factory + overheadCharged,
      overheadCharged,
      profit: factoryProfit,
      afterAdmin: factoryProfit - factoryAdmin,
    },
    trading: {
      sales: pnl.revenue,
      goods,
      counts,
      expenses: tradingExpenses,
      profit: tradingProfit,
      afterAdmin: tradingProfit - (admin - factoryAdmin),
    },
    admin,
    factoryAdminPercent: percent,
    internalChange: rows.reduce((sum, r) => sum + BigInt(r.internal), 0n),
    company: pnl.operatingProfit,
    pnl,
  };
}

/**
 * Internal profit on charcoal not sold yet, right now: in the lots, and in containers that wait
 * for their invoice. It must equal everything the moves ever added.
 */
export async function internalHeld(q: Q): Promise<Cents> {
  const rows = await q<{ v: string }>(
    `select ((select coalesce(sum(internal_piastres), 0) from charcoal_lots)
           + (select coalesce(sum(c.internal_piastres), 0) from shipment_load_consumed c ${WAITING})
           - (select coalesce(sum(c.internal_piastres), 0) from late_costs c ${WAITING} and not c.returned))::text as v`,
  );
  return BigInt(rows[0]?.v ?? "0");
}

const WAITING = `join export_shipments e on e.id = c.shipment_id
  where e.cost_held and not exists (select 1 from export_invoices i where i.shipment_id = e.id and i.reversed_on is null)`;

/** The part of it that came from corrections of closed months. No month's profit shows it. */
export async function internalCorrected(q: Q): Promise<Cents> {
  const rows = await q<{ v: string }>(
    `select coalesce(sum(internal_piastres), 0)::text as v from internal_moves where corrects_on is not null`,
  );
  return BigInt(rows[0]?.v ?? "0");
}
