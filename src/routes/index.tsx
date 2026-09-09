import { AppShell } from "@/components/shell";
import { usePlant } from "@/components/plant-state";
import { ChamberBoard } from "@/components/chamber-board";
import { Card, Select, WeightPair } from "@/components/ui";
import { getDashboard } from "@/lib/plant/api";
import { createFileRoute, Navigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  Bar,
  BarChart,
  CartesianGrid,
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
  const [year, setYear] = useState(2026);
  const [month, setMonth] = useState(3);
  const [data, setData] = useState<Awaited<ReturnType<typeof getDashboard>> | null>(null);

  useEffect(() => {
    void getDashboard({ data: { year, month } }).then(setData).catch((e) => toast.error(String(e.message ?? e)));
  }, [year, month]);

  const chart = useMemo(() => {
    if (!data || !allow("seeProfit")) return [];
    return [
      { name: tr("revenue"), v: Number(data.viewB.revenue) },
      { name: tr("cogs") + "+", v: Number(data.viewB.cogs) + Number(data.viewB.periodLabor) + Number(data.viewB.periodExpenses) },
      { name: tr("net"), v: Number(data.viewB.net) },
    ];
  }, [data, allow, tr]);

  const slogan = lang === "ar" ? company?.slogan_ar : company?.slogan_en;

  return (
    <div className="space-y-10">
      <header className="space-y-6 pt-4">
        <div className="text-center">
          <h1 className="font-display text-4xl tracking-tight sm:text-5xl">
            {company?.legal_name ?? tr("app")}
          </h1>
          {slogan ? (
            <p className="mx-auto mt-3 max-w-xl text-sm text-ink-soft sm:text-base">{slogan}</p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center justify-center gap-3">
          <Select value={String(month)} onChange={(e) => setMonth(Number(e.target.value))} className="w-24">
            {Array.from({ length: 12 }, (_, i) => (
              <option key={i + 1} value={i + 1}>
                {i + 1}
              </option>
            ))}
          </Select>
          <Select value={String(year)} onChange={(e) => setYear(Number(e.target.value))} className="w-28">
            {[2026, now.getFullYear()].filter((y, i, a) => a.indexOf(y) === i).map((y) => (
              <option key={y} value={y}>{y}</option>
            ))}
          </Select>
        </div>
        <p className="text-center text-xs text-ink-faint">{tr("demoPinned")}</p>
      </header>

      <div className="grid gap-6 md:grid-cols-2">
          <Card>
            <p className="text-xs font-medium tracking-wide text-ink-faint uppercase">{tr("viewA")}</p>
            {data ? (
              <dl className="mt-4 grid grid-cols-3 gap-3">
                <Stat label={tr("cashIn")} value={data.viewA.cashIn} />
                <Stat label={tr("cashOut")} value={data.viewA.cashOut} />
                <Stat label={tr("cashNet")} value={data.viewA.cashNet} />
              </dl>
            ) : (
              <p className="mt-4 text-sm text-ink-soft">Cash in 15,000.00 − out 11,000.00…</p>
            )}
          </Card>
          <Card>
            <p className="text-xs font-medium tracking-wide text-ink-faint uppercase">{tr("viewB")}</p>
            {data ? (
              <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
                <Stat label={tr("revenue")} value={data.viewB.revenue} />
                {allow("seeProfit") ? (
                  <>
                    <Stat label={tr("cogs")} value={data.viewB.cogs ?? "—"} />
                    <Stat label={tr("net")} value={data.viewB.net ?? "—"} />
                  </>
                ) : (
                  <Stat label={tr("revenue")} value={data.viewB.revenue} />
                )}
              </dl>
            ) : (
              <p className="mt-4 text-sm text-ink-soft">Inventory-adjusted month…</p>
            )}
          </Card>
        </div>

      <p className="text-sm text-ink-soft">{tr("notProfitHint")}</p>

      {allow("seeProfit") && chart.length ? (
        <Card className="h-72" key={`${lang}-${year}-${month}`}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={chart}>
              <CartesianGrid stroke="currentColor" className="text-line" vertical={false} />
              <XAxis dataKey="name" stroke="currentColor" className="text-ink-soft" />
              <YAxis stroke="currentColor" className="text-ink-soft" />
              <Tooltip cursor={false} />
              <Legend />
              <Bar dataKey="v" name="EGP" fill="var(--color-accent)" radius={[6, 6, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </Card>
      ) : null}

      {data?.chambers?.length ? (
        <Card>
          <h2 className="font-display text-xl">{tr("chambers")}</h2>
          <p className="mt-1 text-sm text-ink-soft">{tr("closedMonth")}</p>
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-ink-faint">
                <tr>
                  <th className="py-2">{tr("chamber")}</th>
                  <th>{tr("weight")}</th>
                  <th>{tr("bags")}</th>
                  {allow("seeCost") ? <th>{tr("totalBatchCost")}</th> : null}
                </tr>
              </thead>
              <tbody>
                {data.chambers.map((c) => (
                  <tr key={`${c.chamber_id}-${c.output_tons}`} className="border-t border-line">
                    <td className="py-3">{c.chamber}</td>
                    <td><WeightPair tons={c.output_tons} kgLabel={tr("kg")} tonLabel={tr("ton")} /></td>
                    <td className="tabular">{c.bags}</td>
                    {allow("seeCost") ? <td className="tabular">{c.total_batch_cost}</td> : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ) : null}

      <ChamberBoard compact />
    </div>
  );
}

function groupMoney(value: string) {
  if (value === "—" || !/^-?\d+(\.\d+)?$/.test(value)) return value;
  const neg = value.startsWith("-");
  const raw = neg ? value.slice(1) : value;
  const [w, f] = raw.split(".");
  const g = w.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${neg ? "-" : ""}${g}${f != null ? `.${f}` : ""}`;
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-ink-faint">{label}</dt>
      <dd className="font-display text-2xl tabular tracking-tight">{groupMoney(value)}</dd>
    </div>
  );
}
