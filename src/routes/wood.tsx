import { displayMoney, errorText, isolate } from "@/components/language";
import { AppShell } from "@/components/shell";
import { CorrectNote, PayField, RowActions, SupplierField, sayCounts, useSave } from "@/components/form-kit";
import { ListHead } from "@/components/month-choice";
import { usePlant } from "@/components/plant-state";
import { Button, Card, CardGrid, DateInput, DropItem, DropMenu, Field, Input, Modal, Money, PageHead, PageStack, Select, WeightInput, WeightPair, nonce, onEnterNext, todayISO } from "@/components/ui";
import { methodName, type PayMethod } from "@/components/wallet-options";
import { createSupplier, createWoodType, listWood, saveSupplierPayment, saveWoodCount, saveWoodDelivery } from "@/lib/plant/api";
import type { CashMethod } from "@/lib/plant/types";
import { docName } from "@/lib/plant/doc-names";
import { locName } from "@/lib/plant/i18n";
import { kgInputToTons, kgPriceToPerTon, perTonToKgPrice } from "@/lib/plant/units";
import { divAway, formatCents, formatTons, parseCents, parseTons, tonsTimesPrice } from "@/lib/plant/decimal";
import { formatCalendarAge, normalizeCutAge, type AgeInputUnit } from "@/lib/plant/wood-age";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

export const Route = createFileRoute("/wood")({ component: Page });

function Page() {
  return (
    <AppShell>
      <WoodInner />
    </AppShell>
  );
}

