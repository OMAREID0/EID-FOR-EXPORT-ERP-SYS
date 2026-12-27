/** Every report reads posted documents and the ledger, and changes nothing. */
import { centerPnl } from "./center-pnl.ts";
import { companyPnl, monthlyMarkup } from "./company-pnl.ts";
import { containerFigures } from "./container-books.ts";
import { type Cents, divAway, formatCents, formatScaled, parseCents, parseScaled } from "./decimal.ts";
import { localTodayISO } from "./dates.ts";
import { CASH_ABOUT } from "./cash-about.ts";
import { type Name, docName } from "./doc-names.ts";
import type { DictKey } from "./i18n.ts";
import { type PartyMove, customerMoves, supplierMoves } from "./party-balance.ts";
import { type Q, money } from "./posting-core.ts";
import type { ReportId } from "./report-list.ts";
import { SALE_FIGURES } from "./sale-figures.ts";
import { SORTED_GRADES, type SaleChannel, type Wallet, WALLETS } from "./types.ts";

/** What he typed, a number, a name in both languages, or a word of the word list. */
export type Cell = string | number | null | Name | { word: DictKey };
export type ColumnKind = "text" | "date" | "money" | "count" | "kg" | "tons" | "percent";
export type Column = { head: DictKey; kind: ColumnKind; /** Its sum means nothing. */ noTotal?: true };
export type ReportTable = {
  columns: Column[];
  rows: Cell[][];
  /** Rows that are a sum of the ones above them. */
  strong: number[];
  total: Cell[] | null;
};

export type ReportArgs = { from: string; to: string; partyId: number | null; wallet: Wallet | null };
type Run = (q: Q, args: ReportArgs) => Promise<ReportTable>;

const DECIMALS: Partial<Record<ColumnKind, number>> = { money: 2, count: 3, kg: 3, tons: 4 };
const word = (key: DictKey) => ({ word: key });
const text = (head: DictKey): Column => ({ head, kind: "text" });
const cash = (head: DictKey): Column => ({ head, kind: "money" });
const noSum = (column: Column): Column => ({ ...column, noTotal: true });

/** The last line adds up each column. `last` fills the cells that are not a plain sum, by column number. */
function table(columns: Column[], lines: Cell[][], last: Record<number, Cell> | null = {}): ReportTable {
  // A sum of nothing comes from the database as 0. Money always has two decimals.
  const money2 = (cell: Cell, i: number) =>
    columns[i]!.kind === "money" && typeof cell === "string" ? formatCents(parseCents(cell)) : cell;
  const rows = lines.map((line) => line.map(money2));
  const total = columns.map((column, i): Cell => {
    if (i === 0) return word("total");
    const decimals = DECIMALS[column.kind];
    if (decimals == null || column.noTotal) return null;
    return formatScaled(rows.reduce((sum, row) => sum + parseScaled(String(row[i] ?? 0), decimals), 0n), decimals);
  });
  for (const [i, cell] of Object.entries(last ?? {})) total[Number(i)] = cell;
  return { columns, rows, strong: [], total: last && rows.length > 1 ? total : null };
}

/** Adds the notebook and page of every line, when he typed any. */
function withNotebook(report: ReportTable, notes: string[]): ReportTable {
  if (!notes.some(Boolean)) return report;
  return {
    ...report,
    columns: [...report.columns, text("notebook")],
    rows: report.rows.map((row, i) => [...row, notes[i] || null]),
    total: report.total && [...report.total, null],
  };
}

/** part ÷ whole as a percent with one decimal. */
function percent(part: bigint, whole: bigint): string | null {
  return whole === 0n ? null : formatScaled(divAway(part * 1000n, whole), 1);
}
const scaled = (v: string | number | null, decimals: number) => parseScaled(String(v ?? 0), decimals);
/** Money for one unit, from a quantity with that many decimals. */
function each(amount: Cents, quantity: bigint, decimals: number): string | null {
  return quantity === 0n ? null : formatCents(divAway(amount * 10n ** BigInt(decimals), quantity));
}

/* ─────────────── the whole company ─────────────── */

function monthsOf(from: string, to: string): { from: string; to: string }[] {
  const months: { from: string; to: string }[] = [];
  for (let first = `${from.slice(0, 7)}-01`; first <= to; ) {
    const [year, month] = first.split("-").map(Number);
    const last = new Date(Date.UTC(year!, month!, 0)).toISOString().slice(0, 10);
    months.push({ from: first < from ? from : first, to: last > to ? to : last });
    first = new Date(Date.UTC(year!, month!, 1)).toISOString().slice(0, 10);
  }
  return months;
}

const profit: Run = async (q, range) => {
  const rows: Cell[][] = [];
  for (const month of monthsOf(range.from, range.to)) {
    const c = await centerPnl(q, month);
    const figures = [c.pnl.revenue, c.pnl.totalCost, c.pnl.netProfit, c.factory.profit, c.trading.profit, c.internalChange];
    if (figures.every((v) => v === 0n)) continue;
    rows.push([
      month.from.slice(0, 7),
      formatCents(c.pnl.revenue),
      formatCents(c.factory.profit),
      formatCents(c.trading.profit),
      // What is taken off has a minus, so a line adds up from left to right.
      formatCents(-c.admin),
      formatCents(-c.internalChange),
      formatCents(c.company),
      monthlyMarkup(c.pnl).afterTax,
      formatCents(c.pnl.corrections + c.pnl.separate),
      formatCents(-c.pnl.incomeTax),
      formatCents(c.pnl.netProfit),
    ]);
  }
  const whole = await companyPnl(q, range);
  return table(
    [
      text("month"), cash("sales"), cash("factoryProfit"), cash("tradingProfit"), cash("adminCosts"), cash("internalChange"),
      cash("companyProfit"), { head: "markup", kind: "percent" }, cash("correctionsOf"), cash("incomeTax"), cash("netProfit"),
    ],
    rows,
    { 7: monthlyMarkup(whole).afterTax },
  );
};

