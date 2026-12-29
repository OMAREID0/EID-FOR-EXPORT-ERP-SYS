import { displayMoney, errorText, isolate } from "@/components/language";
import { CorrectNote, PayField, RowActions, SupplierField, sayCounts, useSave } from "@/components/form-kit";
import { stepName } from "@/components/kiln-forms";
import { ListHead } from "@/components/month-choice";
import { PackingPanel } from "@/components/packing-panel";
import { usePlant } from "@/components/plant-state";
import { AppShell } from "@/components/shell";
import { Button, Card, CardGrid, DateInput, DropItem, DropMenu, Field, Input, Modal, Money, PageHead, PageStack, Price, Select, WeightInput, WeightPair, confirmAction, nonce, todayISO } from "@/components/ui";
import { methodName, type PayMethod } from "@/components/wallet-options";
import { getBagStock, listInventory, listPacking, removeBagType, saveBagType, saveCharcoalCount, saveCharcoalPurchase, saveLotToPacking, savePurchaseCost } from "@/lib/plant/api";
import { formatCents, parsePrice, timesPrice } from "@/lib/plant/decimal";
import { chamberLabel, locName } from "@/lib/plant/i18n";
import { KILO_BAG, SORTED_GRADES, isSortedGrade } from "@/lib/plant/types";
import { bagLabel, kgInputToKg, savedNumber, typedNumber } from "@/lib/plant/units";
import { cn } from "@/lib/utils";
import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

export const Route = createFileRoute("/inventory")({ component: Page });

type BagTypeRow = {
  id: number;
  name_en: string;
  name_ar: string;
  weight_kg: string;
  unit_price: string;
  code?: string | null;
};

type LotFilter = { kg: string } | null;
type Stock = Awaited<ReturnType<typeof listInventory>>;
type Purchase = Stock["purchases"][number];
type Lot = Stock["charcoal"][number];

function Page() {
  return (
    <AppShell>
      <Inv />
    </AppShell>
  );
}

