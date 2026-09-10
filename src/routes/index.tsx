import { AppShell } from "@/components/shell";
import { usePlant } from "@/components/plant-state";
import { RunningKilns } from "@/components/chamber-board";
import { Card, CardGrid, Money, PageStack, Select, Stat, WeightPair } from "@/components/ui";
import { displayMoney } from "@/lib/plant/decimal";
import { getDashboard } from "@/lib/plant/api";
import { MONTH_NAMES } from "@/lib/plant/i18n";
import { createFileRoute, Navigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

export const Route = createFileRoute("/")({ component: HomePage });

function HomePage() {
  return (
    <AppShell>
      <HomeInner />
    </AppShell>
  );
}

function HomeInner() {
  const { role, allow, boot } = usePlant();
  if (role === "SiteSupervisor" || !allow("dashboard")) {
    return <Navigate to="/chambers" />;
  }
  return <AdminHome company={boot?.company} />;
}

type PlantBootCompany = {
  legal_name?: string;
  slogan_en?: string;
  slogan_ar?: string;
} | null | undefined;

function AdminHome({ company }: { company: PlantBootCompany }) {
  const { tr, allow, lang } = usePlant();
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [data, setData] = useState<Awaited<ReturnType<typeof getDashboard>> | null>(null);

  useEffect(() => {
    void getDashboard({ data: { year, month } }).then(setData).catch((e) => toast.error(String(e.message ?? e)));
  }, [year, month]);

  const monthName = MONTH_NAMES[lang][month - 1] ?? String(month);
  const isDemoMonth = year === 2026 && month === 3;
  const revenueKey = tr("revenue");
  const costsKey = tr("periodCosts");
  const netKey = tr("net");

  const chart = useMemo(() => {
    if (!data) return [];
    const trend = data.trend ?? [];
    const rows = trend.length > 1
      ? trend.map((r) => ({
          name: MONTH_NAMES[lang][r.month - 1] ?? String(r.month),
          [revenueKey]: Number(r.revenue),
          [costsKey]: Number(r.periodCosts),
          [netKey]: r.net != null ? Number(r.net) : null,
        }))
      : [
          {
            name: monthName,
            [revenueKey]: Number(data.chart?.revenue ?? data.viewB.revenue),
            [costsKey]: Number(data.chart?.periodCosts ?? 0),
            [netKey]: data.chart?.net != null ? Number(data.chart.net) : Number(data.viewB.net ?? 0),
          },
        ];
    return rows;
  }, [data, lang, monthName, revenueKey, costsKey, netKey]);

  const slogan = lang === "ar" ? company?.slogan_ar : company?.slogan_en;

  return (
    <PageStack roomy>
      <header className="home-head">
        <div>
          <h1 className="font-display text-2xl tracking-tight sm:text-3xl">
            {company?.legal_name ?? tr("app")}
          </h1>
          {slogan ? <p className="mt-1 max-w-xl text-sm text-ink-soft">{slogan}</p> : null}
        </div>
        <div className="page-hero-period">
          <Select value={String(month)} onChange={(e) => setMonth(Number(e.target.value))} className="w-40">
            {MONTH_NAMES[lang].map((name, i) => (
              <option key={i + 1} value={i + 1}>
                {name}
              </option>
            ))}
          </Select>
          <Select value={String(year)} onChange={(e) => setYear(Number(e.target.value))} className="w-28">
            {[2026, now.getFullYear(), now.getFullYear() - 1]
              .filter((y, i, a) => a.indexOf(y) === i)
              .map((y) => (
                <option key={y} value={y}>{y}</option>
              ))}
          </Select>
          {isDemoMonth ? (
            <span className="rounded-full border border-line px-3 py-1 text-xs text-ink-soft">{tr("demoMarch")}</span>
          ) : (
            <button
              type="button"
              className="rounded-full border border-line px-3 py-1 text-xs text-ink-faint"
              onClick={() => {
                setYear(2026);
                setMonth(3);
              }}
            >
              {tr("demoMarch")}
            </button>
          )}
        </div>
      </header>

      <CardGrid min="sm">
        <Card>
          <Stat label={tr("vault")} value={data ? <Money value={data.stats?.vault} /> : "…"} />
        </Card>
        <Card>
          <Stat
            label={tr("woodOnHand")}
            value={data ? <WeightPair tons={data.stats?.woodTons} kgLabel={tr("kg")} tonLabel={tr("ton")} /> : "…"}
          />
        </Card>
        <Card>
          <Stat label={tr("bagsOnHand")} value={data ? <span className="tabular">{data.stats?.bags ?? 0}</span> : "…"} />
        </Card>
        <Card>
          <Stat label={tr("monthRevenue")} value={data ? <Money value={data.stats?.monthRevenue} /> : "…"} />
        </Card>
      </CardGrid>

      <RunningKilns />

      <div className="pnl-stack">
        <Card>
          <p className="text-xs font-medium tracking-wide text-ink-faint uppercase">{tr("viewA")}</p>
          {data ? (
            <dl className="stat-grid mt-4">
              <Stat label={tr("cashIn")} value={<Money value={data.viewA.cashIn} />} />
              <Stat label={tr("cashOut")} value={<Money value={data.viewA.cashOut} />} />
              <Stat label={tr("cashNet")} value={<Money value={data.viewA.cashNet} />} />
            </dl>
          ) : (
            <p className="mt-4 text-sm text-ink-soft">…</p>
          )}
        </Card>
        <Card>
          <p className="text-xs font-medium tracking-wide text-ink-faint uppercase">{tr("viewB")}</p>
          {data ? (
            <dl className="stat-grid mt-4">
              <Stat label={tr("revenue")} value={<Money value={data.viewB.revenue} />} />
              {allow("seeProfit") ? (
                <>
                  <Stat label={tr("cogs")} value={<Money value={data.viewB.cogs} />} />
                  <Stat label={tr("net")} value={<Money value={data.viewB.net} />} />
                </>
              ) : null}
            </dl>
          ) : (
            <p className="mt-4 text-sm text-ink-soft">…</p>
          )}
        </Card>
      </div>

      <p className="text-sm text-ink-soft">{tr("notProfitHint")}</p>

      {chart.length ? (
        <Card className="h-80" key={`${lang}-${year}-${month}`}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={chart} barGap={8} barCategoryGap="28%">
              <CartesianGrid stroke="currentColor" className="text-line" vertical={false} />
              <XAxis dataKey="name" stroke="currentColor" className="text-ink-soft" />
              <YAxis stroke="currentColor" className="text-ink-soft" />
              <Tooltip
                cursor={false}
                content={(props) => <ChartTip {...props} />}
              />
              <Legend />
              <Bar dataKey={revenueKey} name={revenueKey} fill="#3f4f3a" radius={[6, 6, 0, 0]} />
              <Bar dataKey={costsKey} name={costsKey} fill="#8a6a3a" radius={[6, 6, 0, 0]} />
              {allow("seeProfit") ? (
                <Bar dataKey={netKey} name={netKey} radius={[6, 6, 0, 0]}>
                  {chart.map((row, i) => (
                    <Cell
                      key={i}
                      fill={Number(row[netKey] ?? 0) >= 0 ? "#2f3c2c" : "#9a4a2c"}
                    />
                  ))}
                </Bar>
              ) : null}
            </BarChart>
          </ResponsiveContainer>
        </Card>
      ) : null}
    </PageStack>
  );
}

function ChartTip({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: ReadonlyArray<{ name?: unknown; value?: unknown; color?: string }>;
  label?: unknown;
}) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-[var(--radius-sm)] border border-line bg-surface px-3 py-2 text-sm shadow-[var(--shadow-card)]">
      <p className="mb-1 text-ink-soft">{String(label ?? "")}</p>
      {payload.map((p, i) => (
        <p key={i} className="tabular" style={{ color: p.color }}>
          {String(p.name ?? "")}: {displayMoney(p.value as string | number | null | undefined)}
        </p>
      ))}
    </div>
  );
}
