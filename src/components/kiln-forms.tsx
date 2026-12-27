import { usePlant } from "@/components/plant-state";
import {
  Button,
  Card,
  DateInput,
  Field,
  Input,
  Modal,
  Money,
  Select,
  WeightInput,
  WeightPair,
  confirmAction,
  nonce,
  todayISO,
} from "@/components/ui";
import { methodOptions, type PayMethod } from "@/components/wallet-options";
import {
  getClosePreview,
  getWoodTakePreview,
  listKilnRuns,
  saveBatchStatus,
  saveDirectCost,
  saveFinishBatch,
  saveReopenBatch,
  saveStartBatch,
} from "@/lib/plant/api";
import type { CostPart } from "@/lib/plant/cost-trace";
import { displayMoney } from "@/lib/plant/decimal";
import { chamberLabel, locName, type DictKey } from "@/lib/plant/i18n";
import { BATCH_FLOW, type BatchStatus } from "@/lib/plant/types";
import { kgInputToTons, weightLabel } from "@/lib/plant/units";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

type Preview = Awaited<ReturnType<typeof getClosePreview>>;
type TakePreview = Awaited<ReturnType<typeof getWoodTakePreview>>;
export type KilnRun = Awaited<ReturnType<typeof listKilnRuns>>[number];

const errorText = (err: unknown) => (err instanceof Error ? err.message : "Error");

/** A cost per bag has six decimals in the books. Two are enough to read. */
export function PerBag({ value }: { value: string | null | undefined }) {
  return <Money value={value} />;
}

/* ─────────────── start one kiln or a whole line ─────────────── */

type LoadRow = { key: string; woodTypeId: string; kg: string };

