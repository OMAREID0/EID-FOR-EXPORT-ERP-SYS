import { AppShell } from "@/components/shell";
import { usePlant } from "@/components/plant-state";
import { Badge, Button, Card, CardGrid, DateInput, Field, Input, Modal, Money, PageHead, PageStack, Select, WeightPair, nonce, onEnterNext, todayISO } from "@/components/ui";
import { methodOptions, type PayMethod, walletName, walletOptions } from "@/components/wallet-options";
import { bagsTimesPrice, displayMoney, dustBagsFor, formatCents, parseCents } from "@/lib/plant/decimal";
import { locName } from "@/lib/plant/i18n";
import type { CashMethod, Wallet } from "@/lib/plant/types";
import { weightLabel } from "@/lib/plant/units";
import { getBagStock, getSaleInvoice, listSales, saveCustomerPayment, saveSale, saveSalePayment } from "@/lib/plant/api";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";

export const Route = createFileRoute("/sales")({ component: Page });

function Page() {
  return (
    <AppShell>
      <SalesInner />
    </AppShell>
  );
}

function SalesInner() {
  const { tr, boot, lang } = usePlant();
  const [data, setData] = useState<Awaited<ReturnType<typeof listSales>> | null>(null);
  const [open, setOpen] = useState<"s" | "p" | null>(null);
  const [unpaidOnly, setUnpaidOnly] = useState(false);
  const [invoice, setInvoice] = useState<Awaited<ReturnType<typeof getSaleInvoice>> | null>(null);
  const [sheet, setSheet] = useState<Awaited<ReturnType<typeof getSaleInvoice>> | null>(null);
  const bagTypes = (boot?.bagTypes ?? []).filter((b) => b.code !== "small_dust");
  const [bagTypeId, setBagTypeId] = useState<number>(bagTypes[0]?.id ?? 0);
  const selectedBag = bagTypes.find((b) => b.id === bagTypeId) ?? bagTypes[0];
  async function load() {
    setData(await listSales());
  }
  useEffect(() => {
    void load().catch((e) => toast.error(String(e.message ?? e)));
  }, []);

  const rows = (data?.sales ?? []).filter((s) => {
    if ((s as { grade_code?: string }).grade_code === "fines") return false;
    if (!unpaidOnly) return true;
    return Number(s.amount_paid) < Number(s.revenue);
  });

  return (
    <PageStack>
      <PageHead title={tr("sales")}>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" checked={unpaidOnly} onChange={(e) => setUnpaidOnly(e.target.checked)} />
          {tr("unpaidOnly")}
        </label>
        <Button variant="ghost" onClick={() => setOpen("p")}>{tr("receipt")}</Button>
        <Button onClick={() => setOpen("s")}>{tr("localSale")}</Button>
      </PageHead>
      <CardGrid min="sm">
        {(data?.balances ?? []).map((b) => (
          <Card key={b.id}>
            <p className="text-sm text-ink-soft">{b.name}</p>
            <p className="font-display text-2xl"><Money value={b.balance} /></p>
            <p className="text-xs text-ink-faint">{tr("balance")}</p>
          </Card>
        ))}
      </CardGrid>
      <Card className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-start text-ink-faint">
            <tr>
              <th>{tr("docDate")}</th>
              <th>{tr("customer")}</th>
              <th>{tr("category")}</th>
              <th>{tr("bags")}</th>
              <th>{tr("amountPaid")}</th>
              <th>{tr("remaining")}</th>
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
                key={s.id as number}
                className="cursor-pointer border-t border-line hover:bg-surface-2"
                onClick={async () => {
                  setSheet(await getSaleInvoice({ data: { id: s.id as number } }));
                }}
              >
                <td>{String(s.doc_date).slice(0, 10)}</td>
                <td>{String(s.customer)}</td>
                <td>{lang === "ar" ? String(s.grade_ar ?? s.grade) : String(s.grade)}</td>
                <td className="tabular">{String(s.quantity_bags)}</td>
                <td><Money value={String(s.amount_paid)} /></td>
                <td>
                  <Money value={formatCents(remaining)} />
                  <span className="ms-2">
                    {status === "unpaid" ? <Badge tone="ember">{tr("unpaid")}</Badge> : null}
                    {status === "partial" ? <Badge tone="warn">{tr("partial")}</Badge> : null}
                    {status === "paid" ? <Badge tone="ok">{tr("paid")}</Badge> : null}
                  </span>
                </td>
                <td className="text-end">
                  <Button
                    variant="ghost"
                    onClick={async (e) => {
                      e.stopPropagation();
                      setInvoice(await getSaleInvoice({ data: { id: s.id as number } }));
                    }}
                  >
                    {tr("printInvoice")}
                  </Button>
                </td>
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
      <Modal open={open === "s"} onOpenChange={(o) => !o && setOpen(null)} title={tr("localSale")}>
        <SaleForm
          selectedBag={selectedBag}
          bagTypeId={bagTypeId}
          setBagTypeId={setBagTypeId}
          onDone={async () => {
            setOpen(null);
            await load();
          }}
        />
      </Modal>
      <Modal open={open === "p"} onOpenChange={(o) => !o && setOpen(null)} title={tr("receipt")}>
        <form
          className="form-grid"
          onSubmit={async (e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            try {
              await saveCustomerPayment({
                data: {
                  docDate: String(fd.get("docDate")),
                  customerId: Number(fd.get("customerId")),
                  amount: String(fd.get("amount")),
                  paymentMethod: String(fd.get("paymentMethod")) as CashMethod,
                  notes: "",
                  clientNonce: nonce(),
                },
              });
              toast.success(tr("success"));
              setOpen(null);
              await load();
            } catch (err) {
              toast.error(err instanceof Error ? err.message : "Error");
            }
          }}
        >
          <Field label={tr("docDate")}><DateInput name="docDate" defaultValue={todayISO()} /></Field>
          <Field label={tr("customer")}>
            <Select name="customerId">{(boot?.customers ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
          </Field>
          <Field label={tr("amount")}><Input name="amount" /></Field>
          <Field label={tr("paymentMethod")}>
            <Select name="paymentMethod">
              {methodOptions(tr)}
            </Select>
          </Field>
          <div className="form-actions"><Button type="submit">{tr("confirm")}</Button></div>
        </form>
      </Modal>
    </PageStack>
  );
}

function SaleForm({
  selectedBag,
  bagTypeId,
  setBagTypeId,
  onDone,
}: {
  selectedBag: { id: number; weight_kg: string; unit_price: string; name_en: string; name_ar: string } | undefined;
  bagTypeId: number;
  setBagTypeId: (n: number) => void;
  onDone: () => void;
}) {
  const { tr, boot, lang } = usePlant();
  const bagTypes = (boot?.bagTypes ?? []).filter((b) => b.code !== "small_dust");
  const grades = (boot?.grades ?? []).filter((g) => g.code !== "fines");
  const [gradeId, setGradeId] = useState<number>(grades[0]?.id ?? 0);
  const [qty, setQty] = useState("100");
  const [unitPrice, setUnitPrice] = useState(
    selectedBag?.unit_price && Number(selectedBag.unit_price) > 0 ? String(selectedBag.unit_price) : "250.00",
  );
  const [amountPaid, setAmountPaid] = useState("0.00");
  const [method, setMethod] = useState<PayMethod | "Mixed">("CreditOnAccount");
  const [paidWallet, setPaidWallet] = useState<Wallet>("Vault");
  const [stock, setStock] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  const weight = String(selectedBag?.weight_kg ?? "20.000");
  const siftRate = String((boot?.company as { sift_percent?: string; sift_per_10?: string } | null)?.sift_percent ?? "15.00");
  const yardQ = Number(qty) || 0;
  const dustQ = dustBagsFor(yardQ, siftRate);
  const goodQ = Math.max(0, yardQ - dustQ);

  useEffect(() => {
    if (selectedBag?.unit_price && Number(selectedBag.unit_price) > 0) {
      setUnitPrice(String(selectedBag.unit_price));
    }
  }, [selectedBag]);

  useEffect(() => {
    if (!gradeId) return;
    void getBagStock({ data: { gradeId, bagWeightKg: weight } })
      .then((r) => setStock(r.bags))
      .catch(() => setStock(null));
  }, [gradeId, weight]);

  useEffect(() => {
    const paid = Number(amountPaid);
    setMethod(paid > 0 ? "CashVault" : "CreditOnAccount");
  }, [amountPaid]);

  return (
    <form
      className="form-grid"
      onKeyDown={onEnterNext}
      onSubmit={async (e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        const quantityBags = Number(qty);
        if (stock != null && quantityBags > stock) {
          toast.error(tr("insufficientWood").replace("wood", "bags"));
          return;
        }
        setBusy(true);
        try {
          const r = await saveSale({
            data: {
              docDate: String(fd.get("docDate")),
              customerId: Number(fd.get("customerId")),
              gradeId,
              bagWeightKg: weight,
              quantityBags,
              unitPrice,
              amountPaid,
              paymentMethod: method,
              paidWallet: method === "Mixed" ? paidWallet : undefined,
              notes: "",
              clientNonce: nonce(),
            },
          });
          toast.success(`${tr("success")} ${displayMoney(r.revenue)}`);
          onDone();
        } catch (err) {
          toast.error(err instanceof Error ? err.message : "Error");
        } finally {
          setBusy(false);
        }
      }}
    >
      <Field label={tr("docDate")}><DateInput name="docDate" defaultValue={todayISO()} /></Field>
      <Field label={tr("customer")}>
        <Select name="customerId">{(boot?.customers ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
      </Field>
      <Field label={tr("grade")}>
        <Select value={String(gradeId)} onChange={(e) => setGradeId(Number(e.target.value))}>
          {grades.map((g) => <option key={g.id} value={g.id}>{locName(lang, g)}</option>)}
        </Select>
      </Field>
      <Field label={tr("bagType")}>
        <Select value={String(bagTypeId)} onChange={(e) => setBagTypeId(Number(e.target.value))}>
          {bagTypes.map((b) => (
            <option key={b.id} value={b.id}>
              {locName(lang, b)} · {weightLabel(b.weight_kg, "kg", tr("kg"), tr("ton"))}
            </option>
          ))}
        </Select>
      </Field>
      <Field label={tr("yardBagsPulled")}>
        <Input value={qty} onChange={(e) => setQty(e.target.value)} inputMode="numeric" />
      </Field>
      <p className="text-sm text-ink-soft">
        {tr("bagsAvailable")}: {stock == null ? "…" : stock}
      </p>
      <p className="span-all text-sm text-ink-soft">
        {tr("invoiceBags")} {goodQ} · {tr("dustPlus")} {dustQ}
        {selectedBag ? ` (${weightLabel(dustQ * Number(selectedBag.weight_kg || 0), "kg", tr("kg"), tr("ton"))})` : ""} · {tr("dustAutoHint").replace("{rate}", String(Number(siftRate)))}
      </p>
      <Field label={tr("unitPrice")}>
        <Input value={unitPrice} onChange={(e) => setUnitPrice(e.target.value)} inputMode="decimal" />
      </Field>
      <Field label={tr("amountPaid")}>
        <Input value={amountPaid} onChange={(e) => setAmountPaid(e.target.value)} inputMode="decimal" />
      </Field>
      <Field label={tr("paymentMethod")}>
        <Select value={method} onChange={(e) => setMethod(e.target.value as typeof method)}>
          {methodOptions(tr, ["CreditOnAccount", "Mixed"])}
        </Select>
      </Field>
      {method === "Mixed" ? (
        <Field label={tr("paidInto")}>
          <Select value={paidWallet} onChange={(e) => setPaidWallet(e.target.value as Wallet)}>
            {walletOptions(tr)}
          </Select>
        </Field>
      ) : null}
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
  const slogan = company.slogan_en;
  const bags = Number(sale.quantity_bags);
  const lineTotal = bagsTimesPrice(bags, parseCents(sale.unit_price));
  const paid = parseCents(sale.amount_paid);
  const due = lineTotal - paid;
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
      <h2 className="mt-5 font-display text-xl">{tr("invoice")} #{sale.id}</h2>
      <p className="mt-2 text-sm">{tr("docDate")}: {String(sale.doc_date).slice(0, 10)}</p>
      <p className="text-sm">{tr("customer")}: {sale.customer} {sale.customer_phone}</p>
      <table className="mt-4 w-full text-sm">
        <thead>
          <tr>
            <th>{tr("category")}</th>
            <th>{tr("bagWeight")}</th>
            <th>{tr("bags")}</th>
            <th>{tr("unitPrice")}</th>
            <th>{tr("lineTotal")}</th>
          </tr>
        </thead>
        <tbody>
          <tr className="border-t border-line">
            <td>{lang === "ar" ? sale.grade_ar : sale.grade}</td>
            <td><WeightPair kg={sale.bag_weight_kg} kgLabel={tr("kg")} tonLabel={tr("ton")} /></td>
            <td className="tabular">{sale.quantity_bags}</td>
            <td><Money value={sale.unit_price} /></td>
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
  const bags = sale ? Number(sale.quantity_bags) : 0;
  const total = sale ? bagsTimesPrice(bags, parseCents(sale.unit_price)) : 0n;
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
    <Modal open onOpenChange={(o) => !o && onClose()} title={`${tr("saleLedger")} #${sale.id}`} wide>
      <div className="form-stack">
        <div className="split-row">
          <div>
            <p className="text-sm text-ink-soft">{sale.customer}</p>
            <p className="text-sm text-ink-faint">{String(sale.doc_date).slice(0, 10)} · {sale.quantity_bags} {tr("bags")}</p>
            <p className="mt-1 text-sm">{tr("unitPrice")}: <Money value={sale.unit_price} /></p>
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
                toast.error(err instanceof Error ? err.message : "Error");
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

