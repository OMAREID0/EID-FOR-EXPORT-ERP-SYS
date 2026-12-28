import { type DayContext, EMPTY_PAGE, typedPages, withEmptyLine } from "@/components/day-choices";
import { DaySaid, DayTable } from "@/components/day-table";
import { RowActions, sayCounts, useSave } from "@/components/form-kit";
import { errorText, isolate } from "@/components/language";
import { type PlantBoot, usePlant } from "@/components/plant-state";
import { AppShell } from "@/components/shell";
import { Button, Card, confirmAction, DateInput, Field, Input, Modal, Money, PageHead, PageStack, todayISO, WeightPair } from "@/components/ui";
import { KEPT_TEXT, useDraft } from "@/components/use-draft";
import { walletName } from "@/components/wallet-options";
import { checkOpening, getOpening, saveEmptyBooks, saveFirstBalance, saveFirstStock, saveOpeningDraft, saveOpeningPosted } from "@/lib/plant/api";
import { type DayBody, type DayPage, type DaySection, OPENING_SECTIONS, SECTION_NAME, typedRows } from "@/lib/plant/day-rows";
import { accountName } from "@/lib/plant/doc-names";
import { cn } from "@/lib/utils";
import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

export const Route = createFileRoute("/opening")({ component: Page });

type Data = Awaited<ReturnType<typeof getOpening>>;
type Result = Awaited<ReturnType<typeof checkOpening>>;

function Page() {
  return (
    <AppShell>
      <OpeningInner />
    </AppShell>
  );
}

function OpeningInner() {
  const { boot } = usePlant();
  const [data, setData] = useState<Data | null>(null);
  const [round, setRound] = useState(0);
  const load = useCallback(async () => {
    setData(await getOpening());
    // The lines on the page start again from what is kept.
    setRound((n) => n + 1);
  }, []);
  useEffect(() => {
    void load().catch((e) => toast.error(errorText(e)));
  }, [load]);
  if (!boot || !data) return <p className="text-sm text-ink-soft">…</p>;
  return <OpeningSheet key={round} data={data} boot={boot} onReload={load} />;
}

const openPages = (c: DayContext): DayBody =>
  Object.fromEntries(OPENING_SECTIONS.map((s) => {
    const page = c.body[s] ?? EMPTY_PAGE;
    return [s, { ...page, rows: withEmptyLine(c, s, page.rows) }];
  }));

