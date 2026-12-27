import { AppShell } from "@/components/shell";
import { usePlant } from "@/components/plant-state";
import { Button, Card, Field, Money, PageHead, PageStack, Select } from "@/components/ui";
import { getCenterProfit, getDashboard, monthReportCsv, partyLedgerCsv } from "@/lib/plant/api";
import { MONTH_NAMES, type DictKey } from "@/lib/plant/i18n";
import { displayMoney } from "@/lib/plant/decimal";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";

export const Route = createFileRoute("/reports")({ component: Page });

function Page() {
  return (
    <AppShell>
      <Inner />
    </AppShell>
  );
}

function Inner() {
  const { tr, lang, allow } = usePlant();
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [data, setData] = useState<Awaited<ReturnType<typeof getDashboard>> | null>(null);

  const [centers, setCenters] = useState<Awaited<ReturnType<typeof getCenterProfit>> | null>(null);
  const seeProfit = allow("seeProfit");

  useEffect(() => {
    if (!seeProfit) return;
    void getCenterProfit({ data: { year, month } }).then(setCenters).catch((e) => toast.error(String(e.message ?? e)));
  }, [year, month, seeProfit]);

  useEffect(() => {
    void getDashboard({ data: { year, month } }).then(setData).catch((e) => toast.error(String(e.message ?? e)));
  }, [year, month]);

  async function monthCsv() {
    try {
      const r = await monthReportCsv({ data: { year, month } });
      const { downloadText } = await import("@/components/ui");
      downloadText(r.fileName, r.csv);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Error");
    }
  }
  async function party(kind: "supplier" | "customer") {
    try {
      const r = await partyLedgerCsv({ data: { kind } });
      const { downloadText } = await import("@/components/ui");
      downloadText(r.fileName, r.csv);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Error");
    }
  }
  return (
    <PageStack>
      <PageHead title={tr("reports")}>
        <Button variant="ghost" onClick={() => window.print()}>{tr("printReport")}</Button>
      </PageHead>
      <Card className="form-stack print-sheet">
        <div className="form-grid-pack">
          <Field label={tr("month")}>
            <Select value={String(month)} onChange={(e) => setMonth(Number(e.target.value))}>
              {MONTH_NAMES[lang].map((name, i) => (
                <option key={i + 1} value={i + 1}>{name}</option>
              ))}
            </Select>
          </Field>
          <Field label={tr("year")}>
            <Select value={String(year)} onChange={(e) => setYear(Number(e.target.value))}>
              {[2026, now.getFullYear(), now.getFullYear() - 1]
                .filter((y, i, a) => a.indexOf(y) === i)
                .map((y) => (
                  <option key={y} value={y}>{y}</option>
                ))}
            </Select>
          </Field>
        </div>
        {data ? (
          <dl className="stat-grid">
            <div>
              <dt className="text-xs text-ink-faint">{tr("cashIn")}</dt>
              <dd className="font-display text-xl">{displayMoney(data.viewA.cashIn)}</dd>
            </div>
            <div>
              <dt className="text-xs text-ink-faint">{tr("cashOut")}</dt>
              <dd className="font-display text-xl">{displayMoney(data.viewA.cashOut)}</dd>
            </div>
            <div>
              <dt className="text-xs text-ink-faint">{tr("cashNet")}</dt>
              <dd className="font-display text-xl">{displayMoney(data.viewA.cashNet)}</dd>
            </div>
            <div>
              <dt className="text-xs text-ink-faint">{tr("revenue")}</dt>
              <dd className="font-display text-xl">{displayMoney(data.viewB.revenue)}</dd>
            </div>
            {allow("seeProfit") ? (
              <div>
                <dt className="text-xs text-ink-faint">{tr("net")}</dt>
                <dd className="font-display text-xl">{displayMoney(data.viewB.net)}</dd>
              </div>
            ) : null}
          </dl>
        ) : null}
        <div className="page-actions print:hidden">
          <Button onClick={() => void monthCsv()}>{tr("reportMonth")} — {tr("csv")}</Button>
          <Button variant="ghost" onClick={() => void party("supplier")}>{tr("supplierLedger")}</Button>
          <Button variant="ghost" onClick={() => void party("customer")}>{tr("customerLedger")}</Button>
        </div>
      </Card>
      {centers ? <CenterProfit data={centers} /> : null}
    </PageStack>
  );
}

type Centers = Awaited<ReturnType<typeof getCenterProfit>>;

/** Costs are shown with a minus sign, so each block adds up downwards. */
function CenterProfit({ data: c }: { data: Centers }) {
  const { tr } = usePlant();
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
