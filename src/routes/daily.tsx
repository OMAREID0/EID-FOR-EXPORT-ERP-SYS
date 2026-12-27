import { type DayContext, newRow, problemText, warningText, withEmptyLine } from "@/components/day-choices";
import { DayTable } from "@/components/day-table";
import { errorText } from "@/components/language";
import { useSave } from "@/components/form-kit";
import { type PlantBoot, usePlant } from "@/components/plant-state";
import { AppShell } from "@/components/shell";
import { Button, Card, DateInput, Money, PageHead, PageStack, todayISO } from "@/components/ui";
import { walletName } from "@/components/wallet-options";
import { checkDay, getDay, saveDay, saveDayPosted, saveNoWork } from "@/lib/plant/api";
import {
  DAY_SECTIONS,
  type DayBody,
  type DayFigures,
  type DayPage,
  type DayProblem,
  type DaySection,
  type DayWarning,
  isBlank,
  SECTION_NAME,
  typedRows,
} from "@/lib/plant/day-rows";
import type { DictKey } from "@/lib/plant/i18n";
import { weightLabel } from "@/lib/plant/units";
import { cn } from "@/lib/utils";
import { createFileRoute } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

export const Route = createFileRoute("/daily")({ component: Page });

type DayData = Awaited<ReturnType<typeof getDay>>;
type Result = Awaited<ReturnType<typeof checkDay>>;

function Page() {
  return (
    <AppShell>
      <DailyInner />
    </AppShell>
  );
}

function DailyInner() {
  const { boot } = usePlant();
  const [date, setDate] = useState(todayISO());
  const [data, setData] = useState<DayData | null>(null);
  const load = useCallback(async (day: string) => {
    setData(null);
    setData(await getDay({ data: { docDate: day } }));
  }, []);
  useEffect(() => {
    void load(date).catch((e) => toast.error(errorText(e)));
  }, [date, load]);
  if (!boot || !data) return <p className="text-sm text-ink-soft">…</p>;
  return <DaySheet key={date} date={date} data={data} boot={boot} onDate={setDate} onReload={() => load(date)} />;
}

const EMPTY: DayPage = { rows: [], book: "", page: "" };

/** The kept draft, with an empty line in every section and a line for every worker. */
function openPages(c: DayContext, draft: DayBody | null): DayBody {
  const body: DayBody = {};
  for (const section of DAY_SECTIONS) {
    const page = draft?.[section] ?? EMPTY;
    const rows =
      section === "labor"
        ? c.lists.workers.map((w) => {
            const kept = page.rows.find((r) => r.worker === String(w.id));
            return kept ?? { ...newRow(c, section), worker: String(w.id), work: w.work ?? "General" };
          })
        : withEmptyLine(c, section, page.rows);
    body[section] = { ...page, rows };
  }
  return body;
}

/** Only what was typed is kept. */
const typedPages = (body: DayBody): DayBody =>
  Object.fromEntries(DAY_SECTIONS.map((s) => [s, { ...(body[s] ?? EMPTY), rows: typedRows(body, s) }]));