/** The Arabic names are in the accounts themselves. */
const ACCOUNT_EN: Record<string, string> = {
  "1100": "Vault", "1110": "Bank", "1120": "Second bank", "1130": "Shop cash box",
  "1200": "Customers owe", "1210": "Export rebates to receive", "1300": "Wood in the yard", "1350": "Kilns in progress",
  "1400": "Charcoal in the store", "1410": "Empty bags", "1420": "Containers without an invoice",
  "1500": "Assets", "1590": "Value the assets lost",
  "2100": "Owed to suppliers", "2200": "Wages owed", "2300": "Income tax owed",
  "3000": "Money the owner put in", "3100": "Money the owner took", "3900": "Opening balances",
  "4100": "Charcoal sold, at its cost", "4150": "Wood count differences", "4160": "Overhead charged to the kilns",
  "5100": "Wages not of one kiln", "5200": "Factory expenses", "5300": "Costs of containers", "5400": "Bank fees",
  "5500": "Factory assets, their monthly part", "5510": "Trading assets, their monthly part",
  "5600": "Office expenses", "5610": "Manager salaries", "5700": "Charcoal count differences", "5710": "Selling costs",
};
export const accountName = (code: string, ar: string): Name => ({ en: ACCOUNT_EN[code] ?? code, ar });
const CENTER: Record<string, DictKey> = { Factory: "theFactory", Trading: "theTrading", Admin: "adminCosts" };

/** What the period cost, by kind. The sum is the cost in the markup of the month. */
const spending: Run = async (q, { from, to }) => {
  const rows = await q<{ center: string; code: string; ar: string; cat_en: string | null; cat_ar: string | null; v: string }>(
    `select coalesce(l.cost_center, a.cost_center) as center, a.code, a.name_ar as ar, c.name_en as cat_en, c.name_ar as cat_ar,
            sum(l.debit - l.credit)::text as v
       from journal_lines l
       join journal_entries e on e.id = l.entry_id
       join journal_entries first on first.id = coalesce(e.reversal_of_id, e.id)
       join accounts a on a.code = l.account_code
       left join expenses_ledger x on first.source_type = 'Expense' and x.id = first.source_id
       left join expense_categories c on c.id = x.category_id
      where a.report_class in ('cogs', 'expense') and e.corrects_on is null and e.doc_date between $1 and $2
      group by 1, 2, 3, 4, 5 having sum(l.debit - l.credit) <> 0
      order by array_position(array['Factory','Trading','Admin'], coalesce(l.cost_center, a.cost_center)), sum(l.debit - l.credit) desc`,
    [from, to],
  );
  const whole = rows.reduce((sum, r) => sum + money(r.v), 0n);
  return table(
    [text("usedBy"), text("description"), cash("amount"), { head: "partOfAll", kind: "percent" }],
    rows.map((r) => [
      word(CENTER[r.center] ?? "adminCosts"),
      r.cat_en ? { en: r.cat_en, ar: r.cat_ar ?? r.cat_en } : accountName(r.code, r.ar),
      r.v,
      percent(money(r.v), whole),
    ]),
  );
};

/** What he has, what he owes, and what is his own. The two sides are always equal. */
export async function balanceSides(q: Q, to: string) {
  const rows = await q<{ code: string; kind: string; ar: string; v: string }>(
    `select a.code, a.kind, a.name_ar as ar, sum(l.debit - l.credit)::text as v
       from journal_lines l join journal_entries e on e.id = l.entry_id join accounts a on a.code = l.account_code
      where a.report_class = 'balance' and e.doc_date <= $1
      group by a.code, a.kind, a.name_ar having sum(l.debit - l.credit) <> 0 order by a.code`,
    [to],
  );
  const { netProfit } = await companyPnl(q, { from: null, to });
  const has = rows.filter((r) => r.kind === "asset").map((r) => ({ ...r, amount: money(r.v) }));
  const owes = rows.filter((r) => r.kind !== "asset").map((r) => ({ ...r, amount: -money(r.v) }));
  const sum = (list: { amount: Cents }[]) => list.reduce((total, r) => total + r.amount, 0n);
  return { has, owes, netProfit, hasTotal: sum(has), owesTotal: sum(owes) + netProfit };
}

const balanceSheet: Run = async (q, { to }) => {
  const s = await balanceSides(q, to);
  const rows: Cell[][] = [
    ...s.has.map((r) => [accountName(r.code, r.ar), formatCents(r.amount)]),
    [word("allHeHas"), formatCents(s.hasTotal)],
    ...s.owes.map((r) => [accountName(r.code, r.ar), formatCents(r.amount)]),
    [word("profitSoFar"), formatCents(s.netProfit)],
    [word("allHeOwes"), formatCents(s.owesTotal)],
  ];
  return { ...table([text("description"), cash("amount")], rows, null), strong: [s.has.length, rows.length - 1] };
};

const walletAt = async (q: Q, before: string, wallet: Wallet | null) =>
  money(
    (await q<{ v: string }>(
      `select coalesce(sum(case direction when 'Inflow' then amount else -amount end), 0)::text as v
         from treasury_ledger where doc_date < $1::date and ($2::text is null or wallet = $2)`,
      [before, wallet],
    ))[0]?.v,
  );

