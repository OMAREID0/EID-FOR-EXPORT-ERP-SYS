import { errorText, isolate } from "@/components/language";
import { SupplierField } from "@/components/form-kit";
import { usePlant } from "@/components/plant-state";
import { AppShell } from "@/components/shell";
import { Button, Card, DateInput, Field, Money, PageHead, PageStack, Select, downloadFile, todayISO } from "@/components/ui";
import { walletName, walletOptions } from "@/components/wallet-options";
import { getCenterProfit, getReport } from "@/lib/plant/api";
import { groupThousands } from "@/lib/plant/decimal";
import type { DictKey } from "@/lib/plant/i18n";
import { REPORTS, type ReportId } from "@/lib/plant/report-list";
import type { Wallet } from "@/lib/plant/types";
import { trimTrailingZeros } from "@/lib/plant/units";
import { type SheetCell, xlsxFile } from "@/lib/plant/xlsx";
import { cn } from "@/lib/utils";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";

export const Route = createFileRoute("/reports")({ component: Page });

type Report = Awaited<ReturnType<typeof getReport>>;
type Cell = Report["rows"][number][number];
type Column = Report["columns"][number];
type Range = { from: string; to: string };

function Page() {
  return (
    <AppShell>
      <Inner />
    </AppShell>
  );
}

const iso = (year: number, month: number, day: number) => new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10);

/** The usual choices of dates. An empty date has no limit. */
function usualRanges(): [DictKey, Range][] {
  const [year, month] = todayISO().split("-").map(Number) as [number, number];
  return [
    ["thisMonth", { from: iso(year, month - 1, 1), to: iso(year, month, 0) }],
    ["lastMonth", { from: iso(year, month - 2, 1), to: iso(year, month - 1, 0) }],
    ["thisYear", { from: iso(year, 0, 1), to: iso(year, 11, 31) }],
    ["allTime", { from: "", to: "" }],
  ];
}

const isNumber = (column: Column) => column.kind !== "text" && column.kind !== "date";

