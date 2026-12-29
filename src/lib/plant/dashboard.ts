import { formatCents, parseCents, type Cents } from "./decimal.ts";
import { companyPnl, markupOf, type CompanyPnl } from "./company-pnl.ts";
import { walletBalance } from "./posting-core.ts";
import { customerBalances, supplierBalances } from "./party-balance.ts";
import { workerBalances } from "./posting-labor.ts";
import { ACCOUNTS } from "./types.ts";
import type { Q } from "./posting.ts";

export type MonthFilter = { year: number; month: number | null };

export type PerformanceMonth = {
  month: number;
  revenue: string;
  spend: string;
  net: string | null;
};

export type PerformanceSeries = {
  year: number;
  months: PerformanceMonth[];
  allTime: { revenue: string; spend: string; net: string | null };
};

export function monthRange({ year, month }: { year: number; month: number }) {
  const from = `${year}-${String(month).padStart(2, "0")}-01`;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const to = `${year}-${String(month).padStart(2, "0")}-${String(last).padStart(2, "0")}`;
  return { from, to };
}

export async function dashboardViews(q: Q, filter: MonthFilter, seriesYear?: number) {
  const { from, to } = filter.month == null
    ? { from: null, to: null }
    : monthRange({ year: filter.year, month: filter.month });

  // Money going back because a document was put right lowers what it undoes. It is not new cash.
  const cash = await q<{ inflow: string; outflow: string }>(
    `select
        coalesce(sum(case when direction = 'Inflow' and not undone then amount
                          when direction = 'Outflow' and undone then -amount else 0 end), 0) as inflow,
        coalesce(sum(case when direction = 'Outflow' and not undone then amount
                          when direction = 'Inflow' and undone then -amount else 0 end), 0) as outflow
     from (select *, source_type ~ 'Revers(al|e)$' as undone from treasury_ledger) t
     where ($1::date is null or doc_date between $1 and $2)
       and source_type !~ '^(Opening|Transfer)(Revers(al|e))?$'`,
    [from, to],
  );
  const cashIn = parseCents(cash[0]?.inflow ?? "0");
  const cashOut = parseCents(cash[0]?.outflow ?? "0");

  const pnl = await companyPnl(q, { from, to });
  const markup = markupOf(pnl, { from, to });
  const { revenue, cogs: cogsAmt, netProfit: net } = pnl;
  const periodLabor = await glNet(q, [ACCOUNTS.LaborPeriod], from, to);
  const periodExpenses = pnl.expenses - periodLabor;
  const gross = revenue - cogsAmt;
  const periodCosts = pnl.expenses;

  const chambers = await q<{
    chamber_id: number;
    chamber: string;
    output_tons: string;
    yield_percent: string;
    total_batch_cost: string;
    bags: number;
  }>(
    `select b.chamber_id, ch.name_en as chamber,
            b.total_output_tons as output_tons, b.yield_percent,
            b.total_batch_cost, b.total_bags_produced as bags
     from production_batches b
     join chambers ch on ch.id = b.chamber_id
     where b.status = 'Closed' and ($1::date is null or b.end_doc_date between $1 and $2)
     order by b.chamber_id, b.id`,
    [from, to],
  );

  const vault = await walletBalance(q, "Vault");
  const wood = await q<{ tons: string }>(
    `select coalesce(sum(tons_remaining),0)::text as tons from wood_lots`,
  );
  const charcoal = await q<{ tons: string }>(
    `select coalesce(sum(tons_remaining),0)::text as tons from charcoal_lots`,
  );

  return {
    from,
    to,
    viewA: {
      cashIn: formatCents(cashIn),
      cashOut: formatCents(cashOut),
      cashNet: formatCents(cashIn - cashOut),
    },
    viewB: {
      revenue: formatCents(revenue),
      cogs: formatCents(cogsAmt),
      periodLabor: formatCents(periodLabor),
      periodExpenses: formatCents(periodExpenses),
      gross: formatCents(gross),
      net: formatCents(net),
      corrections: formatCents(pnl.corrections),
      separate: formatCents(pnl.separate),
      incomeTax: formatCents(pnl.incomeTax),
      markup,
    },
    stats: {
      vault: formatCents(vault),
      woodTons: wood[0]?.tons ?? "0",
      charcoalTons: charcoal[0]?.tons ?? "0",
      monthRevenue: formatCents(revenue),
      customersOwe: owed(await customerBalances(q)),
      suppliersOwed: owed(await supplierBalances(q)),
      workersOwed: owed(await workerBalances(q)),
    },
    chart: {
      revenue: formatCents(revenue),
      periodCosts: formatCents(periodCosts),
      net: formatCents(net),
    },
    trend: filter.month == null ? [] : await monthTrend(q, { year: filter.year, month: filter.month }),
    chambers,
    performance: seriesYear != null ? await yearPerformance(q, seriesYear) : undefined,
  };
}