/** A payment that was taken back lowers its own line. Moving money between his boxes is left out. */
const cashFlow: Run = async (q, { from, to }) => {
  const rows = await q<{ kind: string; came: string; went: string }>(
    `select kind,
            sum(case when direction = 'Inflow' and not undone then amount when direction = 'Outflow' and undone then -amount else 0 end)::text as came,
            sum(case when direction = 'Outflow' and not undone then amount when direction = 'Inflow' and undone then -amount else 0 end)::text as went
       from (select r.*, source_type ~ 'Revers(al|e)$' as undone,
                    case when exists (select 1 from owner_moves o where o.id = r.source_id and o.direction = 'Tax' and r.source_type ~ '^OwnerMove')
                         then 'TaxPaid' else regexp_replace(source_type, 'Revers(al|e)$', '') end as kind
               from treasury_ledger r where doc_date between $1 and $2) t
      where kind <> 'Transfer' group by kind order by kind`,
    [from, to],
  );
  const start = await walletAt(q, from, null);
  const live = rows.filter((r) => money(r.came) !== 0n || money(r.went) !== 0n);
  live.sort((a, b) => Number(b.came) - Number(a.came) || Number(b.went) - Number(a.went));
  const came = live.reduce((sum, r) => sum + money(r.came), 0n);
  const went = live.reduce((sum, r) => sum + money(r.went), 0n);
  const list: Cell[][] = [
    [word("cashAtStart"), formatCents(start), null],
    ...live.map((r) => [docName(r.kind), r.came, r.went]),
    [word("cashAtEnd"), formatCents(start + came - went), null],
  ];
  return {
    ...table([text("description"), cash("inflow"), cash("outflow")], list, null),
    strong: [0, list.length - 1],
  };
};

/* ─────────────── suppliers and customers ─────────────── */

/** Balance before, what was added, what was paid, balance after. One line for each supplier or customer. */
function partyBalances(moves: PartyMove[], { from, to }: ReportArgs, isPayment: (kind: string) => boolean) {
  const by = new Map<number, { name: string; before: Cents; added: Cents; paid: Cents }>();
  for (const m of moves) {
    if (m.docDate > to) continue;
    const row = by.get(m.partyId) ?? { name: m.name, before: 0n, added: 0n, paid: 0n };
    const amount = parseCents(m.amount);
    if (m.docDate < from) row.before += amount;
    else if (isPayment(m.kind)) row.paid -= amount;
    else row.added += amount;
    by.set(m.partyId, row);
  }
  return [...by.values()]
    .filter((r) => r.before !== 0n || r.added !== 0n || r.paid !== 0n)
    .sort((a, b) => a.name.localeCompare(b.name));
}

const suppliers: Run = async (q, args) =>
  table(
    [text("supplier"), cash("balanceBefore"), cash("bought"), cash("paid"), cash("balanceAfter")],
    partyBalances(await supplierMoves(q), args, (kind) => kind.startsWith("Payment")).map((r) => [
      r.name, formatCents(r.before), formatCents(r.added), formatCents(r.paid), formatCents(r.before + r.added - r.paid),
    ]),
  );

function statement(moves: PartyMove[], { from, to }: ReportArgs): ReportTable {
  const before = moves.filter((m) => m.docDate < from);
  const shown = moves.filter((m) => m.docDate >= from && m.docDate <= to);
  let balance = before.reduce((sum, m) => sum + parseCents(m.amount), 0n);
  const rows: Cell[][] = [[from, word("balanceBefore"), null, null, null, formatCents(balance)]];
  for (const m of shown) {
    const amount = parseCents(m.amount);
    balance += amount;
    rows.push([
      m.docDate,
      docName(m.kind),
      m.number,
      amount > 0n ? formatCents(amount) : null,
      amount < 0n ? formatCents(-amount) : null,
      formatCents(balance),
    ]);
  }
  const columns = [
    { head: "docDate", kind: "date" } as const, text("description"), text("numberShort"), cash("added"), cash("taken"),
    noSum(cash("balance")),
  ];
  return withNotebook(table(columns, rows, { 5: formatCents(balance) }), ["", ...shown.map((m) => m.notebook)]);
}

const needParty = (args: ReportArgs) => args.partyId ?? 0;
const supplierStatement: Run = async (q, args) => statement(await supplierMoves(q, needParty(args)), args);
const customerStatement: Run = async (q, args) => statement(await customerMoves(q, needParty(args)), args);

/** Money paid on an invoice is taken off that invoice. Money paid on account goes to the oldest one. */
export function ageDebts(moves: PartyMove[], day: string, today = day) {
  const people = new Map<number, { name: string; invoices: Map<string, { date: string; left: Cents }>; spare: Cents }>();
  for (const m of moves) {
    if (m.docDate > day) continue;
    const person = people.get(m.partyId) ?? { name: m.name, invoices: new Map(), spare: 0n };
    people.set(m.partyId, person);
    const amount = parseCents(m.amount);
    const key = m.invoice ?? (m.kind === "Opening" && amount > 0n ? "Opening" : null);
    if (!key) {
      person.spare -= amount;
      continue;
    }
    const held = person.invoices.get(key);
    // An advance can come before its invoice. The debt is as old as the invoice.
    const isInvoice = m.kind === "Sale" || m.kind === "Export" || key === "Opening";
    person.invoices.set(key, {
      date: isInvoice ? m.since : (held?.date ?? m.since),
      left: (held?.left ?? 0n) + amount,
    });
  }
  const dayNumber = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;
  return [...people.values()].map((person) => {
    const buckets: [Cents, Cents, Cents, Cents] = [0n, 0n, 0n, 0n];
    let spare = person.spare;
    const open = [...person.invoices.values()].sort((a, b) => a.date.localeCompare(b.date));
    for (const invoice of open) if (invoice.left < 0n) spare -= invoice.left;
    for (const invoice of open) {
      if (invoice.left <= 0n) continue;
      const covered = spare > invoice.left ? invoice.left : spare > 0n ? spare : 0n;
      spare -= covered;
      const age = dayNumber(today < day ? today : day) - dayNumber(invoice.date);
      buckets[age <= 30 ? 0 : age <= 60 ? 1 : age <= 90 ? 2 : 3]! += invoice.left - covered;
    }
    return { name: person.name, buckets, advance: spare };
  });
}

