/**
 * What the owner should look at before he closes a month: what is not typed or not counted yet, and
 * what makes the profit look better than it is.
 */
import { depreciationOf } from "./assets.ts";
import { boxCounts } from "./cash-count.ts";
import { goodsName, oldCounts } from "./counts.ts";
import { dayStatuses, type DayStatus } from "./daily.ts";
import { daysBefore, laterOf, localTodayISO } from "./dates.ts";
import { type Cents, divAway, formatCents } from "./decimal.ts";
import type { Name } from "./doc-names.ts";
import type { DictKey } from "./i18n.ts";
import { CHECK_NAMES, runStructuralChecks } from "./invariants.ts";
import { paperDay } from "./month-list.ts";
import { ageDebts, customerMoves, supplierMoves } from "./party-balance.ts";
import { firstDay, type Month } from "./periods.ts";
import { money, one, type Q, tons } from "./posting-core.ts";
import { workerBalances } from "./posting-labor.ts";
import { rateOn } from "./rates.ts";
import { ACCOUNTS, SORTED_GRADES, type Wallet } from "./types.ts";

/** In the order of the list. The book checks stay last. */
export const CLOSE_ITEMS = [
  "days", "drafts", "wages", "usual", "kilns", "containers", "debts", "cash", "wood", "charcoal", "counts", "overhead", "rates", "assets", "runs", "checks",
] as const;
export type CloseItem = (typeof CLOSE_ITEMS)[number];
/** One thing that is missing: a word of the word list, a name or a cash box, with its day and amounts when it has them. */
export type Missing = { word?: DictKey; name?: Name; wallet?: Wallet; text?: string; day?: string | null; amounts?: string[] };
export type CloseCheck = { item: CloseItem; missing: Missing[] };

/** The first day of the month that is so many months before this one. */
function monthsBefore(month: Month, months: number): string {
  const [year, number] = month.code.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(year, number - 1 - months, 1)).toISOString().slice(0, 10);
}

/** Piles that moved, or hold wood, and were not counted since. */
async function uncountedWood(q: Q, month: Month): Promise<Missing[]> {
  const rows = await q<{ en: string; ar: string; counted: string | null }>(
    `select t.name_en as en, t.name_ar as ar, c.day::text as counted
       from wood_types t
       cross join lateral (
         select max(d) as day from (
           select doc_date as d from wood_deliveries where wood_type_id = t.id and reversed_on is null
           union all select b.start_doc_date from production_batches b join batch_species s on s.batch_id = b.id
                      where s.wood_type_id = t.id) x where d <= $2::date) m
       cross join lateral (select max(doc_date) as day from wood_settlements where wood_type_id = t.id and doc_date <= $2::date) c
       cross join lateral (select coalesce(sum(tons_remaining), 0) as tons from wood_lots
                            where wood_type_id = t.id and doc_date <= $2::date) l
      where (l.tons > 0 or m.day >= $1::date) and (c.day is null or c.day < m.day)
      order by t.id`,
    [month.from, month.to],
  );
  return rows.map((r) => ({ name: { en: r.en, ar: r.ar }, day: r.counted?.slice(0, 10) ?? null }));
}

/** Charcoal in the store that was not counted once in this month. Nobody weighs the dust. */
async function uncountedCharcoal(q: Q, month: Month): Promise<Missing[]> {
  const rows = await q<{ kg: string; name_en: string; name_ar: string; counted: string | null }>(
    `select l.kg::text as kg, g.name_en, g.name_ar, c.day::text as counted
       from (select grade_id, bag_weight_kg as kg from charcoal_lots
              where bags_remaining > 0 and cancelled_on is null and closed_doc_date <= $2::date group by 1, 2) l
       join charcoal_grades g on g.id = l.grade_id and g.code not in ('fines', 'turaab')
       cross join lateral (select max(doc_date) as day from stock_counts
                            where grade_id = l.grade_id and bag_weight_kg = l.kg and doc_date <= $2::date) c
      where c.day is null or c.day < $1::date
      order by g.id, l.kg`,
    [month.from, month.to],
  );
  return rows.map((r) => ({ name: goodsName({ what: "charcoal", ...r }), day: r.counted?.slice(0, 10) ?? null }));
}