function OpeningSheet({ data, boot, onReload }: { data: Data; boot: PlantBoot; onReload: () => Promise<void> }) {
  const { tr, lang, reload } = usePlant();
  const { busy, save } = useSave();
  const { state, items } = data;
  const [day, setDay] = useState(state.startedOn?.slice(0, 10) ?? (data.draft?.day || todayISO()));
  const [body, setBody] = useState<DayBody>(() => openPages({ boot, lists: data.lists, body: data.draft?.body ?? {}, lang, tr }));
  const [result, setResult] = useState<Result | null>(null);
  const { kept, keep, keepNow } = useDraft(
    (next: { day: string; body: DayBody }) => saveOpeningDraft({ data: next }),
    data.draft != null,
  );
  const c: DayContext = { boot, lists: data.lists, body, lang, tr };
  const typed = OPENING_SECTIONS.some((s) => typedRows(body, s).length);
  const started = state.startedOn != null;
  const ready = result != null && !result.problems.length && result.worth != null;

  const change = (section: DaySection, page: DayPage, row?: string) => {
    const next = { ...body, [section]: page };
    setBody(next);
    setResult((r) => r && (row ? { ...r, worth: null, problems: r.problems.filter((p) => p.key !== row) } : r));
    keep({ day, body: typedPages(next, OPENING_SECTIONS) });
  };
  const args = () => ({ data: { docDate: day, body: typedPages(body, OPENING_SECTIONS) } });

  return (
    <PageStack locked={busy}>
      <PageHead title={tr("openingPage")} sub={state.open ? tr(state.oldBooks && !started ? "openingOldBooks" : "openingHint") : undefined} />

      <Card>
        {started ? (
          <>
            <p className="font-medium">{tr("booksStarted").replace("{date}", isolate(day))}</p>
            <p className="mt-2 text-sm text-ink-soft">{tr(state.open ? "openingLater" : "openingClosed")}</p>
          </>
        ) : (
          <div className="form-grid">
            <Field label={tr("firstDayOfBooks")}>
              <DateInput
                value={day}
                onChange={(e) => {
                  setDay(e.target.value);
                  setResult(null);
                  keep({ day: e.target.value, body: typedPages(body, OPENING_SECTIONS) });
                }}
              />
            </Field>
            <p className="span-all text-sm text-ink-soft">{tr("tryFirst")}</p>
          </div>
        )}
      </Card>

      {items.length ? <InTheBooks items={items} typed={data.typed} open={state.open} onDone={onReload} /> : null}
      {data.worth && items.length ? <Card><Worth worth={data.worth} /></Card> : null}

      {state.open ? (
        <>
          {OPENING_SECTIONS.map((section) => (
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
            <p className="text-sm text-ink-faint">{tr("landHint")}</p>
            {result ? <div className="mt-4"><DaySaid c={c} result={result} empty={[]} /></div> : null}
            {ready ? (
              <>
                <p className="mb-4 font-medium text-ok">{tr("openingReady")}</p>
                <Worth worth={result.worth!} />
              </>
            ) : null}
            <div className="form-actions mt-4">
              <span className={cn("text-sm", kept === "failed" ? "text-danger" : "text-ink-faint")}>{kept ? tr(KEPT_TEXT[kept]) : ""}</span>
              <Button
                type="button"
                variant={ready ? "ghost" : "primary"}
                disabled={busy || (!typed && started)}
                onClick={() =>
                  void save(async () => {
                    await keepNow();
                    setResult(await checkOpening(args()));
                  })
                }
              >
                {tr("checkOpening")}
              </Button>
              {ready ? (
                <Button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void save(async () => {
                      await keepNow();
                      const done = await saveOpeningPosted(args());
                      if (done.problems.length) {
                        setResult(done);
                        return;
                      }
                      toast.success(tr("booksStartedNow"));
                      await reload();
                      await onReload();
                    })
                  }
                >
                  {tr(started ? "addToOpening" : "startBooksNow")}
                </Button>
              ) : null}
            </div>
          </Card>
        </>
      ) : null}

      {state.canEmpty && (started || state.oldBooks) ? (
        <Card>
          <h2 className="font-medium">{tr("wasATest")}</h2>
          <p className="mt-2 text-sm text-ink-soft">{tr("wasATestHint")}</p>
          <div className="form-actions mt-4">
            <Button
              type="button"
              variant="danger"
              disabled={busy}
              onClick={() =>
                void save(async () => {
                  if (!confirmAction(tr("emptyBooksSure"))) return;
                  await keepNow();
                  await saveEmptyBooks();
                  toast.success(tr("success"));
                  await reload();
                  await onReload();
                })
              }
            >
              {tr("emptyBooksNow")}
            </Button>
          </div>
        </Card>
      ) : null}
    </PageStack>
  );
}

type Item = Data["items"][number];

function InTheBooks({ items, typed, open, onDone }: { items: Item[]; typed: Data["typed"]; open: boolean; onDone: () => Promise<void> }) {
  const { tr, lang } = usePlant();
  const { busy, save } = useSave();
  const [wrong, setWrong] = useState<Item | null>(null);
  const nameOf = (i: Item) => (i.wallet ? walletName(tr, i.wallet) : i[lang]);
  /** Wood, charcoal and empty bags can be put right although some of them were used since. */
  const stockOf = (i: Item | null) => (i?.kind === "OpeningStock" ? typed[i.id] : undefined);
  const stock = stockOf(wrong);
  return (
    <Card className="overflow-x-auto">
      <h2 className="mb-3 font-medium">{tr("openingIn")}</h2>
      <table className="w-full text-sm">
        <thead className="text-start text-ink-faint">
          <tr><th>{tr("type")}</th><th>{tr("name")}</th><th>{tr("howMany")}</th><th>{tr("value")}</th><th /></tr>
        </thead>
        <tbody>
          {items.map((i) => (
            <tr key={`${i.kind}-${i.id}`} className="border-t border-line">
              <td>{tr(SECTION_NAME[i.section])}{i.notebook ? <p className="text-xs text-ink-faint">{i.notebook}</p> : null}</td>
              <td>{nameOf(i)}</td>
              <td className="tabular">
                {i.quantity == null ? "—" : i.section === "hadSacks" ? i.quantity : <WeightPair kg={i.quantity} kgLabel={tr("kg")} tonLabel={tr("ton")} />}
              </td>
              <td>
                <Money value={i.value.replace("-", "")} />
                {i.section === "hadDebts" ? <p className="text-xs text-ink-faint">{tr(i.value.startsWith("-") ? "weOwe" : "owesUs")}</p> : null}
              </td>
              <td>{open ? <RowActions kind={i.kind} id={i.id} onCorrect={i.kind === "Opening" || stockOf(i) ? () => setWrong(i) : undefined} onDone={onDone} /> : null}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <Modal open={wrong != null} onOpenChange={(o) => !o && setWrong(null)} title={wrong ? nameOf(wrong) : ""}>
        <form
          className="form-grid"
          onSubmit={(e) => {
            e.preventDefault();
            const form = new FormData(e.currentTarget);
            const typedIn = (name: string) => String(form.get(name));
            void save(async () => {
              const { id } = wrong!;
              if (stock) {
                const { counts } = await saveFirstStock({ data: { id, quantity: typedIn("quantity"), price: typedIn("price") } });
                sayCounts(tr, counts);
              } else {
                await saveFirstBalance({ data: { id, amount: typedIn("amount") } });
              }
              toast.success(tr("success"));
              setWrong(null);
              await onDone();
            });
          }}
        >
          {stock ? (
            <>
              <Field label={tr(wrong?.section === "hadWood" ? "weightKg" : wrong?.section === "hadSacks" ? "howMany" : "bagsOrKilos")}>
                <Input name="quantity" defaultValue={stock.quantity} inputMode="decimal" required />
              </Field>
              <Field label={tr(wrong?.section === "hadWood" ? "costPerKg" : wrong?.section === "hadSacks" ? "worthNow" : "costEach")}>
                <Input name="price" defaultValue={stock.price} inputMode="decimal" required />
              </Field>
            </>
          ) : (
            <Field label={tr("rightAmount")}>
              <Input name="amount" defaultValue={wrong?.value.replace("-", "")} inputMode="decimal" required />
            </Field>
          )}
          <div className="form-actions span-all">
            <Button type="submit" disabled={busy}>{tr("save")}</Button>
          </div>
        </form>
      </Modal>
    </Card>
  );
}

function Worth({ worth }: { worth: NonNullable<Data["worth"]> }) {
  const { tr, lang } = usePlant();
  const line = (name: string, amount: string, className = "") => (
    <tr key={name} className={cn("border-t border-line", className)}><td>{name}</td><td className="text-end"><Money value={amount} /></td></tr>
  );
  const side = (rows: typeof worth.has, title: string, total: string, profit = "0") => (
    <table className="w-full text-sm">
      <tbody>
        {rows.map((r) => line(accountName(r.code, r.ar)[lang], r.amount))}
        {Number(profit) ? line(tr("profitSoFar"), profit) : null}
        {line(title, total, "font-medium")}
      </tbody>
    </table>
  );
  return (
    <>
      <h2 className="mb-3 font-medium">{tr("openingWorth")}</h2>
      <div className="grid gap-6 md:grid-cols-2">
        {side(worth.has, tr("allHeHas"), worth.hasTotal)}
        {side(worth.owes, tr("allHeOwes"), worth.owesTotal, worth.profit)}
      </div>
    </>
  );
}
