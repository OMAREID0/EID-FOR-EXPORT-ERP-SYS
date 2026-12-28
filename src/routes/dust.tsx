import { displayMoney, errorText, isolate } from "@/components/language";
import { CorrectNote, PaidFields, RowActions, sayCounts, usePaid, useSave } from "@/components/form-kit";
import { ListHead } from "@/components/month-choice";
import { AppShell } from "@/components/shell";
import { usePlant } from "@/components/plant-state";
import { Badge, Button, Card, CardGrid, DateInput, EmptyState, Field, Input, Modal, Money, PageHead, PageStack, Price, Select, UnitPrice, WeightPair, nonce, todayISO } from "@/components/ui";
import { walletName, walletOptions } from "@/components/wallet-options";
import {
  bagsFromKg,
  divAway,
  formatCents,
  formatPrice,
  formatScaled,
  parseCents,
  parseKg,
  parsePrice,
  roundAway,
  timesPrice,
} from "@/lib/plant/decimal";
import { getBagStock, getSaleInvoice, listDust, saveBagType, saveSale, saveSalePayment } from "@/lib/plant/api";
import type { Wallet } from "@/lib/plant/types";
import { locName } from "@/lib/plant/i18n";
import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

export const Route = createFileRoute("/dust")({ component: Page });

function Page() {
  return (
    <AppShell>
      <DustInner />
    </AppShell>
  );
}

type DustData = Awaited<ReturnType<typeof listDust>>;
type DustSale = DustData["sales"][number];

