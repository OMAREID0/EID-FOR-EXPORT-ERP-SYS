import { AppShell } from "@/components/shell";
import { usePlant } from "@/components/plant-state";
import { Button, Card, Field, Input, Modal, Select, todayISO } from "@/components/ui";
import { listLabor, savePayroll } from "@/lib/plant/api";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";

export const Route = createFileRoute("/labor")({ component: Page });

function Page() {
  return (
    <AppShell>
      <Inner />
    </AppShell>
  );
}

function Inner() {
  const { tr, boot, allow } = usePlant();
  const [data, setData] = useState<Awaited<ReturnType<typeof listLabor>> | null>(null);
  const [open, setOpen] = useState(false);
  async function load() {
    setData(await listLabor());
  }
  useEffect(() => {
    void load().catch((e) => toast.error(String(e.message ?? e)));
  }, []);
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="font-display text-3xl">{tr("labor")}</h1>
        {allow("laborPayout") ? <Button onClick={() => setOpen(true)}>{tr("amount")}</Button> : null}
      </div>
      <div className="grid gap-3 md:grid-cols-3">
        {(data?.balances ?? []).map((b) => (
          <Card key={b.id}>
            <p>{b.name}</p>
            <p className="font-display text-2xl tabular">{b.balance ?? "\u2014"}</p>
          </Card>
        ))}
      </div>
      <Card className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-left text-ink-faint">
            <tr>
              <th className="py-2">{tr("docDate")}</th>
              <th>{tr("worker")}</th>
              <th>{tr("attendance")}</th>
              <th>{tr("amount")}</th>
            </tr>
          </thead>
          <tbody>
            {(data?.logs ?? []).map((l) => (
              <tr key={l.id as number} className="border-t border-line">
                <td className="py-2">{String(l.doc_date).slice(0, 10)}</td>
                <td>{String(l.worker)}</td>
                <td>{String(l.attendance)}</td>
                <td className="tabular">{l.computed_pay != null ? String(l.computed_pay) : "\u2014"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <Modal open={open} onOpenChange={setOpen} title={tr("labor")}>
        <form
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            try {
              await savePayroll({
                data: {
                  periodFrom: String(fd.get("from")),
                  periodTo: String(fd.get("to")),
                  workerId: Number(fd.get("workerId")),
                  amount: String(fd.get("amount")),
                  paymentMethod: String(fd.get("paymentMethod")) as "CashVault" | "Bank",
                  docDate: String(fd.get("docDate")),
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
          <Field label={tr("worker")}>
            <Select name="workerId">{(boot?.workers ?? []).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</Select>
          </Field>
          <Field label={tr("amount")}><Input name="amount" /></Field>
          <Field label="From"><Input name="from" type="date" defaultValue={todayISO()} /></Field>
          <Field label="To"><Input name="to" type="date" defaultValue={todayISO()} /></Field>
          <Field label={tr("docDate")}><Input name="docDate" type="date" defaultValue={todayISO()} /></Field>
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
