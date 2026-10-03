import { formatCents, parseCents, type Cents } from "./decimal.ts";
import { walletBalance } from "./posting-ops.ts";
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

function monthRange({ year, month }: { year: number; month: number }) {
  const from = `${year}-${String(month).padStart(2, "0")}-01`;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const to = `${year}-${String(month).padStart(2, "0")}-${String(last).padStart(2, "0")}`;
  return { from, to };
}

export async function dashboardViews(q: Q, filter: MonthFilter, seriesYear?: number) {
  const { from, to } = filter.month == null
    ? { from: null, to: null }
    : monthRange({ year: filter.year, month: filter.month });

  const cash = await q<{ inflow: string; outflow: string }>(
    `select
        coalesce(sum(case when direction='Inflow' then amount else 0 end),0) as inflow,
        coalesce(sum(case when direction='Outflow' then amount else 0 end),0) as outflow
     from treasury_ledger
     where ($1::date is null or doc_date between $1 and $2)
       and source_type <> 'Opening'`,
    [from, to],
  );
  const cashIn = parseCents(cash[0]?.inflow ?? "0");
  const cashOut = parseCents(cash[0]?.outflow ?? "0");

  const rev = await q<{ v: string }>(
    `select coalesce((select sum(revenue) from sales_transactions where $1::date is null or doc_date between $1 and $2),0)
          + coalesce((select sum(revenue_egp) from export_shipments where $1::date is null or invoice_date between $1 and $2),0) as v`,
    [from, to],
  );
  const revenue = parseCents(rev[0]?.v ?? "0");

  const cogs = await q<{ v: string }>(
    `select coalesce((select sum(cogs_amount) from sale_lines_consumed c
                      join sales_transactions s on s.id = c.sale_id
                      where $1::date is null or s.doc_date between $1 and $2),0)
          + coalesce((select sum(cogs_amount) from shipment_load_consumed c
                      join export_shipments e on e.id = c.shipment_id
                      where e.status = 'Shipped' and ($1::date is null or coalesce(e.ship_date, e.doc_date) between $1 and $2)),0)
          + coalesce((select sum(cc.amount) from export_container_costs cc
                      join export_shipments e on e.id = cc.shipment_id
                      where e.status = 'Shipped' and ($1::date is null or coalesce(e.ship_date, e.doc_date) between $1 and $2)),0) as v`,
    [from, to],
  );
  const cogsAmt = parseCents(cogs[0]?.v ?? "0");

  const period = await q<{ labor: string; exp: string }>(
    `select
        coalesce((
          select sum(jl.debit) from journal_lines jl
          join journal_entries je on je.id = jl.entry_id
          where jl.account_code = '5100' and ($1::date is null or je.doc_date between $1 and $2)
        ),0) as labor,
        coalesce((
          select sum(jl.debit) from journal_lines jl
          join journal_entries je on je.id = jl.entry_id
          where jl.account_code in ('5200','5300') and ($1::date is null or je.doc_date between $1 and $2)
        ),0) as exp`,
    [from, to],
  );
  const periodLabor = parseCents(period[0]?.labor ?? "0");
  const periodExpenses = parseCents(period[0]?.exp ?? "0");
  const gross = revenue - cogsAmt;
  const net = gross - periodLabor - periodExpenses;
  const periodCosts = periodLabor + periodExpenses;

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
  const bags = await q<{ n: string }>(
    `select coalesce(sum(bags_remaining),0)::text as n from charcoal_lots`,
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
    },
    stats: {
      vault: formatCents(vault),
      woodTons: wood[0]?.tons ?? "0",
      bags: Number(bags[0]?.n ?? 0),
      monthRevenue: formatCents(revenue),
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

async function monthPnl(q: Q, from: string, to: string) {
  const rev = await q<{ v: string }>(
    `select coalesce((select sum(revenue) from sales_transactions where doc_date between $1 and $2),0)
          + coalesce((select sum(revenue_egp) from export_shipments where invoice_date between $1 and $2),0) as v`,
    [from, to],
  );
  const cogs = await q<{ v: string }>(
    `select coalesce((select sum(cogs_amount) from sale_lines_consumed c
                      join sales_transactions s on s.id = c.sale_id
                      where s.doc_date between $1 and $2),0)
          + coalesce((select sum(cogs_amount) from shipment_load_consumed c
                      join export_shipments e on e.id = c.shipment_id
                      where e.status = 'Shipped' and coalesce(e.ship_date, e.doc_date) between $1 and $2),0)
          + coalesce((select sum(cc.amount) from export_container_costs cc
                      join export_shipments e on e.id = cc.shipment_id
                      where e.status = 'Shipped' and coalesce(e.ship_date, e.doc_date) between $1 and $2),0) as v`,
    [from, to],
  );
  const period = await q<{ labor: string; exp: string }>(
    `select
        coalesce((
          select sum(jl.debit) from journal_lines jl
          join journal_entries je on je.id = jl.entry_id
          where jl.account_code = '5100' and je.doc_date between $1 and $2
        ),0) as labor,
        coalesce((
          select sum(jl.debit) from journal_lines jl
          join journal_entries je on je.id = jl.entry_id
          where jl.account_code in ('5200','5300') and je.doc_date between $1 and $2
        ),0) as exp`,
    [from, to],
  );
  const revenue = parseCents(rev[0]?.v ?? "0");
  const cogsAmt = parseCents(cogs[0]?.v ?? "0");
  const periodCosts = parseCents(period[0]?.labor ?? "0") + parseCents(period[0]?.exp ?? "0");
  const net = revenue - cogsAmt - periodCosts;
  return { revenue, periodCosts, net };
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
 * Spend is period costs (5100 labor + 5200/5300 expenses).
 * Net here is revenue minus that spend. View B net also subtracts COGS.
 */
async function yearPerformance(q: Q, year: number): Promise<PerformanceSeries> {
  const from = `${year}-01-01`;
  const to = `${year}-12-31`;
  const [revRows, spendRows, allRev, allSpend] = await Promise.all([
    q<{ m: number | string; v: string }>(
      `select extract(month from doc_date)::int as m, coalesce(sum(revenue), 0)::text as v
       from (
         select doc_date, revenue from sales_transactions where doc_date between $1 and $2
         union all
         select invoice_date as doc_date, revenue_egp as revenue
         from export_shipments where invoice_date between $1 and $2
       ) s
       group by 1`,
      [from, to],
    ),
    q<{ m: number | string; v: string }>(
      `select extract(month from je.doc_date)::int as m, coalesce(sum(jl.debit), 0)::text as v
       from journal_lines jl
       join journal_entries je on je.id = jl.entry_id
       where jl.account_code in ('5100', '5200', '5300')
         and je.doc_date between $1 and $2
       group by 1`,
      [from, to],
    ),
    q<{ v: string }>(
      `select coalesce((select sum(revenue) from sales_transactions), 0)
            + coalesce((select sum(revenue_egp) from export_shipments), 0) as v`,
    ),
    q<{ v: string }>(
      `select coalesce(sum(debit), 0) as v
       from journal_lines
       where account_code in ('5100', '5200', '5300')`,
    ),
  ]);

  const revenueByMonth = new Map<number, Cents>();
  for (const row of revRows) revenueByMonth.set(Number(row.m), parseCents(row.v ?? "0"));
  const spendByMonth = new Map<number, Cents>();
  for (const row of spendRows) spendByMonth.set(Number(row.m), parseCents(row.v ?? "0"));

  const months: PerformanceMonth[] = [];
  for (let month = 1; month <= 12; month += 1) {
    const revenue = revenueByMonth.get(month) ?? 0n;
    const spend = spendByMonth.get(month) ?? 0n;
    months.push({
      month,
      revenue: formatCents(revenue),
      spend: formatCents(spend),
      net: formatCents(revenue - spend),
    });
  }

  const revenue = parseCents(allRev[0]?.v ?? "0");
  const spend = parseCents(allSpend[0]?.v ?? "0");
  return {
    year,
    months,
    allTime: {
      revenue: formatCents(revenue),
      spend: formatCents(spend),
      net: formatCents(revenue - spend),
    },
  };
}