/** Boxes that moved and were not counted since, and boxes where the last count is not what the books say. */
async function openBoxes(q: Q, month: Month): Promise<Missing[]> {
  return (await boxCounts(q, month))
    .filter((b) => b.toCount || b.off !== 0n)
    .map(({ wallet, day, off }) => ({ wallet, day, ...(off === 0n ? {} : { amounts: [formatCents(off)] }) }));
}

/**
 * Days with work and without wages. The shop can be open on a day when nobody works, so a day of
 * the week that never had wages in this month is left out, unless the whole month has none.
 */
async function daysWithoutWages(q: Q, month: Month, days: { day: string; status: DayStatus }[]): Promise<Missing[]> {
  const rows = await q<{ day: string }>(
    `select distinct doc_date::text as day from daily_labor_logs where doc_date between $1 and $2`,
    [month.from, month.to],
  );
  const typed = new Set(rows.map((r) => r.day.slice(0, 10)));
  const weekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();
  const usual = new Set([...typed].map(weekday));
  return days
    .filter((d) => d.status === "Posted" && !typed.has(d.day) && (!typed.size || usual.has(weekday(d.day))))
    .map(({ day }) => ({ day }));
}

/**
 * Costs that came in both months before, and not in this one: a salary, the electricity. The first
 * two months have nothing to be compared with, so he looks for them himself.
 */
async function usualCosts(q: Q, month: Month): Promise<Missing[]> {
  const first = await firstDay(q);
  if (!first || first.slice(0, 7) > monthsBefore(month, 2).slice(0, 7)) return [{ word: "usualUnknown" }];
  const rows = await q<{ en: string; ar: string }>(
    `select c.name_en as en, c.name_ar as ar
       from expense_categories c
       join (select category_id, ${paperDay("Expense", "x")} as day from expenses_ledger x
              where reversed_on is null and doc_date >= $1::date) x on x.category_id = c.id and x.day between $1::date and $3::date
      where not c.is_system and c.code not in ('BadDebt', 'CancelledContainer')
      group by c.id
     having count(distinct to_char(x.day, 'YYYY-MM')) filter (where x.day < $2::date) = 2 and count(*) filter (where x.day >= $2::date) = 0
      order by c.id`,
    [monthsBefore(month, 2), month.from, month.to],
  );
  return rows.map((name) => ({ name }));
}

/**
 * Containers without an invoice that left, or that have costs: the costs wait until he ships it, or
 * cancels it. And those with an invoice of this month that have no costs, or no sea freight although
 * he pays it. Wages and empty bags are written by the program, so they do not answer that.
 */
async function bareContainers(q: Q, month: Month): Promise<Missing[]> {
  const rows = await q<{ name: string; word: "notShippedYet" | "noInvoiceYet" | "noCostsYet" | "noFreightYet" }>(
    `select coalesce(nullif(e.container_number, ''), '#' || e.id) as name,
            case when e.status = 'Preparing' then 'notShippedYet' when i.id is null then 'noInvoiceYet'
                 when c.costs = 0 then 'noCostsYet' else 'noFreightYet' end as word
       from export_shipments e
       left join export_invoices i on i.shipment_id = e.id and i.reversed_on is null
       cross join lateral (select count(*) filter (where payment_method not in ('Wages', 'Stock')) as costs,
                                  count(*) filter (where kind = 'Freight') as freight, count(*) filter (where doc_date <= $2::date) as waiting
                             from export_container_costs where shipment_id = e.id and reversed_on is null) c
      where (e.status = 'Preparing' and c.waiting > 0)
         or (i.id is null and e.status = 'Shipped' and e.ship_date <= $2::date)
         or (${paperDay("ExportInvoice", "i")} between $1::date and $2::date and (c.costs = 0 or (e.incoterm = 'CIF' and c.freight = 0)))
      order by e.id`,
    [month.from, month.to],
  );
  return rows.map((r) => ({ name: { en: r.name, ar: r.name }, word: r.word }));
}