const customers: Run = async (q, { to }) =>
  table(
    [text("customer"), cash("days30"), cash("days60"), cash("days90"), cash("daysMore"), cash("paidAhead"), cash("balance")],
    ageDebts(await customerMoves(q), to, localTodayISO())
      .map((p) => ({ ...p, balance: p.buckets.reduce((sum, b) => sum + b, 0n) - p.advance }))
      .filter((p) => p.balance !== 0n || p.advance !== 0n)
      .sort((a, b) => (b.balance > a.balance ? 1 : -1))
      .map((p) => [p.name, ...p.buckets.map(formatCents), formatCents(p.advance), formatCents(p.balance)]),
  );

/* ─────────────── wood and kilns ─────────────── */

const woodPrices: Run = async (q, { from, to }) => {
  const rows = await q<{ month: string; supplier: string; en: string; ar: string; tons: string; wood: string; unloading: string }>(
    `select to_char(plant_day_of('WoodDelivery', d.id, d.doc_date), 'YYYY-MM') as month, s.name as supplier, t.name_en as en, t.name_ar as ar,
            sum(d.weight_tons)::text as tons, sum(d.total_amount)::text as wood, sum(d.unloading_cost)::text as unloading
       from wood_deliveries d join suppliers s on s.id = d.supplier_id join wood_types t on t.id = d.wood_type_id
      where d.reversed_on is null and plant_day_of('WoodDelivery', d.id, d.doc_date) between $1 and $2
      group by 1, 2, 3, 4 order by 3, 1, 2`,
    [from, to],
  );
  return table(
    [
      text("woodType"), text("month"), text("supplier"), { head: "tonsWord", kind: "tons" }, cash("amount"), cash("unloadingCost"),
      noSum(cash("pricePerTonShort")), noSum(cash("costPerTon")),
    ],
    rows.map((r) => {
      const tons = scaled(r.tons, 4);
      return [
        { en: r.en, ar: r.ar }, r.month, r.supplier, r.tons, r.wood, r.unloading,
        each(money(r.wood), tons, 4), each(money(r.wood) + money(r.unloading), tons, 4),
      ];
    }),
  );
};

const woodOnHand: Run = async (q) => {
  const rows = await q<{ en: string; ar: string; came: string; cut: string | null; age: number | null; tons: string; value: string }>(
    `select t.name_en as en, t.name_ar as ar, l.doc_date::text as came, l.cut_date::text as cut, ($1::date - l.cut_date) as age,
            l.tons_remaining::text as tons, (l.value_piastres / 100.0)::numeric(18,2)::text as value
       from wood_lots l join wood_types t on t.id = l.wood_type_id
      where l.tons_remaining > 0 and l.cancelled_on is null order by t.id, l.cut_date, l.id`,
    [localTodayISO()],
  );
  return table(
    [
      text("woodType"), { head: "cameOn", kind: "date" }, { head: "cutOn", kind: "date" }, noSum({ head: "ageDays", kind: "count" }),
      { head: "tonsWord", kind: "tons" }, cash("value"), noSum(cash("costPerTon")),
    ],
    rows.map((r) => [
      { en: r.en, ar: r.ar }, r.came, r.cut, r.age, r.tons, r.value, each(money(r.value), scaled(r.tons, 4), 4),
    ]),
  );
};

type RunRow = {
  id: number; kiln: number; began: string; ended: string; days: number; tons: string; bags: number; out: string; cost: string;
  worth: string | null; en: string; ar: string;
};
const closedRuns = (q: Q, { from, to }: ReportArgs) =>
  q<RunRow>(
    `select b.id, b.chamber_id as kiln, b.start_doc_date::text as began, b.end_doc_date::text as ended,
            (b.end_doc_date - b.start_doc_date) as days, b.wood_consumed_tons::text as tons, b.total_bags_produced as bags,
            b.total_output_tons::text as out, b.total_batch_cost::text as cost, s.worth::text as worth, s.en, s.ar
       from production_batches b
       cross join lateral (select sum(round(s.bags * s.market_price, 2)) as worth, string_agg(t.name_en, ' + ' order by s.id) as en,
                                  string_agg(t.name_ar, ' + ' order by s.id) as ar
                             from batch_species s join wood_types t on t.id = s.wood_type_id where s.batch_id = b.id) s
      where b.status = 'Closed' and b.end_doc_date between $1 and $2 order by b.end_doc_date, b.id`,
    [from, to],
  );

function runTotals(runs: RunRow[]) {
  const sum = (of: (r: RunRow) => bigint) => runs.reduce((total, r) => total + of(r), 0n);
  const tons = sum((r) => scaled(r.tons, 4));
  const out = sum((r) => scaled(r.out, 4));
  const cost = sum((r) => money(r.cost));
  const bags = sum((r) => BigInt(r.bags));
  return { tons, out, cost, bags, yield: percent(out, tons), bagCost: each(cost, bags, 0) };
}

const kilnRuns: Run = async (q, args) => {
  const runs = await closedRuns(q, args);
  const all = runTotals(runs);
  return table(
    [
      text("kilnRun"), text("chamber"), text("woodType"), { head: "startDate", kind: "date" }, { head: "finishDate", kind: "date" },
      noSum({ head: "days", kind: "count" }), { head: "tonsWord", kind: "tons" }, { head: "bags", kind: "count" },
      { head: "charcoalTons", kind: "tons" }, { head: "yieldPercent", kind: "percent" }, cash("totalCost"), noSum(cash("costPerBag")),
      cash("atMarketPrice"), cash("factoryGain"),
    ],
    runs.map((r) => {
      const one = runTotals([r]);
      return [
        r.id, r.kiln, { en: r.en, ar: r.ar }, r.began, r.ended, r.days, r.tons, r.bags, r.out, one.yield, r.cost, one.bagCost, r.worth,
        r.worth == null ? null : formatCents(money(r.worth) - money(r.cost)),
      ];
    }),
    { 9: all.yield, 11: all.bagCost },
  );
};