function DaySheet({ date, data, boot, onDate, onReload }: {
  date: string;
  data: DayData;
  boot: PlantBoot;
  onDate: (date: string) => void;
  onReload: () => Promise<void>;
}) {
  const { tr, lang, reload } = usePlant();
  const { busy, save } = useSave();
  const [body, setBody] = useState<DayBody>(() => openPages({ boot, lists: data.lists, body: data.draft ?? {}, lang, tr }, data.draft));
  const [result, setResult] = useState<Result | null>(null);
  const [kept, setKept] = useState<"saved" | "saving" | "failed" | null>(data.draft ? "saved" : null);
  const c: DayContext = { boot, lists: data.lists, body, lang, tr };
  const status = data.month.find((d) => d.day === date)?.status ?? "Empty";
  const typed = DAY_SECTIONS.some((s) => typedRows(body, s).length);

  // Every change is kept a moment later, so a power cut costs one line at most.
  const waiting = useRef<{ timer: number; run: () => Promise<void> } | null>(null);
  const keepNow = useCallback(async () => {
    const job = waiting.current;
    if (!job) return;
    window.clearTimeout(job.timer);
    waiting.current = null;
    await job.run();
  }, []);
  const change = (section: DaySection, page: DayPage, row?: string) => {
    const next = { ...body, [section]: page };
    setBody(next);
    // What was said about a line that changed is old. The rest stays until the next check.
    setResult((r) => r && (row ? { ...r, figures: null, problems: r.problems.filter((p) => p.key !== row) } : r));
    setKept("saving");
    if (waiting.current) window.clearTimeout(waiting.current.timer);
    const run = async () => {
      try {
        await saveDay({ data: { docDate: date, body: typedPages(next) } });
        setKept("saved");
      } catch {
        setKept("failed");
      }
    };
    waiting.current = { run, timer: window.setTimeout(() => void keepNow(), 700) };
  };
  useEffect(() => {
    const leaving = () => void keepNow();
    // The desktop window says it before its last backup.
    const events = ["beforeunload", "plant-closing"];
    for (const name of events) window.addEventListener(name, leaving);
    return () => {
      for (const name of events) window.removeEventListener(name, leaving);
      leaving();
    };
  }, [keepNow]);

  const move = (days: number) => {
    const next = new Date(`${date}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + days);
    void keepNow().then(() => onDate(next.toISOString().slice(0, 10)));
  };
  const ready = result != null && !result.problems.length && result.figures != null;

  return (
    <PageStack>
      <PageHead title={tr("dailyEntry")} sub={tr("dayHint")}>
        <Button type="button" variant="ghost" className="w-11 px-0" aria-label={tr("previousDay")} title={tr("previousDay")} onClick={() => move(-1)}>
          <ChevronLeft className="size-4 rtl:rotate-180" />
        </Button>
        <DateInput
          value={date}
          aria-label={tr("docDate")}
          className="w-44"
          onChange={(e) => {
            const next = e.target.value;
            if (/^20\d\d-/.test(next)) void keepNow().then(() => onDate(next));
          }}
        />
        <Button
          type="button" variant="ghost" className="w-11 px-0" aria-label={tr("nextDay")} title={tr("nextDay")}
          disabled={date >= todayISO()} onClick={() => move(1)}
        >
          <ChevronRight className="size-4 rtl:rotate-180" />
        </Button>
      </PageHead>

      <Card>
        <MonthStrip month={data.month} date={date} onPick={(day) => void keepNow().then(() => onDate(day))} />
        <div className="mt-4 flex flex-wrap items-center gap-4 text-sm">
          <span>{tr(status === "Posted" ? "dayAddMore" : STATUS_NAME[status])}</span>
          {(status === "Empty" && !typed) || status === "NoWork" ? (
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={() =>
                void save(async () => {
                  await saveNoWork({ data: { days: [date], noWork: status === "Empty" } });
                  await onReload();
                })
              }
            >
              {tr(status === "Empty" ? "noWorkDay" : "wasWorkDay")}
            </Button>
          ) : null}
        </div>
        <nav className="mt-4 flex flex-wrap gap-x-4 gap-y-1 text-sm" aria-label={tr("sections")}>
          {DAY_SECTIONS.map((section) => {
            const lines = typedRows(body, section).length;
            return (
              <a key={section} href={`#day-${section}`} className={cn("py-1", lines ? "text-bone" : "text-ink-faint")}>
                {tr(SECTION_NAME[section])}{lines ? ` · ${lines}` : ""}
              </a>
            );
          })}
        </nav>
      </Card>

      {status === "Posted" ? <Figures figures={data.figures} /> : null}

      {DAY_SECTIONS.map((section) => (
        <DayTable
          key={section}
          c={c}
          section={section}
          page={body[section] ?? EMPTY}
          said={result ?? { problems: [], warnings: [] }}
          onChange={(page, row) => change(section, page, row)}
        />
      ))}

      <Card>
        {result ? <Said c={c} result={result} /> : null}
        {ready ? (
          <>
            <p className="font-medium text-ok">{tr("dayReady")}</p>
            <Figures figures={result.figures!} plain />
          </>
        ) : null}
        <div className="form-actions mt-4">
          <span className={cn("text-sm", kept === "failed" ? "text-danger" : "text-ink-faint")}>
            {kept ? tr(({ saved: "draftSaved", saving: "draftSaving", failed: "draftNotSaved" } as const)[kept]) : ""}
          </span>
          <Button
            type="button"
            variant={ready ? "ghost" : "primary"}
            disabled={busy || !typed}
            onClick={() =>
              void save(async () => {
                await keepNow();
                setResult(await checkDay({ data: { docDate: date, body: typedPages(body) } }));
              })
            }
          >
            {tr("checkDay")}
          </Button>
          {ready ? (
            <Button
              type="button"
              disabled={busy}
              onClick={() =>
                void save(async () => {
                  await keepNow();
                  const done = await saveDayPosted({ data: { docDate: date, body: typedPages(body) } });
                  if (done.problems.length) {
                    setResult(done);
                    return;
                  }
                  toast.success(tr("dayPostedNow"));
                  await reload();
                  await onReload();
                })
              }
            >
              {tr("postDay")}
            </Button>
          ) : null}
        </div>
      </Card>
    </PageStack>
  );
}