/** The wood and the wages of a run wait in it until it is finished. One that burned to ash would wait for good. */
async function oldRuns(q: Q, month: Month): Promise<Missing[]> {
  const rows = await q<{ kiln: number; day: string }>(
    `select chamber_id as kiln, start_doc_date::text as day from production_batches
      where status <> 'Closed' and not reopened and start_doc_date < $1::date order by chamber_id`,
    [daysBefore(month.to, 45)],
  );
  return rows.map((r) => ({ name: { en: `Kiln ${r.kiln}`, ar: `غرفة ${r.kiln}` }, day: r.day.slice(0, 10) }));
}

/**
 * What customers owe for more than 90 days, and advances of suppliers and workers who did nothing
 * in that time. It is all in the profit, as if it came in.
 */
async function oldDebts(q: Q, month: Month): Promise<Missing[]> {
  const before = daysBefore(month.to, 90);
  const late = ageDebts(await customerMoves(q), month.to).filter((p) => p.buckets[3] > 0n);
  const suppliers = new Map<number, { name: string; day: string; ahead: Cents }>();
  for (const m of await supplierMoves(q)) {
    const known = suppliers.get(m.partyId);
    suppliers.set(m.partyId, { name: m.name, day: m.docDate, ahead: (known?.ahead ?? 0n) - money(m.amount) });
  }
  const last = await q<{ id: number; day: string }>(
    `select worker_id as id, max(day)::text as day
       from (select worker_id, doc_date as day from daily_labor_logs union all select worker_id, doc_date from payroll_payouts) x group by worker_id`,
  );
  const start = (await firstDay(q)) ?? "";
  const workers = (await workerBalances(q)).map((w) => ({
    name: w.name, ahead: -money(w.balance), day: last.find((l) => l.id === w.id)?.day.slice(0, 10) ?? start,
  }));
  return [
    ...late.map((p): Missing => ({ name: { en: p.name, ar: p.name }, word: "lateDebt", amounts: [formatCents(p.buckets[3])] })),
    ...[...suppliers.values(), ...workers]
      .filter((p) => p.ahead > 0n && p.day <= before)
      .map((p): Missing => ({ name: { en: p.name, ar: p.name }, word: "oldAdvance", amounts: [formatCents(p.ahead)] })),
  ];
}

async function missingRates(q: Q, month: Month): Promise<Missing[]> {
  const missing: Missing[] = [];
  for (const [kind, name] of [["Overhead", "overheadRate"], ["Tax", "taxRate"]] as const) {
    if ((await rateOn(q, kind, "", month.to)) == null) missing.push({ word: name });
  }
  const grades = await q<{ code: string; en: string; ar: string }>(
    `select code, name_en as en, name_ar as ar from charcoal_grades where code = any($1::text[]) order by id`,
    [[...SORTED_GRADES]],
  );
  for (const g of grades) {
    if ((await rateOn(q, "GradeValue", g.code, month.to)) == null) missing.push({ name: { en: g.en, ar: g.ar } });
  }
  return missing;
}

/* ─────────────── overhead ─────────────── */

/**
 * What the kilns were charged as overhead, what the factory really spent on it, and the tons that
 * carried it. The month is not closed yet, so its share of the machines is added here.
 */
