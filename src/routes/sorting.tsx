import { errorText } from "@/components/language";
import { RowActions, sayCounts, useSave } from "@/components/form-kit";
import { ListHead } from "@/components/month-choice";
import { usePlant } from "@/components/plant-state";
import { AppShell } from "@/components/shell";
import { Badge, Button, Card, DateInput, EmptyState, Field, Input, Modal, Money, PageHead, PageStack, WeightPair, confirmAction, nonce, onEnterNext, todayISO } from "@/components/ui";
import { listSorting, saveSortingOrder } from "@/lib/plant/api";
import { locName } from "@/lib/plant/i18n";
import { SORTED_GRADES, type SortedGrade } from "@/lib/plant/types";
import { savedNumber, typedNumber, weightLabel } from "@/lib/plant/units";
import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

export const Route = createFileRoute("/sorting")({ component: Page });

type Data = Awaited<ReturnType<typeof listSorting>>;
type Lot = Data["lots"][number];
type Order = Data["orders"][number];

const NOTHING: Record<SortedGrade, string> = { natural: "", dars: "", sinn: "", turaab: "" };
const number = (text: string) => typedNumber(text) || 0;

/** What he can sort from when he puts an order right: its own bags are back in their lots. */
function lotsWithOwn(lots: Lot[], order: Order): Lot[] {
  const own = order.inputs.map((l) => ({ ...l, bags: l.bags + l.taken }));
  return [...own, ...lots.filter((l) => !own.some((o) => o.id === l.id))];
}

function Page() {
  return (
    <AppShell>
      <Inner />
    </AppShell>
  );
}

function useGradeName() {
  const { boot, lang } = usePlant();
  return (code: SortedGrade) => {
    const grade = (boot?.grades ?? []).find((g) => g.code === code);
    return grade ? locName(lang, grade) : code;
  };
}