/** Charcoal from each ton of wood, by how long the wood had dried when it was loaded. */
const yields: Run = async (q, { from, to }) => {
  const rows = await q<{ en: string; ar: string; band: number | null; runs: number; tons: string; out: string }>(
    `select en, ar, band, count(*)::int as runs, sum(tons)::text as tons, sum(out)::numeric(18,4)::text as out
       from (
        select t.id as type, t.name_en as en, t.name_ar as ar, s.tons,
               s.bags * coalesce(b.average_bag_kg, b.bag_weight_kg) / 1000 as out,
               (select case when a.age <= 30 then 1 when a.age <= 60 then 2 when a.age <= 90 then 3 when a.age is not null then 4 end
                  from (select sum(w.take_tons * (b.start_doc_date - l.cut_date)) / nullif(sum(w.take_tons), 0) as age
                          from batch_wood_layers w join wood_lots l on l.id = w.wood_lot_id
                         where w.batch_id = b.id and l.wood_type_id = t.id and l.cut_date is not null) a) as band
          from production_batches b
          join batch_species s on s.batch_id = b.id
          join wood_types t on t.id = s.wood_type_id
         where b.status = 'Closed' and b.end_doc_date between $1 and $2) x
      group by type, en, ar, band order by type, band`,
    [from, to],
  );
  const bands: DictKey[] = ["ageNotKnown", "days30", "days60", "days90", "daysMore"];
  const sum = (of: (r: (typeof rows)[number]) => string) => rows.reduce((total, r) => total + scaled(of(r), 4), 0n);
  return table(
    [
      text("woodType"), text("driedFor"), { head: "runs", kind: "count" }, { head: "tonsWord", kind: "tons" },
      { head: "charcoalTons", kind: "tons" }, { head: "yieldPercent", kind: "percent" },
    ],
    rows.map((r) => [
      { en: r.en, ar: r.ar }, word(bands[r.band ?? 0]!), r.runs, r.tons, r.out, percent(scaled(r.out, 4), scaled(r.tons, 4)),
    ]),
    { 5: percent(sum((r) => r.out), sum((r) => r.tons)) },
  );
};

const kilns: Run = async (q, args) => {
  const runs = await closedRuns(q, args);
  const repairs = await q<{ kiln: number; v: string }>(
    `select chamber_id as kiln, sum(amount)::text as v from expenses_ledger
      where chamber_id is not null and batch_id is null and reversed_on is null
        and plant_day_of('Expense', id, doc_date) between $1 and $2 group by 1`,
    [args.from, args.to],
  );
  const chambers = await q<{ id: number; en: string; ar: string }>(`select id, name_en as en, name_ar as ar from chambers order by id`);
  const rows = chambers.map((c): Cell[] => {
    const mine = runs.filter((r) => r.kiln === c.id);
    const all = runTotals(mine);
    const days = mine.reduce((sum, r) => sum + r.days, 0);
    return [
      { en: c.en, ar: c.ar }, mine.length, mine.length ? Math.round(days / mine.length) : null, formatScaled(all.tons, 4),
      Number(all.bags), formatScaled(all.out, 4), all.yield, formatCents(all.cost), all.bagCost,
      repairs.find((r) => r.kiln === c.id)?.v ?? "0.00",
    ];
  });
  const whole = runTotals(runs);
  return table(
    [
      text("chamber"), { head: "runs", kind: "count" }, noSum({ head: "daysEach", kind: "count" }), { head: "tonsWord", kind: "tons" },
      { head: "bags", kind: "count" }, { head: "charcoalTons", kind: "tons" }, { head: "yieldPercent", kind: "percent" },
      cash("totalCost"), noSum(cash("costPerBag")), cash("repairs"),
    ],
    rows,
    { 6: whole.yield, 8: whole.bagCost },
  );
};

/* ─────────────── labor ─────────────── */

const paySheet: Run = async (q, { from, to }) => {
  const rows = await q<{
    name: string; days: string; nights: number; earned: string; bonus: string; deduction: string; pay: string; paid: string; owed: string;
  }>(
    `select w.name, coalesce(l.days, 0)::text as days, coalesce(l.nights, 0)::int as nights, coalesce(l.earned, 0)::text as earned,
            coalesce(l.bonus, 0)::text as bonus, coalesce(l.deduction, 0)::text as deduction, coalesce(l.pay, 0)::text as pay,
            -- A payout that was taken back counts until that day, as in the ledger.
            (select coalesce(sum(case when p.doc_date between $1 and $2 then p.amount else 0 end
                               - case when p.reversed_on between $1 and $2 then p.amount else 0 end), 0)
               from payroll_payouts p where p.worker_id = w.id)::text as paid,
            ((select coalesce(sum(case direction when 'Credit' then amount else -amount end), 0) from opening_balances
               where party_type = 'Worker' and party_id = w.id and doc_date <= $2)
           + (select coalesce(sum(computed_pay), 0) from daily_labor_logs where worker_id = w.id and doc_date <= $2)
           - (select coalesce(sum(amount), 0) from payroll_payouts
               where worker_id = w.id and doc_date <= $2 and (reversed_on is null or reversed_on > $2)))::text as owed
       from workers w
       left join lateral (select sum(case attendance when 'Full' then 1 when 'Half' then 0.5 else 0 end) as days,
                                 count(*) filter (where night_shift) as nights, sum(earned_rate) as earned, sum(bonus) as bonus,
                                 sum(deduction) as deduction, sum(computed_pay) as pay
                            from daily_labor_logs where worker_id = w.id and doc_date between $1 and $2) l on true
      order by w.name`,
    [from, to],
  );
  const above = (v: Cents) => formatCents(v > 0n ? v : 0n);
  return table(
    [
      text("worker"), { head: "days", kind: "count" }, { head: "nights", kind: "count" }, cash("dayPay"), cash("bonus"),
      cash("deduction"), cash("wages"), cash("paid"), cash("stillOwedToHim"), cash("advanceWithHim"),
    ],
    rows
      .filter((r) => Number(r.pay) || Number(r.paid) || Number(r.owed) || Number(r.days))
      .map((r) => [
        r.name, r.days, r.nights, r.earned, r.bonus, r.deduction, r.pay, r.paid, above(money(r.owed)), above(-money(r.owed)),
      ]),
  );
};