function WoodInner() {
  const { tr, boot, reload, lang } = usePlant();
  const [data, setData] = useState<Awaited<ReturnType<typeof listWood>> | null>(null);
  const [open, setOpen] = useState<"d" | "c" | "p" | "s" | "t" | "more" | null>(null);
  const [delivery, setDelivery] = useState<DeliveryRow | undefined>(undefined);
  const [payment, setPayment] = useState<PaymentRow | undefined>(undefined);
  const [month, setMonth] = useState("");
  const load = useCallback(async () => setData(await listWood({ data: { month: month || undefined } })), [month]);
  useEffect(() => {
    void load().catch((e) => toast.error(errorText(e)));
  }, [load]);

  return (
    <PageStack>
      <PageHead title={tr("wood")}>
        <Button onClick={() => { setDelivery(undefined); setOpen("d"); }}>{tr("delivery")}</Button>
        <Button variant="ghost" onClick={() => setOpen("c")}>{tr("countPile")}</Button>
        <DropMenu
          label={tr("moreActions")}
          open={open === "more"}
          onOpenChange={(next) => setOpen(next ? "more" : null)}
        >
          <DropItem onClick={() => { setPayment(undefined); setOpen("p"); }}>{tr("supplierPay")}</DropItem>
          <DropItem onClick={() => setOpen("s")}>{tr("add")} {tr("supplier")}</DropItem>
          <DropItem onClick={() => setOpen("t")}>{tr("addWoodType")}</DropItem>
        </DropMenu>
      </PageHead>

      <CardGrid min="sm">
        {(data?.types ?? boot?.woodTypes ?? []).map((b) => {
          const incoming = "incoming_tons" in b ? String(b.incoming_tons) : "0";
          const remaining = "remaining_tons" in b ? String(b.remaining_tons) : "0";
          const pile = data?.piles.find((p) => p.woodTypeId === b.id);
          return (
            <Link
              key={b.code}
              to="/woods/$code"
              params={{ code: b.code }}
              className="block"
            >
              <Card className="h-full transition-colors hover:border-accent/40">
                <p className="font-display text-2xl tracking-tight">{locName(lang, b)}</p>
                <p className="mt-3 text-xs font-medium tracking-wide text-ink-faint uppercase">{tr("incoming")}</p>
                <p className="mt-1 text-sm"><WeightPair tons={incoming} kgLabel={tr("kg")} tonLabel={tr("ton")} /></p>
                <p className="mt-3 text-xs font-medium tracking-wide text-ink-faint uppercase">{tr("remaining")}</p>
                <p className="mt-1 font-display text-xl tabular">
                  <WeightPair tons={remaining} kgLabel={tr("kg")} tonLabel={tr("ton")} />
                </p>
                {pile ? (
                  <p className="mt-3 text-xs text-ink-faint">
                    {tr("lastCount")}: {pile.lastCount ? isolate(pile.lastCount) : tr("neverCounted")} · {tr("usedSinceCount")}:{" "}
                    <WeightPair tons={pile.tonsSince} kgLabel={tr("kg")} tonLabel={tr("ton")} />
                  </p>
                ) : null}
              </Card>
            </Link>
          );
        })}
      </CardGrid>

      <CardGrid min="sm">
        {(data?.balances ?? []).map((b) => (
          <Card key={b.id}>
            <p className="text-sm text-ink-soft">{b.name}</p>
            <p className="text-xs text-ink-faint">{tr(b.balance.startsWith("-") ? "paidAhead" : "payable")}</p>
            <p className="font-display text-2xl"><Money value={b.balance.replace("-", "")} /></p>
          </Card>
        ))}
      </CardGrid>
      <Card className="overflow-x-auto">
        <ListHead title={tr("delivery")} month={month} onMonth={setMonth} />
        <table className="w-full text-sm">
          <thead className="text-start text-ink-faint">
            <tr>
              <th>{tr("docDate")}</th>
              <th>{tr("supplier")}</th>
              <th>{tr("woodType")}</th>
              <th>{tr("weight")}</th>
              <th>{tr("amount")}</th>
              <th>{tr("unloadingCost")}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {(data?.deliveries ?? []).map((d) => (
              <tr key={d.id} className="border-t border-line">
                <td>{d.doc_date.slice(0, 10)}</td>
                <td>{d.supplier}</td>
                <td>{lang === "ar" ? d.wood_type_ar : d.wood_type}</td>
                <td><WeightPair tons={d.weight_tons} kgLabel={tr("kg")} tonLabel={tr("ton")} /></td>
                <td><Money value={d.total_amount} /></td>
                <td><Money value={d.unloading_cost} /></td>
                <td>
                  <RowActions
                    kind="WoodDelivery"
                    id={d.id}
                    replaces={d.replaces_id}
                    onCorrect={() => {
                      setDelivery(d);
                      setOpen("d");
                    }}
                    onDone={load}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      {data?.payments.length || month ? (
        <Card className="overflow-x-auto">
          <ListHead title={tr("supplierPayments")} month={month} onMonth={setMonth} />
          <table className="w-full text-sm">
            <tbody>
              {(data?.payments ?? []).map((p) => (
                <tr key={p.id} className="border-t border-line">
                  <td>{p.doc_date.slice(0, 10)}</td>
                  <td>{p.supplier}</td>
                  <td><Money value={p.amount} /></td>
                  <td>{[methodName(tr, p.payment_method), p.part_of_purchase ? docName(p.notes)[lang] : p.notes].filter(Boolean).join(" · ")}</td>
                  <td>
                    {p.part_of_purchase ? null : (
                      <RowActions
                        kind="SupplierPayment"
                        id={p.id}
                        replaces={p.replaces_id}
                        onCorrect={() => {
                          setPayment(p);
                          setOpen("p");
                        }}
                        onDone={load}
                      />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      ) : null}
      {data?.counts.length ? <WoodCounts counts={data.counts} types={data.types} /> : null}
      <Modal open={open === "c"} onOpenChange={(o) => !o && setOpen(null)} title={tr("countPile")}>
        <CountForm
          types={data?.types ?? []}
          onDone={async () => {
            setOpen(null);
            await load();
            await reload();
          }}
        />
      </Modal>
      <Modal open={open === "d"} onOpenChange={(o) => !o && setOpen(null)} title={tr("delivery")}>
        <DeliveryForm
          correct={delivery}
          onDone={async () => {
            setOpen(null);
            await load();
            await reload();
          }}
        />
      </Modal>
      <Modal open={open === "p"} onOpenChange={(o) => !o && setOpen(null)} title={tr("supplierPay")}>
        <PayForm
          correct={payment}
          onDone={async () => {
            setOpen(null);
            await load();
          }}
        />
      </Modal>
      <Modal open={open === "s"} onOpenChange={(o) => !o && setOpen(null)} title={tr("supplier")}>
        <form
          className="form-grid"
          onSubmit={async (e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            try {
              await createSupplier({ data: { name: String(fd.get("name")), phone: String(fd.get("phone") ?? "") } });
              toast.success(tr("success"));
              setOpen(null);
              await reload();
              await load();
            } catch (err) {
              toast.error(errorText(err));
            }
          }}
        >
          <Field label={tr("name")}><Input name="name" required /></Field>
          <Field label={tr("phone")}><Input name="phone" /></Field>
          <div className="form-actions"><Button type="submit">{tr("save")}</Button></div>
        </form>
      </Modal>
      <Modal open={open === "t"} onOpenChange={(o) => !o && setOpen(null)} title={tr("addWoodType")}>
        <form
          className="form-grid"
          onSubmit={async (e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            try {
              await createWoodType({
                data: {
                  nameEn: String(fd.get("nameEn") ?? ""),
                  nameAr: String(fd.get("nameAr") ?? ""),
                },
              });
              toast.success(tr("success"));
              setOpen(null);
              await reload();
              await load();
            } catch (err) {
              toast.error(errorText(err));
            }
          }}
        >
          <Field label={tr("nameEn")}><Input name="nameEn" required /></Field>
          <Field label={tr("nameAr")}><Input name="nameAr" /></Field>
          <div className="form-actions"><Button type="submit">{tr("save")}</Button></div>
        </form>
      </Modal>
    </PageStack>
  );
}

type AgePatch = { kg: string; unit: AgeInputUnit; value: string };
type DeliveryRow = Awaited<ReturnType<typeof listWood>>["deliveries"][number];
type PaymentRow = Awaited<ReturnType<typeof listWood>>["payments"][number];

export function DeliveryForm({
  onDone,
  lockTypeId,
  correct,
}: {
  onDone: () => void;
  lockTypeId?: number;
  correct?: DeliveryRow;
}) {
  const { tr, boot, lang } = usePlant();
  const { busy, save } = useSave();
  const [clientNonce] = useState(nonce);
  const [docDate, setDocDate] = useState(correct?.doc_date.slice(0, 10) ?? todayISO());
  const [supplierId, setSupplierId] = useState(String(correct?.supplier_id ?? boot?.suppliers[0]?.id ?? ""));
  const [price, setPrice] = useState(correct ? perTonToKgPrice(correct.price_per_ton) : "");
  const [unloading, setUnloading] = useState(correct?.unloading_cost ?? "0");
  const [patches, setPatches] = useState<AgePatch[]>(() =>
    correct?.patches?.length
      ? correct.patches.map((p) => ({
          kg: String(Number(p.weightTons) * 1000),
          unit: p.ageUnit as AgeInputUnit,
          value: String(p.ageValue),
        }))
      : [{ kg: "", unit: "NOW", value: "0" }],
  );
  const types = boot?.woodTypes ?? [];
  const defaultType = correct?.wood_type_id ?? lockTypeId ?? types[0]?.id;
  const today = todayISO();

  function setPatch(i: number, next: Partial<AgePatch>) {
    setPatches((rows) => rows.map((r, n) => (n === i ? { ...r, ...next } : r)));
  }

  return (
    <form
      className="form-grid"
      onKeyDown={onEnterNext}
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        void save(async () => {
          const payload = patches.map((p) => ({
            weightTons: kgInputToTons(p.kg),
            ageUnit: p.unit,
            ageValue: p.unit === "NOW" ? 0 : Number(p.value || "0"),
          }));
          const weightTons = formatTons(payload.reduce((s, p) => s + parseTons(p.weightTons), 0n));
          const saved = await saveWoodDelivery({
            data: {
              docDate,
              supplierId: Number(supplierId),
              woodTypeId: Number(fd.get("woodTypeId")),
              weightTons,
              pricePerTon: kgPriceToPerTon(price),
              notes: String(fd.get("notes") ?? ""),
              clientNonce,
              corrects: correct?.id,
              patches: payload,
              unloadingCost: unloading.trim() || "0",
              unloadingMethod: String(fd.get("unloadingMethod")) as PayMethod,
            },
          });
          toast.success(tr("success"));
          sayCounts(tr, saved.counts);
          onDone();
        });
      }}
    >
      <CorrectNote show={correct != null} />
      <Field label={tr("docDate")}><DateInput value={docDate} onChange={(e) => setDocDate(e.target.value)} /></Field>
      <SupplierField value={supplierId} onChange={setSupplierId} />
      <Field label={tr("woodType")}>
        <Select name="woodTypeId" defaultValue={defaultType ? String(defaultType) : undefined} disabled={lockTypeId != null}>
          {types.map((s) => <option key={s.id} value={s.id}>{locName(lang, s)}</option>)}
        </Select>
        {lockTypeId != null ? <input type="hidden" name="woodTypeId" value={lockTypeId} /> : null}
      </Field>
      <Field label={tr("pricePerKg")}>
        <Input value={price} onChange={(e) => setPrice(e.target.value)} inputMode="decimal" required />
      </Field>
      {patches.map((p, i) => {
        let preview = "";
        try {
          const n = normalizeCutAge({
            receiptDate: docDate,
            unit: p.unit,
            value: p.unit === "NOW" ? 0 : Number(p.value || "0"),
          });
          const at = n.ageDaysAtReceipt;
          preview = `${tr("cutDate")}: ${isolate(n.cutDate)} · ${tr("ageAtReceipt")}: ${at} ${tr("ageDays")}${
            n.coercedToNow ? ` (${tr("coercedNow")})` : ""
          }`;
          if (docDate !== today) {
            preview += ` · ${tr("currentAge")}: ${formatCalendarAge(n.cutDate, today, lang)}`;
          }
        } catch (err) {
          preview = errorText(err);
        }
        return (
          <div key={i} className="span-all rounded-[var(--radius-md)] border border-line p-3">
            <p className="mb-2 text-xs font-medium tracking-wide text-ink-faint uppercase">
              {tr("woodPatch")} {patches.length > 1 ? i + 1 : ""}
            </p>
            <div className="form-grid">
              <WeightInput label={tr("weightKg")} value={p.kg} onChange={(kg) => setPatch(i, { kg })} />
              <Field label={tr("woodAge")}>
                <Select
                  value={p.unit}
                  onChange={(e) => setPatch(i, { unit: e.target.value as AgeInputUnit, value: e.target.value === "NOW" ? "0" : p.value })}
                >
                  <option value="NOW">{tr("ageNow")}</option>
                  <option value="DAYS">{tr("ageDays")}</option>
                  <option value="WEEKS">{tr("ageWeeks")}</option>
                  <option value="MONTHS">{tr("ageMonths")}</option>
                </Select>
              </Field>
              {p.unit !== "NOW" ? (
                <Field label={p.unit === "DAYS" ? tr("ageDays") : p.unit === "WEEKS" ? tr("ageWeeks") : tr("ageMonths")}>
                  <Input
                    inputMode="numeric"
                    value={p.value}
                    onChange={(e) => setPatch(i, { value: e.target.value })}
                  />
                </Field>
              ) : null}
            </div>
            {preview ? <p className="mt-2 text-sm text-ink-soft">{preview}</p> : null}
            {patches.length > 1 ? (
              <button
                type="button"
                className="mt-2 text-sm text-ink-faint underline-offset-2 hover:underline"
                onClick={() => setPatches((rows) => rows.filter((_, n) => n !== i))}
              >
                {tr("removePatch")}
              </button>
            ) : null}
          </div>
        );
      })}
      <div className="span-all">
        <Button
          type="button"
          variant="ghost"
          onClick={() => setPatches((rows) => [...rows, { kg: "0", unit: "NOW", value: "0" }])}
        >
          {tr("addPatch")}
        </Button>
      </div>
      <Field label={tr("unloadingCost")}>
        <Input value={unloading} onChange={(e) => setUnloading(e.target.value)} inputMode="decimal" />
      </Field>
      <PayField label={tr("unloadingPaid")} name="unloadingMethod" initial={correct?.unloading_method} credit />
      <p className="span-all text-sm text-ink-soft">
        {(() => {
          try {
            const tons = patches.reduce((s, p) => s + parseTons(kgInputToTons(p.kg || "0")), 0n);
            const wood = tonsTimesPrice(tons, parseCents(kgPriceToPerTon(price || "0")));
            const all = wood + parseCents(unloading.trim() || "0");
            const perTon = tons > 0n ? divAway(all * 10_000n, tons) : 0n;
            return `${tr("computedTotal")}: ${displayMoney(formatCents(wood))} · ${tr("woodWithUnloading")}: ${displayMoney(formatCents(all))} · ${tr("costPerTon")}: ${displayMoney(formatCents(perTon))}`;
          } catch {
            return "—";
          }
        })()}
      </p>
      <Field label={tr("notes")}><Input name="notes" defaultValue={correct?.notes} /></Field>
      <div className="form-actions"><Button type="submit" disabled={busy}>{tr("confirm")}</Button></div>
    </form>
  );
}

type WoodData = Awaited<ReturnType<typeof listWood>>;

/** Each count day: what the books said, what was there, and what the runs of that pile really cost. */
function WoodCounts({ counts, types }: { counts: WoodData["counts"]; types: WoodData["types"] }) {
  const { tr, lang } = usePlant();
  return (
    <Card className="overflow-x-auto">
      <h2 className="mb-3 font-medium">{tr("woodCounts")}</h2>
      <table className="w-full text-sm">
        <thead className="text-start text-ink-faint">
          <tr>
            <th>{tr("docDate")}</th>
            <th>{tr("woodType")}</th>
            <th>{tr("booksSay")}</th>
            <th>{tr("countedWood")}</th>
            <th>{tr("lossOrGain")}</th>
            <th>{tr("settledCost")}</th>
          </tr>
        </thead>
        <tbody>
          {counts.map((c) => {
            const type = types.find((t) => t.id === c.woodTypeId);
            return (
              <tr key={`${c.docDate}-${c.woodTypeId}`} className="border-t border-line align-top">
                <td>{c.docDate}</td>
                <td>{type ? locName(lang, type) : c.woodTypeId}</td>
                <td><WeightPair tons={c.tonsExpected} kgLabel={tr("kg")} tonLabel={tr("ton")} /></td>
                <td><WeightPair tons={c.tonsCounted} kgLabel={tr("kg")} tonLabel={tr("ton")} /></td>
                <td>
                  <Money value={c.valueDifference} />
                  {c.warn ? <p className="max-w-56 text-xs text-ember">{tr("bigDifference")}</p> : null}
                </td>
                <td>
                  {c.runs.map((r) => (
                    <p key={r.batchId}>
                      {tr("kiln")} {r.chamberId} · {tr("kilnRun")} {r.batchId}:{" "}
                      {r.settledCostPerBag ? (
                        <><Money value={r.costPerBag} /> → <Money value={r.settledCostPerBag} /></>
                      ) : "—"}
                    </p>
                  ))}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Card>
  );
}

function CountForm({ types, onDone }: { types: WoodData["types"]; onDone: () => void }) {
  const { tr, lang } = usePlant();
  const [typeId, setTypeId] = useState(String(types[0]?.id ?? ""));
  const [counted, setCounted] = useState("");
  const [toLoad, setToLoad] = useState("0");
  const type = types.find((t) => String(t.id) === typeId);
  let difference: bigint | null = null;
  try {
    if (type && counted.trim()) {
      const left = parseTons(type.remaining_tons) - parseTons(kgInputToTons(toLoad || "0"));
      difference = parseTons(kgInputToTons(counted)) - left;
    }
  } catch {
    difference = null;
  }
  return (
    <form
      className="form-grid"
      onKeyDown={onEnterNext}
      onSubmit={async (e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        try {
          const r = await saveWoodCount({
            data: {
              docDate: String(fd.get("docDate")),
              woodTypeId: Number(typeId),
              tonsCounted: kgInputToTons(counted),
              tonsToLoad: kgInputToTons(toLoad || "0"),
              pricePerTon: String(fd.get("pricePerTon") ?? ""),
              notes: String(fd.get("notes") ?? ""),
              clientNonce: nonce(),
            },
          });
          if (Number(r.tonsDifference) === 0) toast.success(tr("pileMatches"));
          else toast.success(`${tr("lossOrGain")}: ${displayMoney(r.valueDifference)}`);
          if (r.warn) toast.warning(tr("bigDifference"));
          onDone();
        } catch (err) {
          toast.error(errorText(err));
        }
      }}
    >
      <p className="span-all text-sm text-ink-soft">{tr("countHint")}</p>
      <Field label={tr("docDate")}><DateInput name="docDate" defaultValue={todayISO()} /></Field>
      <Field label={tr("woodType")}>
        <Select value={typeId} onChange={(e) => setTypeId(e.target.value)}>
          {types.map((t) => <option key={t.id} value={t.id}>{locName(lang, t)}</option>)}
        </Select>
      </Field>
      <WeightInput label={tr("countedKg")} value={counted} onChange={setCounted} />
      <WeightInput label={tr("toLoadKg")} value={toLoad} onChange={setToLoad} />
      {type && Number(type.incoming_tons) === 0 ? (
        <Field label={tr("firstPrice")}><Input name="pricePerTon" inputMode="decimal" /></Field>
      ) : null}
      <Field label={tr("notes")}><Input name="notes" /></Field>
      <p className="span-all text-sm text-ink-soft">
        {tr("booksSay")}: <WeightPair tons={type?.remaining_tons ?? "0"} kgLabel={tr("kg")} tonLabel={tr("ton")} />
        {difference != null && difference !== 0n ? (
          <>
            {" · "}{difference < 0n ? tr("missingWood") : tr("foundWood")}:{" "}
            <WeightPair tons={formatTons(difference < 0n ? -difference : difference)} kgLabel={tr("kg")} tonLabel={tr("ton")} />
          </>
        ) : null}
      </p>
      <div className="form-actions"><Button type="submit" disabled={!counted.trim()}>{tr("confirm")}</Button></div>
    </form>
  );
}

function PayForm({ correct, onDone }: { correct?: PaymentRow; onDone: () => void }) {
  const { tr, boot } = usePlant();
  const { busy, save } = useSave();
  const [clientNonce] = useState(nonce);
  const [supplierId, setSupplierId] = useState(String(correct?.supplier_id ?? boot?.suppliers[0]?.id ?? ""));
  return (
    <form
      className="form-grid"
      onKeyDown={onEnterNext}
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        void save(async () => {
          await saveSupplierPayment({
            data: {
              docDate: String(fd.get("docDate")),
              supplierId: Number(supplierId),
              amount: String(fd.get("amount")),
              paymentMethod: String(fd.get("paymentMethod")) as CashMethod,
              notes: String(fd.get("notes") ?? ""),
              advance: fd.get("advance") === "on",
              clientNonce,
              corrects: correct?.id,
            },
          });
          toast.success(tr("success"));
          onDone();
        });
      }}
    >
      <CorrectNote show={correct != null} />
      <Field label={tr("docDate")}><DateInput name="docDate" defaultValue={correct?.doc_date.slice(0, 10) ?? todayISO()} /></Field>
      <SupplierField value={supplierId} onChange={setSupplierId} />
      <Field label={tr("amount")}><Input name="amount" inputMode="decimal" defaultValue={correct?.amount} required /></Field>
      <PayField name="paymentMethod" initial={correct?.payment_method} />
      <Field label={tr("notes")}><Input name="notes" defaultValue={correct?.notes} /></Field>
      <label className="span-all flex items-center gap-2 text-sm"><input type="checkbox" name="advance" />{tr("advanceToo")}</label>
      <div className="form-actions"><Button type="submit" disabled={busy}>{tr("confirm")}</Button></div>
    </form>
  );
}