function DustInner() {
  const { tr, allow, lang, boot } = usePlant();
  const [data, setData] = useState<DustData | null>(null);
  const [sell, setSell] = useState<DustSale | "new" | null>(null);
  const [priceOpen, setPriceOpen] = useState(false);
  const [sheet, setSheet] = useState<Awaited<ReturnType<typeof getSaleInvoice>> | null>(null);
  const [invoice, setInvoice] = useState<Awaited<ReturnType<typeof getSaleInvoice>> | null>(null);
  const rate = String((boot?.company as { sift_percent?: string } | null)?.sift_percent ?? "15.00");
  const [month, setMonth] = useState("");
  const load = useCallback(async () => setData(await listDust({ data: { month: month || undefined } })), [month]);
  useEffect(() => {
    void load().catch((e) => toast.error(errorText(e)));
  }, [load]);

  const bag = data?.bag;
  const bags = data?.bags ?? 0;

  return (
    <PageStack>
      <PageHead title={tr("dust")} sub={tr("dustAutoHint").replace("{rate}", rate)}>
        {allow("sales") && bag ? (
          <Button variant="ghost" onClick={() => setPriceOpen(true)}>{tr("bagPrice")}</Button>
        ) : null}
        {allow("sales") ? <Button onClick={() => setSell("new")}>{tr("sellDust")}</Button> : null}
      </PageHead>

      <CardGrid min="sm">
        <Card>
          <p className="font-display text-2xl tracking-tight">
            {bag ? locName(lang, bag) : tr("dust")}
          </p>
          <p className="mt-3 text-xs font-medium tracking-wide text-ink-faint uppercase">{tr("onHand")}</p>
          <p className="mt-1 font-display text-xl tabular">
            <WeightPair kg={data?.kg ?? 0} kgLabel={tr("kg")} tonLabel={tr("ton")} />
          </p>
          <p className="mt-1 text-sm text-ink-soft">{tr("bags")}: {bags}</p>
          {allow("seeMoney") && bag ? (
            <p className="mt-2 text-xs text-ink-faint"><Price value={bag.unit_price} /></p>
          ) : null}
        </Card>
      </CardGrid>

      {allow("seeCost") && (data?.lots ?? []).length ? (
        <Card className="overflow-x-auto">
          <h2 className="font-medium">{tr("bagsOnHand")}</h2>
          <table className="mt-4 w-full text-sm">
            <thead className="text-start text-ink-faint">
              <tr>
                <th>{tr("lot")}</th>
                <th>{tr("weight")}</th>
                <th>{tr("bags")}</th>
                <th>{tr("costPerBag")}</th>
              </tr>
            </thead>
            <tbody>
              {(data?.lots ?? []).map((l) => (
                <tr key={l.id} className="border-t border-line">
                  <td>{l.id}</td>
                  <td><WeightPair kg={l.bag_weight_kg} kgLabel={tr("kg")} tonLabel={tr("ton")} /></td>
                  <td className="tabular">{l.bags_remaining}</td>
                  <td className="tabular">{l.cost_per_bag ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      ) : null}

      {!(data?.sales ?? []).length && !month ? (
        <EmptyState text={tr("emptyDust")} />
      ) : (
        <Card className="overflow-x-auto">
          <ListHead title={tr("sales")} month={month} onMonth={setMonth} />
          <table className="w-full text-sm">
            <thead className="text-start text-ink-faint">
              <tr>
                <th>{tr("docDate")}</th>
                <th>{tr("customer")}</th>
                <th>{tr("bags")}</th>
                <th>{tr("amountPaid")}</th>
                <th>{tr("remaining")}</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {(data?.sales ?? []).map((s) => {
                const total = s.revenue != null ? parseCents(String(s.revenue)) : 0n;
                const paid = s.amount_paid != null ? parseCents(String(s.amount_paid)) : 0n;
                const remaining = total - paid;
                const status = paid <= 0n ? "unpaid" : remaining <= 0n ? "paid" : "partial";
                return (
                  <tr
                    key={s.id}
                    className="cursor-pointer border-t border-line hover:bg-surface-2"
                    onClick={async () => {
                      if (!allow("sales")) return;
                      setSheet(await getSaleInvoice({ data: { id: s.id } }));
                    }}
                  >
                    <td>{s.doc_date}</td>
                    <td>{s.customer}</td>
                    <td className="tabular">{s.quantity_bags}</td>
                    <td><Money value={s.amount_paid} /></td>
                    <td>
                      {s.revenue != null ? <Money value={formatCents(remaining)} /> : "—"}
                      <span className="ms-2">
                        {status === "unpaid" ? <Badge tone="ember">{tr("unpaid")}</Badge> : null}
                        {status === "partial" ? <Badge tone="warn">{tr("partial")}</Badge> : null}
                        {status === "paid" ? <Badge tone="ok">{tr("paid")}</Badge> : null}
                      </span>
                    </td>
                    <td>
                      {allow("sales") ? (
                        <RowActions kind="Sale" id={s.id} replaces={s.replaces_id} onCorrect={() => setSell(s)} onDone={load} />
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      )}

      <Modal
        open={sell != null}
        onOpenChange={(o) => !o && setSell(null)}
        title={sell && sell !== "new" ? `${tr("correct")} #${sell.paper_number}` : tr("sellDust")}
      >
        {sell ? (
          <DustSaleForm
            kgOnHand={data?.kg ?? 0}
            bagsOnHand={bags}
            priceOfBag={sell === "new" ? bag?.unit_price : sell.unit_price}
            bagKg={sell === "new" ? (data?.lots?.[0]?.bag_weight_kg ?? bag?.weight_kg ?? "10.000") : sell.bag_weight_kg}
            correct={sell === "new" ? undefined : sell}
            onDone={async () => {
              setSell(null);
              await load();
            }}
          />
        ) : null}
      </Modal>

      <Modal open={priceOpen} onOpenChange={(o) => !o && setPriceOpen(false)} title={tr("bagPrice")}>
        {bag ? (
          <DustPriceForm
            bag={bag}
            onDone={async () => {
              setPriceOpen(false);
              await load();
            }}
          />
        ) : null}
      </Modal>

      {sheet?.sale ? (
        <DustSheet
          doc={sheet}
          onClose={() => setSheet(null)}
          onPaid={async () => {
            const id = sheet.sale?.id;
            await load();
            if (id) setSheet(await getSaleInvoice({ data: { id } }));
          }}
          onPrint={() => setInvoice(sheet)}
        />
      ) : null}
      {invoice?.sale ? <DustInvoice doc={invoice} onClose={() => setInvoice(null)} /> : null}
    </PageStack>
  );
}

function DustPriceForm({
  bag,
  onDone,
}: {
  bag: { id: number; name_en: string; name_ar: string; weight_kg: string; unit_price: string };
  onDone: () => void;
}) {
  const { tr, reload } = usePlant();
  const [price, setPrice] = useState(bag.unit_price ?? "0.00");
  return (
    <form
      className="form-grid"
      onSubmit={async (e) => {
        e.preventDefault();
        try {
          await saveBagType({
            data: {
              id: bag.id,
              nameEn: bag.name_en,
              nameAr: bag.name_ar,
              weightKg: bag.weight_kg,
              unitPrice: price,
            },
          });
          toast.success(tr("success"));
          await reload();
          onDone();
        } catch (err) {
          toast.error(errorText(err));
        }
      }}
    >
      <Field label={tr("bagPrice")}>
        <Input value={price} onChange={(e) => setPrice(e.target.value)} inputMode="decimal" />
      </Field>
      <div className="form-actions"><Button type="submit">{tr("save")}</Button></div>
    </form>
  );
}

/** Dust is typed by the kilogram and held in bags: the bags, and the price of one. */
function inBags(qtyKg: string, perKg: string, bagKg: string): { bags: number; price: string } {
  try {
    const kg = parseKg(bagKg);
    return {
      bags: Number(formatScaled(bagsFromKg(parseKg(qtyKg || "0"), kg), 3)),
      price: formatPrice(roundAway(parsePrice(perKg || "0") * kg, 8, 5)),
    };
  } catch {
    return { bags: 0, price: "0" };
  }
}

function perKilo(priceOfBag: string | null | undefined, bagKg: string): string {
  const price = parsePrice(priceOfBag || "0");
  return price > 0n ? String(Number(formatPrice(divAway(price * 1000n, parseKg(bagKg))))) : "";
}

function DustSaleForm({
  kgOnHand,
  bagsOnHand,
  priceOfBag,
  bagKg,
  correct,
  onDone,
}: {
  kgOnHand: string | number;
  bagsOnHand: string | number;
  priceOfBag: string | null | undefined;
  bagKg: string;
  correct?: DustSale;
  onDone: () => void;
}) {
  const { tr, boot } = usePlant();
  const { busy, save } = useSave();
  const [clientNonce] = useState(nonce);
  const fines = (boot?.grades ?? []).find((g) => g.code === "fines");
  const [docDate, setDocDate] = useState(correct?.doc_date.slice(0, 10) ?? todayISO());
  const [customerId, setCustomerId] = useState(String(correct?.customer_id ?? boot?.customers[0]?.id ?? ""));
  const [qtyKg, setQtyKg] = useState(correct ? String(correct.quantity_bags * Number(bagKg)) : "");
  const [perKg, setPerKg] = useState(perKilo(priceOfBag, bagKg));
  const paid = usePaid(correct);
  const [stock, setStock] = useState<number | null>(Number(bagsOnHand));
  const { bags, price } = inBags(qtyKg, perKg, bagKg);
  const total = timesPrice(bags, parsePrice(price));

  useEffect(() => {
    if (!fines) return;
    void getBagStock({ data: { gradeId: fines.id, bagWeightKg: bagKg } })
      .then((r) => setStock(r.bags))
      .catch(() => setStock(null));
  }, [fines, bagKg]);

  return (
    <form
      className="form-grid"
      onSubmit={(e) => {
        e.preventDefault();
        if (!fines) return;
        void save(async () => {
          const r = await saveSale({
            data: {
              docDate,
              customerId: Number(customerId),
              gradeId: fines.id,
              bagWeightKg: bagKg,
              quantityBags: bags,
              unitPrice: price,
              ...paid.saved(formatCents(total)),
              notes: "",
              clientNonce,
              corrects: correct?.id,
            },
          });
          toast.success(`${tr("success")} ${displayMoney(r.revenue)}`);
          sayCounts(tr, r.counts);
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
      <Field label={tr("qtyKg")}>
        <Input value={qtyKg} onChange={(e) => setQtyKg(e.target.value)} inputMode="decimal" required />
      </Field>
      <Field label={tr("pricePerKg")}>
        <Input value={perKg} onChange={(e) => setPerKg(e.target.value)} inputMode="decimal" required />
      </Field>
      <p className="span-all text-sm text-ink-soft">
        {tr("onHand")}: <WeightPair kg={kgOnHand} kgLabel={tr("kg")} tonLabel={tr("ton")} /> · {tr("bags")}: {stock ?? "…"}
        {!correct && stock != null && bags > stock ? <span className="ms-2 text-danger">{tr("yardShort")}</span> : null}
      </p>
      <p className="span-all font-display text-2xl">{tr("invoiceTotal")}: {displayMoney(formatCents(total))}</p>
      <PaidFields paid={paid} />
      <div className="form-actions"><Button type="submit" disabled={busy || !(bags > 0)}>{tr("confirm")}</Button></div>
    </form>
  );
}

function DustSheet({
  doc,
  onClose,
  onPaid,
  onPrint,
}: {
  doc: Awaited<ReturnType<typeof getSaleInvoice>>;
  onClose: () => void;
  onPaid: () => void;
  onPrint: () => void;
}) {
  const { tr } = usePlant();
  const sale = doc.sale;
  const total = sale ? parseCents(sale.revenue) : 0n;
  const paid = sale ? parseCents(sale.amount_paid) : 0n;
  const remaining = total - paid;
  const [amount, setAmount] = useState(() => (remaining > 0n ? formatCents(remaining) : ""));
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setAmount(remaining > 0n ? formatCents(remaining) : "");
  }, [sale?.id, sale?.amount_paid, remaining]);
  if (!sale) return null;
  const status = paid <= 0n ? "unpaid" : remaining <= 0n ? "paid" : "partial";
  return (
    <Modal open onOpenChange={(o) => !o && onClose()} title={`${tr("saleLedger")} #${sale.paper_number}`} wide>
      <div className="form-stack">
        <div className="split-row">
          <div>
            <p className="text-sm text-ink-soft">{sale.customer}</p>
            <p className="text-sm text-ink-faint">{isolate(String(sale.doc_date).slice(0, 10))} · {sale.quantity_bags} {tr("bags")}</p>
            <p className="mt-1 text-sm">{tr("invoiceTotal")}: <Money value={formatCents(total)} /></p>
          </div>
          <div className="text-end">
            <p className="text-xs font-medium tracking-wide text-ink-faint uppercase">{tr("remaining")}</p>
            <p className="font-display text-3xl tabular"><Money value={formatCents(remaining)} /></p>
            <p className="mt-1">
              {status === "unpaid" ? <Badge tone="ember">{tr("unpaid")}</Badge> : null}
              {status === "partial" ? <Badge tone="warn">{tr("partial")}</Badge> : null}
              {status === "paid" ? <Badge tone="ok">{tr("paid")}</Badge> : null}
            </p>
          </div>
        </div>
        <table className="w-full text-sm">
          <thead className="text-start text-ink-faint">
            <tr>
              <th>{tr("docDate")}</th>
              <th>{tr("amount")}</th>
              <th>{tr("wallet")}</th>
              <th>{tr("memo")}</th>
            </tr>
          </thead>
          <tbody>
            {(doc.payments ?? []).map((p) => (
              <tr key={p.id} className="border-t border-line">
                <td>{p.doc_date}</td>
                <td><Money value={p.amount} /></td>
                <td>{walletName(tr, p.wallet)}</td>
                <td className="text-ink-soft">{p.notes}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {remaining > 0n ? (
          <form
            className="form-grid border-t border-line pt-5"
            onSubmit={async (e) => {
              e.preventDefault();
              const fd = new FormData(e.currentTarget);
              setBusy(true);
              try {
                await saveSalePayment({
                  data: {
                    saleId: sale.id,
                    docDate: String(fd.get("docDate")),
                    amount,
                    wallet: String(fd.get("wallet")) as Wallet,
                    notes: String(fd.get("notes") ?? ""),
                    clientNonce: nonce(),
                  },
                });
                toast.success(tr("success"));
                onPaid();
              } catch (err) {
                toast.error(errorText(err));
              } finally {
                setBusy(false);
              }
            }}
          >
            <Field label={tr("docDate")}><DateInput name="docDate" defaultValue={todayISO()} /></Field>
            <Field label={tr("amount")}>
              <Input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" />
            </Field>
            <Field label={tr("wallet")}>
              <Select name="wallet" defaultValue="Vault">
                {walletOptions(tr)}
              </Select>
            </Field>
            <Field label={tr("memo")}><Input name="notes" /></Field>
            <div className="form-actions">
              <Button type="button" variant="ghost" onClick={onPrint}>{tr("printInvoice")}</Button>
              <Button type="submit" disabled={busy}>{tr("addPayment")}</Button>
            </div>
          </form>
        ) : (
          <div className="form-actions">
            <Button type="button" variant="ghost" onClick={onPrint}>{tr("printInvoice")}</Button>
          </div>
        )}
      </div>
    </Modal>
  );
}

function DustInvoice({
  doc,
  onClose,
}: {
  doc: Awaited<ReturnType<typeof getSaleInvoice>>;
  onClose: () => void;
}) {
  const { tr, lang } = usePlant();
  const sale = doc.sale;
  const company = doc.company;
  if (!sale || !company) return null;
  const slogan = company.slogan_en;
  const lineTotal = parseCents(sale.revenue);
  const paid = parseCents(sale.amount_paid);
  const due = lineTotal - paid;
  return (
    <Card className="print-sheet">
      <div className="flex justify-between gap-4">
        <div>
          <p className="font-display text-2xl">{company.legal_name}</p>
          {slogan ? <p className="text-sm text-ink-soft">{slogan}</p> : null}
        </div>
        <div className="page-actions print:hidden">
          <Button variant="ghost" onClick={() => window.print()}>{tr("printInvoice")}</Button>
          <Button variant="ghost" onClick={onClose}>{tr("cancel")}</Button>
        </div>
      </div>
      <h2 className="mt-5 font-display text-xl">{tr("invoice")} #{sale.paper_number}</h2>
      <p className="mt-2 text-sm">{tr("customer")}: {sale.customer}</p>
      <table className="mt-4 w-full text-sm">
        <thead>
          <tr>
            <th>{tr("category")}</th>
            <th>{tr("bags")}</th>
            <th>{tr("unitPrice")}</th>
            <th>{tr("lineTotal")}</th>
          </tr>
        </thead>
        <tbody>
          <tr className="border-t border-line">
            <td>{lang === "ar" ? sale.grade_ar : sale.grade}</td>
            <td className="tabular">{sale.quantity_bags}</td>
            <td><UnitPrice value={sale.unit_price} /></td>
            <td><Money value={formatCents(lineTotal)} /></td>
          </tr>
        </tbody>
      </table>
      <dl className="mt-4 max-w-sm text-sm">
        <div className="split-row py-1">
          <dt className="text-ink-soft">{tr("totalDue")}</dt>
          <dd><Money value={formatCents(lineTotal)} /></dd>
        </div>
        <div className="split-row py-1">
          <dt className="text-ink-soft">{tr("amountPaid")}</dt>
          <dd><Money value={formatCents(paid)} /></dd>
        </div>
        <div className="split-row py-1 font-medium">
          <dt>{tr("balanceDue")}</dt>
          <dd><Money value={formatCents(due)} /></dd>
        </div>
      </dl>
    </Card>
  );
}