const laborByWork: Run = async (q, { from, to }) => {
  const rows = await q<{ target: string; v: string }>(
    `select case when s.target <> 'Kiln' then s.target when b.chamber_id <= 4 then 'Line1' else 'Line2' end as target,
            sum(s.amount)::text as v
       from labor_shares s join daily_labor_logs l on l.id = s.log_id left join production_batches b on b.id = s.batch_id
      where l.doc_date between $1 and $2 group by 1 having sum(s.amount) <> 0 order by sum(s.amount) desc`,
    [from, to],
  );
  const names: Record<string, DictKey> = {
    Line1: "kilnsLine1", Line2: "kilnsLine2", General: "workGeneral", Sorting: "sorting", Container: "openContainers",
    Trading: "cancelledContainers",
  };
  const whole = rows.reduce((sum, r) => sum + money(r.v), 0n);
  return table(
    [text("workDone"), cash("wages"), { head: "partOfAll", kind: "percent" }],
    rows.map((r) => [word(names[r.target] ?? "workGeneral"), r.v, percent(money(r.v), whole)]),
  );
};

/* ─────────────── the store ─────────────── */

const stock: Run = async (q) => {
  const lots = await q<{ code: string; en: string; ar: string; size: string; bags: string; kg: string; value: string }>(
    `select g.code, g.name_en as en, g.name_ar as ar, l.bag_weight_kg::text as size, sum(l.bags_remaining)::text as bags,
            (sum(l.tons_remaining) * 1000)::numeric(18,3)::text as kg, (sum(l.value_piastres) / 100.0)::numeric(18,2)::text as value
       from charcoal_lots l join charcoal_grades g on g.id = l.grade_id
      where l.bags_remaining > 0 group by g.id, l.bag_weight_kg order by g.code = any($1::text[]), g.id, l.bag_weight_kg`,
    [[...SORTED_GRADES]],
  );
  const empty = await q<{ name: string; quantity: number; value: string }>(
    `select name, quantity, (value_piastres / 100.0)::numeric(18,2)::text as value from packing_items where quantity > 0 order by name`,
  );
  const sorted = (code: string) => (SORTED_GRADES as readonly string[]).includes(code);
  return table(
    [
      text("type"), text("description"), noSum({ head: "bagSizeKg", kind: "kg" }), noSum({ head: "bags", kind: "count" }),
      { head: "kg", kind: "kg" }, cash("value"),
    ],
    [
      ...lots.map((l): Cell[] => [
        word(sorted(l.code) ? "sortedCharcoal" : "rawCharcoal"), { en: l.en, ar: l.ar }, sorted(l.code) ? null : l.size,
        sorted(l.code) ? null : l.bags, sorted(l.code) ? l.bags : l.kg, l.value,
      ]),
      ...empty.map((e): Cell[] => [word("emptyBags"), e.name, null, e.quantity, null, e.value]),
    ],
  );
};

/** What came out of sorting, by the wood and by where the charcoal came from. */
const sortingRatios: Run = async (q, { from, to }) => {
  const rows = await q<{
    en: string; ar: string; bought: boolean; mixed: boolean; orders: number; expected: string; kg: string;
    natural: string; dars: string; sinn: string; turaab: string;
  }>(
    `select en, ar, bought, mixed, count(*)::int as orders, sum(coalesce(expected_kg, input_kg))::text as expected, sum(input_kg)::text as kg,
            sum(good_kg)::text as natural, sum(dars_kg)::text as dars, sum(sinn_kg)::text as sinn, sum(turaab_kg)::text as turaab
       from (
        select p.*, s.en, s.ar, s.bought, s.mixed
          from preparation_batches p
          cross join lateral (select min(g.name_en) as en, min(g.name_ar) as ar, bool_or(l.purchase_id is not null) as bought,
                                     count(distinct (g.id, l.purchase_id is not null)) > 1 as mixed
                                from preparation_inputs i join charcoal_lots l on l.id = i.lot_id
                                join charcoal_grades g on g.id = l.grade_id where i.batch_id = p.id) s
         where p.status = 'Closed' and p.doc_date between $1 and $2) x
      group by mixed, case when mixed then '' else en end, en, ar, bought order by mixed, en, bought`,
    [from, to],
  );
  // Orders that mixed kinds go on one line.
  const lines = rows.filter((r) => !r.mixed);
  const mixed = rows.filter((r) => r.mixed);
  const add = (list: typeof rows, of: (r: (typeof rows)[number]) => string) => list.reduce((sum, r) => sum + scaled(of(r), 3), 0n);
  const line = (list: typeof rows, name: Cell, source: Cell): Cell[] => {
    const kg = add(list, (r) => r.kg);
    return [
      name, source, list.reduce((sum, r) => sum + r.orders, 0), formatScaled(add(list, (r) => r.expected), 3), formatScaled(kg, 3),
      percent(add(list, (r) => r.natural), kg), percent(add(list, (r) => r.dars), kg), percent(add(list, (r) => r.sinn), kg),
      percent(add(list, (r) => r.turaab), kg),
    ];
  };
  const last = line(rows, null, null);
  return table(
    [
      text("rawCharcoal"), text("cameFrom"), { head: "orders", kind: "count" }, { head: "kgInBooks", kind: "kg" },
      { head: "kgWeighed", kind: "kg" }, { head: "lumpPart", kind: "percent" }, { head: "coarsePart", kind: "percent" },
      { head: "chipsPart", kind: "percent" }, { head: "dustPart", kind: "percent" },
    ],
    [
      ...lines.map((r) => line([r], { en: r.en, ar: r.ar }, word(r.bought ? "boughtCharcoal" : "ownKilns"))),
      ...(mixed.length ? [line(mixed, word("mixedKinds"), null)] : []),
    ],
    { 5: last[5]!, 6: last[6]!, 7: last[7]!, 8: last[8]! },
  );
};