export function StartModal({
  kilns,
  onClose,
  onSaved,
}: {
  /** The kilns offered. One when its own Start button was pressed. */
  kilns: number[] | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { tr } = usePlant();
  return (
    <Modal open={kilns != null} onOpenChange={(o) => !o && onClose()} title={tr("startBatch")}>
      {kilns ? <StartForm key={kilns.join("-")} kilns={kilns} onClose={onClose} onSaved={onSaved} /> : null}
    </Modal>
  );
}

function StartForm({ kilns, onClose, onSaved }: { kilns: number[]; onClose: () => void; onSaved: () => void }) {
  const { tr, lang, boot } = usePlant();
  const types = boot?.woodTypes ?? [];
  const [chosen, setChosen] = useState<number[]>(kilns);
  const [date, setDate] = useState(todayISO());
  const [rows, setRows] = useState<LoadRow[]>([{ key: nonce(), woodTypeId: String(types[0]?.id ?? ""), kg: "10000" }]);
  const [busy, setBusy] = useState(false);
  const free = types.find((t) => !rows.some((r) => r.woodTypeId === String(t.id)));

  function patch(key: string, next: Partial<LoadRow>) {
    setRows((all) => all.map((r) => (r.key === key ? { ...r, ...next } : r)));
  }

  return (
    <form
      className="form-grid"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          const started = await saveStartBatch({
            data: {
              chamberIds: chosen,
              species: rows.map((r) => ({ woodTypeId: Number(r.woodTypeId), tons: kgInputToTons(r.kg) })),
              startDocDate: date,
            },
          });
          toast.success(tr("success"));
          if (started.countAgain) toast.warning(tr("countAgain"));
          onSaved();
        } catch (err) {
          toast.error(errorText(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <Field label={tr("docDate")}>
        <DateInput value={date} onChange={(e) => setDate(e.target.value)} />
      </Field>
      {kilns.length > 1 ? (
        <div className="span-all flex flex-wrap gap-4 text-sm">
          {kilns.map((id) => (
            <label key={id} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={chosen.includes(id)}
                onChange={(e) =>
                  setChosen((all) => (e.target.checked ? [...all, id].sort((a, b) => a - b) : all.filter((x) => x !== id)))
                }
              />
              {chamberLabel(lang, id)}
            </label>
          ))}
        </div>
      ) : null}
      {rows.map((row) => (
        <div key={row.key} className="span-all rounded-[var(--radius-md)] border border-line p-3">
          <div className="form-grid">
            <Field label={tr("woodType")}>
              <Select value={row.woodTypeId} onChange={(e) => patch(row.key, { woodTypeId: e.target.value })}>
                {types.map((t) => (
                  <option key={t.id} value={t.id}>{locName(lang, t)}</option>
                ))}
              </Select>
            </Field>
            <WeightInput
              label={kilns.length > 1 ? tr("kgPerKiln") : tr("consumeTons")}
              value={row.kg}
              onChange={(kg) => patch(row.key, { kg })}
            />
          </div>
          <TakeLine woodTypeId={Number(row.woodTypeId)} kg={row.kg} kilns={chosen.length} date={date} />
          {rows.length > 1 ? (
            <Button
              type="button"
              variant="ghost"
              className="mt-3"
              onClick={() => setRows((all) => all.filter((r) => r.key !== row.key))}
            >
              {tr("removeRow")}
            </Button>
          ) : null}
        </div>
      ))}
      {free ? (
        <div className="span-all">
          <Button
            type="button"
            variant="ghost"
            onClick={() => setRows((all) => [...all, { key: nonce(), woodTypeId: String(free.id), kg: "" }])}
          >
            {tr("addWood")}
          </Button>
        </div>
      ) : null}
      <div className="form-actions">
        <Button type="button" variant="ghost" onClick={onClose}>{tr("cancel")}</Button>
        <Button type="submit" disabled={busy || !chosen.length}>{tr("confirm")}</Button>
      </div>
    </form>
  );
}

/** Which lots the kilns will take, oldest cut first. */
function TakeLine({ woodTypeId, kg, kilns, date }: { woodTypeId: number; kg: string; kilns: number; date: string }) {
  const { tr } = usePlant();
  const [preview, setPreview] = useState<TakePreview | null>(null);
  const tons = useMemo(() => {
    try {
      return kgInputToTons((Number(kg) * kilns).toFixed(1));
    } catch {
      return "";
    }
  }, [kg, kilns]);
  useEffect(() => {
    let cancelled = false;
    if (!woodTypeId || !(Number(tons) > 0)) {
      setPreview(null);
      return;
    }
    void getWoodTakePreview({ data: { woodTypeId, woodConsumedTons: tons, asOfDate: date } })
      .then((p) => !cancelled && setPreview(p))
      .catch(() => !cancelled && setPreview(null));
    return () => {
      cancelled = true;
    };
  }, [woodTypeId, tons, date]);
  if (!preview) return null;
  if (!preview.ok) return <p className="mt-2 text-sm text-danger">{preview.error}</p>;
  return (
    <ul className="mt-2 space-y-1 text-sm text-ink-soft">
      {preview.takes.map((t) => (
        <li key={t.lotId}>
          {tr("lot")} {t.lotId} · {tr("cutDate")} {t.cutDate} · {t.ageLabel} ·{" "}
          <WeightPair tons={t.takeTons} kgLabel={tr("kg")} tonLabel={tr("ton")} />
        </li>
      ))}
    </ul>
  );
}

/* ─────────────── a run that is open: steps, costs, finish ─────────────── */

const STEP_NAME: Record<BatchStatus, DictKey> = {
  Loading: "loading",
  InProgress: "inProgress",
  Cooling: "cooling",
  Unloading: "unloading",
  Closed: "closed",
};

export function stepName(tr: (k: DictKey) => string, status: string | null): string {
  return tr(STEP_NAME[status as BatchStatus] ?? "running");
}

export function RunModal({
  batchId,
  onClose,
  onSaved,
}: {
  batchId: number | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { tr } = usePlant();
  const [preview, setPreview] = useState<Preview | null>(null);
  const load = useCallback(async () => {
    setPreview(batchId == null ? null : await getClosePreview({ data: { batchId } }));
  }, [batchId]);
  useEffect(() => {
    setPreview(null);
    void load().catch((e) => toast.error(errorText(e)));
  }, [load]);
  return (
    <Modal open={batchId != null} onOpenChange={(o) => !o && onClose()} title={`${tr("chamber")} · ${tr("kilnRun")} ${batchId ?? ""}`}>
      {preview && batchId != null ? (
        <OpenRun key={batchId} batchId={batchId} preview={preview} onChanged={load} onSaved={onSaved} />
      ) : (
        <p>…</p>
      )}
    </Modal>
  );
}

function OpenRun({
  batchId,
  preview,
  onChanged,
  onSaved,
}: {
  batchId: number;
  preview: Preview;
  onChanged: () => Promise<void>;
  onSaved: () => void;
}) {
  const { tr, lang, allow } = usePlant();
  const [step, setStep] = useState(preview.batch.status as BatchStatus);
  const [stepDate, setStepDate] = useState(todayISO());
  const next = BATCH_FLOW[BATCH_FLOW.indexOf(step) + 1];
  const showMoney = allow("seeCost") || allow("seeMoney");
  return (
    <div className="form-stack">
      <div className="rounded-[var(--radius-md)] bg-bg-sunken p-4">
        <p className="text-ink-soft">{tr("consumeTons")} · {stepName(tr, step)}</p>
        {preview.species.map((s) => (
          <p key={s.woodTypeId} className="mt-1 font-display text-xl">
            {locName(lang, s)} · <WeightPair tons={s.tons} kgLabel={tr("kg")} tonLabel={tr("ton")} />
          </p>
        ))}
        {next && next !== "Closed" ? (
          <div className="mt-3 flex flex-wrap items-end gap-3">
            <Field label={tr("docDate")}><DateInput value={stepDate} onChange={(e) => setStepDate(e.target.value)} /></Field>
            <Button
              type="button"
              variant="ghost"
              onClick={async () => {
                try {
                  await saveBatchStatus({
                    data: { batchId, status: next as "InProgress" | "Cooling" | "Unloading", docDate: stepDate },
                  });
                  setStep(next);
                } catch (err) {
                  toast.error(errorText(err));
                }
              }}
            >
              {tr("nextStep")}: {stepName(tr, next)}
            </Button>
          </div>
        ) : null}
      </div>
      <div>
        <h3 className="font-medium">{tr("expenses")}</h3>
        <ul className="form-stack mt-3">
          {preview.costs.map((c, i) => (
            <li key={i} className="split-row border-t border-line py-2 first:border-t-0">
              <span>{c.wage ? tr("wages") : c.description || tr("expenses")}</span>
              <Money value={c.amount} hide={!showMoney} />
            </li>
          ))}
        </ul>
        {allow("expenses") ? <CostForm batchId={batchId} onSaved={onChanged} /> : null}
      </div>
      {allow("closeBatch") ? (
        <FinishForm batchId={batchId} costs={preview.costs.length} usualBagKg={preview.usualBagKg} onSaved={onSaved} />
      ) : null}
    </div>
  );
}

function CostForm({ batchId, onSaved }: { batchId: number; onSaved: () => Promise<void> }) {
  const { tr, lang, boot } = usePlant();
  const [pay, setPay] = useState<PayMethod>("CashVault");
  const suppliers = boot?.suppliers ?? [];
  return (
    <form
      className="form-grid mt-4"
      onSubmit={async (e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const fd = new FormData(form);
        try {
          await saveDirectCost({
            data: {
              batchId,
              categoryId: Number(fd.get("categoryId")),
              amount: String(fd.get("amount")),
              paymentMethod: pay,
              docDate: String(fd.get("docDate")),
              description: String(fd.get("description") ?? ""),
              supplierId: pay === "CreditOnAccount" ? Number(fd.get("supplierId")) : null,
            },
          });
          toast.success(tr("success"));
          form.reset();
          await onSaved();
        } catch (err) {
          toast.error(errorText(err));
        }
      }}
    >
      <Field label={tr("category")}>
        <Select name="categoryId">
          {(boot?.categories ?? []).map((c) => (
            <option key={c.id} value={c.id}>{lang === "ar" ? c.name_ar : c.name_en}</option>
          ))}
        </Select>
      </Field>
      <Field label={tr("amount")}><Input name="amount" inputMode="decimal" required /></Field>
      <Field label={tr("docDate")}><DateInput name="docDate" defaultValue={todayISO()} /></Field>
      <Field label={tr("paymentMethod")}>
        <Select value={pay} onChange={(e) => setPay(e.target.value as PayMethod)}>
          {methodOptions(tr, suppliers.length ? ["CreditOnAccount"] : [])}
        </Select>
      </Field>
      {pay === "CreditOnAccount" ? (
        <Field label={tr("supplier")}>
          <Select name="supplierId">
            {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
        </Field>
      ) : null}
      <Field label={tr("description")}><Input name="description" /></Field>
      <div className="form-actions"><Button type="submit">{tr("addExpense")}</Button></div>
    </form>
  );
}

function FinishForm({
  batchId,
  costs,
  usualBagKg,
  onSaved,
}: {
  batchId: number;
  costs: number;
  usualBagKg: string;
  onSaved: () => void;
}) {
  const { tr, lang, boot, allow } = usePlant();
  const bagTypes = (boot?.bagTypes ?? []).filter((b) => b.code !== "small_dust");
  const [bags, setBags] = useState("");
  const usual = bagTypes.find((b) => Number(b.weight_kg) === Number(usualBagKg)) ?? bagTypes[0];
  const [bagTypeId, setBagTypeId] = useState(String(usual?.id ?? ""));
  const [average, setAverage] = useState("");
  const [date, setDate] = useState(todayISO());
  const [overhead, setOverhead] = useState<string | null>(null);
  const [prices, setPrices] = useState<Record<number, string>>({});
  const [preview, setPreview] = useState<Preview | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const bag = bagTypes.find((b) => String(b.id) === bagTypeId);
  const seeCost = allow("seeCost");

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void getClosePreview({
        data: {
          batchId,
          totalBags: /^\d+$/.test(bags) ? Number(bags) : 0,
          bagWeightKg: bag?.weight_kg,
          averageBagKg: average || undefined,
          endDocDate: date,
          overheadRate: overhead ?? undefined,
          marketPrices: Object.entries(prices).map(([id, price]) => ({ woodTypeId: Number(id), price })),
        },
      })
        .then((p) => {
          if (cancelled) return;
          setPreview(p);
          setProblem(null);
        })
        .catch((err) => !cancelled && setProblem(errorText(err)));
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [batchId, bags, bag?.weight_kg, average, date, overhead, prices, costs]);

  return (
    <form
      className="form-grid border-t border-line pt-5"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!confirmAction(tr("confirmFinish"))) return;
        setBusy(true);
        try {
          await saveFinishBatch({
            data: {
              batchId,
              totalBags: Number(bags),
              bagTypeId: Number(bagTypeId),
              averageBagKg: average || undefined,
              endDocDate: date,
              overheadRate: overhead ?? undefined,
              marketPrices: Object.entries(prices).map(([id, price]) => ({ woodTypeId: Number(id), price })),
            },
          });
          toast.success(tr("success"));
          onSaved();
        } catch (err) {
          toast.error(errorText(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <h3 className="span-all font-medium">{tr("finishChamber")}</h3>
      <Field label={tr("docDate")}><DateInput value={date} onChange={(e) => setDate(e.target.value)} /></Field>
      <Field label={tr("bagsOut")}>
        <Input value={bags} onChange={(e) => setBags(e.target.value)} inputMode="numeric" required />
      </Field>
      <Field label={tr("bagType")}>
        <Select value={bagTypeId} onChange={(e) => setBagTypeId(e.target.value)}>
          {bagTypes.map((b) => (
            <option key={b.id} value={b.id}>
              {locName(lang, b)} · {weightLabel(b.weight_kg, "kg", tr("kg"), tr("ton"))}
            </option>
          ))}
        </Select>
      </Field>
      <Field label={tr("averageBag")}>
        <Input
          value={average}
          onChange={(e) => setAverage(e.target.value)}
          inputMode="decimal"
          placeholder={String(Number(bag?.weight_kg ?? 0) || "")}
        />
      </Field>
      {seeCost ? (
        <>
          <Field label={tr("overheadRate")}>
            <Input
              value={overhead ?? trimRate(preview?.overheadRate)}
              onChange={(e) => setOverhead(e.target.value)}
              inputMode="decimal"
              required
            />
          </Field>
          {(preview?.species ?? []).map((s) => (
            <Field key={s.woodTypeId} label={`${tr("marketPrice")} · ${locName(lang, s)}`}>
              <Input
                value={prices[s.woodTypeId] ?? trimRate(s.marketPrice)}
                onChange={(e) => setPrices((all) => ({ ...all, [s.woodTypeId]: e.target.value }))}
                inputMode="decimal"
                required
              />
            </Field>
          ))}
          <p className="span-all text-sm text-ink-soft">{tr("marketPriceHint")}</p>
        </>
      ) : null}
      {problem ? <p className="span-all text-sm text-danger">{problem}</p> : null}
      {preview && seeCost && Number(bags) > 0 ? <CloseFigures preview={preview} /> : null}
      <div className="form-actions">
        <Button type="submit" disabled={busy || problem != null}>{tr("finishChamber")}</Button>
      </div>
    </form>
  );
}

/** 180.000000 is stored, 180 is typed. */
function trimRate(value: string | null | undefined): string {
  return value == null ? "" : String(Number(value));
}

function CloseFigures({ preview: p }: { preview: Preview }) {
  const { tr, lang } = usePlant();
  const lines: [string, string | null | undefined][] = [
    [tr("woodWithUnloading"), p.fifoWoodCost],
    [tr("wagesAndCosts"), p.directCost],
    [tr("overhead"), p.overhead],
    [tr("totalBatchCost"), p.totalBatchCost],
    [tr("costPerBag"), p.costPerBag],
  ];
  return (
    <dl className="span-all rounded-[var(--radius-md)] bg-bg-sunken p-4 text-sm">
      {lines.map(([label, value]) => (
        <div key={label} className="split-row py-1">
          <dt className="text-ink-soft">{label}</dt>
          <dd><Money value={value} /></dd>
        </div>
      ))}
      <div className="split-row py-1">
        <dt className="text-ink-soft">{tr("yield")}</dt>
        <dd className={p.abnormalYield ? "text-ember" : undefined}>
          {Number(p.yieldPercent).toFixed(2)}%
          {p.abnormalYield ? ` · ${tr("yieldOutside")} ${Number(p.yieldLimits.min)}–${Number(p.yieldLimits.max)}%` : ""}
        </dd>
      </div>
      {p.species.map((s) => (
        <div key={s.woodTypeId} className="split-row py-1">
          <dt className="text-ink-soft">
            {locName(lang, s)} · {s.bags} {tr("bags")}
            {p.species.length > 1 ? <> · {tr("costPerBag")} <PerBag value={s.costPerBag} /></> : null}
          </dt>
          <dd>{s.internal == null ? "—" : `${tr("factoryProfit")} ${displayMoney(s.internal)}`}</dd>
        </div>
      ))}
    </dl>
  );
}

/* ─────────────── closed runs ─────────────── */

const PART_NAME: Record<CostPart["kind"], DictKey> = {
  Wood: "wood",
  Unloading: "truckUnloading",
  Wages: "wages",
  Bought: "expenses",
  Overhead: "overhead",
};

export function KilnRuns({ refresh, onReopened }: { refresh: number; onReopened: () => void }) {
  const { tr, lang, allow } = usePlant();
  const [runs, setRuns] = useState<KilnRun[]>([]);
  const [open, setOpen] = useState<KilnRun | null>(null);
  const seeCost = allow("seeCost");
  useEffect(() => {
    if (!seeCost) return;
    void listKilnRuns({ data: { limit: 60 } })
      .then(setRuns)
      .catch((e) => toast.error(errorText(e)));
  }, [seeCost, refresh]);
  if (!seeCost || !runs.length) return null;
  return (
    <Card className="overflow-x-auto">
      <h2 className="mb-3 font-medium">{tr("closedRuns")}</h2>
      <table className="w-full text-sm">
        <thead className="text-start text-ink-faint">
          <tr>
            <th>{tr("chamber")}</th>
            <th>{tr("woodType")}</th>
            <th>{tr("closedOn")}</th>
            <th>{tr("bags")}</th>
            <th>{tr("costPerBag")}</th>
            <th>{tr("settledCost")}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {runs.map((r) => (
            <tr key={r.batchId} className="border-t border-line">
              <td>{chamberLabel(lang, r.chamberId)} · {r.batchId}</td>
              <td>{r.species.map((s) => locName(lang, s)).join(" + ")}</td>
              <td>{r.endDate}</td>
              <td>{r.bags}</td>
              <td><PerBag value={r.costPerBag} /></td>
              <td>{r.settledCostPerBag ? <PerBag value={r.settledCostPerBag} /> : tr("notCountedYet")}</td>
              <td><Button type="button" variant="ghost" onClick={() => setOpen(r)}>{tr("details")}</Button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <Modal
        open={open != null}
        onOpenChange={(o) => !o && setOpen(null)}
        title={open ? `${chamberLabel(lang, open.chamberId)} · ${tr("kilnRun")} ${open.batchId}` : ""}
      >
        {open ? (
          <RunCost
            run={open}
            onReopened={() => {
              setOpen(null);
              onReopened();
            }}
          />
        ) : null}
      </Modal>
    </Card>
  );
}

function RunCost({ run, onReopened }: { run: KilnRun; onReopened: () => void }) {
  const { tr, lang, allow } = usePlant();
  const [reason, setReason] = useState("");
  const [date, setDate] = useState(todayISO());
  return (
    <div className="form-stack text-sm">
      <p className="text-ink-soft">
        {run.startDate} → {run.endDate} ·{" "}
        <WeightPair tons={run.tons} kgLabel={tr("kg")} tonLabel={tr("ton")} /> · {run.bags} {tr("bags")}
      </p>
      <table className="w-full">
        <thead className="text-start text-ink-faint">
          <tr><th /><th className="text-start">{tr("amount")}</th><th className="text-start">{tr("perBag")}</th></tr>
        </thead>
        <tbody>
          {run.parts.map((p, i) => (
            <tr key={i} className="border-t border-line">
              <td>{p.label || tr(PART_NAME[p.kind])}</td>
              <td><Money value={p.amount} /></td>
              <td><PerBag value={p.perBag} /></td>
            </tr>
          ))}
          <tr className="border-t border-line font-medium">
            <td>{tr("totalBatchCost")}</td>
            <td><Money value={run.total} /></td>
            <td><PerBag value={run.costPerBag} /></td>
          </tr>
        </tbody>
      </table>
      <dl>
        <div className="split-row py-1">
          <dt className="text-ink-soft">{tr("settledCost")}</dt>
          <dd>{run.settledCostPerBag ? <PerBag value={run.settledCostPerBag} /> : tr("notCountedYet")}</dd>
        </div>
        <div className="split-row py-1">
          <dt className="text-ink-soft">{tr("handMethod")}</dt>
          <dd><PerBag value={run.handMethod.costPerBag} /></dd>
        </div>
        <div className="split-row py-1">
          <dt className="text-ink-soft">{tr("handMethodNoUnloading")}</dt>
          <dd><PerBag value={run.handMethod.costPerBagNoUnloading} /></dd>
        </div>
        {run.species.map((s) => (
          <div key={s.woodTypeId} className="split-row py-1">
            <dt className="text-ink-soft">
              {locName(lang, s)} · {s.bags} {tr("bags")} · {tr("costPerBag")} <PerBag value={s.costPerBag} />
            </dt>
            <dd>{tr("marketPrice")} <PerBag value={s.marketPrice} /></dd>
          </div>
        ))}
      </dl>
      {allow("reopen") ? (
        <form
          className="form-grid border-t border-line pt-5"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!confirmAction(tr("confirmReopenRun"))) return;
            try {
              await saveReopenBatch({ data: { batchId: run.batchId, reason, docDate: date } });
              toast.success(tr("success"));
              onReopened();
            } catch (err) {
              toast.error(errorText(err));
            }
          }}
        >
          <p className="span-all text-ink-soft">{tr("reopenRunHint")}</p>
          <Field label={tr("docDate")}><DateInput value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          <Field label={tr("reopenReason")}><Input value={reason} onChange={(e) => setReason(e.target.value)} required /></Field>
          <div className="form-actions"><Button type="submit" variant="ghost">{tr("reopenRun")}</Button></div>
        </form>
      ) : null}
    </div>
  );
}