async function overheadOf(q: Q, month: Month, from: string): Promise<{ charged: Cents; spent: Cents; tons: bigint }> {
  const books = await one<{ charged: string; spent: string }>(
    q,
    `select coalesce(sum(l.credit - l.debit) filter (where l.account_code = $3), 0)::text as charged,
            coalesce(sum(l.debit - l.credit) filter (where l.account_code <> $3), 0)::text as spent
       from journal_lines l
       join journal_entries e on e.id = l.entry_id
       join accounts a on a.code = l.account_code
      where a.report_class = 'expense' and coalesce(l.cost_center, a.cost_center) = 'Factory' and l.account_code <> $4
        and e.corrects_on is null and e.doc_date between $1 and $2`,
    [from, month.to, ACCOUNTS.OverheadVariance, ACCOUNTS.WoodVariance],
  );
  const machines = (await depreciationOf(q, month.from)).reduce((sum, a) => (a.center === "Factory" ? sum + a.amount : sum), 0n);
  const loaded = await one<{ t: string }>(
    q,
    `select coalesce(sum(wood_consumed_tons), 0)::text as t from production_batches
      where status = 'Closed' and end_doc_date between $1 and $2`,
    [from, month.to],
  );
  return { charged: money(books.charged), spent: money(books.spent) + machines, tons: tons(loaded.t) };
}

/** Overhead above what was spent is profit that is not there. A tenth more is left alone: bills come late. */
async function overcharged(q: Q, month: Month): Promise<Missing[]> {
  const { charged, spent } = await overheadOf(q, month, month.from);
  return charged * 10n > spent * 11n ? [{ amounts: [formatCents(charged), formatCents(spent)] }] : [];
}

/**
 * What a ton of wood really cost in overhead over the last three months, beside the price in use
 * from the next month on. Runs that closed already keep the price they had.
 */
export async function fairOverhead(q: Q, month: Month, today = localTodayISO()) {
  const three = monthsBefore(month, 2);
  const { spent, tons: loaded } = await overheadOf(q, month, laterOf(three, (await firstDay(q)) ?? three));
  if (spent <= 0n || loaded <= 0n) return null;
  const next = daysBefore(month.to, -1);
  const from = next > today ? today : next;
  const now = Number((await rateOn(q, "Overhead", "", from)) ?? "0").toFixed(2);
  return { fits: formatCents(divAway(spent * 10_000n, loaded)), now, from };
}

/* ─────────────── the list ─────────────── */

/** Everything the owner should look at before he closes this month. An empty list is good. */
export async function closeChecks(q: Q, month: Month): Promise<CloseCheck[]> {
  const from = laterOf(month.from, (await firstDay(q)) ?? month.from);
  const days = await dayStatuses(q, from, month.to);
  const [seen] = await q<{ assets: boolean; closed: boolean }>(
    `select exists (select 1 from fixed_assets where reversed_on is null) as assets,
            exists (select 1 from month_snapshots) as closed`,
  );
  const failing = (await runStructuralChecks(q)).filter((c) => !c.ok);
  const missing: Record<CloseItem, Missing[]> = {
    days: days.filter((d) => d.status === "Empty").map((d) => ({ day: d.day })),
    drafts: days.filter((d) => d.status === "Draft").map((d) => ({ day: d.day })),
    wages: await daysWithoutWages(q, month, days),
    usual: await usualCosts(q, month),
    kilns: await oldRuns(q, month),
    containers: await bareContainers(q, month),
    debts: await oldDebts(q, month),
    cash: await openBoxes(q, month),
    wood: await uncountedWood(q, month),
    charcoal: await uncountedCharcoal(q, month),
    counts: (await oldCounts(q, month.to)).map(({ name, day }) => ({ name, day })),
    overhead: await overcharged(q, month),
    rates: await missingRates(q, month),
    assets: seen!.assets ? [] : [{ word: "noAssetsYet" }],
    // Once, before the first month: the program has to agree with his own notebooks.
    runs: seen!.closed ? [] : [{ word: "runsToCompare" }],
    checks: failing.map((c) => ({ name: CHECK_NAMES[c.id as keyof typeof CHECK_NAMES], text: c.id })),
  };
  return CLOSE_ITEMS.map((item) => ({ item, missing: missing[item] }));
}
