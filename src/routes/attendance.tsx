import { errorText, isolate } from "@/components/language";
import { AppShell } from "@/components/shell";
import { CorrectNote, PayField, RowActions, useSave } from "@/components/form-kit";
import { usePlant } from "@/components/plant-state";
import { Button, Card, CardGrid, DateInput, Field, Input, Modal, Money, PageHead, PageStack, Select, confirmAction, nonce, todayISO } from "@/components/ui";
import { methodName } from "@/components/wallet-options";
import { createWorker, getAttendanceMonth, saveLabor, savePayroll, updateWorker } from "@/lib/plant/api";
import { formatCents, parseCents } from "@/lib/plant/decimal";
import { type DictKey, MONTH_NAMES } from "@/lib/plant/i18n";
import { formatLaborTargets, type LaborTarget, parseLaborTargets } from "@/lib/plant/labor-targets";
import { ATTENDANCE, type Attendance, type CashMethod } from "@/lib/plant/types";
import { cn } from "@/lib/utils";
import { createFileRoute } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

export const Route = createFileRoute("/attendance")({ component: Page });

type MonthData = Awaited<ReturnType<typeof getAttendanceMonth>>;
type LogRow = MonthData["logs"][number];
type WorkerRow = MonthData["workers"][number];
type WorkLists = Pick<MonthData, "runs" | "containers">;
type Payout = MonthData["payouts"][number];
type Tr = (key: DictKey) => string;

const ATTENDANCE_NAME: Record<Attendance, DictKey> = { Full: "full", Half: "half", Absent: "absent" };

function targetName(tr: Tr, t: LaborTarget, lists: WorkLists): string {
  if (t.kind === "Line") return tr(t.id === 1 ? "lineOne" : "lineTwo");
  if (t.kind === "Sorting") return tr("sortingWork");
  if (t.kind === "Trading") return tr("deletedContainer");
  if (t.kind === "Kiln") {
    const run = lists.runs.find((x) => x.id === t.id);
    return `${tr("kiln")} ${run?.chamber_id ?? "?"} · ${tr("kilnRun")} ${t.id}`;
  }
  if (t.kind === "Container") {
    const box = lists.containers.find((x) => x.id === t.id);
    return `${tr("container")} ${box?.container_number || `#${t.id}`}`;
  }
  return tr("generalWork");
}

/** Work that can be chosen on a day: runs open that day, and containers not shipped yet. */
function workOn(iso: string, lists: WorkLists, chosen: LaborTarget[]): LaborTarget[] {
  const list: LaborTarget[] = [
    { kind: "General" },
    { kind: "Line", id: 1 },
    { kind: "Line", id: 2 },
    ...lists.runs
      .filter((x) => x.start_date.slice(0, 10) <= iso && (!x.end_date || x.end_date.slice(0, 10) >= iso))
      .map((x) => ({ kind: "Kiln" as const, id: x.id })),
    { kind: "Sorting" },
    ...lists.containers.filter((x) => x.status === "Preparing").map((x) => ({ kind: "Container" as const, id: x.id })),
  ];
  const keys = new Set(list.map((t) => formatLaborTargets([t])));
  return [...list, ...chosen.filter((t) => !keys.has(formatLaborTargets([t])))];
}

function Page() {
  return (
    <AppShell>
      <LaborSheet />
    </AppShell>
  );
}

