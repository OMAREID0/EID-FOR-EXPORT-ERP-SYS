/**
 * Closing a month. A list says what is still missing. Then the depreciation and the tax estimate
 * are posted on the last day, the month is locked, and its figures are kept as they were. A
 * closed month never changes: what is found wrong later is put right in the oldest open month,
 * apart from the profit of that month.
 */
import { postDepreciation } from "./assets.ts";
import { centerPnl } from "./center-pnl.ts";
import { companyPnl, type Markup, MARKUP_LIMITS, type MarkupLimits, monthlyMarkup } from "./company-pnl.ts";
import { dayStatuses } from "./daily.ts";
import { localTodayISO } from "./dates.ts";
import { type Cents, formatCents } from "./decimal.ts";
import type { Name } from "./doc-names.ts";
import { accountName } from "./doc-names.ts";
import { PlantError } from "./errors.ts";
import type { DictKey } from "./i18n.ts";
import { CHECK_NAMES, runStructuralChecks } from "./invariants.ts";
import { signedLine } from "./late-cost.ts";
import { oldCounts } from "./old-counts.ts";
import { closePeriod } from "./periods.ts";
import { audit, money, one, postJournal, type Q, walletBalance, withSetting } from "./posting-core.ts";
import { percentOf, rateOn } from "./rates.ts";
import { balanceSides } from "./report-queries.ts";
import { ACCOUNTS, SORTED_GRADES, type Wallet, WALLETS } from "./types.ts";

/** A month of the books, from its first day to its last. */
export type Month = { id: number; code: string; from: string; to: string };

const shift = (day: string, days: number) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
const later = (a: string, b: string) => (a > b ? a : b);

/** The first day of the real books: the go-live date, or the first document. */
export async function firstDay(q: Q): Promise<string | null> {
  const row = await one<{ d: string | null }>(
    q,
    `select coalesce((select go_live_date from company_settings where id = 1),
                     (select min(doc_date) from journal_entries))::text as d`,
    [],
  );
  return row.d?.slice(0, 10) ?? null;
}

/** Months that are not closed yet, oldest first, up to the one of `day`. They close in this order. */
export async function openMonths(q: Q, day = localTodayISO()): Promise<Month[]> {
  const first = await firstDay(q);
  if (!first) return [];
  return q<Month>(
    `select id, code, start_date::text as from, end_date::text as to from fiscal_periods
      where status = 'Open' and end_date >= $1::date and start_date <= $2::date order by start_date`,
    [first, day],
  );
}

/* ─────────────── what is missing ─────────────── */

export const CLOSE_ITEMS = ["days", "drafts", "wood", "counts", "rates", "assets", "runs", "checks"] as const;
export type CloseItem = (typeof CLOSE_ITEMS)[number];
/** One thing that is missing: a word of the word list or a name, with its day when it has one. */
export type Missing = { word?: DictKey; name?: Name; text?: string; day?: string | null };
export type CloseCheck = { item: CloseItem; missing: Missing[] };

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

/** Everything the owner should look at before he closes this month. An empty list is good. */
export async function closeChecks(q: Q, month: Month): Promise<CloseCheck[]> {
  const from = later(month.from, (await firstDay(q)) ?? month.from);
  const days = await dayStatuses(q, from, month.to);
  const [seen] = await q<{ assets: boolean; closed: boolean }>(
    `select exists (select 1 from fixed_assets where reversed_on is null) as assets,
            exists (select 1 from month_snapshots) as closed`,
  );
  const failing = (await runStructuralChecks(q)).filter((c) => !c.ok);
  const missing: Record<CloseItem, Missing[]> = {
    days: days.filter((d) => d.status === "Empty").map((d) => ({ day: d.day })),
    drafts: days.filter((d) => d.status === "Draft").map((d) => ({ day: d.day })),
    wood: await uncountedWood(q, month),
    counts: (await oldCounts(q)).filter((c) => c.day <= month.to).map(({ en, ar, day }) => ({ name: { en, ar }, day })),
    rates: await missingRates(q, month),
    assets: seen!.assets ? [] : [{ word: "noAssetsYet" }],
    // Once, before the first month: the program has to agree with his own notebooks.
    runs: seen!.closed ? [] : [{ word: "runsToCompare" }],
    checks: failing.map((c) => ({ name: CHECK_NAMES[c.id as keyof typeof CHECK_NAMES], text: c.id })),
  };
  return CLOSE_ITEMS.map((item) => ({ item, missing: missing[item] }));
}

/* ─────────────── depreciation and tax ─────────────── */

