import { usePlant } from "@/components/plant-state";
import { Badge, Button, Card, Field, Input, Modal, Money, Select, WeightInput, WeightPair, todayISO } from "@/components/ui";
import {
  getClosePreview,
  getHomeSnapshot,
  saveDirectCost,
  saveFinishBatch,
  saveStartBatch,
} from "@/lib/plant/api";
import { locName } from "@/lib/plant/i18n";
import { kgInputToTons } from "@/lib/plant/units";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";

type Snap = Awaited<ReturnType<typeof getHomeSnapshot>>;

export function ChamberBoard({ compact }: { compact?: boolean }) {
  const [snap, setSnap] = useState<Snap | null>(null);
  async function refresh() {
    setSnap(await getHomeSnapshot());
  }
  useEffect(() => {
    void refresh().catch((e) => toast.error(String(e.message ?? e)));
  }, []);
  if (!snap) return <p className="text-sm text-ink-soft">…</p>;
  return <Board snap={snap} compact={compact} onRefresh={refresh} />;
}

function Board({
  snap,
  compact,
  onRefresh,
}: {
  snap: Snap;
  compact?: boolean;
  onRefresh: () => Promise<void>;
}) {
  const { tr, lang, allow, boot, reload } = usePlant();
  const [startFor, setStartFor] = useState<number | null>(null);
  const [runFor, setRunFor] = useState<number | null>(null);

  return (
    <div className="space-y-6">
      {!compact ? (
        <div>
          <h1 className="font-display text-3xl">{tr("chambers")}</h1>
          <p className="mt-1 text-sm text-ink-soft">
            {tr("startBatch")} → {tr("addExpense")} → {tr("finishChamber")}
          </p>
        </div>
      ) : null}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {snap.chambers.map((c) => {
          const running = Boolean(c.batch_id);
          return (
            <button
              key={c.id}
              type="button"
              onClick={() => {
                if (!running && allow("startBatch") && c.status === "Available") setStartFor(c.id);
                else if (running) setRunFor(c.batch_id);
              }}
              className="rounded-[var(--radius-lg)] border border-line bg-surface p-4 text-start shadow-[var(--shadow-card)]"
            >
              <div className="flex items-start justify-between gap-2">
                <p className="font-display text-xl">{lang === "ar" ? c.name_ar : c.name_en}</p>
                <StatusBadge status={running ? "Running" : c.status} running={running} />
              </div>
              {running ? (
                <p className="mt-3 text-sm text-ink-soft">
                  B{c.batch_id} · {lang === "ar" ? (c.wood_type_ar ?? c.wood_type) : c.wood_type} ·{" "}
                  <WeightPair tons={c.wood_tons} kgLabel={tr("kg")} tonLabel={tr("ton")} />
                </p>
              ) : (
                <p className="mt-3 text-sm text-ink-faint">{allow("startBatch") ? tr("startBatch") : "\u00a0"}</p>
              )}
              <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-bg-sunken">
                <div
                  className="h-full bg-ember"
                  style={{ width: running ? "55%" : c.status === "Closed" ? "100%" : "0%" }}
                />
              </div>
            </button>
          );
        })}
      </div>
      {!compact ? (
        <div className="grid gap-4 md:grid-cols-2">
          <Card>
            <h3 className="text-sm font-medium text-ink-soft">{tr("woodOnHand")}</h3>
            <ul className="mt-3 space-y-2 text-sm">
              {snap.wood.map((w) => (
                <li key={w.code} className="flex justify-between gap-3">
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
            <h3 className="text-sm font-medium text-ink-soft">{tr("bagsOnHand")}</h3>
            <ul className="mt-3 space-y-2 text-sm">
              {snap.bags.filter((b) => b.kg && Number(b.bags) > 0).map((b) => (
                <li key={`${b.grade}-${b.kg}`} className="flex justify-between gap-3">
                  <span>{lang === "ar" ? b.grade_ar : b.grade} {b.kg}{tr("kg")}</span>
                  <span className="tabular">{b.bags}</span>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      ) : null}

      <StartModal
        chamberId={startFor}
        onClose={() => setStartFor(null)}
        onSaved={async () => {
          setStartFor(null);
          await reload();
          await onRefresh();
        }}
        types={(boot?.woodTypes ?? []) as { id: number; name_en: string; name_ar: string }[]}
      />
      <RunModal
        batchId={runFor}
        onClose={() => setRunFor(null)}
        onSaved={async () => {
          setRunFor(null);
          await reload();
          await onRefresh();
        }}
      />
    </div>
  );
}

function StatusBadge({ status, running }: { status: string; running?: boolean }) {
  const tone = running ? "ember" : status === "Available" ? "ok" : status === "Maintenance" ? "warn" : "neutral";
  const { tr } = usePlant();
  const label = running ? tr("running") : status === "Available" ? tr("available") : status;
  return <Badge tone={tone}>{label}</Badge>;
}

function StartModal({
  chamberId,
  onClose,
  onSaved,
  types,
}: {
  chamberId: number | null;
  onClose: () => void;
  onSaved: () => void;
  types: { id: number; name_en: string; name_ar: string }[];
}) {
  const { tr, lang } = usePlant();
  const [woodTypeId, setWoodTypeId] = useState<number>(types[0]?.id ?? 1);
  const [weight, setWeight] = useState("10000");
  const [date, setDate] = useState(todayISO());
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (types[0]) setWoodTypeId(types[0].id);
  }, [types, chamberId]);
  return (
    <Modal open={chamberId != null} onOpenChange={(o) => !o && onClose()} title={tr("startBatch")}>
      <form
        className="space-y-3"
        onSubmit={async (e) => {
          e.preventDefault();
          if (chamberId == null) return;
          setBusy(true);
          try {
            await saveStartBatch({
              data: {
                chamberId,
                woodTypeId,
                woodConsumedTons: kgInputToTons(weight),
                startDocDate: date,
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
        <Field label={tr("woodType")}>
          <Select value={String(woodTypeId)} onChange={(e) => setWoodTypeId(Number(e.target.value))}>
            {types.map((t) => (
              <option key={t.id} value={t.id}>{locName(lang, t)}</option>
            ))}
          </Select>
        </Field>
        <WeightInput label={tr("consumeTons")} value={weight} onChange={setWeight} />
        <Field label={tr("docDate")}>
          <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>{tr("cancel")}</Button>
          <Button type="submit" disabled={busy}>{tr("confirm")}</Button>
        </div>
      </form>
    </Modal>
  );
}

function RunModal({
  batchId,
  onClose,
  onSaved,
}: {
  batchId: number | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { tr, allow, boot, lang } = usePlant();
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof getClosePreview>> | null>(null);
  const bagTypes = boot?.bagTypes ?? [];
  const [bags, setBags] = useState("150");
  const [bagTypeId, setBagTypeId] = useState<number>(bagTypes[0]?.id ?? 0);
  const [price, setPrice] = useState(bagTypes[0] ? String(bagTypes[0].unit_price) : "0.00");
  const [date, setDate] = useState(todayISO());
  const [expAmt, setExpAmt] = useState("");
  const [expDesc, setExpDesc] = useState("");
  const [catId, setCatId] = useState<number>(boot?.categories?.[0]?.id ?? 0);
  const [pay, setPay] = useState<"CashVault" | "Bank" | "CreditOnAccount">("CashVault");

  async function load() {
    if (batchId == null) return;
    const p = await getClosePreview({ data: { batchId } });
    setPreview(p);
  }

  useEffect(() => {
    if (batchId == null) {
      setPreview(null);
      return;
    }
    void load().catch((e) => toast.error(String(e.message ?? e)));
  }, [batchId]);

  useEffect(() => {
    if (batchId == null) return;
    const list = boot?.bagTypes ?? [];
    const bt = list.find((b) => b.id === bagTypeId) ?? list[0];
    if (bt) {
      setBagTypeId(bt.id);
      setPrice(String(bt.unit_price));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batchId]);

  const closed = preview?.batch.status === "Closed";

  return (
    <Modal open={batchId != null} onOpenChange={(o) => !o && onClose()} title={`${tr("chamber")} B${batchId ?? ""}`}>
      {preview ? (
        <div className="space-y-5 text-sm">
          <div className="rounded-[var(--radius-md)] bg-bg-sunken p-3">
            <p className="text-ink-soft">{tr("consumeTons")}</p>
            <p className="mt-1 font-display text-xl">
              <WeightPair tons={preview.batch.wood_consumed_tons} kgLabel={tr("kg")} tonLabel={tr("ton")} />
            </p>
            {allow("seeCost") ? (
              <p className="mt-2 text-ink-soft">{tr("directCosts")}: <Money value={preview.totalDirectCost} /></p>
            ) : null}
          </div>

          <div>
            <h3 className="font-medium">{tr("expenses")}</h3>
            <ul className="mt-2 space-y-1">
              {(preview.costs ?? []).length ? (
                preview.costs.map((c, i) => (
                  <li key={i} className="flex justify-between gap-3 border-t border-line py-2 first:border-t-0">
                    <span>{c.description || tr("expenses")}</span>
                    <Money value={c.amount} hide={!allow("seeMoney")} />
                  </li>
                ))
              ) : (
                <li className="text-ink-faint">{tr("addExpense")}</li>
              )}
            </ul>
            {!closed ? (
              <form
                className="mt-3 grid gap-2 sm:grid-cols-2"
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (batchId == null) return;
                  try {
                    await saveDirectCost({
                      data: {
                        batchId,
                        categoryId: catId,
                        amount: expAmt,
                        paymentMethod: pay,
                        docDate: date,
                        description: expDesc,
                      },
                    });
                    toast.success(tr("success"));
                    setExpAmt("");
                    setExpDesc("");
                    await load();
                  } catch (err) {
                    toast.error(err instanceof Error ? err.message : "Error");
                  }
                }}
              >
                <Field label={tr("category")}>
                  <Select value={String(catId)} onChange={(e) => setCatId(Number(e.target.value))}>
                    {(boot?.categories ?? []).map((c) => (
                      <option key={c.id} value={c.id}>{lang === "ar" ? c.name_ar : c.name_en}</option>
                    ))}
                  </Select>
                </Field>
                <Field label={tr("amount")}>
                  <Input value={expAmt} onChange={(e) => setExpAmt(e.target.value)} inputMode="decimal" required />
                </Field>
                <Field label={tr("paymentMethod")}>
                  <Select value={pay} onChange={(e) => setPay(e.target.value as typeof pay)}>
                    <option value="CashVault">{tr("cashVault")}</option>
                    <option value="Bank">{tr("bank")}</option>
                    <option value="CreditOnAccount">{tr("credit")}</option>
                  </Select>
                </Field>
                <Field label={tr("description")}>
                  <Input value={expDesc} onChange={(e) => setExpDesc(e.target.value)} />
                </Field>
                <div className="sm:col-span-2">
                  <Button type="submit">{tr("addExpense")}</Button>
                </div>
              </form>
            ) : null}
          </div>

          {!closed && allow("closeBatch") ? (
            <form
              className="space-y-3 border-t border-line pt-4"
              onSubmit={async (e) => {
                e.preventDefault();
                if (batchId == null) return;
                try {
                  await saveFinishBatch({
                    data: {
                      batchId,
                      totalBags: Number(bags),
                      bagTypeId,
                      pricePerBag: price,
                      endDocDate: date,
                    },
                  });
                  toast.success(tr("success"));
                  onSaved();
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : "Error");
                }
              }}
            >
              <h3 className="font-medium">{tr("finishChamber")}</h3>
              <Field label={tr("bagsOut")}>
                <Input value={bags} onChange={(e) => setBags(e.target.value)} inputMode="numeric" required />
              </Field>
              <Field label={tr("bagType")}>
                <Select
                  value={String(bagTypeId)}
                  onChange={(e) => {
                    const id = Number(e.target.value);
                    setBagTypeId(id);
                    const bt = bagTypes.find((b) => b.id === id);
                    if (bt) setPrice(String(bt.unit_price));
                  }}
                >
                  {bagTypes.map((b) => (
                    <option key={b.id} value={b.id}>
                      {locName(lang, b)} · {b.weight_kg} {tr("kg")}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label={tr("bagPrice")}>
                <Input value={price} onChange={(e) => setPrice(e.target.value)} inputMode="decimal" required />
              </Field>
              <Field label={tr("docDate")}>
                <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
              </Field>
              <Button type="submit">{tr("finishChamber")}</Button>
            </form>
          ) : null}
        </div>
      ) : (
        <p>…</p>
      )}
    </Modal>
  );
}
