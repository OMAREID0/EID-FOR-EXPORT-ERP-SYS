import { type DayContext, EMPTY_PAGE, newRow, typedPages, withEmptyLine } from "@/components/day-choices";
import { DaySaid, DayTable } from "@/components/day-table";
import { errorText } from "@/components/language";
import { useSave } from "@/components/form-kit";
import { type PlantBoot, usePlant } from "@/components/plant-state";
import { AppShell } from "@/components/shell";
import { Button, Card, DateInput, Money, PageHead, PageStack, todayISO } from "@/components/ui";
import { KEPT_TEXT, useDraft } from "@/components/use-draft";
import { walletName } from "@/components/wallet-options";
import { checkDay, getDay, saveDay, saveDayPosted, saveNoWork } from "@/lib/plant/api";
import {
  DAY_SECTIONS,
  type DayBody,
  type DayFigures,
  type DayPage,
  type DaySection,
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

type DayData = Awaited<ReturnType<typeof getDay>> & { day: string };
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
  const wanted = useRef(date);
  const load = useCallback(async (day: string) => {
    wanted.current = day;
    setData(null);
    const got = await getDay({ data: { docDate: day } });
    // He may be on another day by now. Its page must not get the lines of this one.
    if (wanted.current === day) setData({ ...got, day });
  }, []);
  useEffect(() => {
    void load(date).catch((e) => toast.error(errorText(e)));
  }, [date, load]);
  if (!boot || !data) return <p className="text-sm text-ink-soft">…</p>;
  return <DaySheet key={data.day} date={data.day} data={data} boot={boot} onDate={setDate} onReload={() => load(data.day)} />;
}

/** The kept draft, with an empty line in every section and a line for every worker. */
function openPages(c: DayContext, draft: DayBody | null): DayBody {
  const body: DayBody = {};
  for (const section of DAY_SECTIONS) {
    const page = draft?.[section] ?? EMPTY_PAGE;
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
  const { kept, keep, keepNow } = useDraft((next: DayBody) => saveDay({ data: { docDate: date, body: next } }), data.draft != null);
  const c: DayContext = { boot, lists: data.lists, body, lang, tr };
  const status = data.month.find((d) => d.day === date)?.status ?? "Empty";
  const typed = DAY_SECTIONS.some((s) => typedRows(body, s).length);

  const change = (section: DaySection, page: DayPage, row?: string) => {
    const next = { ...body, [section]: page };
    setBody(next);
    // What was said about a line that changed is old. The rest stays until the next check.
    setResult((r) => r && (row ? { ...r, figures: null, problems: r.problems.filter((p) => p.key !== row) } : r));
    keep(typedPages(next, DAY_SECTIONS));
  };

  const move = (days: number) => {
    const next = new Date(`${date}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + days);
    void keepNow().then(() => onDate(next.toISOString().slice(0, 10)));
  };
  const ready = result != null && !result.problems.length && result.figures != null;

  return (
    <PageStack locked={busy}>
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
        <MonthStrip month={data.month} date={date} first={data.first} onPick={(day) => void keepNow().then(() => onDate(day))} />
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
          page={body[section] ?? EMPTY_PAGE}
          said={result ?? { problems: [], warnings: [] }}
          onChange={(page, row) => change(section, page, row)}
        />
      ))}

      <Card>
        {result ? <DaySaid c={c} result={result} empty={result.empty} /> : null}
        {ready ? (
          <>
            <p className="font-medium text-ok">{tr("dayReady")}</p>
            <Figures figures={result.figures!} plain />
          </>
        ) : null}
        <div className="form-actions mt-4">
          <span className={cn("text-sm", kept === "failed" ? "text-danger" : "text-ink-faint")}>
            {kept ? tr(KEPT_TEXT[kept]) : ""}
          </span>
          <Button
            type="button"
            variant={ready ? "ghost" : "primary"}
            disabled={busy || !typed}
            onClick={() =>
              void save(async () => {
                await keepNow();
                setResult(await checkDay({ data: { docDate: date, body: typedPages(body, DAY_SECTIONS) } }));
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
                  const done = await saveDayPosted({ data: { docDate: date, body: typedPages(body, DAY_SECTIONS) } });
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

function MonthStrip({ month, date, first, onPick }: {
  month: DayData["month"];
  date: string;
  /** The first day of the books. Nothing is typed before it. */
  first: string;
  onPick: (day: string) => void;
}) {
  const { tr } = usePlant();
  const today = todayISO();
  return (
    <div className="flex flex-wrap gap-1.5" dir="ltr">
      {month.map(({ day, status }) => (
        <button
          key={day}
          type="button"
          disabled={day > today || day < first}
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