/** What is owed in all. Money that somebody was paid in advance does not make it smaller. */
function owed(balances: { balance: string }[]): string {
  return formatCents(balances.reduce((sum, b) => (b.balance.startsWith("-") ? sum : sum + parseCents(b.balance)), 0n));
}

/** Debit minus credit. A reversing credit reduces the figure. Corrections of closed months stay out. */
async function glNet(q: Q, codes: string[], from: string | null, to: string | null): Promise<Cents> {
  const rows = await q<{ v: string }>(
    `select coalesce(sum(jl.debit - jl.credit), 0)::text as v
       from journal_lines jl
       join journal_entries je on je.id = jl.entry_id
      where jl.account_code = any($3::text[]) and je.corrects_on is null
        and ($1::date is null or je.doc_date between $1 and $2)`,
    [from, to, codes],
  );
  return parseCents(rows[0]?.v ?? "0");
}

async function monthPnl(q: Q, from: string, to: string) {
  const pnl = await companyPnl(q, { from, to });
  return { revenue: pnl.revenue, periodCosts: pnl.expenses, net: pnl.netProfit };
}

async function monthTrend(q: Q, filter: { year: number; month: number }) {
  const rows: {
    year: number;
    month: number;
    revenue: string;
    periodCosts: string;
    net: string;
  }[] = [];
  for (let i = 5; i >= 0; i -= 1) {
    const d = new Date(Date.UTC(filter.year, filter.month - 1 - i, 1));
    const year = d.getUTCFullYear();
    const month = d.getUTCMonth() + 1;
    const { from, to } = monthRange({ year, month });
    const pnl = await monthPnl(q, from, to);
    if (pnl.revenue === 0n && pnl.periodCosts === 0n && pnl.net === 0n) continue;
    rows.push({
      year,
      month,
      revenue: formatCents(pnl.revenue),
      periodCosts: formatCents(pnl.periodCosts),
      net: formatCents(pnl.net),
    });
  }
  return rows;
}

export function moneyOrZero(v: string | undefined): Cents {
  return parseCents(v ?? "0");
}

/**
 * Twelve months for the home chart, plus all-time totals.
 * Spend is everything the month cost: the charcoal that was sold (4100), the expenses charged to
 * the month and the tax. Net is the same profit Reports shows, so an export rebate is money that came in.
 */
async function yearPerformance(q: Q, year: number): Promise<PerformanceSeries> {
  const row = (pnl: CompanyPnl) => ({
    revenue: formatCents(pnl.revenue + pnl.separate),
    spend: formatCents(pnl.revenue + pnl.separate - pnl.netProfit),
    net: formatCents(pnl.netProfit),
  });
  const months: PerformanceMonth[] = [];
  for (let month = 1; month <= 12; month += 1) {
    months.push({ month, ...row(await companyPnl(q, monthRange({ year, month }))) });
  }
  return { year, months, allTime: row(await companyPnl(q, { from: null, to: null })) };
}
