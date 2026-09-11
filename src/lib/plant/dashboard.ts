import { formatCents, parseCents, type Cents } from "./decimal.ts";
import { walletBalance } from "./posting-ops.ts";
import type { Q } from "./posting.ts";

export type MonthFilter = { year: number; month: number };

function monthRange({ year, month }: MonthFilter) {
  const from = `${year}-${String(month).padStart(2, "0")}-01`;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const to = `${year}-${String(month).padStart(2, "0")}-${String(last).padStart(2, "0")}`;
  return { from, to };
}

export async function dashboardViews(q: Q, filter: MonthFilter) {
  const { from, to } = monthRange(filter);

  const cash = await q<{ inflow: string; outflow: string }>(
    `select
        coalesce(sum(case when direction='Inflow' then amount else 0 end),0) as inflow,
        coalesce(sum(case when direction='Outflow' then amount else 0 end),0) as outflow
     from treasury_ledger
     where doc_date between $1 and $2
       and source_type <> 'Opening'`,
    [from, to],
  );
  const cashIn = parseCents(cash[0]?.inflow ?? "0");
  const cashOut = parseCents(cash[0]?.outflow ?? "0");

  const rev = await q<{ v: string }>(
    `select coalesce((select sum(revenue) from sales_transactions where doc_date between $1 and $2),0)
          + coalesce((select sum(revenue_egp) from export_shipments where invoice_date between $1 and $2),0) as v`,
    [from, to],
  );
  const revenue = parseCents(rev[0]?.v ?? "0");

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
  const cogsAmt = parseCents(cogs[0]?.v ?? "0");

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
     where b.status = 'Closed' and b.end_doc_date between $1 and $2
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
    trend: await monthTrend(q, filter),
    chambers,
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

async function monthTrend(q: Q, filter: MonthFilter) {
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
