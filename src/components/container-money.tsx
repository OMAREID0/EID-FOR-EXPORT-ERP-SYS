/** The money of a container: what it cost, its invoice, what the customer paid, rebates, and its profit. */
import { CorrectNote, PackingPicker, type PackingRow, PayField, RowActions, SupplierField, packingRows, packingUses, sayCounts, useSave } from "@/components/form-kit";
import { usePlant } from "@/components/plant-state";
import { Button, Card, DateInput, Field, Input, Money, Select, nonce, todayISO } from "@/components/ui";
import { type PayMethod, methodName, walletName, walletOptions } from "@/components/wallet-options";
import {
  type getContainer,
  saveContainerCost,
  saveContainerInvoice,
  saveContainerPacking,
  saveExportPayment,
  saveRebate,
} from "@/lib/plant/api";
import { type DictKey, locName } from "@/lib/plant/i18n";
import { CONTAINER_COST_KINDS, CURRENCIES, type ContainerCostKind, type Currency, type Wallet } from "@/lib/plant/types";
import { typedNumber, weightLabel } from "@/lib/plant/units";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";

export type Doc = NonNullable<Awaited<ReturnType<typeof getContainer>>>;
type Cost = Doc["costs"][number];
type Payment = Doc["payments"][number];
type Invoice = NonNullable<Doc["invoice"]>;
type Rebate = { id: number; doc_date: string; amount: string; wallet: Wallet; notes: string; replaces_id: number | null };
type Reload = () => Promise<void>;

export const COST_NAME: Record<ContainerCostKind | "Packing", DictKey> = {
  LocalShipping: "localShipping",
  Broker: "broker",
  THC: "thc",
  Permit: "permit",
  Labor: "labor",
  Freight: "seaFreight",
  Insurance: "insurance",
  Packing: "emptyBags",
  Other: "other",
};

/** The form under a list. It opens empty for a new row, or filled to correct one. */
function useRowForm<Row>() {
  const [form, setForm] = useState<{ key: string; row: Row | null }>(() => ({ key: nonce(), row: null }));
  const open = (row: Row | null) => setForm({ key: nonce(), row });
  return { ...form, open };
}

function FormEnd({ busy, correcting, onBack, label }: { busy: boolean; correcting: boolean; onBack: () => void; label: string }) {
  const { tr } = usePlant();
  return (
    <div className="form-actions">
      {correcting ? <Button type="button" variant="ghost" onClick={onBack}>{tr("goBack")}</Button> : null}
      <Button type="submit" disabled={busy}>{label}</Button>
    </div>
  );
}

const Line = ({ name, children, strong }: { name: string; children: ReactNode; strong?: boolean }) => (
  <div className={strong ? "split-row border-t border-line py-1 font-medium" : "split-row py-1"}>
    <dt className={strong ? undefined : "text-ink-soft"}>{name}</dt>
    <dd>{children}</dd>
  </div>
);

/* ─────────────── costs ─────────────── */