/* ─────────────── sales and containers ─────────────── */

type Sold = {
  number: number; container: boolean; date: string; customer: string; grade: Cell; channel: Cell; tons: bigint;
  revenue: Cents; goods: Cents; costs: Cents; notebook: string;
};
/** Containers by the day of their invoice. */
const invoicedBoxes = (q: Q, { from, to }: { from: string; to: string }) =>
  q<{ id: number; number: string; paper: number; date: string; customer: string; kg: string; notebook: string }>(
    `select e.id, e.container_number as number, plant_paper_number('ExportInvoice', i.id) as paper, i.source_note as notebook, d.day::text as date, c.name as customer,
            (select coalesce(sum(p.line_net_kg), 0) from export_pack_lines p where p.shipment_id = e.id)::text as kg
       from export_invoices i join export_shipments e on e.id = i.shipment_id join customers c on c.id = e.customer_id
       cross join lateral (select plant_day_of('ExportInvoice', i.id, i.doc_date) as day) d
      where i.reversed_on is null and d.day between $1 and $2 order by d.day, i.id`,
    [from, to],
  );

const CHANNEL: Record<SaleChannel, DictKey> = { Shop: "channelShop", Local: "channelLocal", Export: "channelExport" };

/** Sales by their day, and containers by the day of their invoice with what came since. */
async function sold(q: Q, { from, to }: { from: string; to: string }): Promise<Sold[]> {
  const sales = await q<{
    paper: number; date: string; customer: string; en: string; ar: string; channel: SaleChannel; tons: string; revenue: string;
    charcoal_cost: string; selling: string; notebook: string;
  }>(
    `select plant_paper_number('Sale', st.id) as paper, st.source_note as notebook, d.day::text as date, c.name as customer, g.name_en as en, g.name_ar as ar, st.channel,
            st.total_weight_tons::text as tons, st.revenue::text as revenue, f.charcoal_cost::text as charcoal_cost, f.selling::text as selling
       from sales_transactions st join customers c on c.id = st.customer_id join charcoal_grades g on g.id = st.grade_id ${SALE_FIGURES}
       cross join lateral (select plant_day_of('Sale', st.id, st.doc_date) as day) d
      where st.reversed_on is null and d.day between $1 and $2 order by d.day, st.id`,
    [from, to],
  );
  const boxes = await invoicedBoxes(q, { from, to });
  const figures = await containerFigures(q, boxes.map((b) => b.id));
  return [
    ...sales.map((s) => ({
      number: s.paper, container: false, date: s.date, customer: s.customer, grade: { en: s.en, ar: s.ar }, channel: word(CHANNEL[s.channel]),
      tons: scaled(s.tons, 4), revenue: money(s.revenue), goods: money(s.charcoal_cost), costs: money(s.selling),
      notebook: s.notebook,
    })),
    ...boxes.map((b) => {
      const f = figures.get(b.id)!;
      return {
        number: b.paper, container: true, date: b.date, customer: b.customer, grade: word("openContainers"), channel: word("openContainers"),
        tons: scaled(b.kg, 3) / 100n, revenue: f.revenue + f.exchange + f.rebates, goods: f.goods, costs: f.costs,
        notebook: b.notebook,
      };
    }),
  ];
}

const SOLD_COLUMNS: Column[] = [
  { head: "tonsWord", kind: "tons" }, cash("sales"), cash("charcoalCost"), cash("otherCosts"), cash("profit"),
  { head: "markup", kind: "percent" },
];
function soldCells(list: Sold[]): Cell[] {
  const sum = (of: (s: Sold) => bigint) => list.reduce((total, s) => total + of(s), 0n);
  const cost = sum((s) => s.goods + s.costs);
  const gain = sum((s) => s.revenue) - cost;
  return [
    formatScaled(sum((s) => s.tons), 4), formatCents(sum((s) => s.revenue)), formatCents(sum((s) => s.goods)),
    formatCents(sum((s) => s.costs)), formatCents(gain), percent(gain, cost),
  ];
}

/** The best first. */
const soldBy = (head: DictKey, of: (s: Sold) => Cell): Run => async (q, args) => {
  const list = await sold(q, args);
  const groups = new Map<string, Sold[]>();
  for (const s of list) {
    const key = JSON.stringify(of(s));
    groups.set(key, [...(groups.get(key) ?? []), s]);
  }
  const rows = [...groups.values()].map((group) => [of(group[0]!), ...soldCells(group)]);
  rows.sort((a, b) => Number(b[5]) - Number(a[5]));
  return table([text(head), ...SOLD_COLUMNS], rows, { 6: soldCells(list)[5]! });
};

const salesByInvoice: Run = async (q, args) => {
  const list = await sold(q, args);
  list.sort((a, b) => a.date.localeCompare(b.date));
  const report = table(
    [{ head: "docDate", kind: "date" }, text("numberShort"), text("customer"), text("channel"), text("grade"), ...SOLD_COLUMNS],
    list.map((s) => [s.date, s.number, s.customer, s.channel, s.container ? null : s.grade, ...soldCells([s])]),
    { 10: soldCells(list)[5]! },
  );
  return withNotebook(report, list.map((s) => s.notebook));
};

