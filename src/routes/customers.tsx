import { AppShell } from "@/components/shell";
import { usePlant } from "@/components/plant-state";
import { Button, Card, Field, Input, Modal, Select } from "@/components/ui";
import { createCustomer, listSales } from "@/lib/plant/api";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";

export const Route = createFileRoute("/customers")({ component: Page });

function Page() {
  return (
    <AppShell>
      <Inner />
    </AppShell>
  );
}

function Inner() {
  const { tr, boot, reload } = usePlant();
  const [open, setOpen] = useState(false);
  const [balances, setBalances] = useState<{ id: number; name: string; balance: string }[]>([]);
  useEffect(() => {
    void listSales().then((d) => setBalances(d.balances)).catch((e) => toast.error(String(e.message ?? e)));
  }, []);
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="font-display text-3xl">{tr("customers")}</h1>
        <Button onClick={() => setOpen(true)}>{tr("add")}</Button>
      </div>
      <Card>
        <ul className="divide-y divide-line">
          {balances.map((c) => (
            <li key={c.id} className="flex justify-between py-3">
              <span>{c.name}</span>
              <span className="tabular">{c.balance} EGP</span>
            </li>
          ))}
        </ul>
      </Card>
      <Modal open={open} onOpenChange={setOpen} title={tr("customer")}>
        <form
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            try {
              await createCustomer({
                data: {
                  name: String(fd.get("name")),
                  customerType: String(fd.get("type")) as "Local" | "Export",
                  phone: String(fd.get("phone") ?? ""),
                },
              });
              toast.success(tr("success"));
              setOpen(false);
              await reload();
              const d = await listSales();
              setBalances(d.balances);
            } catch (err) {
              toast.error(err instanceof Error ? err.message : "Error");
            }
          }}
        >
          <Field label={tr("name")}><Input name="name" required /></Field>
          <Field label={tr("type")}>
            <Select name="type">
              <option value="Local">{tr("local")}</option>
              <option value="Export">{tr("export")}</option>
            </Select>
          </Field>
          <Field label={tr("phone")}><Input name="phone" /></Field>
          <Button type="submit">{tr("save")}</Button>
        </form>
      </Modal>
    </div>
  );
}
