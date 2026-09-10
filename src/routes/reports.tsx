import { AppShell } from "@/components/shell";
import { usePlant } from "@/components/plant-state";
import { Button, Card, Field, PageHead, PageStack, Select } from "@/components/ui";
import { getDashboard, monthReportCsv, partyLedgerCsv } from "@/lib/plant/api";
import { MONTH_NAMES } from "@/lib/plant/i18n";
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
        <p className="text-sm text-ink-soft">{tr("notProfitHint")}</p>
        <div className="page-actions print:hidden">
          <Button onClick={() => void monthCsv()}>{tr("reportMonth")} — {tr("csv")}</Button>
          <Button variant="ghost" onClick={() => void party("supplier")}>{tr("supplierLedger")}</Button>
          <Button variant="ghost" onClick={() => void party("customer")}>{tr("customerLedger")}</Button>
        </div>
      </Card>
    </PageStack>
  );
}
