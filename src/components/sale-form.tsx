import { CorrectNote, PackingPicker, SupplierField, packingRows, packingUses, useSave } from "@/components/form-kit";
import { usePlant } from "@/components/plant-state";
import { Button, DateInput, Field, Input, Select, nonce, onEnterNext, todayISO } from "@/components/ui";
import { methodOptions, type PayMethod, walletOptions } from "@/components/wallet-options";
import { getBagStock, type listSales, saveSale } from "@/lib/plant/api";
import { bagsTimesPrice, displayMoney, dustBagsFor, formatCents, formatKg, parseCents, parseKg } from "@/lib/plant/decimal";
import { locName, type DictKey } from "@/lib/plant/i18n";
import {
  KILO_BAG,
  SALE_CHANNELS,
  SALE_COST_KINDS,
  type SaleChannel,
  type SaleCostKind,
  type Wallet,
  isSortedGrade,
  paymentWallet,
} from "@/lib/plant/types";
import { typedNumber, weightLabel } from "@/lib/plant/units";
import { useEffect, useState } from "react";
import { toast } from "sonner";

export type SaleRow = Awaited<ReturnType<typeof listSales>>["sales"][number];

export const CHANNEL_NAME: Record<SaleChannel, DictKey> = {
  Shop: "channelShop",
  Local: "channelLocal",
  Export: "channelExport",
};
const COST_NAME: Record<SaleCostKind, DictKey> = {
  Transport: "costTransport",
  Loading: "costLoading",
  Commission: "costCommission",
  Other: "other",
};

type Paid = "none" | "full" | "part";
type CostRow = { key: string; kind: SaleCostKind; amount: string; method: PayMethod; supplierId: string };

/** Text the owner is still typing is not an error yet. */
function attempt<T>(work: () => T, fallback: T): T {
  try {
    return work();
  } catch {
    return fallback;
  }
}

