import { AppShell } from "@/components/shell";
import { usePlant } from "@/components/plant-state";
import { Button, Card, CardGrid, DateInput, Field, Input, Modal, Money, PageHead, PageStack, Select, confirmAction, nonce, todayISO } from "@/components/ui";
import { getAttendanceMonth, saveLabor, savePayroll, createWorker } from "@/lib/plant/api";
import { cn } from "@/lib/utils";
import { createFileRoute } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

export const Route = createFileRoute("/attendance")({ component: Page });

type MonthData = Awaited<ReturnType<typeof getAttendanceMonth>>;
type LogRow = MonthData["logs"][number];
type WorkerRow = MonthData["workers"][number];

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
  const [payOpen, setPayOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const todayCol = useRef<HTMLTableCellElement | null>(null);
  const todayIso = todayISO();

  const days = useMemo(() => daysInMonth(year, month), [year, month]);

  async function load(y = year, m = month) {
    const next = await getAttendanceMonth({ data: { year: y, month: m } });
    setData(next);
  }

  useEffect(() => {
    void load().catch((e) => toast.error(String(e.message ?? e)));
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

  const weekday = lang === "ar"
    ? ["ح", "ن", "ث", "ر", "خ", "ج", "س"]
    : ["S", "M", "T", "W", "T", "F", "S"];

  const dayLogs = (data?.logs ?? []).filter((l) => l.doc_date === dayIso);
  const monthLabel = new Date(Date.UTC(year, month - 1, 1)).toLocaleDateString(lang === "ar" ? "ar" : "en", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });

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
            <Button type="button" variant="ghost" onClick={() => setAddOpen(true)}>
              {tr("addWorker")}
            </Button>
          ) : null}
          {allow("laborPayout") ? <Button onClick={() => setPayOpen(true)}>{tr("payWages")}</Button> : null}
      </PageHead>

      {allow("seeMoney") && data?.balances?.length ? (
        <CardGrid min="sm">
          {data.balances.map((b) => (
            <Card key={b.id}>
              <p className="text-sm text-ink-soft">{b.name}</p>
              <p className="font-display text-2xl"><Money value={b.balance} /></p>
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
                      log?.attendance === "Full" ? "F" : log?.attendance === "Half" ? "½" : log?.attendance === "Absent" ? "A" : "";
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
                          <span className="text-sm font-medium">{mark || "·"}</span>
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
        <h2 className="font-medium">{tr("dayRoster")} · {dayIso}</h2>
        <table className="mt-3 w-full text-sm">
          <thead className="text-start text-ink-faint">
            <tr>
              <th>{tr("worker")}</th>
              <th>{tr("attendance")}</th>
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
                    <td>{l.attendance === "Full" ? tr("full") : l.attendance === "Half" ? tr("half") : tr("absent")}</td>
                    {allow("seeMoney") ? <td><Money value={l.computed_pay} /></td> : null}
                  </tr>
                );
              })
            ) : (
              <tr>
                <td className="py-3 text-ink-faint" colSpan={3}>{tr("attendance")}</td>
              </tr>
            )}
          </tbody>
        </table>
      </Card>

      <CellEditor
        picked={picked}
        onClose={() => setPicked(null)}
        onSaved={async () => {
          setPicked(null);
          await load();
        }}
      />

      {allow("laborPayout") ? (
        <PayModal
          open={payOpen}
          onClose={() => setPayOpen(false)}
          workers={data?.workers ?? []}
          balances={(data?.balances ?? []) as { id: number; name: string; balance: string | null }[]}
          onSaved={async () => {
            setPayOpen(false);
            await load();
          }}
        />
      ) : null}

      {allow("users") || allow("laborPayout") ? (
        <AddWorkerModal
          open={addOpen}
          onClose={() => setAddOpen(false)}
          onSaved={async () => {
            setAddOpen(false);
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
  onClose,
  onSaved,
}: {
  picked: { worker: WorkerRow; iso: string; log?: LogRow } | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { tr, allow } = usePlant();
  const [attendance, setAttendance] = useState<"Full" | "Half" | "Absent">("Full");
  const [bonus, setBonus] = useState("0");

  useEffect(() => {
    if (!picked) return;
    setAttendance((picked.log?.attendance as "Full" | "Half" | "Absent") ?? "Full");
    setBonus(picked.log?.bonus ?? picked.worker.default_bonus ?? "0");
  }, [picked]);

  return (
    <Modal
      open={picked != null}
      onOpenChange={(o) => !o && onClose()}
      title={picked ? `${picked.worker.name} · ${picked.iso}` : tr("attendance")}
    >
      {picked ? (
        <form
          className="form-grid"
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await saveLabor({
                data: {
                  docDate: picked.iso,
                  workerId: picked.worker.id,
                  attendance,
                  bonus: allow("seeMoney") ? bonus : undefined,
                  chamberId: null,
                  batchId: null,
                  notes: "",
                },
              });
              toast.success(tr("success"));
              onSaved();
            } catch (err) {
              toast.error(err instanceof Error ? err.message : "Error");
            }
          }}
        >
          <Field label={tr("attendance")}>
            <Select value={attendance} onChange={(e) => setAttendance(e.target.value as typeof attendance)}>
              <option value="Full">{tr("full")}</option>
              <option value="Half">{tr("half")}</option>
              <option value="Absent">{tr("absent")}</option>
            </Select>
          </Field>
          {allow("seeMoney") ? (
            <>
              <Field label={tr("dailySalary")}>
                <Input value={picked.worker.base_daily_rate ?? ""} readOnly />
              </Field>
              <Field label={tr("bonus")}>
                <Input value={bonus} onChange={(e) => setBonus(e.target.value)} inputMode="decimal" />
              </Field>
            </>
          ) : null}
          <div className="form-actions">
            <Button type="button" variant="ghost" onClick={onClose}>{tr("cancel")}</Button>
            <Button type="submit">{tr("save")}</Button>
          </div>
        </form>
      ) : null}
    </Modal>
  );
}

