import { formatCents } from "./decimal.ts";
import { assertDocumentDate } from "./dates.ts";
import { PlantError } from "./errors.ts";
import { type Q, audit, money, one } from "./posting-core.ts";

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
