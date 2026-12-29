import { errorText, isolate } from "@/components/language";
import { useSave } from "@/components/form-kit";
import { MonthDetails, MonthHeadline, monthName } from "@/components/month-result";
import { usePlant } from "@/components/plant-state";
import { AppShell } from "@/components/shell";
import { Button, Card, confirmAction, Field, Input, Modal, Money, PageHead, PageStack } from "@/components/ui";
import { countedBox, lastCount } from "@/components/wallet-options";
import { getClose, saveClose, saveNoWork, saveRateValue } from "@/lib/plant/api";
import { groupThousands } from "@/lib/plant/decimal";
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
  wages: { good: "ckWages", open: "ckWagesOpen", to: "/attendance" },
  usual: { good: "ckUsual", open: "ckUsualOpen", to: "/expenses" },
  kilns: { good: "ckKilns", open: "ckKilnsOpen", to: "/chambers" },
  containers: { good: "ckContainers", open: "ckContainersOpen", to: "/export" },
  debts: { good: "ckDebts", open: "ckDebtsOpen", to: "/customers" },
  cash: { good: "ckCash", open: "ckCashOpen", to: "/treasury" },
  wood: { good: "ckWood", open: "ckWoodOpen", to: "/wood" },
  charcoal: { good: "ckCharcoal", open: "ckCharcoalOpen", to: "/inventory" },
  counts: { good: "ckCounts", open: "ckCountsOpen", to: "/daily" },
  overhead: { good: "ckOverhead", open: "ckOverheadOpen", to: "/settings" },
  rates: { good: "ckRates", open: "ckRatesOpen", to: "/settings" },
  assets: { good: "ckAssets", open: "ckAssetsOpen", to: "/assets" },
  runs: { good: "ckRuns", open: "ckRunsOpen", to: "/chambers" },
  checks: { good: "ckChecks", open: "ckChecksOpen", to: "/settings" },
};

/** These are counted, and the list says when they were counted last. */
const COUNTED: Item[] = ["wood", "charcoal", "counts"];
const LIST_OF_DAYS: Item[] = ["days", "drafts", "wages"];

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

  const { month, figures, overhead } = data;
  const name = month ? monthName(lang, month.code) : "";
  const missing = data.checks.filter((c) => c.missing.length);
  const ready = month?.over && missing.every((c) => reasons[c.item]?.trim());
  const egp = (amount: string) => isolate(groupThousands(amount));
  const say = (m: Missing, item: Item) => {
    const [amount = "0", other = "0"] = m.amounts ?? [];
    if (item === "overhead") return tr("overheadMore").replace("{charged}", egp(amount)).replace("{spent}", egp(other));
    if (item === "usual" && m.word) return tr(m.word);
    if (item === "containers" || item === "debts") return `${isolate(m.name![lang])}: ${tr(m.word!).replace("{amount}", egp(amount))}`;
    if (item === "kilns") return `${m.name![lang]}: ${isolate(m.day!)}`;
    if (m.wallet) return countedBox(tr, m.wallet, m.day ?? null, amount);
    const what = m.word ? tr(m.word) : m.name ? m.name[lang] : (m.text ?? "");
    return COUNTED.includes(item) ? `${what} (${lastCount(tr, m.day ?? null)})` : what;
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
                      {LIST_OF_DAYS.includes(item) ? (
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
                        {item === "runs" && month.over ? (
                          <Button variant="ghost" onClick={() => setReasons({ ...reasons, runs: tr("theyAgree") })}>{tr("theyAgree")}</Button>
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
                  {item === "overhead" && overhead && overhead.fits !== overhead.now ? (
                    <div className="ms-6 mt-2 flex flex-wrap items-center gap-3 text-ink-soft">
                      <span>{tr("overheadFits").replace("{fits}", egp(overhead.fits)).replace("{now}", egp(overhead.now))}</span>
                      {month.over ? (
                        <Button
                          variant="ghost"
                          disabled={busy}
                          onClick={() =>
                            void save(async () => {
                              await saveRateValue({ data: { kind: "Overhead", key: "", fromDate: overhead.from, value: overhead.fits } });
                              toast.success(tr("success"));
                              await load();
                            })
                          }
                        >
                          {tr("useFits").replace("{fits}", egp(overhead.fits)).replace("{day}", isolate(overhead.from))}
                        </Button>
                      ) : null}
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