const containers: Run = async (q, { from, to }) => {
  const boxes = await invoicedBoxes(q, { from, to });
  const figures = await containerFigures(q, boxes.map((b) => b.id));
  const cost = (id: number) => figures.get(id)!.goods + figures.get(id)!.costs;
  const all = boxes.reduce((sum, b) => ({ cost: sum.cost + cost(b.id), profit: sum.profit + figures.get(b.id)!.profit }), { cost: 0n, profit: 0n });
  return table(
    [
      text("containerNo"), text("customer"), { head: "invoiceDate", kind: "date" }, { head: "kg", kind: "kg" }, cash("invoice"),
      cash("exchangeDifference"), cash("rebates"), cash("charcoalCost"), cash("containerCosts"), cash("profit"),
      { head: "markup", kind: "percent" },
    ],
    boxes.map((b) => {
      const f = figures.get(b.id)!;
      return [
        b.number || `#${b.id}`, b.customer, b.date, b.kg, formatCents(f.revenue), formatCents(f.exchange), formatCents(f.rebates),
        formatCents(f.goods), formatCents(f.costs), formatCents(f.profit), percent(f.profit, cost(b.id)),
      ];
    }),
    { 10: percent(all.profit, all.cost) },
  );
};

const rebates: Run = async (q, { from, to }) => {
  const rows = await q<{ number: string | null; id: number | null; customer: string | null; shipped: string | null; expected: string; got: string }>(
    `select e.container_number as number, e.id, c.name as customer, e.ship_date::text as shipped, e.expected_rebate::text as expected,
            (select coalesce(sum(r.amount), 0) from export_rebates r where r.shipment_id = e.id and r.reversed_on is null)::text as got
       from export_shipments e join customers c on c.id = e.customer_id
      where e.status = 'Shipped' and e.ship_date between $1 and $2
        and (e.expected_rebate > 0 or exists (select 1 from export_rebates r where r.shipment_id = e.id and r.reversed_on is null))
     union all
     select null, null, null, null, '0', sum(r.amount)::text from export_rebates r
      where r.shipment_id is null and r.reversed_on is null and plant_day_of('Rebate', r.id, r.doc_date) between $1 and $2
     having count(*) > 0
      order by 4, 2`,
    [from, to],
  );
  return table(
    [
      text("containerNo"), text("customer"), { head: "shipDate", kind: "date" }, cash("rebateExpectedShort"), cash("moneyIn"),
      cash("notHereYet"),
    ],
    rows.map((r) => [
      r.id == null ? word("manyContainers") : r.number || `#${r.id}`, r.customer, r.shipped, r.expected, r.got,
      formatCents(money(r.expected) - money(r.got)),
    ]),
  );
};

/* ─────────────── assets and cash ─────────────── */

const assets: Run = async (q, { to }) => {
  const rows = await q<{ name: string; center: string; bought: string; life: number | null; value: string; taken: string }>(
    `select a.name, a.center, a.doc_date::text as bought, a.life_months as life, a.value::text as value,
            -- What closed months took moved on to the asset that was typed in its place.
            (with recursive same(id) as (select a.id union all select n.id from fixed_assets n join same s on n.replaces_id = s.id)
             select coalesce(sum(d.amount), 0) from asset_depreciation d
              where d.asset_id in (select id from same) and (d.month + interval '1 month')::date - 1 <= $1)::text as taken
       from fixed_assets a
      where a.doc_date <= $1 and (a.reversed_on is null or a.reversed_on > $1) and (a.disposed_on is null or a.disposed_on > $1)
      order by a.id`,
    [to],
  );
  return table(
    [
      text("name"), text("usedBy"), { head: "docDate", kind: "date" }, noSum({ head: "lifeMonths", kind: "count" }), cash("whatItCost"),
      cash("lostSoFar"), cash("valueLeft"),
    ],
    rows.map((a) => [
      a.name, word(CENTER[a.center]!), a.bought, a.life, a.value, a.taken, formatCents(money(a.value) - money(a.taken)),
    ]),
  );
};

const cashBook: Run = async (q, { from, to, wallet }) => {
  const box = wallet ?? WALLETS[0];
  const moves = await q<{ date: string; direction: string; amount: string; kind: string; about: Name | null }>(
    `select r.doc_date::text as date, r.direction, r.amount::text as amount, r.source_type as kind, a.about
       from treasury_ledger r ${CASH_ABOUT}
      where r.wallet = $1 and r.doc_date between $2 and $3 order by r.doc_date, r.id`,
    [box, from, to],
  );
  let balance = await walletAt(q, from, box);
  const rows: Cell[][] = [[from, word("cashAtStart"), null, null, null, formatCents(balance)]];
  for (const m of moves) {
    const came = m.direction === "Inflow";
    balance += came ? money(m.amount) : -money(m.amount);
    rows.push([m.date, docName(m.kind), m.about, came ? m.amount : null, came ? null : m.amount, formatCents(balance)]);
  }
  return table(
    [
      { head: "docDate", kind: "date" }, text("movement"), text("description"), cash("inflow"), cash("outflow"), noSum(cash("balance")),
    ],
    rows,
    { 5: formatCents(balance) },
  );
};

export const REPORT_RUN: Record<ReportId, Run> = {
  profit, spending, balanceSheet, cashFlow, suppliers, supplierStatement, woodPrices, woodOnHand, kilnRuns, yields, kilns,
  paySheet, laborByWork, stock, sortingRatios, salesByInvoice,
  salesByCustomer: soldBy("customer", (s) => s.customer),
  salesByGrade: soldBy("grade", (s) => s.grade),
  salesByChannel: soldBy("channel", (s) => s.channel),
  customers, customerStatement, containers, rebates, assets, cashBook,
};

/** Without dates: from the first document to today, or to the last document when it is later. */
export async function wholeRange(q: Q): Promise<{ from: string; to: string }> {
  const today = localTodayISO();
  const [row] = await q<{ first: string | null; last: string | null }>(
    `select min(doc_date)::text as first, max(doc_date)::text as last from journal_entries`,
  );
  const last = row?.last?.slice(0, 10) ?? today;
  return { from: row?.first?.slice(0, 10) ?? today, to: last > today ? last : today };
}
