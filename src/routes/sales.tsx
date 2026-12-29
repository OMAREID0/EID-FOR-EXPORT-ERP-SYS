import { errorText, isolate } from "@/components/language";
import { CorrectNote, RowActions, useSave } from "@/components/form-kit";
import { ListHead } from "@/components/month-choice";
import { usePlant } from "@/components/plant-state";
import { CHANNEL_NAME, SaleForm, type SaleRow } from "@/components/sale-form";
import { AppShell } from "@/components/shell";
import { Badge, Button, Card, CardGrid, DateInput, Field, Input, Modal, Money, PageHead, PageStack, Select, UnitPrice, WeightPair, nonce, todayISO } from "@/components/ui";
import { methodName, methodOptions, walletName, walletOptions } from "@/components/wallet-options";
import { getSaleInvoice, listSales, saveCustomerPayment, saveSalePayment } from "@/lib/plant/api";
import { formatCents, groupThousands, parseCents } from "@/lib/plant/decimal";
import { isSortedGrade, type CashMethod, type Wallet } from "@/lib/plant/types";
import { cn } from "@/lib/utils";
import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

export const Route = createFileRoute("/sales")({ component: Page });

function Page() {
  return (
    <AppShell>
      <SalesInner />
    </AppShell>
  );
}

type SalesData = Awaited<ReturnType<typeof listSales>>;
type Receipt = SalesData["payments"][number];