function Inv() {
  const { tr, allow, lang, boot, reload } = usePlant();
  const [data, setData] = useState<Stock | null>(null);
  const [editing, setEditing] = useState<BagTypeRow | "new" | null>(null);
  const [buying, setBuying] = useState<Purchase | "new" | null>(null);
  const [costing, setCosting] = useState<number | null>(null);
  const [counting, setCounting] = useState(false);
  const [emptied, setEmptied] = useState<Lot | null>(null);
  const [packingRefresh, setPackingRefresh] = useState(0);
  const [more, setMore] = useState(false);
  const [filter, setFilter] = useState<LotFilter>(null);
  const [month, setMonth] = useState("");
  const load = useCallback(async () => setData(await listInventory({ data: { month: month || undefined } })), [month]);
  useEffect(() => {
    void load().catch((e) => toast.error(errorText(e)));
  }, [load]);

  const costed = (data?.purchases ?? []).find((p) => p.id === costing);
  const bagTypes = ((data?.bagTypes ?? boot?.bagTypes ?? []) as BagTypeRow[]).filter((b) => b.code !== "small_dust");
  const inStore = (data?.charcoal ?? []).filter((l) => l.grade_code !== "fines");
  const lots = inStore.filter((l) => !isSortedGrade(l.grade_code));
  const sorted = SORTED_GRADES.map((code) => {
    const grade = (boot?.grades ?? []).find((g) => g.code === code);
    const held = inStore.filter((l) => l.grade_code === code);
    return {
      code,
      name: grade ? locName(lang, grade) : code,
      kg: held.reduce((sum, l) => sum + l.bags_remaining, 0),
      value: held.reduce((sum, l) => sum + Number(l.value ?? 0), 0),
    };
  });
  const typeStock = useMemo(() => {
    return bagTypes.map((b) => {
      const w = Number(b.weight_kg);
      const matching = lots.filter((l) => Number(l.bag_weight_kg) === w);
      const bags = matching.reduce((s, l) => s + l.bags_remaining, 0);
      const kg = matching.reduce((s, l) => s + Number(l.tons_remaining) * 1000, 0);
      return { type: b, bags, kg };
    });
  }, [bagTypes, lots]);
  const shownLots = filter == null
    ? inStore
    : lots.filter((l) => Number(l.bag_weight_kg) === Number(filter.kg));

  async function dropBagType(b: BagTypeRow): Promise<boolean> {
    const name = locName(lang, b);
    if (!confirmAction(tr("confirmRemoveBagType").replace("{name}", name))) return false;
    try {
      await removeBagType({ data: { id: b.id } });
      if (filter != null && Number(filter.kg) === Number(b.weight_kg)) setFilter(null);
      toast.success(tr("success"));
      await reload();
      await load();
      return true;
    } catch (err) {
      toast.error(errorText(err));
      return false;
    }
  }

  return (
    <PageStack>
      <PageHead title={tr("charcoalBags")}>
        {allow("sales") || allow("wood") ? (
          <>
            <Button onClick={() => setBuying("new")}>{tr("buyCharcoal")}</Button>
            <Button variant="ghost" onClick={() => setCounting(true)}>{tr("countCharcoal")}</Button>
          </>
        ) : null}
        {allow("sales") ? (
          <DropMenu label={tr("moreActions")} open={more} onOpenChange={setMore}>
            <DropItem
              onClick={() => {
                setMore(false);
                setEditing("new");
              }}
            >
              {tr("addBagType")}
            </DropItem>
          </DropMenu>
        ) : null}
      </PageHead>

      <h2 className="font-medium">{tr("sortedCharcoal")}</h2>
      <CardGrid min="sm">
        {sorted.map((g) => (
          <Card key={g.code}>
            <p className="font-display text-2xl tracking-tight">{g.name}</p>
            <p className="mt-3 text-xs font-medium tracking-wide text-ink-faint uppercase">{tr("onHand")}</p>
            <p className="mt-1 font-display text-xl"><WeightPair kg={g.kg} kgLabel={tr("kg")} tonLabel={tr("ton")} /></p>
            {allow("seeCost") ? <p className="mt-2 text-xs text-ink-faint"><Money value={g.value.toFixed(2)} /></p> : null}
          </Card>
        ))}
      </CardGrid>

      <h2 className="font-medium">{tr("rawCharcoal")}</h2>

      <CardGrid min="sm">
        {typeStock.map(({ type: b, bags, kg }) => {
          const selected = filter != null && Number(filter.kg) === Number(b.weight_kg);
          return (
            <button
              key={b.id}
              type="button"
              onClick={() => setFilter(selected ? null : { kg: String(b.weight_kg) })}
              className="block w-full text-start"
            >
              <Card className={cn("h-full transition-colors hover:border-accent/40", selected && "border-accent")}>
                <p className="font-display text-2xl tracking-tight">{locName(lang, b)}</p>
                <p className="mt-3 text-xs font-medium tracking-wide text-ink-faint uppercase">{tr("onHand")}</p>
                <p className="mt-1 font-display text-xl tabular">{bags}</p>
                <p className="mt-1 text-sm text-ink-soft">
                  <WeightPair kg={kg} kgLabel={tr("kg")} tonLabel={tr("ton")} />
                </p>
                {allow("seeMoney") ? (
                  <p className="mt-2 text-xs text-ink-faint"><Price value={b.unit_price} /></p>
                ) : null}
                {allow("sales") ? (
                  <span className="mt-3 flex flex-wrap gap-x-4">
                    <span
                      className="inline-flex min-h-11 items-center text-sm underline-offset-2 hover:underline"
                      onClick={(e) => {
                        e.stopPropagation();
                        setEditing(b);
                      }}
                    >
                      {tr("edit")}
                    </span>
                    <span
                      className="inline-flex min-h-11 items-center text-sm text-danger underline-offset-2 hover:underline"
                      onClick={(e) => {
                        e.stopPropagation();
                        void dropBagType(b);
                      }}
                    >
                      {tr("removeBagType")}
                    </span>
                  </span>
                ) : null}
              </Card>
            </button>
          );
        })}
      </CardGrid>

      <Card className="overflow-x-auto">
        <h2 className="font-medium">{tr("bagsOnHand")}</h2>
        {allow("seeCost") && data?.onHandValue != null ? (
          <p className="mt-2 text-sm text-ink-soft">
            {tr("onHandValue")} <Money value={data.onHandValue} />
            <span className="mx-2">·</span>
            {tr("charcoalBook")} <Money value={data.charcoalBook} />
          </p>
        ) : null}
        <table className="mt-4 w-full text-sm">
          <thead className="text-start text-ink-faint">
            <tr>
              <th>{tr("lot")}</th>
              <th>{tr("grade")}</th>
              <th>{tr("weight")}</th>
              <th>{tr("bags")}</th>
              {allow("seeCost") ? <th>{tr("costPerBag")}</th> : null}
              {allow("seeCost") ? <th>{tr("onHandValue")}</th> : null}
              <th />
            </tr>
          </thead>
          <tbody>
            {shownLots.map((l) => {
              const byKilo = isSortedGrade(l.grade_code);
              const cheap = !byKilo && l.cost_per_bag != null && Number(l.cost_per_bag) < 10 && Number(l.cost_per_bag) > 0;
              const wholeBags = !byKilo && l.origin === "Purchase" && Number.isInteger(l.bags_remaining);
              return (
                <tr key={l.id} className="border-t border-line">
                  <td>{l.id}</td>
                  <td>{lang === "ar" ? l.grade_ar : l.grade}</td>
                  <td>{byKilo ? tr("unitKg") : <WeightPair kg={l.bag_weight_kg} kgLabel={tr("kg")} tonLabel={tr("ton")} />}</td>
                  <td className="tabular">
                    {byKilo ? <WeightPair kg={l.bags_remaining} kgLabel={tr("kg")} tonLabel={tr("ton")} /> : l.bags_remaining}
                  </td>
                  {allow("seeCost") ? (
                    <td>
                      <Money value={l.cost_per_bag} />
                      {cheap ? <p className="text-xs text-warn">{tr("abnormalLotCost")}</p> : null}
                    </td>
                  ) : null}
                  {allow("seeCost") ? <td><Money value={l.value} /></td> : null}
                  <td className="text-end">
                    {wholeBags && allow("reopen") ? (
                      <button type="button" className="min-h-11 text-sm underline-offset-2 hover:underline" onClick={() => setEmptied(l)}>
                        {tr("wereEmptyBags")}
                      </button>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Card>

      {(data?.purchases ?? []).length || month ? (
        <Card className="overflow-x-auto">
          <ListHead title={tr("buyCharcoal")} month={month} onMonth={setMonth} />
          <table className="w-full text-sm">
            <thead className="text-start text-ink-faint">
              <tr>
                <th>{tr("docDate")}</th>
                <th>{tr("supplier")}</th>
                <th>{tr("grade")}</th>
                <th>{tr("weight")}</th>
                <th>{tr("bags")}</th>
                {allow("seeCost") ? <th>{tr("amount")}</th> : null}
                {allow("seeCost") ? <th>{tr("laterCosts")}</th> : null}
                <th />
              </tr>
            </thead>
            <tbody>
              {(data?.purchases ?? []).map((p) => (
                <tr key={p.id} className="border-t border-line">
                  <td>{p.doc_date}</td>
                  <td>{p.supplier}</td>
                  <td>{lang === "ar" ? p.grade_ar : p.grade}</td>
                  <td><WeightPair kg={String(p.bag_weight_kg)} kgLabel={tr("kg")} tonLabel={tr("ton")} /></td>
                  <td className="tabular">{p.bags}</td>
                  {allow("seeCost") ? <td><Money value={p.total_amount} /></td> : null}
                  {allow("seeCost") ? (
                    <td>
                      <button type="button" className="min-h-11 underline-offset-2 hover:underline" onClick={() => setCosting(p.id)}>
                        {p.costs.length ? <Money value={p.costs.reduce((sum, c) => sum + c.amount, 0).toFixed(2)} /> : tr("add")}
                      </button>
                    </td>
                  ) : null}
                  <td><RowActions kind="CharcoalPurchase" id={p.id} replaces={p.replaces_id} onCorrect={() => setBuying(p)} onDone={load} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      ) : null}

      <PackingPanel refresh={packingRefresh} />

      <Card className="overflow-x-auto">
        <ListHead title={tr("chambers")} month={month} onMonth={setMonth} />
        <table className="w-full text-sm">
          <thead className="text-start text-ink-faint">
            <tr>
              <th>{tr("kilnRun")}</th>
              <th>{tr("chamber")}</th>
              <th>{tr("bags")}</th>
              {allow("seeCost") ? <th>{tr("totalBatchCost")}</th> : null}
            </tr>
          </thead>
          <tbody>
            {(data?.batches ?? []).map((b) => (
              <tr key={b.id as number} className="border-t border-line">
                <td>{String(b.id)}</td>
                <td>{chamberLabel(lang, b.chamber_id)} · {stepName(tr, b.status)}</td>
                <td className="tabular">{b.total_bags_produced ?? "—"}</td>
                {allow("seeCost") ? <td><Money value={b.total_batch_cost ? String(b.total_batch_cost) : null} /></td> : null}
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      <Modal
        open={editing != null}
        onOpenChange={(o) => !o && setEditing(null)}
        title={editing && editing !== "new" ? tr("editBagType") : tr("addBagType")}
      >
        <BagTypeForm
          initial={editing && editing !== "new" ? editing : null}
          onDone={async () => {
            setEditing(null);
            await reload();
            await load();
          }}
          onRemove={
            editing && editing !== "new"
              ? () => {
                  const row = editing;
                  void dropBagType(row).then((ok) => {
                    if (ok) setEditing(null);
                  });
                }
              : undefined
          }
        />
      </Modal>
      <Modal open={buying != null} onOpenChange={(o) => !o && setBuying(null)} title={tr("buyCharcoal")}>
        {buying ? (
          <BuyCharcoalForm
            correct={buying === "new" ? undefined : buying}
            onDone={async () => {
              setBuying(null);
              await reload();
              await load();
            }}
          />
        ) : null}
      </Modal>
      <Modal open={costed != null} onOpenChange={(o) => !o && setCosting(null)} title={tr("laterCosts")}>
        {costed ? <PurchaseCosts purchase={costed} onChanged={load} /> : null}
      </Modal>
      <Modal open={counting} onOpenChange={setCounting} title={tr("countCharcoal")}>
        {counting ? (
          <CountForm
            onDone={async () => {
              setCounting(false);
              await load();
            }}
          />
        ) : null}
      </Modal>
      <Modal open={emptied != null} onOpenChange={(o) => !o && setEmptied(null)} title={tr("wereEmptyBags")}>
        {emptied ? (
          <EmptiedForm
            lot={emptied}
            onDone={async () => {
              setEmptied(null);
              setPackingRefresh((n) => n + 1);
              await load();
            }}
          />
        ) : null}
      </Modal>
    </PageStack>
  );
}

function BagTypeForm({
  initial,
  onDone,
  onRemove,
}: {
  initial: BagTypeRow | null;
  onDone: () => void;
  onRemove?: () => void;
}) {
  const { tr } = usePlant();
  const [weight, setWeight] = useState(() => trimKgInput(initial?.weight_kg ?? "20"));
  const [nameEn, setNameEn] = useState(initial?.name_en ?? "");
  const [nameAr, setNameAr] = useState(initial?.name_ar ?? "");
  const [price, setPrice] = useState(initial?.unit_price ?? "0.00");
  return (
    <form
      className="form-grid"
      onSubmit={async (e) => {
        e.preventDefault();
        try {
          await saveBagType({
            data: {
              id: initial?.id,
              nameEn,
              nameAr,
              weightKg: kgInputToKg(weight),
              unitPrice: price,
            },
          });
          toast.success(tr("success"));
          onDone();
        } catch (err) {
          toast.error(errorText(err));
        }
      }}
    >
      <Field label={tr("nameEn")}><Input value={nameEn} onChange={(e) => setNameEn(e.target.value)} required /></Field>
      <Field label={tr("nameAr")}><Input value={nameAr} onChange={(e) => setNameAr(e.target.value)} /></Field>
      <WeightInput
        label={tr("weightKg")}
        value={weight}
        onChange={setWeight}
      />
      <Field label={tr("bagPrice")}><Input value={price} onChange={(e) => setPrice(e.target.value)} inputMode="decimal" /></Field>
      <div className="form-actions">
        <Button type="submit">{tr("save")}</Button>
        {initial && onRemove ? (
          <Button type="button" variant="danger" onClick={onRemove}>
            {tr("removeBagType")}
          </Button>
        ) : null}
      </div>
    </form>
  );
}

function trimKgInput(raw: string): string {
  const n = Number(raw);
  if (!Number.isFinite(n)) return raw;
  return String(n);
}

function BuyCharcoalForm({ correct, onDone }: { correct?: Purchase; onDone: () => void }) {
  const { tr, boot, lang } = usePlant();
  const { busy, save } = useSave();
  const bagTypes = ((boot?.bagTypes ?? []) as BagTypeRow[]).filter((b) => b.code !== "small_dust");
  const grades = (boot?.grades ?? []).filter((g) => g.code !== "fines");
  const [clientNonce] = useState(nonce);
  const [supplierId, setSupplierId] = useState(String(correct?.supplier_id ?? boot?.suppliers[0]?.id ?? ""));
  const usual = bagTypes.find((b) => correct && Number(b.weight_kg) === Number(correct.bag_weight_kg)) ?? bagTypes[0];
  const [bagTypeId, setBagTypeId] = useState(String(usual?.id ?? ""));
  const [gradeId, setGradeId] = useState(String(correct?.grade_id ?? grades[0]?.id ?? ""));
  const [quantity, setQuantity] = useState(correct ? String(correct.bags) : "");
  const [price, setPrice] = useState(correct?.price_per_bag ?? "");
  const byKilo = isSortedGrade(grades.find((g) => String(g.id) === gradeId)?.code ?? "");
  const bag = bagTypes.find((b) => String(b.id) === bagTypeId);
  const total = timesPrice(typedNumber(quantity) || 0, parsePrice(String(typedNumber(price) || 0)));

  return (
    <form
      className="form-grid"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        void save(async () => {
          const saved = await saveCharcoalPurchase({
            data: {
              docDate: String(fd.get("docDate")),
              supplierId: Number(supplierId),
              gradeId: Number(gradeId),
              bagWeightKg: byKilo ? KILO_BAG : kgInputToKg(trimKgInput(String(bag?.weight_kg ?? "20"))),
              bags: savedNumber(quantity),
              pricePerBag: price,
              paymentMethod: String(fd.get("paymentMethod")) as PayMethod,
              notes: String(fd.get("notes") ?? ""),
              clientNonce,
              corrects: correct?.id,
            },
          });
          toast.success(tr("success"));
          sayCounts(tr, saved.counts);
          onDone();
        });
      }}
    >
      <CorrectNote show={correct != null} />
      <Field label={tr("docDate")}><DateInput name="docDate" defaultValue={correct?.doc_date.slice(0, 10) ?? todayISO()} /></Field>
      <SupplierField value={supplierId} onChange={setSupplierId} />
      <Field label={tr("grade")}><GradeSelect value={gradeId} onChange={setGradeId} /></Field>
      {byKilo ? null : (
        <Field label={tr("bagType")}>
          <Select value={bagTypeId} onChange={(e) => setBagTypeId(e.target.value)}>
            {bagTypes.map((b) => (
              <option key={b.id} value={b.id}>{bagLabel(locName(lang, b), b.weight_kg, tr("kg"), tr("ton"))}</option>
            ))}
          </Select>
        </Field>
      )}
      <Field label={byKilo ? tr("qtyKg") : tr("qtyBags")}>
        <Input value={quantity} onChange={(e) => setQuantity(e.target.value)} inputMode="decimal" required />
      </Field>
      <Field label={byKilo ? tr("pricePerKg") : tr("bagPrice")}>
        <Input value={price} onChange={(e) => setPrice(e.target.value)} inputMode="decimal" required />
      </Field>
      <p className="span-all text-sm text-ink-soft">{tr("computedTotal")}: {displayMoney(formatCents(total))}</p>
      <PayField name="paymentMethod" initial={correct?.payment_method ?? "CreditOnAccount"} credit />
      <Field label={tr("notes")}><Input name="notes" defaultValue={correct?.notes} /></Field>
      <div className="form-actions"><Button type="submit" disabled={busy}>{tr("confirm")}</Button></div>
    </form>
  );
}

/** What was paid for bought charcoal after it came in. */
function PurchaseCosts({ purchase, onChanged }: { purchase: Purchase; onChanged: () => Promise<void> }) {
  const { tr } = usePlant();
  const { busy, save } = useSave();
  const [editing, setEditing] = useState<Purchase["costs"][number] | null>(null);
  const [form, setForm] = useState(nonce);
  return (
    <div className="form-stack">
      <p className="text-sm text-ink-soft">{tr("laterCostsHint")}</p>
      {purchase.costs.length ? (
        <table className="w-full text-sm">
          <tbody>
            {purchase.costs.map((c) => (
              <tr key={c.id} className="border-t border-line">
                <td>{c.doc_date}</td>
                <td><Money value={c.amount} /></td>
                <td>{methodName(tr, c.payment_method)}{c.description ? ` · ${c.description}` : ""}</td>
                <td>
                  <RowActions
                    kind="PurchaseCost"
                    id={c.id}
                    replaces={c.replaces_id}
                    onCorrect={() => {
                      setEditing(c);
                      setForm(nonce());
                    }}
                    onDone={onChanged}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      <form
        key={form}
        className="form-grid border-t border-line pt-5"
        onSubmit={(e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          void save(async () => {
            await savePurchaseCost({
              data: {
                purchaseId: purchase.id,
                docDate: String(fd.get("docDate")),
                amount: String(fd.get("amount")),
                paymentMethod: String(fd.get("paymentMethod")) as PayMethod,
                description: String(fd.get("description") ?? ""),
                clientNonce: form,
                corrects: editing?.id,
              },
            });
            toast.success(tr("success"));
            setEditing(null);
            setForm(nonce());
            await onChanged();
          });
        }}
      >
        <CorrectNote show={editing != null} />
        <Field label={tr("docDate")}><DateInput name="docDate" defaultValue={editing?.doc_date ?? todayISO()} /></Field>
        <Field label={tr("amount")}><Input name="amount" inputMode="decimal" defaultValue={editing?.amount} required /></Field>
        <PayField name="paymentMethod" initial={editing?.payment_method} credit />
        <Field label={tr("description")}><Input name="description" defaultValue={editing?.description} /></Field>
        <div className="form-actions">
          {editing ? (
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setEditing(null);
                setForm(nonce());
              }}
            >
              {tr("goBack")}
            </Button>
          ) : null}
          <Button type="submit" disabled={busy}>{tr("confirm")}</Button>
        </div>
      </form>
    </div>
  );
}

/** Raw charcoal by its wood, and the four sorted grades. */
function GradeSelect({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const { tr, boot, lang } = usePlant();
  const grades = (boot?.grades ?? []).filter((g) => g.code !== "fines");
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)}>
      {grades.map((g) => (
        <option key={g.id} value={g.id}>
          {locName(lang, g)} · {isSortedGrade(g.code) ? tr("sortedCharcoal") : tr("rawCharcoal")}
        </option>
      ))}
    </Select>
  );
}

function CountForm({ onDone }: { onDone: () => Promise<void> }) {
  const { tr, boot, lang } = usePlant();
  const { busy, save } = useSave();
  const bagTypes = ((boot?.bagTypes ?? []) as BagTypeRow[]).filter((b) => b.code !== "small_dust");
  const grades = (boot?.grades ?? []).filter((g) => g.code !== "fines");
  const [gradeId, setGradeId] = useState(String(grades.find((g) => g.code === "natural")?.id ?? grades[0]?.id ?? ""));
  const [kg, setKg] = useState(String(bagTypes[0]?.weight_kg ?? "20.000"));
  const [books, setBooks] = useState<number | null>(null);
  const byKilo = isSortedGrade(grades.find((g) => String(g.id) === gradeId)?.code ?? "");
  const bagWeightKg = byKilo ? KILO_BAG : kg;
  useEffect(() => {
    void getBagStock({ data: { gradeId: Number(gradeId), bagWeightKg } })
      .then((r) => setBooks(r.bags))
      .catch(() => setBooks(null));
  }, [gradeId, bagWeightKg]);
  return (
    <form
      className="form-grid"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        void save(async () => {
          const r = await saveCharcoalCount({
            data: {
              docDate: String(fd.get("docDate")),
              gradeId: Number(gradeId),
              bagWeightKg,
              counted: String(fd.get("counted")),
            },
          });
          toast.success(`${tr("lossOrGain")}: ${displayMoney(r.valueDifference)}`);
          if (r.warn) toast.warning(tr("warnCount").replace("{text}", isolate(String(Number(r.difference)))));
          await onDone();
        });
      }}
    >
      <p className="span-all text-sm text-ink-soft">{tr("countCharcoalHint")}</p>
      <Field label={tr("docDate")}><DateInput name="docDate" defaultValue={todayISO()} /></Field>
      <Field label={tr("grade")}><GradeSelect value={gradeId} onChange={setGradeId} /></Field>
      {byKilo ? null : (
        <Field label={tr("bagType")}>
          <Select value={kg} onChange={(e) => setKg(e.target.value)}>
            {bagTypes.map((b) => <option key={b.id} value={String(b.weight_kg)}>{locName(lang, b)}</option>)}
          </Select>
        </Field>
      )}
      <Field label={`${tr("countedNow")} (${byKilo ? tr("kg") : tr("bags")})`}><Input name="counted" inputMode="decimal" required /></Field>
      <p className="span-all text-sm text-ink-soft">{tr("booksSay")}: {books ?? "…"} {byKilo ? tr("kg") : tr("bags")}</p>
      <div className="form-actions"><Button type="submit" disabled={busy}>{tr("confirm")}</Button></div>
    </form>
  );
}

/** Empty bags could only be entered as charcoal in the old version. This puts one lot right. */
function EmptiedForm({ lot, onDone }: { lot: Lot; onDone: () => Promise<void> }) {
  const { tr } = usePlant();
  const { busy, save } = useSave();
  const [items, setItems] = useState<{ id: number; name: string }[]>([]);
  useEffect(() => {
    void listPacking()
      .then((p) => setItems(p.items))
      .catch((e) => toast.error(errorText(e)));
  }, []);
  return (
    <form
      className="form-grid"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        void save(async () => {
          const { counts } = await saveLotToPacking({ data: { lotId: lot.id, itemId: Number(fd.get("itemId")), docDate: String(fd.get("docDate")) } });
          toast.success(tr("success"));
          sayCounts(tr, counts);
          await onDone();
        });
      }}
    >
      <p className="span-all text-sm text-ink-soft">{tr("confirmEmptyBags")}</p>
      <p className="span-all">{lot.bags_remaining} {tr("bags")} · <Money value={lot.value} /></p>
      <Field label={tr("docDate")}><DateInput name="docDate" defaultValue={todayISO()} /></Field>
      <Field label={tr("emptyBags")}>
        <Select name="itemId">{items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</Select>
      </Field>
      <div className="form-actions"><Button type="submit" disabled={busy || !items.length}>{tr("confirm")}</Button></div>
    </form>
  );
}
