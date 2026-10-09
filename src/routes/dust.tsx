import { AppShell } from "@/components/shell";
import { usePlant } from "@/components/plant-state";
import { Badge, Button, Card, CardGrid, DateInput, EmptyState, Field, Input, Modal, Money, PageHead, PageStack, Price, Select, WeightPair, nonce, todayISO } from "@/components/ui";
import {
  bagPriceFromPerKg,
  bagsFromKg,
  bagsTimesPrice,
  displayMoney,
  formatCents,
  formatScaled,
  parseCents,
  parseKg,
  perKgFromBagPrice,
} from "@/lib/plant/decimal";
import { getBagStock, getSaleInvoice, listDust, saveBagType, saveSale, saveSalePayment } from "@/lib/plant/api";
import { locName } from "@/lib/plant/i18n";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";

export const Route = createFileRoute("/dust")({ component: Page });

function Page() {
  return (
    <AppShell>
      <DustInner />
    </AppShell>
  );
}

function DustInner() {
  const { tr, allow, lang, boot } = usePlant();
  const [data, setData] = useState<Awaited<ReturnType<typeof listDust>> | null>(null);
  const [sell, setSell] = useState(false);
  const [priceOpen, setPriceOpen] = useState(false);
  const [sheet, setSheet] = useState<Awaited<ReturnType<typeof getSaleInvoice>> | null>(null);
  const [invoice, setInvoice] = useState<Awaited<ReturnType<typeof getSaleInvoice>> | null>(null);
  const rate = String((boot?.company as { sift_percent?: string } | null)?.sift_percent ?? "15.00");

  async function load() {
    setData(await listDust());
  }
  useEffect(() => {
    void load().catch((e) => toast.error(String(e.message ?? e)));
  }, []);

  const bag = data?.bag;
  const bags = data?.bags ?? 0;

  return (
    <PageStack>
      <PageHead title={tr("dust")} sub={tr("dustAutoHint").replace("{rate}", rate)}>
        {allow("sales") && bag ? (
          <Button variant="ghost" onClick={() => setPriceOpen(true)}>{tr("bagPrice")}</Button>
        ) : null}
        {allow("sales") ? <Button onClick={() => setSell(true)}>{tr("sellDust")}</Button> : null}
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
                <th>Lot</th>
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

      {!(data?.sales ?? []).length ? (
        <EmptyState text={tr("emptyDust")} />
      ) : (
        <Card className="overflow-x-auto">
          <h2 className="font-medium">{tr("sales")}</h2>
          <table className="mt-4 w-full text-sm">
            <thead className="text-start text-ink-faint">
              <tr>
                <th>{tr("docDate")}</th>
                <th>{tr("customer")}</th>
                <th>{tr("bags")}</th>
                <th>{tr("amountPaid")}</th>
                <th>{tr("remaining")}</th>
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
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      )}

      <Modal open={sell} onOpenChange={(o) => !o && setSell(false)} title={tr("sellDust")}>
        <DustSaleForm
          kgOnHand={data?.kg ?? 0}
          bagsOnHand={bags}
          defaultPrice={bag?.unit_price ?? "0.00"}
          bagWeightKg={data?.lots?.[0]?.bag_weight_kg ?? bag?.weight_kg ?? "10.000"}
          onDone={async () => {
            setSell(false);
            await load();
          }}
        />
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
          toast.error(err instanceof Error ? err.message : "Error");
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

function defaultPricePerKg(defaultPrice: string, bagWeightKg: string): string {
  try {
    const kg = parseKg(bagWeightKg);
    const bag = parseCents(defaultPrice || "0");
    if (kg <= 0n || bag <= 0n) return "8.00";
    return formatCents(perKgFromBagPrice(bag, kg));
  } catch {
    return "8.00";
  }
}

function quoteDustSale(qtyKg: string, perKg: string, bagWeightKg: string): { quantityBags: number; bagPrice: string } {
  try {
    const bagKg = parseKg(bagWeightKg);
    if (bagKg <= 0n) return { quantityBags: 0, bagPrice: "0.00" };
    return {
      quantityBags: Number(formatScaled(bagsFromKg(parseKg(qtyKg || "0"), bagKg), 3)),
      bagPrice: formatCents(bagPriceFromPerKg(parseCents(perKg || "0"), bagKg)),
    };
  } catch {
    return { quantityBags: 0, bagPrice: "0.00" };
  }
}

function DustSaleForm({
  kgOnHand,
  bagsOnHand,
  defaultPrice,
  bagWeightKg,
  onDone,
}: {
  kgOnHand: string | number;
  bagsOnHand: string | number;
  defaultPrice: string;
  bagWeightKg: string;
  onDone: () => void;
}) {
  const { tr, boot } = usePlant();
  const fines = (boot?.grades ?? []).find((g) => g.code === "fines");
  const defaultPerKg = defaultPricePerKg(defaultPrice, bagWeightKg);
  const [qtyKg, setQtyKg] = useState("100");
  const [unitPriceKg, setUnitPriceKg] = useState(defaultPerKg);
  const [amountPaid, setAmountPaid] = useState("0.00");
  const [method, setMethod] = useState<"CashVault" | "Bank" | "CreditOnAccount">("CreditOnAccount");
  const [stock, setStock] = useState<number | null>(Number(bagsOnHand));
  const [busy, setBusy] = useState(false);
  const quoted = quoteDustSale(qtyKg, unitPriceKg, bagWeightKg);
  const quantityBags = quoted.quantityBags;
  const bagPrice = quoted.bagPrice;

  useEffect(() => {
    if (!fines) return;
    void getBagStock({ data: { gradeId: fines.id, bagWeightKg } })
      .then((r) => setStock(r.bags))
      .catch(() => setStock(null));
  }, [fines, bagWeightKg]);

  useEffect(() => {
    setMethod(Number(amountPaid) > 0 ? "CashVault" : "CreditOnAccount");
  }, [amountPaid]);

  return (
    <form
      className="form-grid"
      onSubmit={async (e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        if (!fines) {
          toast.error("Fines grade missing");
          return;
        }
        if (!(quantityBags > 0) || !Number.isFinite(quantityBags)) {
          toast.error(tr("qtyKg"));
          return;
        }
        if (stock != null && quantityBags > stock + 1e-9) {
          toast.error(tr("insufficientWood").replace("wood", "bags"));
          return;
        }
        setBusy(true);
        try {
          const r = await saveSale({
            data: {
              docDate: String(fd.get("docDate")),
              customerId: Number(fd.get("customerId")),
              gradeId: fines.id,
              bagWeightKg,
              quantityBags,
              unitPrice: bagPrice,
              amountPaid,
              paymentMethod: method,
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
      <Field label={tr("qtyKg")}>
        <Input value={qtyKg} onChange={(e) => setQtyKg(e.target.value)} inputMode="decimal" />
      </Field>
      <p className="text-sm text-ink-soft">
        <WeightPair kg={kgOnHand} kgLabel={tr("kg")} tonLabel={tr("ton")} /> · {tr("bags")}: {stock == null ? "…" : stock}
      </p>
      <Field label={tr("pricePerKg")}>
        <Input value={unitPriceKg} onChange={(e) => setUnitPriceKg(e.target.value)} inputMode="decimal" />
      </Field>
      <Field label={tr("amountPaid")}>
        <Input value={amountPaid} onChange={(e) => setAmountPaid(e.target.value)} inputMode="decimal" />
      </Field>
      <Field label={tr("paymentMethod")}>
        <Select value={method} onChange={(e) => setMethod(e.target.value as typeof method)}>
          <option value="CashVault">{tr("cashVault")}</option>
          <option value="Bank">{tr("bank")}</option>
          <option value="CreditOnAccount">{tr("credit")}</option>
        </Select>
      </Field>
      <div className="form-actions"><Button type="submit" disabled={busy}>{tr("confirm")}</Button></div>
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
                <td>{p.wallet === "Bank" ? tr("bank") : tr("vault")}</td>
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
                    wallet: String(fd.get("wallet")) as "Vault" | "Bank",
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
                <option value="Vault">{tr("vault")}</option>
                <option value="Bank">{tr("bank")}</option>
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
        </div>
        <div className="page-actions print:hidden">
          <Button variant="ghost" onClick={() => window.print()}>{tr("printInvoice")}</Button>
          <Button variant="ghost" onClick={onClose}>{tr("cancel")}</Button>
        </div>
      </div>
      <h2 className="mt-5 font-display text-xl">{tr("invoice")} #{sale.id}</h2>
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
