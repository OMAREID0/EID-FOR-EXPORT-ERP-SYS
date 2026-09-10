import { AppShell } from "@/components/shell";
import { usePlant } from "@/components/plant-state";
import { Button, Card, CardGrid, Field, Input, Modal, Money, PageHead, PageStack, Price, Select, WeightInput, WeightPair, nonce, todayISO } from "@/components/ui";
import { getBagStock, listInventory, saveBagType, saveCharcoalPurchase, saveSift } from "@/lib/plant/api";
import { locName } from "@/lib/plant/i18n";
import { kgInputToKg } from "@/lib/plant/units";
import { cn } from "@/lib/utils";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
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

type LotFilter = { fines: boolean; kg: string } | null;

function Page() {
  return (
    <AppShell>
      <Inv />
    </AppShell>
  );
}

function Inv() {
  const { tr, allow, lang, boot, reload } = usePlant();
  const [data, setData] = useState<Awaited<ReturnType<typeof listInventory>> | null>(null);
  const [editing, setEditing] = useState<BagTypeRow | "new" | null>(null);
  const [buying, setBuying] = useState(false);
  const [more, setMore] = useState(false);
  const [sifting, setSifting] = useState(false);
  const [filter, setFilter] = useState<LotFilter>(null);
  async function load() {
    setData(await listInventory());
  }
  useEffect(() => {
    void load().catch((e) => toast.error(String(e.message ?? e)));
  }, []);

  const bagTypes = (data?.bagTypes ?? boot?.bagTypes ?? []) as BagTypeRow[];
  const lots = data?.charcoal ?? [];
  const typeStock = useMemo(() => {
    return bagTypes.map((b) => {
      const w = Number(b.weight_kg);
      const isDust = b.code === "small_dust";
      const matching = lots.filter((l) => {
        const fines = String(l.grade_code) === "fines";
        if (isDust) return fines;
        return Number(l.bag_weight_kg) === w && !fines;
      });
      const bags = matching.reduce((s, l) => s + Number(l.bags_remaining ?? 0), 0);
      const kg = matching.reduce((s, l) => s + Number(l.bags_remaining ?? 0) * Number(l.bag_weight_kg), 0);
      return { type: b, bags, kg, isDust };
    });
  }, [bagTypes, lots]);
  const shownLots = filter == null
    ? lots
    : lots.filter((l) => {
        const fines = String(l.grade_code) === "fines";
        if (filter.fines) return fines;
        return Number(l.bag_weight_kg) === Number(filter.kg) && !fines;
      });
  const canSift = allow("chambers") || allow("wood") || allow("sales");

  return (
    <PageStack>
      <PageHead
        title={tr("charcoalBags")}
        sub={tr("bagCatalog")}
      >
        {canSift ? (
          <Button variant={allow("sales") ? "ghost" : undefined} onClick={() => setSifting(true)}>
            {tr("sift")}
          </Button>
        ) : null}
        {allow("sales") ? <Button onClick={() => setEditing("new")}>{tr("addBagType")}</Button> : null}
        {allow("sales") || allow("wood") ? (
          <div className="relative">
            <Button type="button" variant="ghost" onClick={() => setMore((m) => !m)}>{tr("moreActions")}</Button>
            {more ? (
              <div className="absolute end-0 z-20 mt-2 min-w-48 rounded-[var(--radius-md)] border border-line bg-surface p-2 shadow-[var(--shadow-card)]">
                <button
                  type="button"
                  className="flex min-h-11 w-full items-center rounded-[var(--radius-sm)] px-3 text-start text-sm hover:bg-surface-2"
                  onClick={() => {
                    setMore(false);
                    setBuying(true);
                  }}
                >
                  {tr("buyBags")}
                </button>
              </div>
            ) : null}
          </div>
        ) : null}
      </PageHead>

      <CardGrid min="sm">
        {typeStock.map(({ type: b, bags, kg, isDust }) => {
          const selected =
            filter != null &&
            filter.fines === isDust &&
            (isDust || Number(filter.kg) === Number(b.weight_kg));
          return (
            <button
              key={b.id}
              type="button"
              onClick={() =>
                setFilter(selected ? null : { fines: isDust, kg: String(b.weight_kg) })
              }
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
                  <span
                    className="mt-3 inline-flex min-h-11 items-center text-sm underline-offset-2 hover:underline"
                    onClick={(e) => {
                      e.stopPropagation();
                      setEditing(b);
                    }}
                  >
                    {tr("edit")}
                  </span>
                ) : null}
              </Card>
            </button>
          );
        })}
      </CardGrid>

      <Card className="overflow-x-auto">
        <h2 className="font-medium">{tr("bagsOnHand")}</h2>
        <table className="mt-4 w-full text-sm">
          <thead className="text-start text-ink-faint">
            <tr>
              <th>Lot</th>
              <th>{tr("grade")}</th>
              <th>{tr("weight")}</th>
              <th>{tr("bags")}</th>
              {allow("seeCost") ? <th>{tr("costPerBag")}</th> : null}
            </tr>
          </thead>
          <tbody>
            {shownLots.map((l) => {
              const cheap = allow("seeCost") && l.cost_per_bag != null && Number(l.cost_per_bag) < 10 && Number(l.cost_per_bag) > 0;
              return (
              <tr key={l.id as number} className="border-t border-line">
                <td>{String(l.id)}</td>
                <td>{lang === "ar" ? String(l.grade_ar ?? l.grade) : String(l.grade)}</td>
                <td><WeightPair kg={String(l.bag_weight_kg)} kgLabel={tr("kg")} tonLabel={tr("ton")} /></td>
                <td className="tabular">{String(l.bags_remaining)}</td>
                {allow("seeCost") ? (
                  <td>
                    <span className="tabular">{String(l.cost_per_bag)}</span>
                    {cheap ? <p className="text-xs text-warn">{tr("abnormalLotCost")}</p> : null}
                  </td>
                ) : null}
              </tr>
              );
            })}
          </tbody>
        </table>
      </Card>

      {(data?.purchases ?? []).length ? (
        <Card className="overflow-x-auto">
          <h2 className="font-medium">{tr("buyBags")}</h2>
          <table className="mt-4 w-full text-sm">
            <thead className="text-start text-ink-faint">
              <tr>
                <th>{tr("docDate")}</th>
                <th>{tr("supplier")}</th>
                <th>{tr("grade")}</th>
                <th>{tr("weight")}</th>
                <th>{tr("bags")}</th>
                {allow("seeCost") ? <th>{tr("amount")}</th> : null}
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
                  {allow("seeCost") ? <td className="tabular">{p.total_amount ?? "—"}</td> : null}
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      ) : null}

      <Card className="overflow-x-auto">
        <h2 className="font-medium">{tr("chambers")}</h2>
        <table className="mt-4 w-full text-sm">
          <thead className="text-start text-ink-faint">
            <tr>
              <th>B</th>
              <th>{tr("chamber")}</th>
              <th>{tr("bags")}</th>
              {allow("seeCost") ? <th>{tr("totalBatchCost")}</th> : null}
            </tr>
          </thead>
          <tbody>
            {(data?.batches ?? []).map((b) => (
              <tr key={b.id as number} className="border-t border-line">
                <td>{String(b.id)}</td>
                <td>{String(b.chamber)} · {String(b.status)}</td>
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
        />
      </Modal>
      <Modal
        open={buying}
        onOpenChange={(o) => !o && setBuying(false)}
        title={tr("buyBags")}
      >
        <BuyBagsForm
          onDone={async () => {
            setBuying(false);
            await reload();
            await load();
          }}
        />
      </Modal>
      <Modal
        open={sifting}
        onOpenChange={(o) => !o && setSifting(false)}
        title={tr("sift")}
      >
        <SiftForm
          lots={lots}
          onDone={async () => {
            setSifting(false);
            await reload();
            await load();
          }}
        />
      </Modal>
    </PageStack>
  );
}

function BagTypeForm({
  initial,
  onDone,
}: {
  initial: BagTypeRow | null;
  onDone: () => void;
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
          toast.error(err instanceof Error ? err.message : "Error");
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
      <div className="form-actions"><Button type="submit">{tr("save")}</Button></div>
    </form>
  );
}

function trimKgInput(raw: string): string {
  const n = Number(raw);
  if (!Number.isFinite(n)) return raw;
  return String(n);
}

function BuyBagsForm({ onDone }: { onDone: () => void }) {
  const { tr, boot, lang } = usePlant();
  const bagTypes = (boot?.bagTypes ?? []) as BagTypeRow[];
  const grades = boot?.grades ?? [];
  const suppliers = boot?.suppliers ?? [];
  const [docDate, setDocDate] = useState(todayISO());
  const [bagTypeId, setBagTypeId] = useState(bagTypes[0] ? String(bagTypes[0].id) : "");
  const [gradeId, setGradeId] = useState(grades[0] ? String(grades[0].id) : "");
  const [bags, setBags] = useState("10");
  const [price, setPrice] = useState(bagTypes[0]?.unit_price ?? "0.00");

  const selectedBag = bagTypes.find((b) => String(b.id) === bagTypeId);

  return (
    <form
      className="form-grid"
      onSubmit={async (e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        const qty = Number(bags);
        const weightKg = selectedBag?.weight_kg ?? "20";
        try {
          await saveCharcoalPurchase({
            data: {
              docDate,
              supplierId: Number(fd.get("supplierId")),
              gradeId: Number(gradeId),
              bagWeightKg: kgInputToKg(trimKgInput(String(weightKg))),
              bags: qty,
              pricePerBag: price,
              paymentMethod: String(fd.get("paymentMethod")) as "CashVault" | "Bank" | "CreditOnAccount",
              notes: String(fd.get("notes") ?? ""),
              clientNonce: nonce(),
            },
          });
          toast.success(tr("success"));
          onDone();
        } catch (err) {
          toast.error(err instanceof Error ? err.message : "Error");
        }
      }}
    >
      <Field label={tr("docDate")}>
        <Input type="date" value={docDate} onChange={(e) => setDocDate(e.target.value)} />
      </Field>
      <Field label={tr("supplier")}>
        <Select name="supplierId">
          {suppliers.map((s) => (
            <option key={s.id} value={s.id}>{s.name}</option>
          ))}
        </Select>
      </Field>
      <Field label={tr("bagType")}>
        <Select
          value={bagTypeId}
          onChange={(e) => {
            setBagTypeId(e.target.value);
            const next = bagTypes.find((b) => String(b.id) === e.target.value);
            if (next) setPrice(next.unit_price);
          }}
        >
          {bagTypes.map((b) => (
            <option key={b.id} value={b.id}>{locName(lang, b)}</option>
          ))}
        </Select>
      </Field>
      <Field label={tr("grade")}>
        <Select value={gradeId} onChange={(e) => setGradeId(e.target.value)}>
          {grades.map((g) => (
            <option key={g.id} value={g.id}>{locName(lang, g)}</option>
          ))}
        </Select>
      </Field>
      <Field label={tr("qtyBags")}>
        <Input value={bags} onChange={(e) => setBags(e.target.value)} inputMode="numeric" />
      </Field>
      <Field label={tr("bagPrice")}>
        <Input value={price} onChange={(e) => setPrice(e.target.value)} inputMode="decimal" />
      </Field>
      <Field label={tr("paymentMethod")}>
        <Select name="paymentMethod">
          <option value="CreditOnAccount">{tr("credit")}</option>
          <option value="CashVault">{tr("cashVault")}</option>
          <option value="Bank">{tr("bank")}</option>
        </Select>
      </Field>
      <Field label={tr("notes")}><Input name="notes" /></Field>
      <div className="form-actions"><Button type="submit">{tr("confirm")}</Button></div>
    </form>
  );
}

function typicalFines(bagsIn: number) {
  if (!Number.isFinite(bagsIn) || bagsIn < 1) return 0;
  return Math.round(bagsIn * 0.18);
}

function SiftForm({
  onDone,
  lots,
}: {
  onDone: () => void;
  lots: { grade_code?: string; bag_weight_kg: string; bags_remaining: number }[];
}) {
  const { tr, boot, lang } = usePlant();
  const bagTypes = (boot?.bagTypes ?? []) as BagTypeRow[];
  const grades = (boot?.grades ?? []).filter((g) => g.code !== "fines");
  const sourceTypes = bagTypes.filter((b) => b.code !== "small_dust");
  const stocked = lots.filter((l) => Number(l.bags_remaining) > 0 && String(l.grade_code) !== "fines");
  const firstLot = stocked[0];
  const defaultType =
    sourceTypes.find((b) => firstLot && Number(b.weight_kg) === Number(firstLot.bag_weight_kg)) ?? sourceTypes[0];
  const defaultGrade =
    grades.find((g) => firstLot && g.code === firstLot.grade_code) ?? grades[0];
  const [docDate, setDocDate] = useState(todayISO());
  const [bagTypeId, setBagTypeId] = useState(defaultType ? String(defaultType.id) : "");
  const [gradeId, setGradeId] = useState(defaultGrade ? String(defaultGrade.id) : "");
  const [bagsIn, setBagsIn] = useState("10");
  const preview = typicalFines(Number(bagsIn));
  const [fines, setFines] = useState(String(preview));
  const [good, setGood] = useState(String(Math.max(0, Number(bagsIn) - preview)));
  const [stock, setStock] = useState<number | null>(null);
  const selectedBag = sourceTypes.find((b) => String(b.id) === bagTypeId);
  const weight = selectedBag?.weight_kg ?? "20";

  useEffect(() => {
    const n = Number(bagsIn);
    const f = typicalFines(n);
    setFines(String(f));
    setGood(String(Math.max(0, (Number.isFinite(n) ? n : 0) - f)));
  }, [bagsIn]);

  useEffect(() => {
    if (!gradeId) return;
    void getBagStock({ data: { gradeId: Number(gradeId), bagWeightKg: weight } })
      .then((r) => setStock(r.bags))
      .catch(() => setStock(null));
  }, [gradeId, weight]);

  return (
    <form
      className="form-grid"
      onSubmit={async (e) => {
        e.preventDefault();
        const inn = Number(bagsIn);
        const g = Number(good);
        const f = Number(fines);
        if (stock != null && inn > stock) {
          toast.error(tr("insufficientWood").replace("wood", "bags"));
          return;
        }
        try {
          await saveSift({
            data: {
              docDate,
              sourceGradeId: Number(gradeId),
              sourceBagWeightKg: kgInputToKg(String(Number(weight))),
              bagsIn: inn,
              bagsGood: g,
              bagsFines: f,
              notes: "",
              clientNonce: nonce(),
            },
          });
          toast.success(tr("success"));
          onDone();
        } catch (err) {
          toast.error(err instanceof Error ? err.message : "Error");
        }
      }}
    >
      <p className="span-all text-sm text-ink-soft">{tr("siftHint")}</p>
      <Field label={tr("docDate")}>
        <Input type="date" value={docDate} onChange={(e) => setDocDate(e.target.value)} />
      </Field>
      <Field label={tr("bagType")}>
        <Select value={bagTypeId} onChange={(e) => setBagTypeId(e.target.value)}>
          {sourceTypes.map((b) => (
            <option key={b.id} value={b.id}>{locName(lang, b)}</option>
          ))}
        </Select>
      </Field>
      <Field label={tr("grade")}>
        <Select value={gradeId} onChange={(e) => setGradeId(e.target.value)}>
          {grades.map((g) => (
            <option key={g.id} value={g.id}>{locName(lang, g)}</option>
          ))}
        </Select>
      </Field>
      <Field label={tr("bagsIn")}>
        <Input value={bagsIn} onChange={(e) => setBagsIn(e.target.value)} inputMode="numeric" />
      </Field>
      <p className="text-sm text-ink-soft">
        {tr("bagsAvailable")}: {stock == null ? "…" : stock}
      </p>
      <Field label={tr("bagsFines")}>
        <Input value={fines} onChange={(e) => setFines(e.target.value)} inputMode="numeric" />
      </Field>
      <Field label={tr("bagsGood")}>
        <Input value={good} onChange={(e) => setGood(e.target.value)} inputMode="numeric" />
      </Field>
      <div className="form-actions"><Button type="submit">{tr("confirm")}</Button></div>
    </form>
  );
}