export function CostsCard({ doc, onReload }: { doc: Doc; onReload: Reload }) {
  const { tr, allow } = usePlant();
  const form = useRowForm<Cost>();
  const bags = useRowForm<Cost>();
  const open = doc.ship.status !== "Void" && allow("expenses");
  if (!open && !doc.costs.length) return null;
  return (
    <Card className="overflow-x-auto">
      <h2 className="font-medium">{tr("containerCosts")}</h2>
      {doc.costs.length ? (
        <table className="mt-3 w-full text-sm">
          <thead className="text-start text-ink-faint">
            <tr>
              <th>{tr("docDate")}</th>
              <th>{tr("category")}</th>
              <th>{tr("amount")}</th>
              <th>{tr("notes")}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {doc.costs.map((c) => (
              <tr key={c.id} className="border-t border-line">
                <td>{c.doc_date}</td>
                <td>{tr(COST_NAME[c.kind as ContainerCostKind] ?? "other")}</td>
                <td><Money value={c.amount} /></td>
                <td className="text-ink-soft">
                  {c.payment_method === "Wages"
                    ? `${tr("fromAttendance")} · ${c.worker ?? ""}`
                    : [c.payment_method === "Stock" ? "" : (c.supplier ?? methodName(tr, c.payment_method)), c.notes].filter(Boolean).join(" · ")}
                </td>
                <td>
                  {open && c.payment_method !== "Wages" ? (
                    <RowActions
                      kind="ContainerCost"
                      id={c.id}
                      replaces={c.replaces_id}
                      onCorrect={() => (c.payment_method === "Stock" ? bags : form).open(c)}
                      onDone={onReload}
                    />
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {open ? (
        <>
          <CostForm
            key={form.key}
            shipmentId={doc.ship.id}
            clientNonce={form.key}
            correct={form.row}
            onBack={() => form.open(null)}
            onDone={async () => {
              form.open(null);
              await onReload();
            }}
          />
          <BagsForm
            key={bags.key}
            shipmentId={doc.ship.id}
            correct={bags.row}
            onBack={() => bags.open(null)}
            onDone={async () => {
              bags.open(null);
              await onReload();
            }}
          />
        </>
      ) : null}
    </Card>
  );
}

type FormProps<Row> = { shipmentId: number; clientNonce: string; correct: Row | null; onBack: () => void; onDone: Reload };

function CostForm({ shipmentId, clientNonce, correct, onBack, onDone }: FormProps<Cost>) {
  const { tr, boot } = usePlant();
  const { busy, save } = useSave();
  const [kind, setKind] = useState<ContainerCostKind>((correct?.kind as ContainerCostKind) ?? "LocalShipping");
  const [pay, setPay] = useState((correct?.payment_method as PayMethod) ?? "CashVault");
  const [supplierId, setSupplierId] = useState(String(correct?.supplier_id ?? boot?.suppliers[0]?.id ?? ""));
  return (
    <form
      className="form-grid mt-4 border-t border-line pt-5"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        void save(async () => {
          await saveContainerCost({
            data: {
              shipmentId,
              kind,
              docDate: String(fd.get("docDate")),
              amount: String(fd.get("amount")),
              paymentMethod: pay,
              supplierId: pay === "CreditOnAccount" && supplierId ? Number(supplierId) : null,
              notes: String(fd.get("notes") ?? ""),
              clientNonce,
              corrects: correct?.id,
            },
          });
          toast.success(tr("success"));
          await onDone();
        });
      }}
    >
      <CorrectNote show={correct != null} />
      <Field label={tr("docDate")}><DateInput name="docDate" defaultValue={correct?.doc_date ?? todayISO()} /></Field>
      <Field label={tr("category")}>
        <Select value={kind} onChange={(e) => setKind(e.target.value as ContainerCostKind)}>
          {CONTAINER_COST_KINDS.map((k) => <option key={k} value={k}>{tr(COST_NAME[k])}</option>)}
        </Select>
      </Field>
      <Field label={tr("amount")}><Input name="amount" inputMode="decimal" defaultValue={correct?.amount} required /></Field>
      <PayField value={pay} onChange={setPay} credit />
      {pay === "CreditOnAccount" ? <SupplierField value={supplierId} onChange={setSupplierId} /> : null}
      <Field label={tr("notes")}><Input name="notes" defaultValue={correct?.notes} required={kind === "Other"} /></Field>
      <FormEnd busy={busy} correcting={correct != null} onBack={onBack} label={tr("addExpense")} />
    </form>
  );
}

/** Empty bags taken from stock for this container. */
function BagsForm({ shipmentId, correct, onBack, onDone }: Omit<FormProps<Cost>, "clientNonce">) {
  const { tr } = usePlant();
  const { busy, save } = useSave();
  const [rows, setRows] = useState<PackingRow[]>(() => packingRows(correct?.packing));
  return (
    <form
      className="form-grid mt-4"
      onSubmit={(e) => {
        e.preventDefault();
        const docDate = String(new FormData(e.currentTarget).get("docDate"));
        void save(async () => {
          const { counts } = await saveContainerPacking({
            data: { shipmentId, docDate, uses: packingUses(rows), notes: correct?.notes, corrects: correct?.id },
          });
          toast.success(tr("success"));
          sayCounts(tr, counts);
          await onDone();
        });
      }}
    >
      <CorrectNote show={correct != null} />
      <PackingPicker rows={rows} onChange={setRows} />
      {rows.length || correct ? (
        <>
          <Field label={tr("docDate")}><DateInput name="docDate" defaultValue={correct?.doc_date ?? todayISO()} /></Field>
          <FormEnd busy={busy} correcting={correct != null} onBack={onBack} label={tr("confirm")} />
        </>
      ) : null}
    </form>
  );
}

/* ─────────────── the invoice ─────────────── */

export function InvoiceCard({ doc, onReload }: { doc: Doc; onReload: Reload }) {
  const { tr } = usePlant();
  const [correcting, setCorrecting] = useState(false);
  const { invoice, ship } = doc;
  if (ship.status !== "Shipped") return null;
  const done = async () => {
    setCorrecting(false);
    await onReload();
  };
  return (
    <Card>
      <div className="split-row">
        <h2 className="font-medium">{tr("invoice")}</h2>
        {invoice && !correcting ? (
          <RowActions
            kind="ExportInvoice"
            id={invoice.id}
            replaces={invoice.replaces_id}
            onCorrect={() => setCorrecting(true)}
            onDone={onReload}
          />
        ) : null}
      </div>
      {invoice && !correcting ? (
        <dl className="mt-3 max-w-md text-sm">
          <Line name={tr("docDate")}>{invoice.doc_date}</Line>
          <Line name={tr("totalDue")}><Money value={invoice.total_fc} currency={invoice.currency} /></Line>
          {invoice.currency === "EGP" ? null : (
            <>
              <Line name={tr("egpForOne").replace("{currency}", invoice.currency)}>{Number(invoice.fx_rate)}</Line>
              <Line name={tr("amount")}><Money value={invoice.revenue_egp} /></Line>
            </>
          )}
        </dl>
      ) : (
        <InvoiceForm doc={doc} correct={invoice} onBack={() => setCorrecting(false)} onDone={done} />
      )}
    </Card>
  );
}

function InvoiceForm({ doc, correct, onBack, onDone }: { doc: Doc; correct: Invoice | null; onBack: () => void; onDone: Reload }) {
  const { tr, lang } = usePlant();
  const { busy, save } = useSave();
  const { ship, packs } = doc;
  const [clientNonce] = useState(nonce);
  const [currency, setCurrency] = useState<Currency>(correct?.currency ?? ship.currency);
  const typed = packs.some((p) => Number(p.unit_price) > 0);
  const [byTon, setByTon] = useState(correct ? correct.price_per_ton != null : !typed);
  const [perTon, setPerTon] = useState(correct?.price_per_ton ?? "");
  const [prices, setPrices] = useState(() =>
    Object.fromEntries(packs.map((p) => [p.id, Number(p.unit_price) > 0 ? (p.unit_price ?? "") : ""])),
  );
  const [rate, setRate] = useState(correct && correct.currency !== "EGP" ? String(Number(correct.fx_rate)) : "");
  const tons = packs.reduce((sum, p) => sum + Number(p.line_net_kg), 0) / 1000;
  const total = byTon
    ? tons * typedNumber(perTon)
    : packs.reduce((sum, p) => sum + p.bags * typedNumber(prices[p.id] ?? ""), 0);
  const egp = currency === "EGP" ? total : total * typedNumber(rate);
  return (
    <form
      className="form-grid mt-3"
      onSubmit={(e) => {
        e.preventDefault();
        const docDate = String(new FormData(e.currentTarget).get("docDate"));
        void save(async () => {
          await saveContainerInvoice({
            data: {
              shipmentId: ship.id,
              docDate,
              currency,
              fxRate: currency === "EGP" ? null : rate,
              pricePerTon: byTon ? perTon : null,
              prices: byTon ? undefined : packs.map((p) => ({ lineId: p.id, unitPrice: prices[p.id]?.trim() || "0" })),
              clientNonce,
              corrects: correct?.id,
            },
          });
          toast.success(tr("success"));
          await onDone();
        });
      }}
    >
      <CorrectNote show={correct != null} />
      <Field label={tr("docDate")}>
        <DateInput name="docDate" defaultValue={correct?.doc_date ?? doc.offer.invoice ?? todayISO()} />
      </Field>
      <Field label={tr("currency")}>
        <Select value={currency} disabled={doc.payments.length > 0} onChange={(e) => setCurrency(e.target.value as Currency)}>
          {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
        </Select>
      </Field>
      {currency === "EGP" ? null : (
        <Field label={tr("egpForOne").replace("{currency}", currency)}>
          <Input value={rate} onChange={(e) => setRate(e.target.value)} inputMode="decimal" required />
        </Field>
      )}
      <Field label={tr("priceTyped")}>
        <Select value={byTon ? "ton" : "bag"} onChange={(e) => setByTon(e.target.value === "ton")}>
          <option value="ton">{tr("byTon")}</option>
          <option value="bag">{tr("byBag")}</option>
        </Select>
      </Field>
      {byTon ? (
        <Field label={tr("priceOfTon").replace("{currency}", currency)}>
          <Input value={perTon} onChange={(e) => setPerTon(e.target.value)} inputMode="decimal" required />
        </Field>
      ) : (
        packs.map((p) => (
          <Field
            key={p.id}
            label={`${tr("bagPriceIn").replace("{currency}", currency)} · ${locName(lang, { name_en: p.grade, name_ar: p.grade_ar })} · ${p.bags} × ${weightLabel(p.pack_size_kg, "kg", tr("kg"), tr("ton"))}`}
          >
            <Input
              value={prices[p.id] ?? ""}
              onChange={(e) => setPrices({ ...prices, [p.id]: e.target.value })}
              inputMode="decimal"
              required
            />
          </Field>
        ))
      )}
      <p className="span-all text-sm text-ink-soft">
        {tr("invoiceTotal")}: <Money value={(total || 0).toFixed(2)} currency={currency} />
        {currency !== "EGP" && egp ? <> = <Money value={egp.toFixed(2)} /></> : null}
      </p>
      <FormEnd busy={busy} correcting={correct != null} onBack={onBack} label={tr("issueInvoice")} />
    </form>
  );
}

/* ─────────────── the customer's money ─────────────── */

export function PaymentsCard({ doc, onReload }: { doc: Doc; onReload: Reload }) {
  const { tr } = usePlant();
  const form = useRowForm<Payment>();
  const { ship, invoice, payments } = doc;
  const foreign = ship.currency !== "EGP";
  const open = ship.status !== "Void";
  const owes = doc.openFc == null ? null : Number(doc.openFc);
  if (!open && !payments.length) return null;
  return (
    <Card className="overflow-x-auto">
      <h2 className="font-medium">{tr("customerMoney")}</h2>
      {payments.length ? (
        <table className="mt-3 w-full text-sm">
          <thead className="text-start text-ink-faint">
            <tr>
              <th>{tr("docDate")}</th>
              <th>{tr("paidInCurrency").replace("{currency}", ship.currency)}</th>
              {foreign ? <th>{tr("egpArrived")}</th> : null}
              <th>{tr("wallet")}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {payments.map((p) => (
              <tr key={p.id} className="border-t border-line">
                <td>{p.doc_date}</td>
                <td><Money value={p.amount_fc} currency={ship.currency} /></td>
                {foreign ? (
                  <td>
                    <Money value={p.cash_egp} />
                    <p className="text-xs text-ink-faint">{rateText(tr, ship.currency, Number(p.fx_rate))}</p>
                  </td>
                ) : null}
                <td>{walletName(tr, p.wallet)}{p.notes ? ` · ${p.notes}` : ""}</td>
                <td>
                  <RowActions kind="ExportPayment" id={p.id} replaces={p.replaces_id} onCorrect={() => form.open(p)} onDone={onReload} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {invoice ? (
        <dl className="mt-3 max-w-md text-sm">
          <Line name={tr("stillOwed")} strong><Money value={doc.openFc} currency={ship.currency} /></Line>
        </dl>
      ) : (
        <p className="mt-2 text-sm text-ink-soft">{tr("advanceMoney")}</p>
      )}
      {open && (form.row || owes == null || owes > 0) ? (
        <PaymentForm
          key={form.key + (doc.openFc ?? "")}
          doc={doc}
          shipmentId={ship.id}
          clientNonce={form.key}
          correct={form.row}
          onBack={() => form.open(null)}
          onDone={async () => {
            form.open(null);
            await onReload();
          }}
        />
      ) : null}
    </Card>
  );
}

type Tr = (key: DictKey) => string;
const rateText = (tr: Tr, currency: string, rate: number) =>
  tr("oneIs").replace("{currency}", currency).replace("{rate}", rate.toFixed(2));

function PaymentForm({ doc, shipmentId, clientNonce, correct, onBack, onDone }: FormProps<Payment> & { doc: Doc }) {
  const { tr } = usePlant();
  const { busy, save } = useSave();
  const currency = doc.ship.currency;
  const foreign = currency !== "EGP";
  const [amount, setAmount] = useState(correct?.amount_fc ?? doc.openFc ?? "");
  const [received, setReceived] = useState(correct?.cash_egp ?? "");
  const rate = typedNumber(received) / typedNumber(amount);
  return (
    <form
      className="form-grid mt-4 border-t border-line pt-5"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        void save(async () => {
          await saveExportPayment({
            data: {
              shipmentId,
              docDate: String(fd.get("docDate")),
              amount,
              received: foreign ? received : null,
              wallet: String(fd.get("wallet")) as Wallet,
              notes: String(fd.get("notes") ?? ""),
              clientNonce,
              corrects: correct?.id,
            },
          });
          toast.success(tr("success"));
          await onDone();
        });
      }}
    >
      <CorrectNote show={correct != null} />
      <Field label={tr("docDate")}><DateInput name="docDate" defaultValue={correct?.doc_date ?? todayISO()} /></Field>
      <Field label={tr("paidInCurrency").replace("{currency}", currency)}>
        <Input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" required />
      </Field>
      {foreign ? (
        <Field label={tr("egpArrived")}>
          <Input value={received} onChange={(e) => setReceived(e.target.value)} inputMode="decimal" required />
          <span className="text-xs text-ink-faint">
            {Number.isFinite(rate) && rate > 0 ? rateText(tr, currency, rate) : tr("egpArrivedHint")}
          </span>
        </Field>
      ) : null}
      <Field label={tr("wallet")}>
        <Select name="wallet" defaultValue={correct?.wallet ?? "Bank"}>{walletOptions(tr)}</Select>
      </Field>
      <Field label={tr("notes")}><Input name="notes" defaultValue={correct?.notes} /></Field>
      <FormEnd busy={busy} correcting={correct != null} onBack={onBack} label={tr("addPayment")} />
    </form>
  );
}

/* ─────────────── rebates ─────────────── */

export function RebatesCard({ doc, onReload }: { doc: Doc; onReload: Reload }) {
  const { tr } = usePlant();
  const { ship, rebates } = doc;
  const form = useRowForm<Rebate>();
  if (ship.status !== "Shipped" && !rebates.length) return null;
  return (
    <Card className="overflow-x-auto">
      <h2 className="font-medium">{tr("rebates")}</h2>
      {Number(ship.expected_rebate) > 0 ? (
        <p className="mt-2 text-sm text-ink-soft">{tr("rebateExpectedShort")}: <Money value={ship.expected_rebate} /></p>
      ) : null}
      <RebateTable rows={rebates} onCorrect={form.open} onReload={onReload} />
      {ship.status === "Void" ? null : (
        <RebateForm
          key={form.key}
          shipmentId={ship.id}
          clientNonce={form.key}
          correct={form.row}
          onBack={() => form.open(null)}
          onDone={async () => {
            form.open(null);
            await onReload();
          }}
        />
      )}
    </Card>
  );
}

export function RebateTable({
  rows,
  onCorrect,
  onReload,
}: {
  rows: (Rebate & { container_number?: string | null })[];
  onCorrect: (row: Rebate) => void;
  onReload: Reload;
}) {
  const { tr } = usePlant();
  if (!rows.length) return null;
  return (
    <table className="mt-3 w-full text-sm">
      <tbody>
        {rows.map((r) => (
          <tr key={r.id} className="border-t border-line">
            <td>{r.doc_date}</td>
            {"container_number" in r ? <td>{r.container_number || tr("manyContainers")}</td> : null}
            <td><Money value={r.amount} /></td>
            <td>{walletName(tr, r.wallet)}{r.notes ? ` · ${r.notes}` : ""}</td>
            <td><RowActions kind="Rebate" id={r.id} replaces={r.replaces_id} onCorrect={() => onCorrect(r)} onDone={onReload} /></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** A rebate of one container, or of many when there is no container. */
export function RebateForm({
  shipmentId,
  clientNonce,
  correct,
  onBack,
  onDone,
}: Omit<FormProps<Rebate>, "shipmentId"> & { shipmentId: number | null }) {
  const { tr } = usePlant();
  const { busy, save } = useSave();
  return (
    <form
      className="form-grid mt-4 border-t border-line pt-5"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        void save(async () => {
          await saveRebate({
            data: {
              shipmentId,
              docDate: String(fd.get("docDate")),
              amount: String(fd.get("amount")),
              wallet: String(fd.get("wallet")) as Wallet,
              notes: String(fd.get("notes") ?? ""),
              clientNonce,
              corrects: correct?.id,
            },
          });
          toast.success(tr("success"));
          await onDone();
        });
      }}
    >
      <CorrectNote show={correct != null} />
      <Field label={tr("docDate")}><DateInput name="docDate" defaultValue={correct?.doc_date ?? todayISO()} /></Field>
      <Field label={tr("moneyReceived")}><Input name="amount" inputMode="decimal" defaultValue={correct?.amount} required /></Field>
      <Field label={tr("wallet")}>
        <Select name="wallet" defaultValue={correct?.wallet ?? "Bank"}>{walletOptions(tr)}</Select>
      </Field>
      <Field label={tr("notes")}><Input name="notes" defaultValue={correct?.notes} /></Field>
      <FormEnd busy={busy} correcting={correct != null} onBack={onBack} label={tr("rebateReceived")} />
    </form>
  );
}

/* ─────────────── profit ─────────────── */

export function ProfitCard({ doc }: { doc: Doc }) {
  const { tr } = usePlant();
  const f = doc.figures;
  if (!f || doc.ship.status === "Void") return null;
  return (
    <Card>
      <h2 className="font-medium">{tr("containerProfit")}</h2>
      {doc.invoiced ? null : <p className="mt-2 text-sm text-ink-soft">{tr("containerProfitWaits")}</p>}
      <dl className="mt-3 max-w-md text-sm">
        {doc.invoiced ? <Line name={tr("invoice")}><Money value={f.revenue} /></Line> : null}
        {Number(f.exchange) ? <Line name={tr("exchangeDifference")}><Money value={f.exchange} /></Line> : null}
        {Number(f.rebates) ? <Line name={tr("rebates")}><Money value={f.rebates} /></Line> : null}
        <Line name={tr("charcoalCost")}><Money value={f.goods} /></Line>
        <Line name={tr("containerCosts")}><Money value={f.costs} /></Line>
        {doc.invoiced ? <Line name={tr("profit")} strong><Money value={f.profit} /></Line> : null}
      </dl>
    </Card>
  );
}
