import { AppShell } from "@/components/shell";
import { usePlant } from "@/components/plant-state";
import { Button, Card, Field, Input, Modal, Select, nonce, onEnterNext, todayISO } from "@/components/ui";
import { createSupplier, listWood, saveSupplierPayment, saveWoodDelivery } from "@/lib/plant/api";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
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
  const { tr, boot, reload } = usePlant();
  const [data, setData] = useState<Awaited<ReturnType<typeof listWood>> | null>(null);
  const [open, setOpen] = useState<"d" | "p" | "s" | null>(null);
  async function load() {
    setData(await listWood());
  }
  useEffect(() => {
    void load().catch((e) => toast.error(String(e.message ?? e)));
  }, []);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="font-display text-3xl">{tr("wood")}</h1>
        <div className="flex gap-2">
          <Button variant="ghost" onClick={() => setOpen("s")}>{tr("add")} {tr("supplier")}</Button>
          <Button variant="ghost" onClick={() => setOpen("p")}>{tr("supplierPay")}</Button>
          <Button onClick={() => setOpen("d")}>{tr("delivery")}</Button>
        </div>
      </div>
      <div className="grid gap-3 md:grid-cols-3">
        {(data?.balances ?? []).map((b) => (
          <Card key={b.id}>
            <p className="text-sm text-ink-soft">{b.name}</p>
            <p className="font-display text-2xl tabular">{b.balance} EGP</p>
          </Card>
        ))}
      </div>
      <Card className="overflow-x-auto">
        <h2 className="mb-2 font-medium">{tr("delivery")}</h2>
        <table className="w-full text-sm">
          <thead className="text-left text-ink-faint">
            <tr>
              <th className="py-2">{tr("docDate")}</th>
              <th>{tr("supplier")}</th>
              <th>{tr("woodType")}</th>
              <th>{tr("tons")}</th>
              <th>{tr("amount")}</th>
            </tr>
          </thead>
          <tbody>
            {(data?.deliveries ?? []).map((d) => (
              <tr key={d.id as number} className="border-t border-line">
                <td className="py-2">{String(d.doc_date).slice(0, 10)}</td>
                <td>{String(d.supplier)}</td>
                <td>{String(d.wood_type)}</td>
                <td className="tabular">{String(d.weight_tons)}</td>
                <td className="tabular">{String(d.total_amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <Modal open={open === "d"} onOpenChange={(o) => !o && setOpen(null)} title={tr("delivery")}>
        <DeliveryForm
          onDone={async () => {
            setOpen(null);
            await load();
            await reload();
          }}
        />
      </Modal>
      <Modal open={open === "p"} onOpenChange={(o) => !o && setOpen(null)} title={tr("supplierPay")}>
        <PayForm
          onDone={async () => {
            setOpen(null);
            await load();
          }}
        />
      </Modal>
      <Modal open={open === "s"} onOpenChange={(o) => !o && setOpen(null)} title={tr("supplier")}>
        <form
          className="space-y-3"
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
              toast.error(err instanceof Error ? err.message : "Error");
            }
          }}
        >
          <Field label={tr("name")}><Input name="name" required /></Field>
          <Field label={tr("phone")}><Input name="phone" /></Field>
          <Button type="submit">{tr("save")}</Button>
        </form>
      </Modal>
    </div>
  );
}

function DeliveryForm({ onDone }: { onDone: () => void }) {
  const { tr, boot } = usePlant();
  const [docDate, setDocDate] = useState(todayISO());
  return (
    <form
      className="space-y-3"
      onKeyDown={onEnterNext}
      onSubmit={async (e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        try {
          await saveWoodDelivery({
            data: {
              docDate,
              supplierId: Number(fd.get("supplierId")),
              woodTypeId: Number(fd.get("woodTypeId")),
              weightTons: String(fd.get("weightTons")),
              pricePerTon: String(fd.get("pricePerTon")),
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
      <Field label={tr("docDate")}><Input type="date" value={docDate} onChange={(e) => setDocDate(e.target.value)} /></Field>
      <Field label={tr("supplier")}>
        <Select name="supplierId">{(boot?.suppliers ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select>
      </Field>
      <Field label={tr("woodType")}>
        <Select name="woodTypeId">{(boot?.woodTypes ?? []).map((s) => <option key={s.id} value={s.id}>{s.name_en}</option>)}</Select>
      </Field>
      <Field label={tr("consumeTons")}><Input name="weightTons" defaultValue="10.0000" /></Field>
      <Field label={tr("unitPrice")}><Input name="pricePerTon" defaultValue="2000.00" /></Field>
      <Field label={tr("notes")}><Input name="notes" /></Field>
      <Button type="submit">{tr("confirm")}</Button>
    </form>
  );
}

function PayForm({ onDone }: { onDone: () => void }) {
  const { tr, boot } = usePlant();
  const [docDate, setDocDate] = useState(todayISO());
  return (
    <form
      className="space-y-3"
      onKeyDown={onEnterNext}
      onSubmit={async (e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        try {
          await saveSupplierPayment({
            data: {
              docDate,
              supplierId: Number(fd.get("supplierId")),
              amount: String(fd.get("amount")),
              paymentMethod: String(fd.get("paymentMethod")) as "CashVault" | "Bank",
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
      <Field label={tr("docDate")}><Input type="date" value={docDate} onChange={(e) => setDocDate(e.target.value)} /></Field>
      <Field label={tr("supplier")}>
        <Select name="supplierId">{(boot?.suppliers ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select>
      </Field>
      <Field label={tr("amount")}><Input name="amount" defaultValue="0.00" /></Field>
      <Field label={tr("paymentMethod")}>
        <Select name="paymentMethod">
          <option value="CashVault">{tr("cashVault")}</option>
          <option value="Bank">{tr("bank")}</option>
        </Select>
      </Field>
      <Button type="submit">{tr("confirm")}</Button>
    </form>
  );
}