function daysInMonth(year: number, month: number) {
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return Array.from({ length: last }, (_, i) => {
    const d = i + 1;
    const iso = `${year}-${String(month).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    const wd = new Date(Date.UTC(year, month - 1, d)).getUTCDay();
    return { d, iso, wd };
  });
}

function LaborSheet() {
  const { tr, lang, allow, reload } = usePlant();
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [data, setData] = useState<MonthData | null>(null);
  const [picked, setPicked] = useState<{ worker: WorkerRow; iso: string; log?: LogRow } | null>(null);
  const [dayIso, setDayIso] = useState(todayISO());
  const [paying, setPaying] = useState<Payout | "new" | null>(null);
  const [workersOpen, setWorkersOpen] = useState(false);
  const todayCol = useRef<HTMLTableCellElement | null>(null);
  const todayIso = todayISO();

  const days = useMemo(() => daysInMonth(year, month), [year, month]);

  async function load(y = year, m = month) {
    const next = await getAttendanceMonth({ data: { year: y, month: m } });
    setData(next);
  }

  useEffect(() => {
    void load().catch((e) => toast.error(errorText(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [year, month]);

  const logMap = useMemo(() => {
    const m = new Map<string, LogRow>();
    for (const l of data?.logs ?? []) m.set(`${l.worker_id}|${l.doc_date}`, l);
    return m;
  }, [data]);

  function shift(delta: number) {
    const d = new Date(Date.UTC(year, month - 1 + delta, 1));
    setYear(d.getUTCFullYear());
    setMonth(d.getUTCMonth() + 1);
  }

  function jumpToday() {
    const d = new Date();
    setYear(d.getFullYear());
    setMonth(d.getMonth() + 1);
    setDayIso(todayISO());
  }

  useEffect(() => {
    if (dayIso !== todayIso) return;
    todayCol.current?.scrollIntoView({ inline: "center", block: "nearest", behavior: "smooth" });
  }, [year, month, dayIso, todayIso]);

  const weekday = lang === "ar" ? ["أحد", "إثنين", "ثلاثاء", "أربعاء", "خميس", "جمعة", "سبت"] : ["S", "M", "T", "W", "T", "F", "S"];

  const dayLogs = (data?.logs ?? []).filter((l) => l.doc_date === dayIso);
  const monthLabel = `${MONTH_NAMES[lang][month - 1]} ${year}`;
  const [came, absent] = lang === "ar" ? ["ح", "غ"] : ["F", "A"];

  return (
    <PageStack>
      <PageHead title={tr("labor")} sub={monthLabel}>
          <Button type="button" variant="ghost" className="min-h-11 w-11 px-0" onClick={() => shift(-1)}>
            <ChevronLeft className="size-4 rtl:rotate-180" />
          </Button>
          <Button type="button" variant="ghost" className="min-h-11 w-11 px-0" onClick={() => shift(1)}>
            <ChevronRight className="size-4 rtl:rotate-180" />
          </Button>
          <Button type="button" variant="ghost" onClick={jumpToday}>{tr("today")}</Button>
          {allow("users") || allow("laborPayout") ? (
            <Button type="button" variant="ghost" onClick={() => setWorkersOpen(true)}>
              {tr("workers")}
            </Button>
          ) : null}
          {allow("laborPayout") ? <Button onClick={() => setPaying("new")}>{tr("payWages")}</Button> : null}
      </PageHead>

      {allow("seeMoney") && data?.balances?.length ? (
        <CardGrid min="sm">
          {data.balances.map((b) => (
            <Card key={b.id}>
              <p className="text-sm text-ink-soft">{b.name}</p>
              <p className="text-xs text-ink-faint">{Number(b.balance) < 0 ? tr("advance") : tr("owed")}</p>
              <p className="font-display text-2xl"><Money value={String(b.balance ?? "").replace("-", "")} /></p>
            </Card>
          ))}
        </CardGrid>
      ) : null}

      <Card className="labor-card overflow-hidden !p-0">
        <div className="labor-scroll">
          <table className="labor-sheet w-max min-w-full border-separate border-spacing-0 text-sm">
            <thead>
              <tr>
                <th className="sticky start-0 z-10 min-w-40 bg-surface px-4 py-3 text-start font-medium text-ink-faint">
                  {tr("worker")}
                </th>
                {days.map((d) => {
                  const active = d.iso === dayIso;
                  const weekend = d.wd === 5 || d.wd === 6;
                  const isToday = d.iso === todayIso;
                  return (
                    <th
                      key={d.iso}
                      ref={isToday ? todayCol : undefined}
                      className="p-0 font-medium"
                    >
                      <button
                        type="button"
                        onClick={() => setDayIso(d.iso)}
                        className={cn(
                          "flex min-h-11 min-w-12 flex-col items-center justify-center px-1.5 text-[11px]",
                          active ? "bg-accent text-accent-fg" : weekend ? "bg-bg-sunken text-ink-faint" : "text-ink-soft",
                          isToday && !active ? "ring-1 ring-inset ring-ember/40" : "",
                        )}
                      >
                        <span>{weekday[d.wd]}</span>
                        <span className="tabular">{d.d}</span>
                      </button>
                    </th>
                  );
                })}
                <th className="labor-end-pad" aria-hidden />
              </tr>
            </thead>
            <tbody>
              {(data?.workers ?? []).map((w) => (
                <tr key={w.id} className="border-t border-line">
                  <td className="sticky start-0 z-10 bg-surface px-4 py-2 font-medium">{w.name}</td>
                  {days.map((d) => {
                    const log = logMap.get(`${w.id}|${d.iso}`);
                    const mark =
                      log?.attendance === "Full" ? came : log?.attendance === "Half" ? "½" : log?.attendance === "Absent" ? absent : "";
                    const tone =
                      log?.attendance === "Full"
                        ? "text-ok"
                        : log?.attendance === "Half"
                          ? "text-warn"
                          : log?.attendance === "Absent"
                            ? "text-ink-faint"
                            : "text-ink-faint";
                    const weekend = d.wd === 5 || d.wd === 6;
                    return (
                      <td key={d.iso} className={cn("p-0", weekend ? "bg-bg-sunken/70" : "")}>
                        <button
                          type="button"
                          onClick={() => {
                            setDayIso(d.iso);
                            setPicked({ worker: w, iso: d.iso, log });
                          }}
                          className={cn(
                            "flex min-h-11 min-w-12 flex-col items-center justify-center rounded-[var(--radius-xs)] hover:bg-surface-2",
                            d.iso === dayIso ? "bg-bg-sunken" : "",
                            tone,
                          )}
                        >
                          <span className="text-sm font-medium">{mark || "·"}{log?.night_shift ? "☾" : ""}</span>
                          {allow("seeMoney") && log?.computed_pay ? (
                            <span className="text-[10px] tabular text-ink-faint">{Number(log.computed_pay)}</span>
                          ) : null}
                        </button>
                      </td>
                    );
                  })}
                  <td className="labor-end-pad" aria-hidden />
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Card>
        <h2 className="font-medium">{tr("dayRoster")} · {isolate(dayIso)}</h2>
        <table className="mt-3 w-full text-sm">
          <thead className="text-start text-ink-faint">
            <tr>
              <th>{tr("worker")}</th>
              <th>{tr("attendance")}</th>
              <th>{tr("work")}</th>
              {allow("seeMoney") ? <th>{tr("amount")}</th> : null}
            </tr>
          </thead>
          <tbody>
            {dayLogs.length ? (
              dayLogs.map((l) => {
                const w = data?.workers.find((x) => x.id === l.worker_id);
                return (
                  <tr key={`${l.worker_id}-${l.doc_date}`} className="border-t border-line">
                    <td>{w?.name ?? l.worker_id}</td>
                    <td>
                      {tr(ATTENDANCE_NAME[l.attendance as Attendance])}
                      {l.night_shift ? ` · ${tr("nightShift")}` : ""}
                    </td>
                    <td>{data ? parseLaborTargets(l.targets).map((t) => targetName(tr, t, data)).join(", ") : ""}</td>
                    {allow("seeMoney") ? <td><Money value={l.computed_pay} /></td> : null}
                  </tr>
                );
              })
            ) : (
              <tr>
                <td className="py-3 text-ink-faint" colSpan={4}>{tr("attendance")}</td>
              </tr>
            )}
          </tbody>
        </table>
      </Card>

      {allow("seeMoney") && data?.payouts.length ? (
        <Card className="overflow-x-auto">
          <h2 className="font-medium">{tr("payouts")}</h2>
          <table className="mt-3 w-full text-sm">
            <tbody>
              {data.payouts.map((p) => (
                <tr key={p.id} className="border-t border-line">
                  <td>{p.doc_date}</td>
                  <td>{p.worker}</td>
                  <td>{methodName(tr, p.payment_method)}{p.is_advance ? ` · ${tr("advance")}` : ""}</td>
                  <td><Money value={p.amount} /></td>
                  <td><RowActions kind="Payroll" id={p.id} onCorrect={() => setPaying(p)} onDone={() => load()} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      ) : null}

      <CellEditor
        picked={picked}
        lists={data ?? { runs: [], containers: [] }}
        onClose={() => setPicked(null)}
        onSaved={async () => {
          setPicked(null);
          await load();
        }}
      />

      <Modal open={paying != null} onOpenChange={(o) => !o && setPaying(null)} title={tr("payWages")}>
        {paying && data ? (
          <PayForm
            balances={data.balances}
            correct={paying === "new" ? undefined : paying}
            onSaved={async () => {
              setPaying(null);
              await load();
            }}
          />
        ) : null}
      </Modal>

      {allow("users") || allow("laborPayout") ? (
        <WorkersModal
          open={workersOpen}
          onClose={() => setWorkersOpen(false)}
          onSaved={async () => {
            await reload();
            await load();
          }}
        />
      ) : null}
    </PageStack>
  );
}

function CellEditor({
  picked,
  lists,
  onClose,
  onSaved,
}: {
  picked: { worker: WorkerRow; iso: string; log?: LogRow } | null;
  lists: WorkLists;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { tr } = usePlant();
  return (
    <Modal
      open={picked != null}
      onOpenChange={(o) => !o && onClose()}
      title={picked ? `${picked.worker.name} · ${picked.iso}` : tr("attendance")}
    >
      {picked ? (
        <DayForm key={`${picked.worker.id}-${picked.iso}`} {...picked} lists={lists} onClose={onClose} onSaved={onSaved} />
      ) : null}
    </Modal>
  );
}

function DayForm({
  worker,
  iso,
  log,
  lists,
  onClose,
  onSaved,
}: {
  worker: WorkerRow;
  iso: string;
  log?: LogRow;
  lists: WorkLists;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { tr, allow } = usePlant();
  const [attendance, setAttendance] = useState<Attendance>((log?.attendance as Attendance) ?? "Full");
  const [night, setNight] = useState(log?.night_shift ?? false);
  // A day keeps its own rates. A night typed before its pay was set takes the worker's rate of now.
  const [dayRate, setDayRate] = useState(log?.day_rate ?? worker.base_daily_rate ?? "0");
  const [nightRate, setNightRate] = useState(Number(log?.night_rate ?? 0) > 0 ? log!.night_rate! : (worker.night_rate ?? "0"));
  const [bonus, setBonus] = useState(log?.bonus ?? worker.default_bonus ?? "0");
  const [deduction, setDeduction] = useState(log?.deduction ?? "0");
  const [work, setWork] = useState<LaborTarget[]>(() => {
    const typed = parseLaborTargets(log?.targets ?? "");
    return typed.length ? typed : [{ kind: "General" }];
  });
  const [busy, setBusy] = useState(false);
  const choices = workOn(iso, lists, work);
  const keyOf = (t: LaborTarget) => formatLaborTargets([t]);
  const unused = choices.find((c) => !work.some((t) => keyOf(t) === keyOf(c)));

  return (
    <form
      className="form-grid"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          const saved = await saveLabor({
            data: {
              docDate: iso,
              workerId: worker.id,
              attendance,
              nightShift: night,
              dayRate: allow("seeMoney") ? dayRate : undefined,
              nightRate: allow("seeMoney") ? nightRate : undefined,
              bonus: allow("seeMoney") ? bonus : undefined,
              deduction: allow("seeMoney") ? deduction : undefined,
              targets: work,
              notes: log?.notes ?? "",
            },
          });
          toast.success(tr("success"));
          const spill = saved.shares.find((x) => x.target === "General");
          const asked = work.some((t) => t.kind === "General");
          // Nothing of the line was open yet, or the chosen kiln is already closed.
          const early = work.some((t) => t.kind === "Line") && !saved.shares.some((x) => x.target === "Kiln");
          if (spill && !asked && allow("seeMoney")) {
            toast.warning(`${tr(early ? "lineNotStarted" : "toFactory")} ${spill.amount}`);
          }
          onSaved();
        } catch (err) {
          toast.error(errorText(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <Field label={tr("attendance")}>
        <Select
          value={attendance}
          onChange={(e) => {
            const now = e.target.value as Attendance;
            // The usual bonus is for coming to work.
            if (now === "Absent") setBonus("0");
            else if (attendance === "Absent") setBonus((log && log.attendance !== "Absent" ? log.bonus : worker.default_bonus) ?? "0");
            setAttendance(now);
          }}
        >
          {ATTENDANCE.map((a) => <option key={a} value={a}>{tr(ATTENDANCE_NAME[a])}</option>)}
        </Select>
      </Field>
      <label className="flex items-center gap-2 self-end pb-3 text-sm">
        <input type="checkbox" checked={night} onChange={(e) => setNight(e.target.checked)} />
        {tr("nightShift")}
      </label>
      {allow("seeMoney") ? (
        <>
          <Field label={tr("dayRate")}>
            <Input value={dayRate} onChange={(e) => setDayRate(e.target.value)} inputMode="decimal" />
          </Field>
          {night ? (
            <Field label={tr("dayNightRate")}>
              <Input value={nightRate} onChange={(e) => setNightRate(e.target.value)} inputMode="decimal" />
            </Field>
          ) : null}
          <Field label={tr("bonus")}>
            <Input value={bonus} onChange={(e) => setBonus(e.target.value)} inputMode="decimal" />
          </Field>
          <Field label={tr("deduction")}>
            <Input value={deduction} onChange={(e) => setDeduction(e.target.value)} inputMode="decimal" />
          </Field>
        </>
      ) : null}
      {work.map((t, i) => (
        <Field key={i} label={work.length > 1 ? `${tr("work")} ${i + 1}` : tr("work")}>
          <div className="flex items-center gap-2">
            <div className="grow">
              <Select
                value={keyOf(t)}
                onChange={(e) => setWork((rows) => rows.map((x, n) => (n === i ? parseLaborTargets(e.target.value)[0]! : x)))}
              >
                {choices.map((c) => <option key={keyOf(c)} value={keyOf(c)}>{targetName(tr, c, lists)}</option>)}
              </Select>
            </div>
            {work.length > 1 ? (
              <Button type="button" variant="ghost" onClick={() => setWork((rows) => rows.filter((_, n) => n !== i))}>
                {tr("removeRow")}
              </Button>
            ) : null}
          </div>
        </Field>
      ))}
      <div className="span-all">
        {unused ? (
          <Button type="button" variant="ghost" onClick={() => setWork((rows) => [...rows, unused])}>
            {tr("addWork")}
          </Button>
        ) : null}
        {work.length > 1 ? <p className="mt-2 text-sm text-ink-soft">{tr("workSplitHint")}</p> : null}
      </div>
      <div className="form-actions">
        <Button type="button" variant="ghost" onClick={onClose}>{tr("cancel")}</Button>
        <Button type="submit" disabled={busy}>{tr("save")}</Button>
      </div>
    </form>
  );
}

function PayForm({
  balances,
  correct,
  onSaved,
}: {
  balances: MonthData["balances"];
  correct?: Payout;
  onSaved: () => void;
}) {
  const { tr } = usePlant();
  const { busy, save } = useSave();
  const [clientNonce] = useState(nonce);
  const owedTo = (id: number) => {
    const owed = parseCents(balances.find((b) => b.id === id)?.balance ?? "0");
    // The payment being corrected is taken back first, so its money is owed again.
    return correct?.worker_id === id ? owed + parseCents(correct.amount) : owed;
  };
  const suggest = (id: number) => (owedTo(id) > 0n ? formatCents(owedTo(id)) : "");
  const [workerId, setWorkerId] = useState<number>(correct?.worker_id ?? balances[0]?.id ?? 0);
  const [amount, setAmount] = useState(correct?.amount ?? suggest(balances[0]?.id ?? 0));
  const today = todayISO();

  return (
    <form
      className="form-grid"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        void save(async () => {
          const advance = parseCents(amount) > owedTo(workerId);
          if (!confirmAction(tr(advance ? "payAdvance" : "confirmPayout"))) return;
          await savePayroll({
            data: {
              periodFrom: String(fd.get("from")),
              periodTo: String(fd.get("to")),
              workerId,
              amount,
              paymentMethod: String(fd.get("paymentMethod")) as CashMethod,
              docDate: String(fd.get("docDate")),
              clientNonce,
              advance,
              corrects: correct?.id,
            },
          });
          toast.success(tr("success"));
          onSaved();
        });
      }}
    >
      <CorrectNote show={correct != null} />
      <Field label={tr("worker")}>
        <Select
          value={String(workerId)}
          onChange={(e) => {
            const id = Number(e.target.value);
            setWorkerId(id);
            setAmount(suggest(id));
          }}
        >
          {balances.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
        </Select>
      </Field>
      <Field label={tr("amount")}>
        <Input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" required />
      </Field>
      <Field label={tr("from")}><DateInput name="from" defaultValue={correct?.period_from.slice(0, 10) ?? today} /></Field>
      <Field label={tr("to")}><DateInput name="to" defaultValue={correct?.period_to.slice(0, 10) ?? today} /></Field>
      <Field label={tr("docDate")}><DateInput name="docDate" defaultValue={correct?.doc_date.slice(0, 10) ?? today} /></Field>
      <PayField name="paymentMethod" initial={correct?.payment_method} />
      <div className="form-actions"><Button type="submit" disabled={busy}>{tr("confirm")}</Button></div>
    </form>
  );
}

type StaffWorker = NonNullable<ReturnType<typeof usePlant>["boot"]>["workers"][number];

function WorkersModal({ open, onClose, onSaved }: { open: boolean; onClose: () => void; onSaved: () => Promise<void> }) {
  const { tr, boot } = usePlant();
  const [editing, setEditing] = useState<StaffWorker | "new" | null>(null);
  const current = editing === "new" ? null : editing;
  return (
    <Modal
      open={open}
      onOpenChange={(o) => {
        if (o) return;
        setEditing(null);
        onClose();
      }}
      title={editing === "new" ? tr("addWorker") : current ? current.name : tr("workers")}
    >
      {editing == null ? (
        <div className="grid gap-4">
          <ul className="divide-y divide-line">
            {(boot?.workers ?? []).map((w) => (
              <li key={w.id} className="flex items-center justify-between gap-3 py-2">
                <div className={w.is_active ? "" : "text-ink-faint line-through"}>
                  <p>{w.name}</p>
                  <p className="text-xs text-ink-faint">
                    {w.job_title ? `${w.job_title} · ` : ""}<Money value={w.base_daily_rate} />
                    {Number(w.night_rate) ? <> · {tr("nightRate")}: <Money value={w.night_rate} /></> : null}
                  </p>
                </div>
                <Button type="button" variant="ghost" onClick={() => setEditing(w)}>{tr("edit")}</Button>
              </li>
            ))}
          </ul>
          <div className="form-actions"><Button type="button" onClick={() => setEditing("new")}>{tr("addWorker")}</Button></div>
        </div>
      ) : (
        <WorkerForm
          worker={current}
          onCancel={() => setEditing(null)}
          onSaved={async () => {
            await onSaved();
            setEditing(null);
          }}
        />
      )}
    </Modal>
  );
}

function WorkerForm({
  worker,
  onCancel,
  onSaved,
}: {
  worker: StaffWorker | null;
  onCancel: () => void;
  onSaved: () => Promise<void>;
}) {
  const { tr } = usePlant();
  return (
    <form
      className="form-grid"
      onSubmit={async (e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        const data = {
          name: String(fd.get("name") ?? ""),
          jobTitle: String(fd.get("jobTitle") ?? ""),
          baseDailyRate: String(fd.get("baseDailyRate") || "0"),
          nightRate: String(fd.get("nightRate") || "0"),
          defaultBonus: String(fd.get("defaultBonus") || "0"),
        };
        try {
          if (worker) await updateWorker({ data: { ...data, id: worker.id, isActive: fd.get("isActive") === "on" } });
          else await createWorker({ data });
          toast.success(tr("success"));
          await onSaved();
        } catch (err) {
          toast.error(errorText(err));
        }
      }}
    >
      <Field label={tr("name")}><Input name="name" defaultValue={worker?.name} required /></Field>
      <Field label={tr("jobTitle")}><Input name="jobTitle" defaultValue={worker?.job_title} /></Field>
      <Field label={tr("dailySalary")}>
        <Input name="baseDailyRate" defaultValue={worker?.base_daily_rate ?? "0.00"} inputMode="decimal" required />
      </Field>
      <Field label={tr("nightRate")}>
        <Input name="nightRate" defaultValue={worker?.night_rate ?? "0.00"} inputMode="decimal" />
      </Field>
      <Field label={tr("defaultBonus")}>
        <Input name="defaultBonus" defaultValue={worker?.default_bonus ?? "0.00"} inputMode="decimal" />
      </Field>
      {worker ? (
        <>
          <label className="flex items-center gap-2 self-end pb-3 text-sm">
            <input type="checkbox" name="isActive" defaultChecked={worker.is_active} />
            {tr("stillWorks")}
          </label>
          <p className="span-all text-sm text-ink-soft">{tr("rateNote")}</p>
        </>
      ) : null}
      <div className="form-actions">
        <Button type="button" variant="ghost" onClick={onCancel}>{tr("cancel")}</Button>
        <Button type="submit">{tr("save")}</Button>
      </div>
    </form>
  );
}