function Inner() {
  const { tr, lang, allow } = usePlant();
  const gradeName = useGradeName();
  const [data, setData] = useState<Data | null>(null);
  const [open, setOpen] = useState(false);
  const [wrong, setWrong] = useState<Order | null>(null);
  const [month, setMonth] = useState("");
  const close = () => {
    setOpen(false);
    setWrong(null);
  };
  const load = useCallback(async () => setData(await listSorting({ data: { month: month || undefined } })), [month]);
  useEffect(() => {
    void load().catch((e) => toast.error(errorText(e)));
  }, [load]);
  const seeCost = allow("seeCost");
  return (
    <PageStack>
      <PageHead title={tr("sorting")}>
        <Button onClick={() => setOpen(true)}>{tr("sortNew")}</Button>
      </PageHead>
      {data && !data.orders.length && !month ? <EmptyState text={tr("emptySorting")} /> : null}
      {data?.orders.length || month ? (
        <Card className="overflow-x-auto">
          <ListHead title={tr("sorting")} month={month} onMonth={setMonth} />
          <table className="w-full text-sm">
            <thead className="text-start text-ink-faint">
              <tr>
                <th>{tr("docDate")}</th>
                <th>{tr("rawCharcoal")}</th>
                <th>{tr("scaleTotal")}</th>
                {SORTED_GRADES.map((code) => <th key={code}>{gradeName(code)}</th>)}
                {seeCost ? <th>{tr("costWithWages")}</th> : null}
                <th />
              </tr>
            </thead>
            <tbody>
              {(data?.orders ?? []).map((o) => {
                const gone = o.status !== "Closed";
                const off = Math.abs(Number(o.input_kg) - Number(o.expected_kg)) > Number(o.expected_kg) * 0.05;
                return (
                  <tr key={o.id} className={gone ? "border-t border-line text-ink-faint line-through" : "border-t border-line"}>
                    <td>{o.doc_date.slice(0, 10)}</td>
                    <td>{lang === "ar" ? o.raw_ar : o.raw}</td>
                    <td>
                      <WeightPair kg={o.input_kg} kgLabel={tr("kg")} tonLabel={tr("ton")} />
                      {off && !gone ? (
                        <p className="text-xs text-ember">{tr("expectedKg")} {weightLabel(o.expected_kg, "kg", tr("kg"), tr("ton"))}</p>
                      ) : null}
                    </td>
                    {SORTED_GRADES.map((code) => (
                      <td key={code} className="tabular">
                        {Number(o[code])}
                        <p className="text-xs text-ink-faint">
                          {((Number(o[code]) * 100) / Number(o.input_kg)).toFixed(1)}%
                        </p>
                      </td>
                    ))}
                    {seeCost ? <td><Money value={(Number(o.cost) + Number(o.labor)).toFixed(2)} /></td> : null}
                    <td className="text-end">
                      {gone ? null : o.used ? <Badge>{tr("alreadyUsed")}</Badge> : (
                        <RowActions kind="Sorting" id={o.id} replaces={o.replaces_id} onCorrect={() => setWrong(o)} onDone={load} />
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      ) : null}
      <Modal open={open || wrong != null} onOpenChange={(o) => !o && close()} title={tr(wrong ? "correct" : "sortNew")}>
        {data ? (
          <SortForm
            key={wrong?.id ?? 0}
            lots={wrong ? lotsWithOwn(data.lots, wrong) : data.lots}
            order={wrong}
            onDone={async () => {
              close();
              await load();
            }}
          />
        ) : null}
      </Modal>
    </PageStack>
  );
}

function SortForm({ lots, order, onDone }: { lots: Lot[]; order: Order | null; onDone: () => void }) {
  const { tr, lang } = usePlant();
  const gradeName = useGradeName();
  const { busy, save } = useSave();
  const [clientNonce] = useState(nonce);
  const [docDate, setDocDate] = useState(order?.doc_date.slice(0, 10) ?? todayISO());
  const [taken, setTaken] = useState<Record<number, string>>(() =>
    Object.fromEntries((order?.inputs ?? []).map((l) => [l.id, String(l.taken)])),
  );
  const [kilos, setKilos] = useState(() =>
    order ? (Object.fromEntries(SORTED_GRADES.map((code) => [code, String(Number(order[code]))])) as typeof NOTHING) : NOTHING,
  );
  const [notes, setNotes] = useState(order?.notes ?? "");
  const expected = lots.reduce((sum, l) => sum + number(taken[l.id] ?? "") * Number(l.average_kg), 0);
  const scale = SORTED_GRADES.reduce((sum, code) => sum + number(kilos[code]), 0);
  const off = expected > 0 && scale > 0 && Math.abs(scale - expected) > expected * 0.05;
  // An empty lot is offered up to the day of the count that missed its bags.
  const offered = lots.filter((l) => l.bags > 0 || taken[l.id] || (l.missed_on != null && docDate <= l.missed_on.slice(0, 10)));
  if (!lots.length) return <p className="text-sm text-ink-soft">{tr("noRawBags")}</p>;
  return (
    <form
      className="form-grid"
      onKeyDown={onEnterNext}
      onSubmit={(e) => {
        e.preventDefault();
        if (off && !confirmAction(tr("sortGap"))) return;
        void save(async () => {
          const { counts, tooEarly } = await saveSortingOrder({
            data: {
              docDate,
              inputs: lots.map((l) => ({ lotId: l.id, bags: savedNumber(taken[l.id] ?? "") })).filter((l) => l.bags > 0),
              kilos,
              notes,
              clientNonce,
              corrects: order?.id,
            },
          });
          toast.success(tr("success"));
          sayCounts(tr, counts);
          if (tooEarly) toast.warning(tr("tooEarly"));
          onDone();
        });
      }}
    >
      <p className="span-all text-sm text-ink-soft">{tr("sortHint")}</p>
      <Field label={tr("docDate")}><DateInput value={docDate} onChange={(e) => setDocDate(e.target.value)} /></Field>
      <div className="span-all overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-start text-ink-faint">
            <tr>
              <th>{tr("lot")}</th>
              <th>{tr("rawCharcoal")}</th>
              <th>{tr("onHand")}</th>
              <th>{tr("bagsTaken")}</th>
            </tr>
          </thead>
          <tbody>
            {offered.map((l) => (
              <tr key={l.id} className="border-t border-line">
                <td>{l.id}<p className="text-xs text-ink-faint">{l.made_on.slice(0, 10)}</p></td>
                <td>
                  {lang === "ar" ? l.grade_ar : l.grade}
                  <p className="text-xs text-ink-faint">
                    {l.batch_id ? `${tr("kilnRun")} ${l.batch_id}` : (l.supplier ?? tr("purchased"))} · {weightLabel(l.average_kg, "kg", tr("kg"), tr("ton"))}
                  </p>
                </td>
                <td className="tabular">{l.bags}</td>
                <td>
                  <Input
                    aria-label={`${tr("bagsTaken")} ${l.id}`}
                    value={taken[l.id] ?? ""}
                    onChange={(e) => setTaken((all) => ({ ...all, [l.id]: e.target.value }))}
                    inputMode="decimal"
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {offered.length ? null : <p className="mt-3 text-sm text-ink-soft">{tr("noRawBags")}</p>}
      </div>
      <p className="span-all mt-2 text-sm font-medium">{tr("scaleKg")}</p>
      {SORTED_GRADES.map((code) => (
        <Field key={code} label={gradeName(code)}>
          <Input value={kilos[code]} onChange={(e) => setKilos((all) => ({ ...all, [code]: e.target.value }))} inputMode="decimal" />
        </Field>
      ))}
      <p className="span-all text-sm text-ink-soft">
        {tr("expectedKg")}: {weightLabel(expected.toFixed(3), "kg", tr("kg"), tr("ton"))} · {tr("scaleTotal")}:{" "}
        {weightLabel(scale.toFixed(3), "kg", tr("kg"), tr("ton"))}
        {off ? <span className="mt-1 block text-ember">{tr("sortGap")}</span> : null}
      </p>
      <Field label={tr("notes")}><Input value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
      <div className="form-actions"><Button type="submit" disabled={busy || !(expected > 0) || !(scale > 0)}>{tr("confirm")}</Button></div>
    </form>
  );
}