function PayModal({
  open,
  onClose,
  workers,
  balances,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  workers: WorkerRow[];
  balances: { id: number; name: string; balance: string | null }[];
  onSaved: () => void;
}) {
  const { tr } = usePlant();
  const [workerId, setWorkerId] = useState<number>(workers[0]?.id ?? 0);
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    const id = workers[0]?.id ?? 0;
    setWorkerId(id);
    const bal = balances.find((b) => b.id === id)?.balance ?? "";
    setAmount(bal && Number(bal) > 0 ? String(bal) : "");
  }, [open, workers, balances]);

  return (
    <Modal open={open} onOpenChange={(o) => !o && onClose()} title={tr("payWages")}>
      <form
        className="form-grid"
        onSubmit={async (e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          if (!confirmAction(tr("confirmPayout"))) return;
          setBusy(true);
          try {
            await savePayroll({
              data: {
                periodFrom: String(fd.get("from")),
                periodTo: String(fd.get("to")),
                workerId,
                amount,
                paymentMethod: String(fd.get("paymentMethod")) as "CashVault" | "Bank",
                docDate: String(fd.get("docDate")),
                clientNonce: nonce(),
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
        <Field label={tr("worker")}>
          <Select
            value={String(workerId)}
            onChange={(e) => {
              const id = Number(e.target.value);
              setWorkerId(id);
              const bal = balances.find((b) => b.id === id)?.balance ?? "";
              setAmount(bal && Number(bal) > 0 ? String(bal) : "");
            }}
          >
            {workers.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </Select>
        </Field>
        <Field label={tr("amount")}><Input value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
        <Field label={tr("from")}><DateInput name="from" defaultValue={todayISO()} /></Field>
        <Field label={tr("to")}><DateInput name="to" defaultValue={todayISO()} /></Field>
        <Field label={tr("docDate")}><DateInput name="docDate" defaultValue={todayISO()} /></Field>
        <Field label={tr("paymentMethod")}>
          <Select name="paymentMethod">
            <option value="CashVault">{tr("cashVault")}</option>
            <option value="Bank">{tr("bank")}</option>
          </Select>
        </Field>
        <div className="form-actions"><Button type="submit" disabled={busy}>{tr("confirm")}</Button></div>
      </form>
    </Modal>
  );
}

function AddWorkerModal({
  open,
  onClose,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { tr } = usePlant();
  return (
    <Modal open={open} onOpenChange={(o) => !o && onClose()} title={tr("addWorker")}>
      <form
        className="form-grid"
        onSubmit={async (e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          try {
            await createWorker({
              data: {
                name: String(fd.get("name") ?? ""),
                jobTitle: String(fd.get("jobTitle") ?? ""),
                baseDailyRate: String(fd.get("baseDailyRate") ?? "0"),
                defaultBonus: String(fd.get("defaultBonus") ?? "0"),
              },
            });
            toast.success(tr("success"));
            onSaved();
          } catch (err) {
            toast.error(err instanceof Error ? err.message : "Error");
          }
        }}
      >
        <Field label={tr("name")}>
          <Input name="name" required />
        </Field>
        <Field label={tr("jobTitle")}>
          <Input name="jobTitle" />
        </Field>
        <Field label={tr("dailySalary")}>
          <Input name="baseDailyRate" defaultValue="0.00" inputMode="decimal" required />
        </Field>
        <Field label={tr("defaultBonus")}>
          <Input name="defaultBonus" defaultValue="0.00" inputMode="decimal" />
        </Field>
        <div className="form-actions">
          <Button type="button" variant="ghost" onClick={onClose}>{tr("cancel")}</Button>
          <Button type="submit">{tr("save")}</Button>
        </div>
      </form>
    </Modal>
  );
}