export function SaleForm({ correct, onDone }: { correct?: SaleRow; onDone: () => void }) {
  const { tr, boot, lang, allow } = usePlant();
  const { busy, save } = useSave();
  const bagTypes = (boot?.bagTypes ?? []).filter((b) => b.code !== "small_dust");
  const grades = (boot?.grades ?? [])
    .filter((g) => g.code !== "fines")
    .sort((a, b) => Number(isSortedGrade(b.code)) - Number(isSortedGrade(a.code)) || Number(b.code === "natural") - Number(a.code === "natural"));
  const suppliers = boot?.suppliers ?? [];

  const [clientNonce] = useState(nonce);
  const [docDate, setDocDate] = useState(correct?.doc_date.slice(0, 10) ?? todayISO());
  const [customerId, setCustomerId] = useState(String(correct?.customer_id ?? boot?.customers[0]?.id ?? ""));
  const [channel, setChannel] = useState<SaleChannel>(correct?.channel ?? "Local");
  const [gradeId, setGradeId] = useState(correct?.grade_id ?? grades[0]?.id ?? 0);
  const sorted = isSortedGrade(grades.find((g) => g.id === gradeId)?.code ?? "");
  const bagOfRow =
    bagTypes.find((b) => b.id === correct?.bag_type_id) ??
    bagTypes.find((b) => correct && Number(b.weight_kg) === Number(correct.bag_weight_kg)) ??
    bagTypes[0];
  const [bagTypeId, setBagTypeId] = useState(String(bagOfRow?.id ?? ""));
  const bag = bagTypes.find((b) => String(b.id) === bagTypeId);
  const [bags, setBags] = useState(String(correct ? (correct.bag_count ?? correct.quantity_bags) : ""));
  const [average, setAverage] = useState(correct?.average_bag_kg ?? "");
  const [price, setPrice] = useState(correct?.unit_price ?? "");
  const [paid, setPaid] = useState<Paid>(() => {
    if (!correct || Number(correct.paid_with_sale) === 0) return "none";
    return correct.payment_method === "Mixed" ? "part" : "full";
  });
  const [part, setPart] = useState(correct && Number(correct.paid_with_sale) > 0 ? correct.paid_with_sale : "");
  const [wallet, setWallet] = useState<Wallet>(correct?.paid_wallet ?? "Vault");
  const [packing, setPacking] = useState(packingRows(correct?.packing));
  const [costs, setCosts] = useState<CostRow[]>(
    (correct?.costs ?? []).map((c) => ({
      key: nonce(), kind: c.kind, amount: c.amount, method: c.paymentMethod as PayMethod, supplierId: String(c.supplierId ?? ""),
    })),
  );
  const [notes, setNotes] = useState(correct?.notes ?? "");
  const [stock, setStock] = useState<number | null>(null);

  const listedKg = String(bag?.weight_kg ?? "20.000");
  const stockKg = sorted ? KILO_BAG : listedKg;
  const averageKg = average.trim() || listedKg;
  const count = typedNumber(bags) || 0;
  const siftRate = String((boot?.company as { sift_percent?: string } | null)?.sift_percent ?? "0");
  // Raw charcoal still loses a fixed part as dust, until the go-live date sets it to zero.
  const dust = sorted ? 0 : dustBagsFor(count, siftRate);
  const kilos = attempt(() => (sorted ? BigInt(count) * parseKg(averageKg) : 0n), 0n);
  const quantity = sorted ? Number(formatKg(kilos)) : count;
  const total = attempt(() => bagsTimesPrice(quantity - dust, parseCents(price || "0")), 0n);
  const priceOfBag = attempt(() => bagsTimesPrice(Number(formatKg(parseKg(averageKg))), parseCents(price || "0")), 0n);

  useEffect(() => {
    if (!gradeId) return;
    void getBagStock({ data: { gradeId, bagWeightKg: stockKg } })
      .then((r) => setStock(r.bags))
      .catch(() => setStock(null));
  }, [gradeId, stockKg]);

  const patchCost = (key: string, next: Partial<CostRow>) =>
    setCosts((all) => all.map((c) => (c.key === key ? { ...c, ...next } : c)));

  return (
    <form
      className="form-grid"
      onKeyDown={onEnterNext}
      onSubmit={(e) => {
        e.preventDefault();
        void save(async () => {
          const r = await saveSale({
            data: {
              docDate,
              customerId: Number(customerId),
              gradeId,
              bagWeightKg: stockKg,
              quantityBags: quantity,
              bagCount: sorted ? count : null,
              averageBagKg: sorted ? averageKg : null,
              bagTypeId: bag?.id ?? null,
              unitPrice: price,
              amountPaid: paid === "none" ? "0" : paid === "full" ? formatCents(total) : part,
              paymentMethod:
                paid === "none" ? "CreditOnAccount" : paid === "part" ? "Mixed" : wallet === "Vault" ? "CashVault" : wallet,
              paidWallet: paid === "part" ? wallet : undefined,
              channel,
              packing: packingUses(packing),
              costs: costs
                .filter((c) => c.amount.trim())
                .map((c) => ({
                  kind: c.kind,
                  amount: c.amount,
                  paymentMethod: c.method,
                  supplierId: c.method === "CreditOnAccount" ? Number(c.supplierId || suppliers[0]?.id) : null,
                })),
              notes,
              clientNonce,
              corrects: correct?.id,
            },
          });
          toast.success(`${tr("success")} ${displayMoney(r.revenue)}`);
          onDone();
        });
      }}
    >
      <CorrectNote show={correct != null} />
      <Field label={tr("docDate")}><DateInput value={docDate} onChange={(e) => setDocDate(e.target.value)} /></Field>
      <Field label={tr("customer")}>
        <Select value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
          {(boot?.customers ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </Select>
      </Field>
      <Field label={tr("channel")}>
        <Select value={channel} onChange={(e) => setChannel(e.target.value as SaleChannel)}>
          {SALE_CHANNELS.map((c) => <option key={c} value={c}>{tr(CHANNEL_NAME[c])}</option>)}
        </Select>
      </Field>
      <Field label={tr("grade")}>
        <Select value={String(gradeId)} onChange={(e) => setGradeId(Number(e.target.value))}>
          {grades.map((g) => (
            <option key={g.id} value={g.id}>
              {locName(lang, g)}{isSortedGrade(g.code) ? "" : ` · ${tr("rawCharcoal")}`}
            </option>
          ))}
        </Select>
      </Field>
      <Field label={tr("bagType")}>
        <Select value={bagTypeId} onChange={(e) => setBagTypeId(e.target.value)}>
          {bagTypes.map((b) => (
            <option key={b.id} value={b.id}>
              {locName(lang, b)} · {weightLabel(b.weight_kg, "kg", tr("kg"), tr("ton"))}
            </option>
          ))}
        </Select>
      </Field>
      <Field label={tr("bagsSold")}>
        <Input value={bags} onChange={(e) => setBags(e.target.value)} inputMode="numeric" required />
      </Field>
      {sorted ? (
        <Field label={tr("averagePerBag")}>
          <Input value={average} onChange={(e) => setAverage(e.target.value)} inputMode="decimal" placeholder={String(Number(listedKg))} />
        </Field>
      ) : null}
      <Field label={sorted ? tr("pricePerKg") : tr("bagPrice")}>
        <Input value={price} onChange={(e) => setPrice(e.target.value)} inputMode="decimal" required />
      </Field>
      <p className="span-all text-sm text-ink-soft">
        {sorted ? <>{tr("kilos")}: {weightLabel(formatKg(kilos), "kg", tr("kg"), tr("ton"))} · {tr("priceOfBag")}: {displayMoney(formatCents(priceOfBag))} · </> : null}
        {dust > 0 ? <>{tr("invoiceBags")}: {quantity - dust} · {tr("dustPlus")} {dust} · </> : null}
        {tr("onHand")}: {stock == null ? "…" : sorted ? weightLabel(stock, "kg", tr("kg"), tr("ton")) : `${stock} ${tr("bags")}`}
        {stock != null && quantity > stock ? <span className="ms-2 text-danger">{tr("yardShort")}</span> : null}
      </p>
      <p className="span-all font-display text-2xl">{tr("invoiceTotal")}: {displayMoney(formatCents(total))}</p>
      <Field label={tr("howPaid")}>
        <Select value={paid} onChange={(e) => setPaid(e.target.value as Paid)}>
          <option value="none">{tr("payNone")}</option>
          <option value="full">{tr("payFull")}</option>
          <option value="part">{tr("payPart")}</option>
        </Select>
      </Field>
      {paid === "part" ? (
        <Field label={tr("amountPaid")}>
          <Input value={part} onChange={(e) => setPart(e.target.value)} inputMode="decimal" required />
        </Field>
      ) : null}
      {paid !== "none" ? (
        <Field label={tr("paidInto")}>
          <Select value={wallet} onChange={(e) => setWallet(e.target.value as Wallet)}>{walletOptions(tr)}</Select>
        </Field>
      ) : null}
      {allow("expenses") ? (
        <div className="span-all form-stack">
          {costs.map((c) => (
            <div key={c.key} className="form-grid rounded-[var(--radius-md)] border border-line p-3">
              <Field label={tr("sellingCosts")}>
                <Select value={c.kind} onChange={(e) => patchCost(c.key, { kind: e.target.value as SaleCostKind })}>
                  {SALE_COST_KINDS.map((k) => <option key={k} value={k}>{tr(COST_NAME[k])}</option>)}
                </Select>
              </Field>
              <Field label={tr("amount")}>
                <Input value={c.amount} onChange={(e) => patchCost(c.key, { amount: e.target.value })} inputMode="decimal" />
              </Field>
              <Field label={tr("paymentMethod")}>
                <Select value={c.method} onChange={(e) => patchCost(c.key, { method: e.target.value as PayMethod })}>
                  {methodOptions(tr, suppliers.length ? ["CreditOnAccount"] : [])}
                </Select>
              </Field>
              {paymentWallet(c.method) == null ? (
                <SupplierField value={c.supplierId || String(suppliers[0]?.id ?? "")} onChange={(supplierId) => patchCost(c.key, { supplierId })} />
              ) : null}
              <div className="form-actions">
                <Button type="button" variant="ghost" onClick={() => setCosts((all) => all.filter((x) => x.key !== c.key))}>
                  {tr("removeRow")}
                </Button>
              </div>
            </div>
          ))}
          <div>
            <Button
              type="button"
              variant="ghost"
              onClick={() => setCosts((all) => [...all, { key: nonce(), kind: "Transport", amount: "", method: "CashVault", supplierId: "" }])}
            >
              {tr("sellingCosts")} · {tr("addCost")}
            </Button>
          </div>
        </div>
      ) : null}
      <PackingPicker rows={packing} onChange={setPacking} />
      <Field label={tr("notes")}><Input value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
      <div className="form-actions"><Button type="submit" disabled={busy || !(quantity > 0)}>{tr("confirm")}</Button></div>
    </form>
  );
}
