/**
 * Closing a month. A list says what is still missing. Then the depreciation and the tax estimate
 * are posted on the last day, the month is locked, and its figures are kept as they were. A
 * closed month never changes: what is found wrong later is put right in the oldest open month,
 * apart from the profit of that month.
 */
import { postDepreciation } from "./assets.ts";
import { postCashDifferences } from "./cash-count.ts";
import { centerPnl } from "./center-pnl.ts";
import { closeChecks, type CloseItem } from "./close-checks.ts";
import { foundInPiles, postCountMistakes } from "./count-mistakes.ts";
import { type CompanyPnl, companyPnl, type Markup, MARKUP_LIMITS, type MarkupLimits, monthlyMarkup, wholeMarkup } from "./company-pnl.ts";
import { daysBefore, laterOf, localTodayISO } from "./dates.ts";
import { type Cents, formatCents } from "./decimal.ts";
import type { Name } from "./doc-names.ts";
import { accountName } from "./doc-names.ts";
import { PlantError } from "./errors.ts";
import { runStructuralChecks } from "./invariants.ts";
import { signedLine } from "./late-cost.ts";
import { closePeriod, firstDay, type Month, openMonths } from "./periods.ts";
import { audit, money, one, postJournal, type Q, walletBalance, withSetting } from "./posting-core.ts";
import { percentOf, rateOn } from "./rates.ts";
import { balanceSides } from "./report-queries.ts";
import { ACCOUNTS, type Wallet, WALLETS } from "./types.ts";

/* ─────────────── what the end of a month brings ─────────────── */

/** Income tax counts from 1 January, or from the first day of the books when that is later. */
async function yearStart(q: Q, month: Month): Promise<string> {
  return laterOf(`${month.from.slice(0, 4)}-01-01`, (await firstDay(q)) ?? month.from);
}

/**
 * Profit outside the markup of its month, and the tax that the closes booked on it already: what puts
 * closed months right, and rebates. The real tax of an older year (endTaxYear) is no part of this one.
 */
async function outsideOf(q: Q, from: string, to: string) {
  const row = await one<{ corrections: string; correctionsTax: string; rebates: string; rebatesTax: string }>(
    q,
    `select coalesce(sum(credit - debit) filter (where late and cls <> 'income_tax'), 0)::text as corrections,
            coalesce(sum(debit - credit) filter (where late and cls = 'income_tax' and tax), 0)::text as "correctionsTax",
            coalesce(sum(credit - debit) filter (where not late and cls = 'separate' and not tax), 0)::text as rebates,
            coalesce(sum(debit - credit) filter (where not late and cls = 'separate' and tax), 0)::text as "rebatesTax"
       from (select l.debit, l.credit, a.report_class as cls, e.corrects_on is not null as late, e.source_type = 'IncomeTax' as tax
               from journal_lines l
               join journal_entries e on e.id = l.entry_id
               join accounts a on a.code = l.account_code
              where a.report_class <> 'balance' and e.doc_date between $1 and $2) x`,
    [from, to],
  );
  return {
    corrections: money(row.corrections), correctionsTax: money(row.correctionsTax),
    rebates: money(row.rebates), rebatesTax: money(row.rebatesTax),
  };
}

/** What the tax of a month needs: where its year starts, the tax due on a profit, and the profit of the months before it. */
async function taxRule(q: Q, month: Month) {
  const percent = (await rateOn(q, "Tax", "", month.to)) ?? "0";
  const from = await yearStart(q, month);
  const before = from < month.from ? (await companyPnl(q, { from, to: daysBefore(month.from, 1) })).operatingProfit : 0n;
  return { from, before, due: (profit: Cents) => (profit > 0n ? percentOf(profit, percent) : 0n) };
}

/**
 * The tax of one month: the percent of the profit so far this year, less that of the months before
 * it. After a losing month it gives tax back. Tax on corrections and on rebates is booked apart, so
 * it does not touch the markup of the month. With them goes the difference for the months before,
 * when the percent was typed or changed after they were closed.
 */
async function taxOf(q: Q, month: Month) {
  const { from, due, before } = await taxRule(q, month);
  const { operatingProfit, incomeTax } = await companyPnl(q, { from, to: month.to });
  const outside = await outsideOf(q, from, month.to);
  const all = due(operatingProfit);
  const corrected = due(operatingProfit + outside.corrections);
  return {
    own: all - due(before),
    corrections: corrected - all - outside.correctionsTax + due(before) - incomeTax,
    rebates: due(operatingProfit + outside.corrections + outside.rebates) - corrected - outside.rebatesTax,
  };
}

const dayOf = (day: string) => Number(day.slice(8, 10));

