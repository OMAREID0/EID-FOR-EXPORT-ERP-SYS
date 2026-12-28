import { boxCounts } from "./cash-count.ts";
import { formatCents } from "./decimal.ts";
import { localTodayISO } from "./dates.ts";
import { toCountAgain } from "./counts.ts";
import { openMonths } from "./periods.ts";
import { type Q, money, one } from "./posting-core.ts";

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
      where status = 'Closed' and yield_percent < $1::numeric and end_doc_date > $2::date - 30
        and (select count(*) from batch_species s where s.batch_id = production_batches.id) = 1
      order by id desc
      limit 8`,
    [settings.yield, localTodayISO()],
  );
  const suppliers = await q<{ name: string; deliveries: number; avg_price: string }>(
    `select s.name, count(d.id)::int as deliveries,
            coalesce(avg(d.price_per_ton),0)::text as avg_price
       from suppliers s
       join wood_deliveries d on d.supplier_id = s.id and d.reversed_on is null
      group by s.id, s.name
      order by s.name`,
  );
  // A month that is closed has put its difference in the books.
  const [open] = await openMonths(q);
  const boxes = open ? await boxCounts(q, { from: open.from, to: localTodayISO() }) : [];
  return {
    uninvested: formatCents(cashTotal),
    idleCash: idleLimit > 0n && cashTotal > idleLimit,
    lowWood,
    countAgain: await toCountAgain(q),
    cashGaps: boxes.flatMap(({ wallet, day, off }) => (day && off !== 0n ? [{ wallet, day, off: formatCents(off) }] : [])),
    wood,
    lowYield: yields,
    suppliers,
  };
}
