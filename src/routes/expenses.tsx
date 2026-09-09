import { AppShell } from "@/components/shell";
import { usePlant } from "@/components/plant-state";
import { Button, Card, Field, Input, Modal, Select, nonce, todayISO } from "@/components/ui";
import { listExpenses, saveExpense } from "@/lib/plant/api";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";

export const Route = createFileRoute("/expenses")({ component: Page });

function Page() {
  return (
    <AppShell>
      <Inner />
    </AppShell>
  );
}

function Inner() {
  const { tr, boot } = usePlant();
  const [rows, setRows] = useState<Awaited<ReturnType<typeof listExpenses>>>([]);
  const [open, setOpen] = useState(false);
  async function load() {
    setRows(await listExpenses());
  }
  useEffect(() => {
    void load().catch((e) => toast.error(String(e.message ?? e)));
  }, []);
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="font-display text-3xl">{tr("expenses")}</h1>
        <Button onClick={() => setOpen(true)}>{tr("add")}</Button>
      </div>
      <Card className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-left text-ink-faint">
            <tr>
              <th className="py-2">{tr("docDate")}</th>
              <th>{tr("category")}</th>
              <th>{tr("amount")}</th>
              <th>{tr("description")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id as number} className="border-t border-line">
                <td className="py-2">{String(r.doc_date).slice(0, 10)}</td>
                <td>{String(r.category)}</td>
                <td className="tabular">{String(r.amount)}</td>
                <td>{String(r.description)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <Modal open={open} onOpenChange={setOpen} title={tr("expenses")}>
        <form
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            try {
              await saveExpense({
                data: {
                  docDate: String(fd.get("docDate")),
                  categoryId: Number(fd.get("categoryId")),
                  amount: String(fd.get("amount")),
                  paymentMethod: String(fd.get("paymentMethod")) as "CashVault" | "Bank" | "CreditOnAccount",
                  description: String(fd.get("description") ?? ""),
                  chamberId: null,
                  batchId: fd.get("batchId") ? Number(fd.get("batchId")) : null,
                  clientNonce: nonce(),
                },
              });
              toast.success(tr("success"));
              setOpen(false);
              await load();
            } catch (err) {
              toast.error(err instanceof Error ? err.message : "Error");
            }
          }}
        >
          <Field label={tr("docDate")}><Input name="docDate" type="date" defaultValue={todayISO()} /></Field>
          <Field label={tr("category")}>
            <Select name="categoryId">{(boot?.categories ?? []).map((c) => <option key={c.id} value={c.id}>{c.name_en}</option>)}</Select>
          </Field>
          <Field label={tr("amount")}><Input name="amount" /></Field>
          <Field label={tr("paymentMethod")}>
            <Select name="paymentMethod">
              <option value="CashVault">{tr("cashVault")}</option>
              <option value="Bank">{tr("bank")}</option>
              <option value="CreditOnAccount">{tr("credit")}</option>
            </Select>
          </Field>
          <Field label={tr("description")}><Input name="description" /></Field>
          <Button type="submit">{tr("confirm")}</Button>
        </form>
      </Modal>
    </div>
  );
}
