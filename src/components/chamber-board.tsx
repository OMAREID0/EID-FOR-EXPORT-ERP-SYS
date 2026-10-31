import { usePlant } from "@/components/plant-state";
import {
  Badge,
  Button,
  Card,
  CardGrid,
  DateInput,
  Field,
  Input,
  Modal,
  Money,
  PageHead,
  PageStack,
  Select,
  WeightInput,
  WeightPair,
  confirmAction,
  todayISO,
} from "@/components/ui";
import {
  getClosePreview,
  getHomeSnapshot,
  getWoodTakePreview,
  saveDirectCost,
  saveFinishBatch,
  saveStartBatch,
} from "@/lib/plant/api";
import { costPerBag6, formatRate6, parseCents } from "@/lib/plant/decimal";
import { chamberLabel, locName } from "@/lib/plant/i18n";
import { formatWeightFromKg, kgInputToTons, weightLabel } from "@/lib/plant/units";
import { Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

type Snap = Awaited<ReturnType<typeof getHomeSnapshot>>;
type ChamberRow = Snap["chambers"][number];

export function ChamberBoard() {
  const [snap, setSnap] = useState<Snap | null>(null);
  async function refresh() {
    setSnap(await getHomeSnapshot());
  }
  useEffect(() => {
    void refresh().catch((e) => toast.error(String(e.message ?? e)));
  }, []);
  if (!snap) return <p className="text-sm text-ink-soft">…</p>;
  return <Board snap={snap} onRefresh={refresh} />;
}

function daysRunning(start: string | null | undefined) {
  if (!start) return 0;
  const a = Date.parse(`${String(start).slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(a)) return 0;
  return Math.max(0, Math.floor((Date.now() - a) / 86_400_000));
}

function Board({
  snap,
  onRefresh,
}: {
  snap: Snap;
  onRefresh: () => Promise<void>;
}) {
  const { tr, lang, allow, boot, reload } = usePlant();
  const [startFor, setStartFor] = useState<number | null>(null);
  const [runFor, setRunFor] = useState<number | null>(null);
  const line1 = snap.chambers.filter((c) => c.id <= 4);
  const line2 = snap.chambers.filter((c) => c.id > 4);

  return (
    <PageStack>
      <PageHead
        title={tr("chambers")}
        sub={`${tr("startBatch")} → ${tr("addExpense")} → ${tr("finishChamber")}`}
      />
      <KilnLine
        title={tr("line1")}
        chambers={line1}
        onStart={setStartFor}
        onOpen={setRunFor}
      />
      <KilnLine
        title={tr("line2")}
        chambers={line2}
        onStart={setStartFor}
        onOpen={setRunFor}
      />
      <CardGrid>
        <Card>
          <h3 className="text-sm font-medium text-ink-soft">{tr("woodOnHand")}</h3>
          <ul className="form-stack mt-4 text-sm">
            {snap.wood.map((w) => (
              <li key={w.code} className="split-row">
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
          <ul className="form-stack mt-4 text-sm">
            {snap.bags.filter((b) => b.kg && Number(b.bags) > 0).map((b) => {
              const w = formatWeightFromKg(b.kg);
              const unit = w.unit === "ton" ? tr("ton") : tr("kg");
              return (
                <li key={`${b.grade}-${b.kg}`} className="split-row">
                  <span>
                    {lang === "ar" ? b.grade_ar : b.grade} · {w.value} {unit} · {b.bags} {tr("bags")}
                  </span>
                </li>
              );
            })}
          </ul>
        </Card>
      </CardGrid>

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
      <RunModal
        batchId={runFor}
        onClose={() => setRunFor(null)}
        onSaved={async () => {
          setRunFor(null);
          await reload();
          await onRefresh();
        }}
      />
    </PageStack>
  );
}

function KilnLine({
  title,
  chambers,
  onStart,
  onOpen,
}: {
  title: string;
  chambers: ChamberRow[];
  onStart: (id: number) => void;
  onOpen: (batchId: number) => void;
}) {
  return (
    <section className="kiln-line">
      <h2 className="kiln-line-title">{title}</h2>
      <div className="kiln-line-grid">
        {chambers.map((c) => (
          <ChamberCard key={c.id} chamber={c} onStart={onStart} onOpen={onOpen} />
        ))}
      </div>
    </section>
  );
}

function ChamberCard({
  chamber: c,
  onStart,
  onOpen,
}: {
  chamber: ChamberRow;
  onStart: (id: number) => void;
  onOpen: (batchId: number) => void;
}) {
  const { tr, lang, allow } = usePlant();
  const running = Boolean(c.batch_id);
  const maint = !running && c.status === "Maintenance";
  const display = running ? "Running" : maint ? "Maintenance" : "Available";
  const start = c.start_doc_date ? String(c.start_doc_date).slice(0, 10) : null;
  const runDays = daysRunning(start);

  return (
    <article className="kiln-card">
      <p className="chamber-title font-display text-xl">{chamberLabel(lang, c.id)}</p>
      <StatusBadge status={display} running={running} />
      {running && allow("closeBatch") ? (
        <Button type="button" className="kiln-card-btn" onClick={() => onOpen(c.batch_id!)}>
          {tr("open")}
        </Button>
      ) : null}
      {!running && !maint && allow("startBatch") ? (
        <Button type="button" className="kiln-card-btn" onClick={() => onStart(c.id)}>
          {tr("start")}
        </Button>
      ) : null}
      {running && start ? (
        <p className="text-xs text-ink-soft">
          {tr("startDate")} {start} · {runDays} {tr("daysRunning")}
        </p>
      ) : null}
    </article>
  );
}

function StatusBadge({ status, running }: { status: string; running?: boolean }) {
  const tone = running ? "ember" : status === "Available" ? "ok" : status === "Maintenance" ? "warn" : "neutral";
  const { tr } = usePlant();
  const label =
    running || status === "Running"
      ? tr("running")
      : status === "Available"
        ? tr("available")
        : status === "Maintenance"
          ? tr("maintenance")
          : status;
  return <Badge tone={tone}>{label}</Badge>;
}

export function RunningKilns() {
  const { tr, lang } = usePlant();
  const [snap, setSnap] = useState<Snap | null>(null);
  useEffect(() => {
    void getHomeSnapshot()
      .then(setSnap)
      .catch((e) => toast.error(String(e.message ?? e)));
  }, []);
  const running = (snap?.chambers ?? []).filter((c) => c.batch_id);
  return (
    <Card>
      <h2 className="font-display text-xl tracking-tight">{tr("onTheFire")}</h2>
      {!snap ? (
        <p className="mt-3 text-sm text-ink-soft">…</p>
      ) : running.length === 0 ? (
        <p className="mt-3 text-sm text-ink-soft">
          {tr("noChambersRunning")}{" "}
          <Link to="/chambers" className="underline-offset-2 hover:underline">
            {tr("chambers")}
          </Link>
        </p>
      ) : (
        <ul className="form-stack mt-4 text-sm">
          {running.map((c) => {
            const start = c.start_doc_date ? String(c.start_doc_date).slice(0, 10) : "";
            const wood = lang === "ar" ? (c.wood_type_ar ?? c.wood_type) : c.wood_type;
            return (
              <li key={c.id}>
                <Link to="/chambers" className="split-row underline-offset-2 hover:underline">
                  <span>
                    {chamberLabel(lang, c.id)}
                    {wood ? ` · ${wood}` : ""}
                  </span>
                  <span className="text-ink-soft">
                    {start}
                    {start ? ` · ${daysRunning(start)} ${tr("daysRunning")}` : ""}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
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
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof getWoodTakePreview>> | null>(null);
  useEffect(() => {
    if (types[0]) setWoodTypeId(types[0].id);
  }, [types, chamberId]);
  useEffect(() => {
    if (chamberId == null) return;
    let cancelled = false;
    const tons = (() => {
      try {
        return kgInputToTons(weight);
      } catch {
        return "";
      }
    })();
    if (!tons || !woodTypeId) {
      setPreview(null);
      return;
    }
    void getWoodTakePreview({ data: { woodTypeId, woodConsumedTons: tons, asOfDate: date } })
      .then((p) => {
        if (!cancelled) setPreview(p);
      })
      .catch(() => {
        if (!cancelled) setPreview(null);
      });
    return () => {
      cancelled = true;
    };
  }, [chamberId, woodTypeId, weight, date]);
  return (
    <Modal open={chamberId != null} onOpenChange={(o) => !o && onClose()} title={tr("startBatch")}>
      <form
        className="form-grid"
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
        <WeightInput label={tr("consumeTons")} value={weight} onChange={setWeight} />
        <Field label={tr("docDate")}>
          <DateInput value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        {preview?.takes?.length ? (
          <div className="span-all text-sm text-ink-soft">
            <p className="font-medium text-ink">{tr("issuePreview")}</p>
            <ul className="mt-1 space-y-1">
              {preview.takes.map((t) => (
                <li key={t.lotId}>
                  Lot {t.lotId} · {tr("cutDate")} {t.cutDate} · {t.ageLabel} ·{" "}
                  <WeightPair tons={t.takeTons} kgLabel={tr("kg")} tonLabel={tr("ton")} />
                </li>
              ))}
            </ul>
          </div>
        ) : preview && preview.ok === false ? (
          <p className="span-all text-sm text-danger">{preview.error}</p>
        ) : null}
        <div className="form-actions">
          <Button type="button" variant="ghost" onClick={onClose}>{tr("cancel")}</Button>
          <Button type="submit" disabled={busy}>{tr("confirm")}</Button>
        </div>
      </form>
    </Modal>
  );
}

function RunModal({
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
  const bagTypes = boot?.bagTypes ?? [];
  const grades = boot?.grades ?? [];
  const [bags, setBags] = useState("150");
  const [bagTypeId, setBagTypeId] = useState<number>(bagTypes[0]?.id ?? 0);
  const [gradeId, setGradeId] = useState<number>(grades[0]?.id ?? 0);
  const [date, setDate] = useState(todayISO());
  const [expAmt, setExpAmt] = useState("");
  const [expDesc, setExpDesc] = useState("");
  const [catId, setCatId] = useState<number>(boot?.categories?.[0]?.id ?? 0);
  const [pay, setPay] = useState<"CashVault" | "Bank" | "CreditOnAccount">("CashVault");
  const [supplierId, setSupplierId] = useState<number>(boot?.suppliers?.[0]?.id ?? 0);
  const [busy, setBusy] = useState(false);
  const showMoney = allow("seeCost") || allow("seeMoney");

  async function load() {
    if (batchId == null) return;
    const p = await getClosePreview({ data: { batchId } });
    setPreview(p);
  }

  useEffect(() => {
    if (batchId == null) {
      setPreview(null);
      return;
    }
    void load().catch((e) => toast.error(String(e.message ?? e)));
  }, [batchId]);

  useEffect(() => {
    if (batchId == null) return;
    const list = boot?.bagTypes ?? [];
    const bt = list.find((b) => b.id === bagTypeId) ?? list[0];
    if (bt) setBagTypeId(bt.id);
    if (grades[0] && !gradeId) setGradeId(grades[0].id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batchId]);

  const closed = preview?.batch.status === "Closed";
  const bagCount = Number(bags);
  const costPreview = useMemo(() => {
    if (!showMoney || !preview?.fifoWoodCost || !preview.totalDirectCost) return null;
    if (!Number.isInteger(bagCount) || bagCount < 1) return null;
    try {
      const wood = parseCents(String(preview.fifoWoodCost));
      const other = parseCents(String(preview.totalDirectCost));
      const total = wood + other;
      return {
        wood: preview.fifoWoodCost,
        other: preview.totalDirectCost,
        total: preview.totalBatchCost,
        bags: bagCount,
        costPerBag: formatRate6(costPerBag6(total, bagCount)),
      };
    } catch {
      return null;
    }
  }, [showMoney, preview, bagCount]);

  return (
    <Modal open={batchId != null} onOpenChange={(o) => !o && onClose()} title={`${tr("chamber")} B${batchId ?? ""}`}>
      {preview ? (
        <div className="form-stack">
          <div className="rounded-[var(--radius-md)] bg-bg-sunken p-4">
            <p className="text-ink-soft">{tr("consumeTons")}</p>
            <p className="mt-1 font-display text-xl">
              <WeightPair tons={preview.batch.wood_consumed_tons} kgLabel={tr("kg")} tonLabel={tr("ton")} />
            </p>
          </div>

          <div>
            <h3 className="font-medium">{tr("expenses")}</h3>
            <ul className="form-stack mt-3">
              {(preview.costs ?? []).length ? (
                preview.costs.map((c, i) => (
                  <li key={i} className="split-row border-t border-line py-2 first:border-t-0">
                    <span>{c.description || tr("expenses")}</span>
                    <Money value={c.amount} hide={!showMoney} />
                  </li>
                ))
              ) : (
                <li className="text-ink-faint">{tr("addExpense")}</li>
              )}
            </ul>
            {!closed && allow("expenses") ? (
              <form
                className="form-grid mt-4"
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (batchId == null) return;
                  if (pay === "CreditOnAccount" && !supplierId) {
                    toast.error(tr("supplierRequired"));
                    return;
                  }
                  try {
                    await saveDirectCost({
                      data: {
                        batchId,
                        categoryId: catId,
                        amount: expAmt,
                        paymentMethod: pay,
                        docDate: date,
                        description: expDesc,
                        supplierId: pay === "CreditOnAccount" ? supplierId : null,
                      },
                    });
                    toast.success(tr("success"));
                    setExpAmt("");
                    setExpDesc("");
                    await load();
                  } catch (err) {
                    toast.error(err instanceof Error ? err.message : "Error");
                  }
                }}
              >
                <Field label={tr("category")}>
                  <Select value={String(catId)} onChange={(e) => setCatId(Number(e.target.value))}>
                    {(boot?.categories ?? []).map((c) => (
                      <option key={c.id} value={c.id}>{lang === "ar" ? c.name_ar : c.name_en}</option>
                    ))}
                  </Select>
                </Field>
                <Field label={tr("amount")}>
                  <Input value={expAmt} onChange={(e) => setExpAmt(e.target.value)} inputMode="decimal" required />
                </Field>
                <Field label={tr("paymentMethod")}>
                  <Select value={pay} onChange={(e) => setPay(e.target.value as typeof pay)}>
                    <option value="CashVault">{tr("cashVault")}</option>
                    <option value="Bank">{tr("bank")}</option>
                    <option value="CreditOnAccount">{tr("credit")}</option>
                  </Select>
                </Field>
                {pay === "CreditOnAccount" ? (
                  <Field label={tr("supplier")}>
                    <Select value={String(supplierId)} onChange={(e) => setSupplierId(Number(e.target.value))}>
                      {(boot?.suppliers ?? []).map((s) => (
                        <option key={s.id} value={s.id}>{s.name}</option>
                      ))}
                    </Select>
                  </Field>
                ) : null}
                <Field label={tr("description")}>
                  <Input value={expDesc} onChange={(e) => setExpDesc(e.target.value)} />
                </Field>
                <div className="form-actions">
                  <Button type="submit">{tr("addExpense")}</Button>
                </div>
              </form>
            ) : null}
          </div>

          {!closed && allow("closeBatch") ? (
            <form
              className="form-grid border-t border-line pt-5"
              onSubmit={async (e) => {
                e.preventDefault();
                if (batchId == null) return;
                if (!confirmAction(tr("confirmFinish"))) return;
                setBusy(true);
                try {
                  await saveFinishBatch({
                    data: {
                      batchId,
                      totalBags: Number(bags),
                      bagTypeId,
                      charcoalGradeId: gradeId,
                      endDocDate: date,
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
              <h3 className="span-all font-medium">{tr("finishChamber")}</h3>
              <Field label={tr("bagsOut")}>
                <Input value={bags} onChange={(e) => setBags(e.target.value)} inputMode="numeric" required />
              </Field>
              <Field label={tr("bagType")}>
                <Select value={String(bagTypeId)} onChange={(e) => setBagTypeId(Number(e.target.value))}>
                  {bagTypes.map((b) => (
                    <option key={b.id} value={b.id}>
                      {locName(lang, b)} · {weightLabel(b.weight_kg, "kg", tr("kg"), tr("ton"))}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label={tr("grade")}>
                <Select value={String(gradeId)} onChange={(e) => setGradeId(Number(e.target.value))}>
                  {grades.map((g) => (
                    <option key={g.id} value={g.id}>{locName(lang, g)}</option>
                  ))}
                </Select>
              </Field>
              <Field label={tr("docDate")}>
                <DateInput value={date} onChange={(e) => setDate(e.target.value)} />
              </Field>
              {costPreview ? (
                <dl className="span-all rounded-[var(--radius-md)] bg-bg-sunken p-4 text-sm">
                  <div className="split-row py-1">
                    <dt className="text-ink-soft">{tr("woodCost")}</dt>
                    <dd><Money value={costPreview.wood} /></dd>
                  </div>
                  <div className="split-row py-1">
                    <dt className="text-ink-soft">{tr("otherCosts")}</dt>
                    <dd><Money value={costPreview.other} /></dd>
                  </div>
                  <div className="split-row py-1">
                    <dt className="text-ink-soft">{tr("totalBatchCost")}</dt>
                    <dd><Money value={costPreview.total} /></dd>
                  </div>
                  <div className="split-row py-1">
                    <dt className="text-ink-soft">{tr("bagsOut")}</dt>
                    <dd className="tabular">{costPreview.bags}</dd>
                  </div>
                  <div className="split-row py-1">
                    <dt className="text-ink-soft">{tr("costPerBag")}</dt>
                    <dd className="tabular">{costPreview.costPerBag}</dd>
                  </div>
                </dl>
              ) : null}
              <div className="form-actions">
                <Button type="submit" disabled={busy}>{tr("finishChamber")}</Button>
              </div>
            </form>
          ) : null}
        </div>
      ) : (
        <p>…</p>
      )}
    </Modal>
  );
}
