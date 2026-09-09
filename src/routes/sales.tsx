import { AppShell } from "@/components/shell";
import { usePlant } from "@/components/plant-state";
import { Button, Card, Field, Input, Modal, Select, nonce, onEnterNext, todayISO } from "@/components/ui";
import { listSales, saveCustomerPayment, saveSale } from "@/lib/plant/api";
import { locName } from "@/lib/plant/i18n";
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
  const bagTypes = boot?.bagTypes ?? [];
  const [bagTypeId, setBagTypeId] = useState<number>(bagTypes[0]?.id ?? 0);
  const selectedBag = bagTypes.find((b) => b.id === bagTypeId) ?? bagTypes[0];
  async function load() {
    setData(await listSales());
  }
  useEffect(() => {
    void load().catch((e) => toast.error(String(e.message ?? e)));
  }, []);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="font-display text-3xl">{tr("sales")}</h1>
        <div className="flex gap-2">
          <Button variant="ghost" onClick={() => setOpen("p")}>{tr("receipt")}</Button>
          <Button onClick={() => setOpen("s")}>{tr("localSale")}</Button>
        </div>
      </div>
      <div className="grid gap-3 md:grid-cols-3">
        {(data?.balances ?? []).map((b) => (
          <Card key={b.id}>
            <p className="text-sm text-ink-soft">{b.name}</p>
            <p className="font-display text-2xl tabular">{b.balance} EGP</p>
            <p className="text-xs text-ink-faint">{tr("balance")}</p>
          </Card>
        ))}
      </div>
      <Card className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-left text-ink-faint">
            <tr>
              <th className="py-2">{tr("docDate")}</th>
              <th>{tr("customer")}</th>
              <th>{tr("grade")}</th>
              <th>{tr("bags")}</th>
              <th>{tr("revenue")}</th>
              <th>{tr("amountPaid")}</th>
            </tr>
          </thead>
          <tbody>
            {(data?.sales ?? []).map((s) => (
              <tr key={s.id as number} className="border-t border-line">
                <td className="py-2">{String(s.doc_date).slice(0, 10)}</td>
                <td>{String(s.customer)}</td>
                <td>{lang === "ar" ? String(s.grade_ar ?? s.grade) : String(s.grade)}</td>
                <td className="tabular">{String(s.quantity_bags)}</td>
                <td className="tabular">{String(s.revenue)}</td>
                <td className="tabular">{String(s.amount_paid)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <Modal open={open === "s"} onOpenChange={(o) => !o && setOpen(null)} title={tr("localSale")}>
        <form
          className="space-y-3"
          onKeyDown={onEnterNext}
          onSubmit={async (e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            try {
              const r = await saveSale({
                data: {
                  docDate: String(fd.get("docDate")),
                  customerId: Number(fd.get("customerId")),
                  gradeId: Number(fd.get("gradeId")),
                  bagWeightKg: String(selectedBag?.weight_kg ?? fd.get("bagWeightKg") ?? "20.000"),
                  quantityBags: Number(fd.get("quantityBags")),
                  unitPrice: String(fd.get("unitPrice")),
                  amountPaid: String(fd.get("amountPaid")),
                  paymentMethod: String(fd.get("paymentMethod")) as "CashVault" | "Bank" | "CreditOnAccount" | "Mixed",
                  notes: "",
                  clientNonce: nonce(),
                },
              });
              toast.success(`${tr("success")} ${r.revenue} EGP`);
              setOpen(null);
              await load();
            } catch (err) {
              toast.error(err instanceof Error ? err.message : "Error");
            }
          }}
        >
          <Field label={tr("docDate")}><Input name="docDate" type="date" defaultValue={todayISO()} /></Field>
          <Field label={tr("customer")}>
            <Select name="customerId">{(boot?.customers ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
          </Field>
          <Field label={tr("grade")}>
            <Select name="gradeId">{(boot?.grades ?? []).map((g) => <option key={g.id} value={g.id}>{locName(lang, g)}</option>)}</Select>
          </Field>
          <Field label={tr("bagType")}>
            {bagTypes.length ? (
              <Select
                value={String(selectedBag?.id ?? "")}
                onChange={(e) => setBagTypeId(Number(e.target.value))}
              >
                {bagTypes.map((b) => (
                  <option key={b.id} value={b.id}>
                    {locName(lang, b)} · {b.weight_kg} {tr("kg")}
                  </option>
                ))}
              </Select>
            ) : (
              <Select name="bagWeightKg">{(boot?.bags ?? []).map((b) => <option key={b.id} value={String(b.kg)}>{String(b.kg)}</option>)}</Select>
            )}
          </Field>
          <Field label={tr("qtyBags")}><Input name="quantityBags" defaultValue="100" /></Field>
          <Field label={tr("unitPrice")}>
            <Input name="unitPrice" defaultValue={selectedBag?.unit_price && Number(selectedBag.unit_price) > 0 ? String(selectedBag.unit_price) : "250.00"} />
          </Field>
          <Field label={tr("amountPaid")}><Input name="amountPaid" defaultValue="0.00" /></Field>
          <Field label={tr("paymentMethod")}>
            <Select name="paymentMethod">
              <option value="Mixed">{tr("mixed")}</option>
              <option value="CashVault">{tr("cashVault")}</option>
              <option value="Bank">{tr("bank")}</option>
              <option value="CreditOnAccount">{tr("credit")}</option>
            </Select>
          </Field>
          <Button type="submit">{tr("confirm")}</Button>
        </form>
      </Modal>
      <Modal open={open === "p"} onOpenChange={(o) => !o && setOpen(null)} title={tr("receipt")}>
        <form
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            try {
              await saveCustomerPayment({
                data: {
                  docDate: String(fd.get("docDate")),
                  customerId: Number(fd.get("customerId")),
                  amount: String(fd.get("amount")),
                  paymentMethod: String(fd.get("paymentMethod")) as "CashVault" | "Bank",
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
          <Field label={tr("docDate")}><Input name="docDate" type="date" defaultValue={todayISO()} /></Field>
          <Field label={tr("customer")}>
            <Select name="customerId">{(boot?.customers ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
          </Field>
          <Field label={tr("amount")}><Input name="amount" /></Field>
          <Field label={tr("paymentMethod")}>
            <Select name="paymentMethod">
              <option value="CashVault">{tr("cashVault")}</option>
              <option value="Bank">{tr("bank")}</option>
            </Select>
          </Field>
          <Button type="submit">{tr("confirm")}</Button>
        </form>
      </Modal>
    </div>
  );
}