function Inner() {
  const { tr, lang, boot } = usePlant();
  const ranges = usualRanges();
  const [id, setId] = useState<ReportId>("profit");
  const [range, setRange] = useState<Range>(ranges[0]![1]);
  const [supplierId, setSupplierId] = useState(String(boot?.suppliers[0]?.id ?? ""));
  const [customerId, setCustomerId] = useState(String(boot?.customers[0]?.id ?? ""));
  const [wallet, setWallet] = useState<Wallet>("Vault");
  const [report, setReport] = useState<Report | null>(null);
  const info = REPORTS.find((r) => r.id === id)!;
  const partyId = info.pick === "supplier" ? Number(supplierId) : info.pick === "customer" ? Number(customerId) : null;

  useEffect(() => {
    let gone = false;
    setReport(null);
    void getReport({ data: { id, from: range.from || null, to: range.to || null, partyId, wallet } })
      .then((r) => !gone && setReport(r))
      .catch((e) => !gone && toast.error(errorText(e)));
    return () => {
      gone = true;
    };
  }, [id, range.from, range.to, partyId, wallet]);

  const name = (cell: Exclude<Cell, string | number | null>) =>
    "word" in cell ? tr(cell.word) : lang === "ar" ? cell.ar : cell.en;
  const shown = (cell: Cell, column: Column): string => {
    if (cell == null) return "";
    if (typeof cell === "object") return name(cell);
    const value = String(cell);
    if (!isNumber(column) || value === "") return value;
    if (column.kind === "money") return isolate(groupThousands(value));
    return isolate(`${groupThousands(trimTrailingZeros(value))}${column.kind === "percent" ? "%" : ""}`);
  };

  const who =
    info.pick === "supplier" ? boot?.suppliers.find((s) => s.id === partyId)?.name
    : info.pick === "customer" ? boot?.customers.find((c) => c.id === partyId)?.name
    : info.pick === "wallet" ? walletName(tr, wallet)
    : undefined;
  const when = !report ? "" : info.now ? `${tr("asOfToday")} ${isolate(todayISO())}` : info.onDay ? isolate(report.to) : isolate(`${report.from} – ${report.to}`);
  const title = [tr(info.name), who].filter(Boolean).join(" · ");

  function excel(r: Report) {
    const plain = (cell: Cell, column: Column): SheetCell =>
      cell == null ? null : typeof cell === "object" ? name(cell) : isNumber(column) && cell !== "" ? Number(cell) : cell;
    const rows = [
      [title],
      [when],
      r.columns.map((c) => tr(c.head)),
      ...r.rows.map((row) => row.map((cell, i) => plain(cell, r.columns[i]!))),
      ...(r.total ? [r.total.map((cell, i) => plain(cell, r.columns[i]!))] : []),
    ];
    const bold = [0, 2, ...r.strong.map((n) => n + 3), ...(r.total ? [rows.length - 1] : [])];
    downloadFile(
      `${title} ${when}.xlsx`.replace(/[\\/:*?"<>|]/g, " "),
      xlsxFile({
        name: tr(info.name),
        rows,
        bold,
        plain: r.columns.flatMap((c, i) => (c.kind === "text" || c.kind === "count" ? [i] : [])),
        rtl: lang === "ar",
      }),
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
  }

  const line = (row: Cell[], columns: Column[]) =>
    row.map((cell, i) => (
      <td key={i} className={isNumber(columns[i]!) ? "text-right whitespace-nowrap tabular" : columns[i]!.kind === "date" ? "whitespace-nowrap" : ""}>
        {shown(cell, columns[i]!)}
      </td>
    ));

  return (
    <PageStack>
      <PageHead title={tr("reports")}>
        <Button disabled={!report?.rows.length} onClick={() => report && excel(report)}>{tr("excelFile")}</Button>
        <Button variant="ghost" onClick={() => window.print()}>{tr("printReport")}</Button>
      </PageHead>

      <Card className="print:hidden">
        <nav className="card-grid card-grid-sm text-sm">
          {[...new Set(REPORTS.map((r) => r.area))].map((area) => (
            <div key={area}>
              <p className="nk-label mb-1">{tr(area)}</p>
              {REPORTS.filter((r) => r.area === area).map((r) => (
                <button
                  key={r.id}
                  type="button"
                  aria-current={r.id === id ? "page" : undefined}
                  className={cn("block min-h-9 w-full text-start hover:text-ink", r.id === id ? "font-medium text-accent" : "text-ink-soft")}
                  onClick={() => setId(r.id)}
                >
                  {tr(r.name)}
                </button>
              ))}
            </div>
          ))}
        </nav>
      </Card>

      {info.now && !info.pick ? null : (
        <Card className="print:hidden">
          <div className="form-grid-pack">
            {info.pick === "supplier" ? <SupplierField value={supplierId} onChange={setSupplierId} /> : null}
            {info.pick === "customer" ? (
              <Field label={tr("customer")}>
                <Select value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
                  {(boot?.customers ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </Select>
              </Field>
            ) : null}
            {info.pick === "wallet" ? (
              <Field label={tr("wallet")}>
                <Select value={wallet} onChange={(e) => setWallet(e.target.value as Wallet)}>{walletOptions(tr)}</Select>
              </Field>
            ) : null}
            {info.onDay ? null : (
              <Field label={tr("from")}>
                <DateInput value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} />
              </Field>
            )}
            <Field label={info.onDay ? tr("onDay") : tr("to")}>
              <DateInput value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} />
            </Field>
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            {ranges.map(([key, value]) => (
              <Button key={key} variant="ghost" onClick={() => setRange(value)}>{tr(key)}</Button>
            ))}
          </div>
        </Card>
      )}

      {id === "profit" ? <CenterProfit from={range.from} to={range.to} /> : null}

      <Card className="print-sheet overflow-x-auto">
        <h2 className="font-medium">{title}</h2>
        <p className="mt-1 text-sm text-ink-soft">{report ? `${when} · ${tr("amountsInEgp")}` : "…"}</p>
        {report?.notes.map((note) => <p key={note} className="mt-1 text-sm text-ink-faint">{tr(note)}</p>)}
        {report && !report.rows.length ? <p className="mt-4 text-sm text-ink-soft">{tr("nothingToShow")}</p> : null}
        {report?.rows.length ? (
          <table className="report-table mt-4 w-full text-sm">
            <thead className="text-ink-faint">
              <tr>
                {report.columns.map((c, i) => <th key={i} className={isNumber(c) ? "text-right" : "text-start"}>{tr(c.head)}</th>)}
              </tr>
            </thead>
            <tbody>
              {report.rows.map((row, i) => (
                <tr key={i} className={cn("border-t border-line", report.strong.includes(i) && "font-bold")}>{line(row, report.columns)}</tr>
              ))}
            </tbody>
            {report.total ? (
              <tfoot>
                <tr className="border-t-2 border-line font-bold">{line(report.total, report.columns)}</tr>
              </tfoot>
            ) : null}
          </table>
        ) : null}
      </Card>
    </PageStack>
  );
}

/** Costs are shown with a minus sign, so each block adds up downwards. */
function CenterProfit({ from, to }: Range) {
  const { tr } = usePlant();
  const [c, setData] = useState<Awaited<ReturnType<typeof getCenterProfit>> | null>(null);
  useEffect(() => {
    let gone = false;
    void getCenterProfit({ data: { from: from || null, to: to || null } })
      .then((d) => !gone && setData(d))
      .catch((e) => !gone && toast.error(errorText(e)));
    return () => {
      gone = true;
    };
  }, [from, to]);
  if (!c) return null;
  const minus = (v: string) => (v.startsWith("-") ? v.slice(1) : Number(v) === 0 ? v : `-${v}`);
  const blocks: [DictKey, string, boolean?][][] = [
    [
      ["handOverValue", c.factory.handOver],
      ["realCost", minus(c.factory.realCost)],
      ["factoryExpenses", minus(c.factory.expenses)],
      ["overheadCharged", c.factory.overheadCharged],
      ["factoryProfit", c.factory.profit, true],
      ["afterAdmin", c.factory.afterAdmin],
    ],
    [
      ["tradingSales", c.trading.sales],
      ["goodsAtMarket", minus(c.trading.goods)],
      ["countLosses", minus(c.trading.counts)],
      ["tradingExpenses", minus(c.trading.expenses)],
      ["tradingProfit", c.trading.profit, true],
      ["afterAdmin", c.trading.afterAdmin],
    ],
    [
      ["factoryProfit", c.factory.profit],
      ["tradingProfit", c.trading.profit],
      ["adminCosts", minus(c.admin)],
      ["internalChange", minus(c.internalChange)],
      ["companyProfit", c.company, true],
    ],
  ];
  return (
    <Card className="print-sheet">
      <h2 className="font-medium">{tr("centerProfit")}</h2>
      <div className="card-grid mt-4">
        {blocks.map((rows, i) => (
          <dl key={i} className="text-sm">
            {rows.map(([label, value, total], n) => (
              <div key={`${label}-${n}`} className={`split-row py-1 ${total ? "border-t border-line font-medium" : ""}`}>
                <dt className={total ? undefined : "text-ink-soft"}>{tr(label)}</dt>
                <dd><Money value={value} /></dd>
              </div>
            ))}
          </dl>
        ))}
      </div>
    </Card>
  );
}