/** Income tax counts from 1 January, or from the first day of the books when that is later. */
async function yearStart(q: Q, month: Month): Promise<string> {
  return later(`${month.from.slice(0, 4)}-01-01`, (await firstDay(q)) ?? month.from);
}

/** Profit of entries that put closed months right, and the tax they carry already. */
async function correctionsOf(q: Q, from: string, to: string): Promise<{ profit: Cents; tax: Cents }> {
  const row = await one<{ profit: string; tax: string }>(
    q,
    `select coalesce(sum(l.credit - l.debit) filter (where a.report_class in ('revenue', 'cogs', 'expense')), 0)::text as profit,
            coalesce(sum(l.debit - l.credit) filter (where a.report_class = 'income_tax'), 0)::text as tax
       from journal_lines l
       join journal_entries e on e.id = l.entry_id
       join accounts a on a.code = l.account_code
      where e.corrects_on is not null and e.doc_date between $1 and $2`,
    [from, to],
  );
  return { profit: money(row.profit), tax: money(row.tax) };
}

/**
 * The tax of one month: the percent of the profit so far this year, less what the months before
 * booked. After a losing month it gives tax back. Tax on corrections is booked apart, so it does
 * not touch the markup of the month.
 */
async function taxOf(q: Q, month: Month) {
  const percent = (await rateOn(q, "Tax", "", month.to)) ?? "0";
  const from = await yearStart(q, month);
  const { operatingProfit, incomeTax } = await companyPnl(q, { from, to: month.to });
  const corrections = await correctionsOf(q, from, month.to);
  const due = (profit: Cents) => (profit > 0n ? percentOf(profit, percent) : 0n);
  const own = due(operatingProfit);
  return {
    own: own - incomeTax,
    corrections: due(operatingProfit + corrections.profit) - own - corrections.tax,
  };
}

/** What only the end of a month brings. `docDate` is its last day, or today while it still runs. */
export async function bookMonthEnd(q: Q, month: Month, args: { docDate: string; createdBy: string }) {
  await postDepreciation(q, { ...args, month: month.from, periodId: month.id });
  const tax = await taxOf(q, month);
  const post = (amount: Cents, memo: string) =>
    amount === 0n
      ? null
      : postJournal(q, {
          ...args,
          sourceType: "IncomeTax",
          sourceId: month.id,
          repeatable: true,
          memo,
          lines: [signedLine(ACCOUNTS.IncomeTax, amount), signedLine(ACCOUNTS.IncomeTaxPayable, -amount)],
        });
  await post(tax.own, `Income tax estimate ${month.code}`);
  await withSetting(q, "app.corrects_on", shift(month.from, -1), async () => {
    await post(tax.corrections, `Income tax on corrections, ${month.code}`);
  });
}

/**
 * Home and the profit reports show open months as if they closed today, with their depreciation
 * and tax. Only for work that is undone afterwards.
 */
export async function bookOpenMonths(q: Q) {
  const today = localTodayISO();
  for (const month of await openMonths(q, today)) {
    await bookMonthEnd(q, month, { docDate: month.to < today ? month.to : today, createdBy: "preview" });
  }
}

/* ─────────────── the figures ─────────────── */

export type MonthFigures = {
  from: string;
  to: string;
  sales: string;
  /** Everything the month cost, without income tax. */
  cost: string;
  factoryProfit: string;
  tradingProfit: string;
  adminCosts: string;
  internalChange: string;
  operatingProfit: string;
  incomeTax: string;
  /** What putting closed months right added or took, after its own tax. */
  corrections: string;
  netProfit: string;
  taxPercent: string | null;
  markup: Markup;
  limits: MarkupLimits;
  threeMonths: { from: string; netProfit: string; markup: Markup };
  year: { from: string; sales: string; netProfit: string; incomeTax: string; markup: Markup };
  has: { name: Name; amount: string }[];
  owes: { name: Name; amount: string }[];
  boxes: { wallet: Wallet; amount: string }[];
};

