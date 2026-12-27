import { AppShell } from "@/components/shell";
import { usePlant } from "@/components/plant-state";
import { RunningKilns } from "@/components/chamber-board";
import { Card, CardGrid, Money, PageStack, Select, Stat, WeightPair } from "@/components/ui";
import { PerformanceBoard } from "@/components/performance-board";
import { getDashboard, getVisibility } from "@/lib/plant/api";
import { MONTH_NAMES } from "@/lib/plant/i18n";
import { weightLabel } from "@/lib/plant/units";
import { createFileRoute, Navigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";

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
  const currentYear = now.getFullYear();
  const years = [currentYear - 2, currentYear - 1, currentYear];
  const [year, setYear] = useState(currentYear);
  const [month, setMonth] = useState<number | null>(null);
  const [data, setData] = useState<Awaited<ReturnType<typeof getDashboard>> | null>(null);
  const [watch, setWatch] = useState<Awaited<ReturnType<typeof getVisibility>> | null>(null);

  useEffect(() => {
    void getDashboard({ data: { year, month, seriesYear: year } })
      .then(setData)
      .catch((e) => toast.error(String(e.message ?? e)));
  }, [year, month]);
  useEffect(() => {
    void getVisibility().then(setWatch).catch(() => setWatch(null));
  }, []);

  const slogan = company?.slogan_en;

  return (
    <PageStack>
      <header className="home-mast">
        <h1 className="home-mast-title">{company?.legal_name ?? tr("app")}</h1>
        {slogan ? <p className="home-mast-slogan">{slogan}</p> : null}
        <div className="page-hero-period">
          <Select value={String(year)} onChange={(e) => { setYear(Number(e.target.value)); setMonth(null); }} className="home-year">
            {years.map((item) => (
              <option key={item} value={item}>{item}</option>
            ))}
          </Select>
          <Select
            className={month != null ? "perf-month is-on" : "perf-month"}
            value={month == null ? "" : String(month)}
            onChange={(e) => setMonth(e.target.value === "" ? null : Number(e.target.value))}
          >
            <option value="">All time</option>
            {MONTH_NAMES[lang].map((name, i) => (
              <option key={name} value={i + 1}>{name}</option>
            ))}
          </Select>
        </div>
      </header>

      <CardGrid className="sm:grid-cols-3">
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
          <Stat
            label={tr("charcoalOnHand")}
            value={data ? <WeightPair tons={data.stats?.charcoalTons} kgLabel={tr("kg")} tonLabel={tr("ton")} /> : "…"}
          />
        </Card>
        <Card>
          <Stat label={tr("customersOwe")} value={data ? <Money value={data.stats?.customersOwe} /> : "…"} />
        </Card>
        <Card>
          <Stat label={tr("suppliersOwed")} value={data ? <Money value={data.stats?.suppliersOwed} /> : "…"} />
        </Card>
        <Card>
          <Stat label={tr("workersOwed")} value={data ? <Money value={data.stats?.workersOwed} /> : "…"} />
        </Card>
      </CardGrid>

      {watch ? (
        <Card>
          <h2 className="font-medium">{tr("alerts")}</h2>
          {allow("seeMoney") && watch.uninvested ? (
            <p className="mt-2 text-sm">{tr("uninvested")}: {watch.uninvested} EGP{watch.idleCash ? " · idle" : ""}</p>
          ) : null}
          {watch.lowWood.length === 0 && watch.lowYield.length === 0 ? (
            <p className="mt-2 text-sm text-ink-soft">{tr("noAlerts")}</p>
          ) : null}
          {watch.lowWood.map((row) => (
            <p key={row.code} className="mt-1 text-sm">{tr("lowWood")}: {lang === "ar" ? row.name_ar : row.name_en} {weightLabel(row.tons, "ton", tr("kg"), tr("ton"))}</p>
          ))}
          {watch.lowYield.map((row) => (
            <p key={row.id} className="mt-1 text-sm">{tr("lowYield")}: kiln {row.chamber_id} · {row.yield_percent}%</p>
          ))}
          {watch.wood.filter((row) => Number(row.tons) > 0).map((row) => (
            <p key={`${row.code}-${row.stage}`} className="mt-1 text-xs text-ink-soft">
              {lang === "ar" ? row.name_ar : row.name_en} · {row.stage} · {weightLabel(row.tons, "ton", tr("kg"), tr("ton"))}
            </p>
          ))}
        </Card>
      ) : null}

      <RunningKilns />

      <PerformanceBoard
        year={year}
        month={month}
        onMonth={setMonth}
        series={data?.performance}
        seeProfit={allow("seeProfit")}
      />
    </PageStack>
  );
}