const STATUS_NAME: Record<DayData["month"][number]["status"], DictKey> = {
  Posted: "dayIsPosted", Draft: "dayIsDraft", NoWork: "dayIsNoWork", Empty: "dayIsEmpty",
};

function MonthStrip({ month, date, onPick }: { month: DayData["month"]; date: string; onPick: (day: string) => void }) {
  const { tr } = usePlant();
  const today = todayISO();
  return (
    <div className="flex flex-wrap gap-1.5" dir="ltr">
      {month.map(({ day, status }) => (
        <button
          key={day}
          type="button"
          disabled={day > today}
          title={`${day} · ${tr(STATUS_NAME[status])}`}
          className={cn("day-chip", `is-${status.toLowerCase()}`, day === date && "is-chosen")}
          onClick={() => onPick(day)}
        >
          {Number(day.slice(8))}
        </button>
      ))}
    </div>
  );
}

/** Everything the books said, in one place, with its section and line. */
function Said({ c, result }: { c: DayContext; result: Result }) {
  const { tr } = c;
  const place = (x: DayProblem | DayWarning) => {
    const rows = (c.body[x.section]?.rows ?? []).filter((r) => !isBlank(x.section, r));
    const line = rows.findIndex((r) => r.key === x.key) + 1;
    return [tr(SECTION_NAME[x.section]), line ? tr("lineIs").replace("{n}", String(line)) : ""].filter(Boolean).join(" · ");
  };
  const list = (title: DictKey, tone: string, rows: { at: string; section: DaySection; text: string }[]) =>
    rows.length ? (
      <div className="mb-4 text-sm">
        <p className={cn("mb-2 font-medium", tone)}>{tr(title)}</p>
        <ul className="space-y-1">
          {rows.map((r, i) => <li key={i}><a href={`#day-${r.section}`}>{r.at}</a>: {r.text}</li>)}
        </ul>
      </div>
    ) : null;
  return (
    <>
      {list("dayProblems", "text-danger", result.problems.map((p) => ({ at: place(p), section: p.section, text: problemText(tr, p) })))}
      {list("dayLook", "text-warn", result.warnings.map((w) => ({ at: place(w), section: w.section, text: warningText(tr, w) })))}
      {result.empty.length ? (
        <p className="mb-4 text-sm text-ink-soft">{tr("emptySections")}: {result.empty.map((s) => tr(SECTION_NAME[s])).join("، ")}</p>
      ) : null}
    </>
  );
}

function Figures({ figures, plain }: { figures: DayFigures; plain?: boolean }) {
  const { tr } = usePlant();
  const kilos = (value: string) => weightLabel(value, "kg", tr("kg"), tr("ton"));
  const facts = useMemo<[DictKey, string | null, string | null][]>(
    () => [
      ["woodIn", figures.woodInKg, null], ["woodLoaded", figures.woodLoadedKg, null], ["kilosSorted", figures.sortedKg, null],
      ["salesOfDay", null, figures.sales], ["wagesOfDay", null, figures.wages], ["spentOfDay", null, figures.spent],
    ],
    [figures],
  );
  const body = (
    <>
      <h2 className="font-medium">{tr("dayTotals")}</h2>
      <dl className="mt-3 flex flex-wrap gap-x-8 gap-y-2 text-sm">
        {facts.map(([name, weight, money]) => (
          <div key={name}>
            <dt className="text-ink-faint">{tr(name)}</dt>
            <dd className="tabular">{weight != null ? kilos(weight) : <Money value={money} />}</dd>
          </div>
        ))}
        <div>
          <dt className="text-ink-faint">{tr("bagsMade")}</dt>
          <dd className="tabular">{figures.bagsMade}</dd>
        </div>
      </dl>
      <table className="mt-4 text-sm">
        <thead>
          <tr><th /><th>{tr("cameIn")}</th><th>{tr("wentOut")}</th><th>{tr("tonight")}</th></tr>
        </thead>
        <tbody>
          {figures.boxes.map((b) => (
            <tr key={b.wallet} className="border-t border-line">
              <td>{walletName(tr, b.wallet)}</td>
              <td><Money value={b.came} /></td>
              <td><Money value={b.went} /></td>
              <td><Money value={b.end} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
  return plain ? <div className="mt-4">{body}</div> : <Card>{body}</Card>;
}
