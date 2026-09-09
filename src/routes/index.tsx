import { AppShell } from "@/components/shell";
import { usePlant } from "@/components/plant-state";
import { Badge, Button, Card, Field, Input, Modal, Money, Select, WeightInput, WeightPair, todayISO } from "@/components/ui";
import {
  getClosePreview,
  getDashboard,
  getHomeSnapshot,
  saveBatchOutput,
  saveBatchStatus,
  saveCloseBatch,
  saveStartBatch,
} from "@/lib/plant/api";
import { locName } from "@/lib/plant/i18n";
import { kgInputToTons } from "@/lib/plant/units";
import { createFileRoute, Link } from "@tanstack/react-router";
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
    return <ChamberHome />;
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
  const [snap, setSnap] = useState<Awaited<ReturnType<typeof getHomeSnapshot>> | null>(null);

  useEffect(() => {
    void getDashboard({ data: { year, month } }).then(setData).catch((e) => toast.error(String(e.message ?? e)));
    void getHomeSnapshot().then(setSnap).catch(() => undefined);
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
                  <th>{tr("yield")}</th>
                  {allow("seeCost") ? <th>{tr("totalBatchCost")}</th> : null}
                </tr>
              </thead>
              <tbody>
                {data.chambers.map((c) => (
                  <tr key={`${c.chamber_id}-${c.output_tons}`} className="border-t border-line">
                    <td className="py-3">{c.chamber}</td>
                    <td><WeightPair tons={c.output_tons} kgLabel={tr("kg")} tonLabel={tr("ton")} /></td>
                    <td className="tabular">{Number(c.yield_percent).toFixed(2)}%</td>
                    {allow("seeCost") ? <td className="tabular">{c.total_batch_cost}</td> : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ) : null}

      {snap ? (
        <ChamberGrid
          snap={snap}
          compact
          onRefresh={async () => setSnap(await getHomeSnapshot())}
        />
      ) : null}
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

export function ChamberHome() {
  const [snap, setSnap] = useState<Awaited<ReturnType<typeof getHomeSnapshot>> | null>(null);
  useEffect(() => {
    void getHomeSnapshot().then(setSnap);
  }, []);
  if (!snap) return <p className="text-ink-soft">…</p>;
  return <ChamberGrid snap={snap} onRefresh={async () => setSnap(await getHomeSnapshot())} />;
}

function ChamberGrid({
  snap,
  compact,
  onRefresh,
}: {
  snap: Awaited<ReturnType<typeof getHomeSnapshot>>;
  compact?: boolean;
  onRefresh: () => Promise<void>;
}) {
  const { tr, lang, allow, boot, reload } = usePlant();
  const [startFor, setStartFor] = useState<number | null>(null);
  const [closeFor, setCloseFor] = useState<number | null>(null);

  return (
    <div className="space-y-6">
      {!compact ? (
        <div>
          <h1 className="font-display text-3xl">{tr("chambers")}</h1>
          <p className="text-sm text-ink-soft">{tr("todayAttendance")} — <Link to="/attendance" className="underline">{tr("attendance")}</Link></p>
        </div>
      ) : null}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {snap.chambers.map((c) => (
          <button
            key={c.id}
            type="button"
            onClick={() => {
              if (!c.batch_id && allow("startBatch") && c.status === "Available") setStartFor(c.id);
              else if (c.batch_id) setCloseFor(c.batch_id);
            }}
            className="rounded-[var(--radius-lg)] border border-line bg-surface p-4 text-start shadow-[var(--shadow-card)]"
          >
            <div className="flex items-start justify-between gap-2">
              <p className="font-display text-xl">{lang === "ar" ? c.name_ar : c.name_en}</p>
              <StatusBadge status={c.status} />
            </div>
            {c.batch_id ? (
              <p className="mt-3 text-sm text-ink-soft">
                B{c.batch_id} · {lang === "ar" ? (c.wood_type_ar ?? c.wood_type) : c.wood_type} ·{" "}
                <WeightPair tons={c.wood_tons} kgLabel={tr("kg")} tonLabel={tr("ton")} />
              </p>
            ) : (
              <p className="mt-3 text-sm text-ink-faint">{allow("startBatch") ? tr("startBatch") : "\u00a0"}</p>
            )}
            <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-bg-sunken">
              <div
                className="h-full bg-ember"
                style={{ width: c.status === "Available" ? "0%" : c.status === "Closed" ? "100%" : "55%" }}
              />
            </div>
          </button>
        ))}
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <h3 className="text-sm font-medium text-ink-soft">{tr("woodOnHand")}</h3>
          <ul className="mt-3 space-y-2 text-sm">
            {snap.wood.map((w) => (
              <li key={w.code} className="flex justify-between gap-3">
                {allow("wood") ? (
                  <Link to="/woods/$code" params={{ code: w.code }} className="underline-offset-2 hover:underline">
                    {locName(lang, w)}
                  </Link>
                ) : (
                  <span>{locName(lang, w)}</span>
                )}
                <WeightPair tons={w.tons} kgLabel={tr("kg")} tonLabel={tr("ton")} />
              </li>
            ))}
          </ul>
        </Card>
        <Card>
          <h3 className="text-sm font-medium text-ink-soft">{tr("bagsOnHand")}</h3>
          <ul className="mt-3 space-y-2 text-sm">
            {snap.bags.filter((b) => b.kg && Number(b.bags) > 0).map((b) => (
              <li key={`${b.grade}-${b.kg}`} className="flex justify-between gap-3">
                <span>{lang === "ar" ? b.grade_ar : b.grade} {b.kg}{tr("kg")}</span>
                <span className="tabular">{b.bags}</span>
              </li>
            ))}
          </ul>
        </Card>
      </div>

      <StartModal
        chamberId={startFor}
        onClose={() => setStartFor(null)}
        onSaved={async () => {
          setStartFor(null);
          await reload();
          await onRefresh();
        }}
        types={(boot?.woodTypes ?? []) as { id: number; name_en: string; name_ar: string }[]}
      />
      <BatchModal
        batchId={closeFor}
        onClose={() => setCloseFor(null)}
        onSaved={async () => {
          setCloseFor(null);
          await reload();
          await onRefresh();
        }}
      />
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const tone =
    status === "Available" ? "ok" : status === "Maintenance" ? "warn" : status === "InProgress" ? "ember" : "neutral";
  return <Badge tone={tone}>{status}</Badge>;
}

function StartModal({
  chamberId,
  onClose,
  onSaved,
  types,
}: {
  chamberId: number | null;
  onClose: () => void;
  onSaved: () => void;
  types: { id: number; name_en: string; name_ar: string }[];
}) {
  const { tr, lang } = usePlant();
  const [woodTypeId, setWoodTypeId] = useState<number>(types[0]?.id ?? 1);
  const [weight, setWeight] = useState("10000");
  const [date, setDate] = useState(todayISO());
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (types[0]) setWoodTypeId(types[0].id);
  }, [types, chamberId]);
  return (
    <Modal open={chamberId != null} onOpenChange={(o) => !o && onClose()} title={tr("startBatch")}>
      <form
        className="space-y-3"
        onSubmit={async (e) => {
          e.preventDefault();
          if (chamberId == null) return;
          setBusy(true);
          try {
            await saveStartBatch({
              data: {
                chamberId,
                woodTypeId,
                woodConsumedTons: kgInputToTons(weight),
                startDocDate: date,
              },
            });
            toast.success(tr("success"));
            onSaved();
          } catch (err) {
            toast.error(err instanceof Error ? err.message : "Error");
          } finally {
            setBusy(false);
          }
        }}
      >
        <Field label={tr("woodType")}>
          <Select value={String(woodTypeId)} onChange={(e) => setWoodTypeId(Number(e.target.value))}>
            {types.map((t) => (
              <option key={t.id} value={t.id}>{locName(lang, t)}</option>
            ))}
          </Select>
        </Field>
        <WeightInput
          label={tr("consumeTons")}
          value={weight}
          onChange={setWeight}
        />
        <Field label={tr("docDate")}>
          <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>{tr("cancel")}</Button>
          <Button type="submit" disabled={busy}>{tr("confirm")}</Button>
        </div>
      </form>
    </Modal>
  );
}

const FLOW = ["Loading", "InProgress", "Cooling", "Unloading"] as const;

function BatchModal({
  batchId,
  onClose,
  onSaved,
}: {
  batchId: number | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { tr, allow, boot, lang } = usePlant();
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof getClosePreview>> | null>(null);
  const [bags, setBags] = useState("150");
  const bagTypes = boot?.bagTypes ?? [];
  const [bagTypeId, setBagTypeId] = useState<number>(bagTypes[0]?.id ?? 0);
  const [kg, setKg] = useState("20.000");
  const [gradeId, setGradeId] = useState(1);
  const [date, setDate] = useState(todayISO());
  const [accept, setAccept] = useState(false);

  useEffect(() => {
    if (batchId == null) return;
    void getClosePreview({ data: { batchId } }).then((p) => {
      setPreview(p);
      if (p.totalBags) setBags(String(p.totalBags));
      if (p.bagWeightKg) {
        setKg(String(p.bagWeightKg));
        const match = bagTypes.find((b) => String(b.weight_kg) === String(p.bagWeightKg));
        if (match) setBagTypeId(match.id);
      }
    });
  }, [batchId, bagTypes]);

  const status = preview?.batch.status;

  return (
    <Modal open={batchId != null} onOpenChange={(o) => !o && onClose()} title={`${tr("chamber")} B${batchId ?? ""}`}>
      {preview ? (
        <div className="space-y-4 text-sm">
          <p>{tr("layers")}</p>
          <ul className="space-y-1 rounded-[var(--radius-md)] bg-bg-sunken p-3">
            {preview.layers.map((l) => (
              <li key={l.lotId} className="flex justify-between">
                <span>Lot {l.lotId} · <WeightPair tons={l.takeTons} kgLabel={tr("kg")} tonLabel={tr("ton")} /></span>
                <Money value={l.layerCost} hide={!allow("seeCost")} />
              </li>
            ))}
          </ul>
          <div className="grid grid-cols-2 gap-2">
            <div>{tr("fifoWood")}: <Money value={preview.fifoWoodCost} hide={!allow("seeCost")} /></div>
            <div>{tr("directCosts")}: <Money value={preview.totalDirectCost} hide={!allow("seeCost")} /></div>
            <div>{tr("yield")}: {preview.yieldPercent}%</div>
            <div>{tr("costPerBag")}: {allow("seeCost") ? preview.costPerBag : "—"}</div>
          </div>
          {status && status !== "Closed" ? (
            <div className="flex flex-wrap gap-2">
              {FLOW.map((st, i) => {
                const cur = FLOW.indexOf(status as (typeof FLOW)[number]);
                if (i !== cur + 1) return null;
                return (
                  <Button
                    key={st}
                    type="button"
                    variant="ghost"
                    onClick={async () => {
                      if (batchId == null) return;
                      try {
                        await saveBatchStatus({ data: { batchId, status: st } });
                        toast.success(tr("success"));
                        onSaved();
                      } catch (e) {
                        toast.error(e instanceof Error ? e.message : "Error");
                      }
                    }}
                  >
                    {tr("nextStatus")}: {st}
                  </Button>
                );
              })}
            </div>
          ) : null}

          {status === "Unloading" || status === "Cooling" || status === "InProgress" ? (
            <form
              className="space-y-3"
              onSubmit={async (e) => {
                e.preventDefault();
                if (batchId == null) return;
                try {
                  await saveBatchOutput({
                    data: {
                      batchId,
                      totalBags: Number(bags),
                      bagWeightKg: kg,
                      charcoalGradeId: gradeId,
                      endDocDate: date,
                    },
                  });
                  if (status === "Unloading") {
                    await saveCloseBatch({
                      data: { batchId, endDocDate: date, acceptAbnormalYield: accept },
                    });
                  }
                  toast.success(tr("success"));
                  onSaved();
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : "Error");
                }
              }}
            >
              <Field label={tr("bags")}>
                <Input value={bags} onChange={(e) => setBags(e.target.value)} />
              </Field>
              <Field label={tr("bagType")}>
                <Select
                  value={String(bagTypeId || kg)}
                  onChange={(e) => {
                    const id = Number(e.target.value);
                    setBagTypeId(id);
                    const bt = bagTypes.find((b) => b.id === id);
                    if (bt) setKg(String(bt.weight_kg));
                    else setKg(e.target.value);
                  }}
                >
                  {bagTypes.length
                    ? bagTypes.map((b) => (
                        <option key={b.id} value={b.id}>
                          {locName(lang, b)} · {b.weight_kg} {tr("kg")}
                        </option>
                      ))
                    : (boot?.bags ?? []).map((b) => (
                        <option key={b.id} value={String(b.kg)}>{String(b.kg)} {tr("kg")}</option>
                      ))}
                </Select>
              </Field>
              <Field label={tr("grade")}>
                <Select value={String(gradeId)} onChange={(e) => setGradeId(Number(e.target.value))}>
                  {(boot?.grades ?? []).map((g) => (
                    <option key={g.id} value={g.id}>{locName(lang, g)}</option>
                  ))}
                </Select>
              </Field>
              <Field label={tr("docDate")}>
                <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
              </Field>
              {allow("seeProfit") ? (
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={accept} onChange={(e) => setAccept(e.target.checked)} />
                  {tr("abnormalYield")}
                </label>
              ) : null}
              <p className="text-ink-soft">{tr("inventoryIncrease")}: <Money value={preview.charcoalValue} hide={!allow("seeCost")} /></p>
              <Button type="submit">{status === "Unloading" ? tr("closeBatch") : tr("unload")}</Button>
            </form>
          ) : null}
        </div>
      ) : (
        <p>…</p>
      )}
    </Modal>
  );
}