/** Everything about one month, to look at before closing it and to keep after. */
export async function monthFigures(q: Q, month: Month): Promise<MonthFigures> {
  const { from, to } = month;
  const center = await centerPnl(q, { from, to });
  const { pnl } = center;
  const first = (await firstDay(q)) ?? from;
  const [y, m] = from.split("-").map(Number) as [number, number];
  const threeFrom = later(new Date(Date.UTC(y, m - 3, 1)).toISOString().slice(0, 10), first);
  const yearFrom = await yearStart(q, month);
  const year = await companyPnl(q, { from: yearFrom, to });
  const three = await companyPnl(q, { from: threeFrom, to });
  const balance = await balanceSides(q, to);
  const named = (rows: { code: string; ar: string; amount: Cents }[]) =>
    rows.map((r) => ({ name: accountName(r.code, r.ar), amount: formatCents(r.amount) }));
  const boxes = [];
  for (const wallet of WALLETS) {
    const later = await one<{ v: string }>(
      q,
      `select coalesce(sum(case direction when 'Inflow' then amount else -amount end), 0)::text as v
         from treasury_ledger where wallet = $1 and doc_date > $2::date`,
      [wallet, to],
    );
    boxes.push({ wallet, amount: formatCents((await walletBalance(q, wallet)) - money(later.v)) });
  }
  return {
    from,
    to,
    sales: formatCents(pnl.revenue),
    cost: formatCents(pnl.totalCost),
    factoryProfit: formatCents(center.factory.profit),
    tradingProfit: formatCents(center.trading.profit),
    adminCosts: formatCents(center.admin),
    internalChange: formatCents(center.internalChange),
    operatingProfit: formatCents(pnl.operatingProfit),
    incomeTax: formatCents(pnl.incomeTax),
    corrections: formatCents(pnl.corrections + pnl.separate),
    netProfit: formatCents(pnl.netProfit),
    taxPercent: await rateOn(q, "Tax", "", to),
    markup: monthlyMarkup(pnl),
    limits: MARKUP_LIMITS,
    threeMonths: { from: threeFrom, netProfit: formatCents(three.netProfit), markup: monthlyMarkup(three) },
    year: {
      from: yearFrom,
      sales: formatCents(year.revenue),
      netProfit: formatCents(year.netProfit),
      incomeTax: formatCents(year.incomeTax),
      markup: monthlyMarkup(year),
    },
    has: named(balance.has),
    owes: [...named(balance.owes), { name: { en: "Profit so far", ar: "الربح حتى الآن" }, amount: formatCents(balance.netProfit) }],
    boxes,
  };
}

/* ─────────────── closing ─────────────── */

/** Post the end of the month, lock it and keep its figures. Every missing thing needs a reason. */
export async function closeMonth(
  q: Q,
  args: { periodId: number; reasons: Partial<Record<CloseItem, string>>; createdBy: string; appVersion: string; today?: string },
): Promise<MonthFigures> {
  const today = args.today ?? localTodayISO();
  const [month] = await openMonths(q, today);
  if (!month || month.id !== args.periodId) {
    throw new PlantError("NOT_NEXT", month ? `Months close in order. The next one is ${month.code}.` : "There is no month to close.");
  }
  if (month.to > today) throw new PlantError("TOO_EARLY", `${month.code} is not over yet.`);
  const checks = await closeChecks(q, month);
  const open = checks.filter((c) => c.missing.length);
  for (const { item } of open) {
    if (!args.reasons[item]?.trim()) throw new PlantError("REASON_REQUIRED", "Something is still missing. Finish it, or type why the month closes without it.");
  }
  await bookMonthEnd(q, month, { docDate: month.to, createdBy: args.createdBy });
  const figures = await monthFigures(q, month);
  const wrong = (await runStructuralChecks(q)).filter((c) => !c.ok && !checks.at(-1)!.missing.some((m) => m.text === c.id));
  if (wrong.length) throw new PlantError("CHECK_FAILED", `The book check ${wrong.map((c) => c.id).join(", ")} would fail. The month was not closed.`);
  // Empty months before the books began go with it, or a wrong date could still land there.
  const before = await q<{ id: number }>(
    `select id from fiscal_periods where status = 'Open' and start_date <= $1::date order by start_date`,
    [month.from],
  );
  for (const { id } of before) await closePeriod(q, { periodId: id, closedBy: args.createdBy });
  await q(`insert into month_snapshots (period_id, body, app_version, created_by) values ($1, $2::jsonb, $3, $4)`, [
    month.id,
    JSON.stringify(figures),
    args.appVersion,
    args.createdBy,
  ]);
  const reasons = Object.fromEntries(open.map(({ item }) => [item, args.reasons[item]!.trim()]));
  await audit(q, args.createdBy, "Month", month.id, "Close", null, { month: month.code, missing: open, reasons });
  return figures;
}

export type ClosedMonth = { code: string; closedOn: string; appVersion: string; figures: MonthFigures };

/** Closed months as they were on the day they closed, the last one first. */
export function closedMonths(q: Q): Promise<ClosedMonth[]> {
  return q<ClosedMonth>(
    `select p.code, s.created_at_utc::date::text as "closedOn", s.app_version as "appVersion", s.body as figures
       from month_snapshots s join fiscal_periods p on p.id = s.period_id order by p.start_date desc`,
  );
}
