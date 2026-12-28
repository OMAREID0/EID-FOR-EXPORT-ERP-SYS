import { money, type Q } from "./posting-core.ts";
import type { Cents } from "./decimal.ts";

export type CostCenter = "Factory" | "Trading" | "Admin";

export type CompanyPnl = {
  revenue: Cents;
  cogs: Cents;
  expenses: Cents;
  /** revenue − cogs − expenses: this month's own operations. */
  operatingProfit: Cents;
  /** Profit effect of differences that belong to earlier months. Negative is a loss. */
  corrections: Cents;
  /** What those differences added to the costs. */
  correctedCost: Cents;
  /** Export rebates less the tax on them, and paper exchange differences. */
  separate: Cents;
  incomeTax: Cents;
  netProfit: Cents;
  /** cogs + expenses. Income tax is never part of cost. */
  totalCost: Cents;
  expensesByCenter: Record<CostCenter, Cents>;
};

/**
 * Company profit for a date range, straight from the posted ledger. Stock is held at real
 * cost, so the internal Factory-to-Trading price cannot move this figure.
 * An entry that puts right a document of a closed month counts as a correction, whatever it touches.
 * A null range means all time.
 */
export async function companyPnl(
  q: Q,
  range: { from: string | null; to: string | null },
): Promise<CompanyPnl> {
  const rows = await q<{ late: boolean; cls: string; center: string; v: string }>(
    `select je.corrects_on is not null as late, a.report_class as cls,
            coalesce(jl.cost_center, a.cost_center) as center,
            sum(jl.credit - jl.debit)::text as v
       from journal_lines jl
       join journal_entries je on je.id = jl.entry_id
       join accounts a on a.code = jl.account_code
      where a.report_class <> 'balance'
        and ($1::date is null or je.doc_date >= $1::date)
        and ($2::date is null or je.doc_date <= $2::date)
      group by 1, 2, 3`,
    [range.from, range.to],
  );
  const sum = (cls: string, late = false) =>
    rows.filter((r) => r.late === late && r.cls === cls).reduce((total, r) => total + money(r.v), 0n);
  const expensesByCenter: Record<CostCenter, Cents> = { Factory: 0n, Trading: 0n, Admin: 0n };
  for (const r of rows) {
    if (!r.late && r.cls === "expense") expensesByCenter[r.center as CostCenter] -= money(r.v);
  }
  const revenue = sum("revenue");
  const cogs = -sum("cogs");
  const expenses = -sum("expense");
  const corrections = rows.reduce((total, r) => (r.late ? total + money(r.v) : total), sum("correction"));
  const separate = sum("separate");
  const incomeTax = -sum("income_tax");
  const operatingProfit = revenue - cogs - expenses;
  return {
    revenue,
    cogs,
    expenses,
    operatingProfit,
    corrections,
    correctedCost: -sum("cogs", true) - sum("expense", true),
    separate,
    incomeTax,
    netProfit: operatingProfit + corrections + separate - incomeTax,
    totalCost: cogs + expenses,
    expensesByCenter,
  };
}

export type MarkupState =
  | "Loss"
  | "BelowMinimum"
  | "Acceptable"
  | "OnTarget"
  | "CheckData"
  | "NoSales"
  | "NotComputable";

export type MarkupLimits = { minimum: number; target: number; ceiling: number };

/** Whole percents: alert under 10, target 20, "check your data" above 30. */
export const MARKUP_LIMITS: MarkupLimits = { minimum: 10, target: 20, ceiling: 30 };

export type Markup = {
  /** Percent with two decimals, rounded down so it never looks better than it is. */
  afterTax: string | null;
  state: MarkupState;
  alert: boolean;
};

/** profit ÷ cost as a percent. Rounded down, so 9.999% never prints as 10.00%. */
function percentDown(profit: Cents, cost: Cents): string | null {
  if (cost <= 0n) return null;
  const scaled = profit * 10_000n;
  let v = scaled / cost;
  if (scaled < 0n && scaled % cost !== 0n) v -= 1n;
  const abs = v < 0n ? -v : v;
  return `${v < 0n ? "-" : ""}${abs / 100n}.${String(abs % 100n).padStart(2, "0")}`;
}

/** Limits are compared on exact piastres, not on the printed percent. */
function judge(sales: Cents, profit: Cents, cost: Cents, limits: MarkupLimits): Markup {
  const reaches = (percent: number) => profit * 100n >= cost * BigInt(percent);
  let state: MarkupState;
  if (sales <= 0n) state = "NoSales";
  else if (cost <= 0n) state = "NotComputable";
  else if (profit < 0n) state = "Loss";
  else if (!reaches(limits.minimum)) state = "BelowMinimum";
  else if (!reaches(limits.target)) state = "Acceptable";
  else if (profit * 100n <= cost * BigInt(limits.ceiling)) state = "OnTarget";
  else state = "CheckData";
  return {
    afterTax: percentDown(profit, cost),
    state,
    alert:
      state === "Loss" ||
      state === "BelowMinimum" ||
      state === "NotComputable" ||
      (state === "NoSales" && profit < 0n),
  };
}

/**
 * The monthly markup check. It judges this month's own operations after estimated income
 * tax. Corrections to earlier months, rebates and paper exchange differences stay out.
 */
export function monthlyMarkup(pnl: CompanyPnl, limits: MarkupLimits = MARKUP_LIMITS): Markup {
  return judge(pnl.revenue, pnl.operatingProfit - pnl.incomeTax, pnl.totalCost, limits);
}

/**
 * The percent of more than one month: all the profit of that time, over everything it cost. What
 * the months leave out, corrections and rebates, is in here, so nothing stays out for good.
 */
export function wholeMarkup(pnl: CompanyPnl, limits: MarkupLimits = MARKUP_LIMITS): Markup {
  return judge(pnl.revenue, pnl.netProfit, pnl.totalCost + pnl.correctedCost, limits);
}

/** One month is judged by its own work, a longer time by all of it. */
export function markupOf(pnl: CompanyPnl, range: { from: string | null; to: string | null }): Markup {
  return range.from && range.from.slice(0, 7) === range.to?.slice(0, 7) ? monthlyMarkup(pnl) : wholeMarkup(pnl);
}