function SalesInner() {
  const { tr, lang, allow } = usePlant();
  const [data, setData] = useState<SalesData | null>(null);
  const [sale, setSale] = useState<SaleRow | "new" | null>(null);
  const [receipt, setReceipt] = useState<Receipt | "new" | null>(null);
  const [unpaidOnly, setUnpaidOnly] = useState(false);
  const [invoice, setInvoice] = useState<Awaited<ReturnType<typeof getSaleInvoice>> | null>(null);
  const [sheet, setSheet] = useState<Awaited<ReturnType<typeof getSaleInvoice>> | null>(null);
  const seeProfit = allow("seeProfit");
  const [month, setMonth] = useState("");
  const load = useCallback(
    async () => setData(await listSales({ data: { month: month || undefined, unpaid: unpaidOnly } })),
    [month, unpaidOnly],
  );
  useEffect(() => {
    void load().catch((e) => toast.error(errorText(e)));
  }, [load]);

  const rows = (data?.sales ?? []).filter((s) => s.grade_code !== "fines");

  return (
    <PageStack>
      <PageHead title={tr("sales")}>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" checked={unpaidOnly} onChange={(e) => setUnpaidOnly(e.target.checked)} />
          {tr("unpaidOnly")}
        </label>
        <Button variant="ghost" onClick={() => setReceipt("new")}>{tr("receipt")}</Button>
        <Button onClick={() => setSale("new")}>{tr("localSale")}</Button>
      </PageHead>
      <CardGrid min="sm">
        {(data?.balances ?? []).map((b) => (
          <Card key={b.id}>
            <p className="text-sm text-ink-soft">{b.name}</p>
            <p className="font-display text-2xl"><Money value={b.balance.replace("-", "")} /></p>
            <p className="text-xs text-ink-faint">{tr(b.balance.startsWith("-") ? "paidAhead" : "balance")}</p>
          </Card>
        ))}
      </CardGrid>
      <Card className="overflow-x-auto">
        <ListHead title={tr("sales")} month={month} onMonth={setMonth} />
        <table className="w-full text-sm">
          <thead className="text-start text-ink-faint">
            <tr>
              <th>{tr("docDate")}</th>
              <th>{tr("customer")}</th>
              <th>{tr("category")}</th>
              <th>{tr("invoiceTotal")}</th>
              <th>{tr("remaining")}</th>
              {seeProfit ? <th>{tr("profit")}</th> : null}
              <th></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((s) => {
              const total = parseCents(String(s.revenue));
              const paid = parseCents(String(s.amount_paid));
              const remaining = total - paid;
              const status = paid <= 0n ? "unpaid" : remaining <= 0n ? "paid" : "partial";
              return (
              <tr
                key={s.id}
                className="cursor-pointer border-t border-line hover:bg-surface-2"
                onClick={async () => {
                  setSheet(await getSaleInvoice({ data: { id: s.id } }));
                }}
              >
                <td>{s.doc_date.slice(0, 10)}<p className="text-xs text-ink-faint">{isolate(`#${s.paper_number}`)}</p></td>
                <td>{s.customer}<p className="text-xs text-ink-faint">{tr(CHANNEL_NAME[s.channel])}</p></td>
                <td>
                  {lang === "ar" ? s.grade_ar : s.grade}
                  <p className="text-xs text-ink-faint">
                    {isSortedGrade(s.grade_code) ? (
                      <>
                        {s.bag_count ? `${s.bag_count} ${tr("bags")} · ` : ""}
                        <WeightPair kg={s.quantity_bags} kgLabel={tr("kg")} tonLabel={tr("ton")} />
                      </>
                    ) : (
                      `${s.quantity_bags} ${tr("bags")}`
                    )}
                  </p>
                </td>
                <td><Money value={formatCents(total)} /></td>
                <td>
                  <Money value={formatCents(remaining)} />
                  <p className={cn("text-xs", status === "unpaid" ? "text-ember" : status === "partial" ? "text-warn" : "text-ok")}>
                    {tr(status)}
                  </p>
                </td>
                {seeProfit ? <td><Money value={s.profit} /></td> : null}
                <td><RowActions kind="Sale" id={s.id} replaces={s.replaces_id} onCorrect={() => setSale(s)} onDone={load} /></td>
              </tr>
              );
            })}
          </tbody>
        </table>
      </Card>
      {invoice?.sale ? <InvoicePrint doc={invoice} onClose={() => setInvoice(null)} /> : null}
      {sheet?.sale ? (
        <SaleSheet
          doc={sheet}
          onClose={() => setSheet(null)}
          onPaid={async () => {
            const id = sheet.sale?.id;
            await load();
            if (id) setSheet(await getSaleInvoice({ data: { id } }));
          }}
          onPrint={() => {
            setInvoice(sheet);
          }}
        />
      ) : null}
      {data?.payments.length || month ? (
        <Card className="overflow-x-auto">
          <ListHead title={tr("customerReceipts")} month={month} onMonth={setMonth} />
          <table className="w-full text-sm">
            <tbody>
              {(data?.payments ?? []).map((p) => (
                <tr key={p.id} className="border-t border-line">
                  <td>{p.doc_date.slice(0, 10)}</td>
                  <td>{p.customer}</td>
                  <td><Money value={p.amount} /></td>
                  <td>{methodName(tr, p.payment_method)}</td>
                  <td><RowActions kind="CustomerPayment" id={p.id} onCorrect={() => setReceipt(p)} onDone={load} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      ) : null}
      <Modal open={sale != null} onOpenChange={(o) => !o && setSale(null)} title={sale === "new" ? tr("localSale") : `${tr("correct")} #${sale?.paper_number ?? ""}`}>
        {sale ? (
          <SaleForm
            correct={sale === "new" ? undefined : sale}
            onDone={async () => {
              setSale(null);
              await load();
            }}
          />
        ) : null}
      </Modal>
      <Modal open={receipt != null} onOpenChange={(o) => !o && setReceipt(null)} title={tr("receipt")}>
        {receipt ? (
          <ReceiptForm
            correct={receipt === "new" ? undefined : receipt}
            onDone={async () => {
              setReceipt(null);
              await load();
            }}
          />
        ) : null}
      </Modal>
    </PageStack>
  );
}

function ReceiptForm({ correct, onDone }: { correct?: Receipt; onDone: () => void }) {
  const { tr, boot } = usePlant();
  const { busy, save } = useSave();
  const [clientNonce] = useState(nonce);
  const customers = boot?.customers ?? [];
  const [customerId, setCustomerId] = useState(correct?.customer_id ?? customers[0]?.id);
  // An export customer pays ahead on his container. Here he can only pay more than his old debt.
  const more = customers.find((c) => c.id === customerId)?.containers ? "forOldDebt" : "advance";
  return (
    <form
      className="form-grid"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        void save(async () => {
          const { exchange } = await saveCustomerPayment({
            data: {
              docDate: String(fd.get("docDate")),
              customerId: Number(fd.get("customerId")),
              amount: String(fd.get("amount")),
              paymentMethod: String(fd.get("paymentMethod")) as CashMethod,
              notes: String(fd.get("notes") ?? ""),
              advance: fd.get("advance") === "on",
              forOldDebt: fd.get("forOldDebt") === "on",
              clientNonce,
              corrects: correct?.id,
            },
          });
          toast.success(tr("success"));
          if (exchange) toast.info(tr("exchangeToo").replace("{text}", isolate(groupThousands(exchange))));
          onDone();
        });
      }}
    >
      <CorrectNote show={correct != null} />
      <Field label={tr("docDate")}><DateInput name="docDate" defaultValue={correct?.doc_date.slice(0, 10) ?? todayISO()} /></Field>
      <Field label={tr("customer")}>
        <Select name="customerId" value={customerId} onChange={(e) => setCustomerId(Number(e.target.value))}>
          {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </Select>
      </Field>
      <Field label={tr("amount")}><Input name="amount" inputMode="decimal" defaultValue={correct?.amount} required /></Field>
      <Field label={tr("paymentMethod")}>
        <Select name="paymentMethod" defaultValue={correct?.payment_method ?? "CashVault"}>{methodOptions(tr)}</Select>
      </Field>
      <Field label={tr("notes")}><Input name="notes" defaultValue={correct?.notes} /></Field>
      <label key={more} className="span-all flex items-center gap-2 text-sm">
        <input type="checkbox" name={more} defaultChecked={more === "forOldDebt" && Number(correct?.exchange) > 0} />
        {tr(more === "forOldDebt" ? "forOldDebt" : "advanceToo")}
      </label>
      <div className="form-actions"><Button type="submit" disabled={busy}>{tr("confirm")}</Button></div>
    </form>
  );
}

function InvoicePrint({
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
  const slogan = lang === "ar" ? company.slogan_ar : company.slogan_en;
  const lineTotal = parseCents(sale.revenue);
  const paid = parseCents(sale.amount_paid);
  const due = lineTotal - paid;
  const byKilo = sale.average_bag_kg != null || Number(sale.bag_weight_kg) === 1;
  return (
    <Card className="print-sheet">
      <div className="flex justify-between gap-4">
        <div>
          <p className="font-display text-2xl">{company.legal_name}</p>
          {slogan ? <p className="text-sm text-ink-soft">{slogan}</p> : null}
          <p className="mt-1 text-sm text-ink-soft">{company.address}</p>
          <p className="text-sm text-ink-soft">{company.phones} · {company.tax_id}</p>
        </div>
        <div className="page-actions print:hidden">
          <Button variant="ghost" onClick={() => window.print()}>{tr("printInvoice")}</Button>
          <Button variant="ghost" onClick={onClose}>{tr("cancel")}</Button>
        </div>
      </div>
      <h2 className="mt-5 font-display text-xl">{tr("invoice")} #{sale.paper_number}</h2>
      <p className="mt-2 text-sm">{tr("docDate")}: {isolate(String(sale.doc_date).slice(0, 10))}</p>
      <p className="text-sm">{tr("customer")}: {sale.customer} {sale.customer_phone}</p>
      <table className="mt-4 w-full text-sm">
        <thead>
          <tr>
            <th>{tr("category")}</th>
            <th>{tr("bagWeight")}</th>
            <th>{tr("bags")}</th>
            {byKilo ? <th>{tr("kilos")}</th> : null}
            <th>{byKilo ? tr("pricePerKg") : tr("unitPrice")}</th>
            <th>{tr("lineTotal")}</th>
          </tr>
        </thead>
        <tbody>
          <tr className="border-t border-line">
            <td>{lang === "ar" ? sale.grade_ar : sale.grade}</td>
            <td><WeightPair kg={sale.average_bag_kg ?? sale.bag_weight_kg} kgLabel={tr("kg")} tonLabel={tr("ton")} /></td>
            <td className="tabular">{byKilo ? (sale.bag_count ?? "—") : sale.quantity_bags}</td>
            {byKilo ? <td className="tabular">{sale.quantity_bags}</td> : null}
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

function SaleSheet({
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
  const { busy, save } = useSave();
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
            <p className="text-sm text-ink-faint">
              {isolate(String(sale.doc_date).slice(0, 10))} · {sale.bag_count ? `${sale.bag_count} ${tr("bags")} · ` : ""}
              {sale.quantity_bags} {Number(sale.bag_weight_kg) === 1 ? tr("kg") : tr("bags")}
            </p>
            <p className="mt-1 text-sm">{tr("unitPrice")}: <UnitPrice value={sale.unit_price} /></p>
            <p className="text-sm">{tr("invoiceTotal")}: <Money value={formatCents(total)} /></p>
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
                <td>{p.with_sale ? null : <RowActions kind="SalePayment" id={p.id} onDone={onPaid} />}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {remaining > 0n ? (
          <form
            className="form-grid border-t border-line pt-5"
            onSubmit={(e) => {
              e.preventDefault();
              const fd = new FormData(e.currentTarget);
              void save(async () => {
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
              });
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