/** What only the end of a month brings. `docDate` is its last day, or today while it still runs. */
export async function bookMonthEnd(q: Q, month: Month, args: { docDate: string; createdBy: string }) {
  // While the month runs, the machines lost only the days that are gone.
  const part = args.docDate < month.to ? { days: dayOf(args.docDate), of: dayOf(month.to) } : undefined;
  await postDepreciation(q, { ...args, month: month.from, periodId: month.id, part });
  await postCashDifferences(q, month, args);
  await postCountMistakes(q, month, args);
  const tax = await taxOf(q, month);
  const post = (amount: Cents, memo: string, account: string = ACCOUNTS.IncomeTax) =>
    amount === 0n
      ? null
      : postJournal(q, {
          ...args,
          sourceType: "IncomeTax",
          sourceId: month.id,
          repeatable: true,
          memo,
          lines: [signedLine(account, amount), signedLine(ACCOUNTS.IncomeTaxPayable, -amount)],
        });
  await post(tax.own, `Income tax estimate ${month.code}`);
  // A rebate stands beside the profit of the month with its tax taken off already.
  await post(tax.rebates, `Income tax on rebates, ${month.code}`, ACCOUNTS.ExportRebates);
  await withSetting(q, "app.corrects_on", daysBefore(month.from, 1), async () => {
    await post(tax.corrections, `Income tax on corrections, ${month.code}`);
  });
}

/**
 * Home and the profit reports show open months as if they closed today, with their depreciation,
 * cash counts and tax. Only for work that is undone afterwards.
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
  /** Export rebates that arrived, after their own tax. Months closed before version 11.1 do not have it. */
  rebates?: string;
  /** What the counts of the month found (above zero) or missed. It is in the profit and in the percent. */
  counts?: string;
  /** The two sides of it, pile by pile, so extra wood of one kind hides no missing wood of another. */
  found?: string;
  missed?: string;
  /** What a machine brought above its value in the books. It is in the profit and in the percent. */
  soldAbove?: string;
  /** The percent without what was found or sold above its value: a pile that is counted too high makes a bad month look good. */
  withoutFound?: Markup;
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

/**
 * What is in the own profit of a month without work. Counts are looked at pile by pile, and machines
 * one by one, so nothing hides behind something else. The cash boxes stay together: money that went
 * from one to the other is not found.
 */
async function notEarned(q: Q, month: Month) {
  const rows = await q<{ code: string; machine: number | null; v: string }>(
    // The entry that puts a machine back has the sale as its original.
    `select l.account_code as code, case when o.source_type = 'AssetOut' then o.source_id end as machine, sum(l.credit - l.debit)::text as v
       from journal_lines l
       join journal_entries e on e.id = l.entry_id
       join journal_entries o on o.id = coalesce(e.reversal_of_id, e.id)
       join accounts a on a.code = l.account_code
      where e.corrects_on is null and e.doc_date between $2 and $3
        and (l.account_code = any($1::text[]) or (o.source_type = 'AssetOut' and a.kind = 'expense'))
      group by 1, 2`,
    [[ACCOUNTS.WoodVariance, ACCOUNTS.StockCount, ACCOUNTS.CashCount], month.from, month.to],
  );
  const gain = (v: string) => (money(v) > 0n ? money(v) : 0n);
  const counts = rows.reduce((sum, r) => (r.machine == null ? sum + money(r.v) : sum), 0n);
  const soldAbove = rows.reduce((sum, r) => (r.machine == null ? sum : sum + gain(r.v)), 0n);
  const found = (await foundInPiles(q, month)) + gain(rows.find((r) => r.machine == null && r.code === ACCOUNTS.CashCount)?.v ?? "0");
  return { counts, found, missed: found - counts, soldAbove };
}

/** The percent of the month without money that nobody earned. */
async function markupWithout(q: Q, month: Month, pnl: CompanyPnl, found: Cents): Promise<Markup> {
  const { due, before } = await taxRule(q, month);
  const operatingProfit = pnl.operatingProfit - found;
  return monthlyMarkup({ ...pnl, operatingProfit, incomeTax: due(before + operatingProfit) - due(before), totalCost: pnl.totalCost + found });
}

/** Everything about one month, to look at before closing it and to keep after. */
export async function monthFigures(q: Q, month: Month): Promise<MonthFigures> {
  const { from, to } = month;
  const center = await centerPnl(q, { from, to });
  const { pnl } = center;
  const first = (await firstDay(q)) ?? from;
  const [y, m] = from.split("-").map(Number) as [number, number];
  const threeFrom = laterOf(new Date(Date.UTC(y, m - 3, 1)).toISOString().slice(0, 10), first);
  const yearFrom = await yearStart(q, month);
  const year = await companyPnl(q, { from: yearFrom, to });
  const three = await companyPnl(q, { from: threeFrom, to });
  const balance = await balanceSides(q, to);
  const { counts, found, missed, soldAbove } = await notEarned(q, month);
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
    corrections: formatCents(pnl.corrections),
    rebates: formatCents(pnl.separate),
    counts: formatCents(counts),
    found: formatCents(found),
    missed: formatCents(missed),
    soldAbove: formatCents(soldAbove),
    ...(found + soldAbove > 0n ? { withoutFound: await markupWithout(q, month, pnl, found + soldAbove) } : {}),
    netProfit: formatCents(pnl.netProfit),
    taxPercent: await rateOn(q, "Tax", "", to),
    markup: monthlyMarkup(pnl),
    limits: MARKUP_LIMITS,
    threeMonths: { from: threeFrom, netProfit: formatCents(three.netProfit), markup: wholeMarkup(three) },
    year: {
      from: yearFrom,
      sales: formatCents(year.revenue),
      netProfit: formatCents(year.netProfit),
      incomeTax: formatCents(year.incomeTax),
      markup: wholeMarkup(year),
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
