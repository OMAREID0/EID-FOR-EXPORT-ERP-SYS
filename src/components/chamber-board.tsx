import { errorText, isolate } from "@/components/language";
import { KilnRuns, RunModal, StartModal, stepName } from "@/components/kiln-forms";
import { usePlant } from "@/components/plant-state";
import { Badge, Button, Card, CardGrid, PageHead, PageStack, WeightPair } from "@/components/ui";
import { getHomeSnapshot } from "@/lib/plant/api";
import { chamberLabel, locName } from "@/lib/plant/i18n";
import { KILO_BAG } from "@/lib/plant/types";
import { weightLabel } from "@/lib/plant/units";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";

type Snap = Awaited<ReturnType<typeof getHomeSnapshot>>;
type ChamberRow = Snap["chambers"][number];

export function ChamberBoard() {
  const [snap, setSnap] = useState<Snap | null>(null);
  async function refresh() {
    setSnap(await getHomeSnapshot());
  }
  useEffect(() => {
    void refresh().catch((e) => toast.error(errorText(e)));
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
  const { tr, lang, allow, reload } = usePlant();
  const [startFor, setStartFor] = useState<number[] | null>(null);
  const [version, setVersion] = useState(0);
  const [runFor, setRunFor] = useState<number | null>(null);
  async function saved() {
    setStartFor(null);
    setRunFor(null);
    setVersion((v) => v + 1);
    await reload();
    await onRefresh();
  }
  const line1 = snap.chambers.filter((c) => c.id <= 4);
  const line2 = snap.chambers.filter((c) => c.id > 4);

  return (
    <PageStack>
      <PageHead
        title={tr("chambers")}
        sub={[tr("startBatch"), tr("addExpense"), tr("finishChamber")].join(lang === "ar" ? " ← " : " → ")}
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
      {snap.reopened.length ? (
        <Card>
          <h3 className="font-medium">{tr("reopenedRuns")}</h3>
          <p className="mt-1 text-sm text-ink-soft">{tr("reopenedHint")}</p>
          <ul className="form-stack mt-3 text-sm">
            {snap.reopened.map((r) => (
              <li key={r.id} className="split-row">
                <span>{chamberLabel(lang, r.chamber_id)} · {tr("kilnRun")} {r.id} · {isolate(r.end_date?.slice(0, 10) ?? "—")}</span>
                <Button type="button" variant="ghost" onClick={() => setRunFor(r.id)}>{tr("open")}</Button>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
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
          <h3 className="text-sm font-medium text-ink-soft">{tr("charcoalOnHand")}</h3>
          <ul className="form-stack mt-4 text-sm">
            {snap.bags.filter((b) => b.kg && Number(b.bags) > 0).map((b) => {
              const loose = b.kg === KILO_BAG;
              return (
                <li key={`${b.grade}-${b.kg}`} className="split-row">
                  <span>
                    {lang === "ar" ? b.grade_ar : b.grade}
                    {loose ? null : ` · ${weightLabel(b.kg, "kg", tr("kg"), tr("ton"))}`}
                  </span>
                  <span className="tabular">
                    {loose ? weightLabel(b.bags, "kg", tr("kg"), tr("ton")) : `${b.bags} ${tr("bags")}`}
                  </span>
                </li>
              );
            })}
          </ul>
        </Card>
      </CardGrid>

      <KilnRuns refresh={version} onReopened={() => void saved()} />

      <StartModal kilns={startFor} onClose={() => setStartFor(null)} onSaved={() => void saved()} />
      <RunModal batchId={runFor} chambers={snap.chambers} onClose={() => setRunFor(null)} onSaved={() => void saved()} onChanged={onRefresh} />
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
  onStart: (ids: number[]) => void;
  onOpen: (batchId: number) => void;
}) {
  const { tr, allow } = usePlant();
  const free = chambers.filter((c) => !c.batch_id && c.status === "Available").map((c) => c.id);
  return (
    <section className="kiln-line">
      <div className="split-row">
        <h2 className="kiln-line-title">{title}</h2>
        {free.length > 1 && allow("startBatch") ? (
          <Button type="button" variant="ghost" onClick={() => onStart(free)}>{tr("startLine")}</Button>
        ) : null}
      </div>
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
  onStart: (ids: number[]) => void;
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
      {running ? (
        <p className="text-xs text-ink-soft">
          {stepName(tr, c.batch_status)}
          {c.step_date ? ` · ${daysRunning(c.step_date)} ${tr("daysInStep")}` : ""}
        </p>
      ) : null}
      {running && allow("closeBatch") ? (
        <Button type="button" className="kiln-card-btn" onClick={() => onOpen(c.batch_id!)}>
          {tr("open")}
        </Button>
      ) : null}
      {!running && !maint && allow("startBatch") ? (
        <Button type="button" className="kiln-card-btn" onClick={() => onStart([c.id])}>
          {tr("start")}
        </Button>
      ) : null}
      {running && start ? (
        <p className="text-xs text-ink-soft">
          {tr("startDate")} {isolate(start)} · {runDays} {tr("daysRunning")}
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
      .catch((e) => toast.error(errorText(e)));
  }, []);
  const running = (snap?.chambers ?? []).filter((c) => c.batch_id);
  return (
    <Card>
      <h2 className="font-display text-xl tracking-tight">{tr("onTheFire")}</h2>
      {!snap ? (
        <p className="mt-3 text-sm text-ink-soft">…</p>
      ) : running.length === 0 ? (
        <p className="mt-3 text-sm text-ink-soft">
          {tr("noChambersRunning")} · <Link to="/chambers">{tr("chambers")}</Link>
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
                    {start ? isolate(start) : ""}
                    {start ? ` · ${daysRunning(start)} ${tr("daysRunning")}` : ""}
                    {` · ${stepName(tr, c.batch_status)}`}
                    {c.step_date ? ` · ${daysRunning(c.step_date)} ${tr("daysInStep")}` : ""}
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
