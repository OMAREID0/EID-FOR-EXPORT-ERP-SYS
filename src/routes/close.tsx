import { errorText, isolate } from "@/components/language";
import { useSave } from "@/components/form-kit";
import { MonthDetails, MonthHeadline, monthName } from "@/components/month-result";
import { usePlant } from "@/components/plant-state";
import { AppShell } from "@/components/shell";
import { Button, Card, confirmAction, Field, Input, Modal, Money, PageHead, PageStack } from "@/components/ui";
import { getClose, saveClose, saveNoWork } from "@/lib/plant/api";
import type { DictKey } from "@/lib/plant/i18n";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Check, CircleAlert } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

export const Route = createFileRoute("/close")({ component: Page });

type Close = Awaited<ReturnType<typeof getClose>>;
type Item = Close["checks"][number]["item"];
type Missing = Close["checks"][number]["missing"][number];

const ITEM: Record<Item, { good: DictKey; open: DictKey; to: string }> = {
  days: { good: "ckDays", open: "ckDaysOpen", to: "/daily" },
  drafts: { good: "ckDrafts", open: "ckDraftsOpen", to: "/daily" },
  wood: { good: "ckWood", open: "ckWoodOpen", to: "/wood" },
  counts: { good: "ckCounts", open: "ckCountsOpen", to: "/daily" },
  rates: { good: "ckRates", open: "ckRatesOpen", to: "/settings" },
  assets: { good: "ckAssets", open: "ckAssetsOpen", to: "/assets" },
  runs: { good: "ckRuns", open: "ckRunsOpen", to: "/chambers" },
  checks: { good: "ckChecks", open: "ckChecksOpen", to: "/settings" },
};

function Page() {
  return (
    <AppShell>
      <Inner />
    </AppShell>
  );
}

/** 1, 2, 5–9 */
function shortDays(days: string[]): string {
  const runs: [number, number][] = [];
  for (const day of days.map((d) => Number(d.slice(8)))) {
    const last = runs.at(-1);
    if (last && last[1] === day - 1) last[1] = day;
    else runs.push([day, day]);
  }
  return runs.map(([a, b]) => (a === b ? `${a}` : `${a}–${b}`)).join(", ");
}

function Inner() {
  const { tr, lang } = usePlant();
  const { busy, save } = useSave();
  const [data, setData] = useState<Close | null>(null);
  const [reasons, setReasons] = useState<Partial<Record<Item, string>>>({});
  const [shown, setShown] = useState<Close["closed"][number] | null>(null);
  const load = useCallback(async () => setData(await getClose()), []);
  useEffect(() => {
    void load().catch((e) => toast.error(errorText(e)));
  }, [load]);
  if (!data) return <p className="text-sm text-ink-soft">…</p>;

  const { month, figures } = data;
  const name = month ? monthName(lang, month.code) : "";
  const missing = data.checks.filter((c) => c.missing.length);
  const ready = month?.over && missing.every((c) => reasons[c.item]?.trim());
  const say = (m: Missing, item: Item) => {
    const what = m.word ? tr(m.word) : m.name ? m.name[lang] : (m.text ?? "");
    if (item !== "wood" && item !== "counts") return what;
    return `${what} (${m.day ? tr("countedOnDay").replace("{day}", isolate(m.day)) : tr("neverCounted")})`;
  };

  return (
    <PageStack>
      <PageHead title={tr("monthClose")} sub={tr("closeHint")} />
      {month && figures ? (
        <>
          <Card>
            <h2 className="font-display text-xl">{name}</h2>
            <p className="mt-1 text-sm text-ink-soft">{month.over ? tr("monthReady") : tr("monthRuns").replace("{day}", isolate(month.to))}</p>
            <ul className="form-stack mt-5">
              {data.checks.map(({ item, missing: list }) => (
                <li key={item} className="text-sm">
                  <p className="flex items-center gap-2">
                    {list.length ? <CircleAlert className="size-4 shrink-0 text-warn" /> : <Check className="size-4 shrink-0 text-ok" />}
                    <span className={list.length ? "font-medium" : "text-ink-soft"}>{tr(list.length ? ITEM[item].open : ITEM[item].good)}</span>
                    {list.length ? <Link to={ITEM[item].to} className="text-accent">{tr("goThere")}</Link> : null}
                  </p>
                  {list.length ? (
                    <div className="ms-6 mt-2">
                      {item === "days" || item === "drafts" ? (
                        <p className="tabular">{isolate(shortDays(list.map((m) => m.day!)))}</p>
                      ) : (
                        list.map((m, i) => <p key={i}>{say(m, item)}</p>)
                      )}
                      <div className="mt-2 flex flex-wrap items-end gap-3">
                        {item === "days" ? (
                          <Button
                            variant="ghost"
                            disabled={busy}
                            onClick={() =>
                              void save(async () => {
                                await saveNoWork({ data: { days: list.map((m) => m.day!), noWork: true } });
                                await load();
                              })
                            }
                          >
                            {tr("noWorkAll")}
                          </Button>
                        ) : null}
                        {month.over ? (
                          <div className="min-w-64 max-w-xl flex-1">
                            <Field label={tr("whyWithout")}>
                              <Input value={reasons[item] ?? ""} onChange={(e) => setReasons({ ...reasons, [item]: e.target.value })} />
                            </Field>
                          </div>
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          </Card>
          <Card>
            <MonthHeadline figures={figures} />
            <p className="mt-3 text-sm text-ink-faint">{tr("notFinal")}</p>
            <MonthDetails figures={figures} />
            {month.over ? (
              <div className="form-actions mt-6">
                <Button
                  disabled={busy || !ready}
                  onClick={() => {
                    if (!confirmAction(tr("confirmClose").replace("{month}", name))) return;
                    void save(async () => {
                      const open = Object.fromEntries(missing.map((c) => [c.item, reasons[c.item]!]));
                      await saveClose({ data: { periodId: month.id, reasons: open } });
                      toast.success(tr("monthIsClosed").replace("{month}", name));
                      setReasons({});
                      await load();
                    });
                  }}
                >
                  {tr("closeNow").replace("{month}", name)}
                </Button>
              </div>
            ) : null}
          </Card>
        </>
      ) : (
        <Card><p className="text-sm text-ink-soft">{tr("nothingToClose")}</p></Card>
      )}
      {data.closed.length ? (
        <Card className="overflow-x-auto">
          <h2 className="font-medium">{tr("closedMonths")}</h2>
          <table className="mt-4 w-full text-sm">
            <thead className="text-ink-faint">
              <tr>
                <th className="text-start">{tr("month")}</th>
                <th className="text-right">{tr("sales")}</th>
                <th className="text-right">{tr("totalCost")}</th>
                <th className="text-right">{tr("netProfit")}</th>
                <th className="text-right">{tr("markupLine")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.closed.map((m) => (
                <tr key={m.code} className="border-t border-line">
                  <td>{monthName(lang, m.code)}</td>
                  <td className="text-right"><Money value={m.figures.sales} /></td>
                  <td className="text-right"><Money value={m.figures.cost} /></td>
                  <td className="text-right"><Money value={m.figures.netProfit} /></td>
                  <td className={`text-right tabular ${m.figures.markup.alert ? "text-danger" : ""}`}>
                    {m.figures.markup.afterTax == null ? "—" : isolate(`${m.figures.markup.afterTax}%`)}
                  </td>
                  <td className="text-end"><Button variant="ghost" onClick={() => setShown(m)}>{tr("details")}</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      ) : null}
      <Modal open={shown != null} onOpenChange={(o) => !o && setShown(null)} title={shown ? monthName(lang, shown.code) : ""}>
        {shown ? (
          <>
            <MonthHeadline figures={shown.figures} />
            <MonthDetails figures={shown.figures} />
          </>
        ) : null}
      </Modal>
    </PageStack>
  );
}
