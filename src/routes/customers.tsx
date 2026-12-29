import { displayMoney, errorText, isolate } from "@/components/language";
import { AppShell } from "@/components/shell";
import { usePlant } from "@/components/plant-state";
import { useSave } from "@/components/form-kit";
import { Button, Card, confirmAction, DateInput, Field, Input, Modal, Money, PageHead, PageStack, Select, todayISO } from "@/components/ui";
import { createCustomer, getCustomerMovements, listCustomers, saveCustomerType, saveGivenUpDebt } from "@/lib/plant/api";
import { groupThousands } from "@/lib/plant/decimal";
import { docName } from "@/lib/plant/doc-names";
import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

export const Route = createFileRoute("/customers")({ component: Page });

function Page() {
  return (
    <AppShell>
      <Inner />
    </AppShell>
  );
}

/** What he still owes becomes a cost. */
function NeverPays({ customer, onDone }: { customer: { id: number; name: string; balance: string }; onDone: () => Promise<void> }) {
  const { tr } = usePlant();
  const { busy, save } = useSave();
  const [docDate, setDocDate] = useState(todayISO());
  return (
    <div className="mb-4 flex flex-wrap items-end gap-3">
      <Field label={tr("docDate")}><DateInput value={docDate} onChange={(e) => setDocDate(e.target.value)} /></Field>
      <Button
        variant="ghost"
        disabled={busy}
        onClick={() => {
          if (!confirmAction(tr("confirmNeverPays").replace("{name}", isolate(customer.name)).replace("{amount}", isolate(groupThousands(customer.balance))))) return;
          void save(async () => {
            const { lost } = await saveGivenUpDebt({ data: { customerId: customer.id, docDate, notes: tr("debtGivenUp") } });
            toast.success(`${tr("debtGivenUp")}: ${displayMoney(lost)}`);
            await onDone();
          });
        }}
      >
        {tr("neverPays")}
      </Button>
    </div>
  );
}

/** A kind that was picked by mistake would refuse his receipts for good. */
function OtherKind({ customer, onDone }: { customer: { id: number; customer_type: string }; onDone: () => Promise<void> }) {
  const { tr } = usePlant();
  const { busy, save } = useSave();
  const exporter = customer.customer_type === "Export";
  return (
    <Button
      variant="ghost"
      className="mb-4"
      disabled={busy}
      onClick={() =>
        void save(async () => {
          await saveCustomerType({ data: { id: customer.id, customerType: exporter ? "Local" : "Export" } });
          await onDone();
        })
      }
    >
      {tr(exporter ? "makeLocal" : "makeExporter")}
    </Button>
  );
}

function Inner() {
  const { tr, lang, reload, boot } = usePlant();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<number | null>(null);
  const [moves, setMoves] = useState<Awaited<ReturnType<typeof getCustomerMovements>> | null>(null);
  const [balances, setBalances] = useState<Awaited<ReturnType<typeof listCustomers>>>([]);
  const loadMoves = useCallback(
    (customerId: number) => getCustomerMovements({ data: { customerId } }).then(setMoves).catch((e) => toast.error(errorText(e))),
    [],
  );
  const loadBalances = useCallback(() => listCustomers().then(setBalances).catch((e) => toast.error(errorText(e))), []);
  useEffect(() => void loadBalances(), [loadBalances]);
  const refresh = async () => {
    await loadBalances();
    if (picked != null) await loadMoves(picked);
  };
  const filtered = useMemo(() => {
    const n = q.trim().toLowerCase();
    if (!n) return balances;
    return balances.filter(
      (c) =>
        c.name.toLowerCase().includes(n) ||
        c.phone.includes(n) ||
        c.customer_type.toLowerCase().includes(n),
    );
  }, [balances, q]);

  useEffect(() => {
    if (picked == null) {
      setMoves(null);
      return;
    }
    void loadMoves(picked);
  }, [picked, loadMoves]);

  return (
    <PageStack>
      <PageHead title={tr("customers")}>
        <Button onClick={() => setOpen(true)}>{tr("add")}</Button>
      </PageHead>
      <Field label={tr("search")}>
        <Input value={q} onChange={(e) => setQ(e.target.value)} />
      </Field>
      <Card>
        <ul className="divide-y divide-line">
          {filtered.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                className="split-row w-full py-4 text-start"
                onClick={() => setPicked(c.id === picked ? null : c.id)}
              >
                <span>
                  {c.name}
                  <span className="ms-2 text-xs text-ink-faint">
                    {c.customer_type === "Export" ? tr("export") : tr("local")}
                    {c.phone ? ` · ${c.phone}` : ""}
                  </span>
                </span>
                <Money value={c.balance} />
              </button>
              {picked === c.id && !boot?.customers.find((x) => x.id === c.id)?.walk_in ? <OtherKind customer={c} onDone={async () => void (await Promise.all([reload(), refresh()]))} /> : null}
              {picked === c.id && Number(c.balance) > 0 ? <NeverPays customer={c} onDone={refresh} /> : null}
              {picked === c.id && moves ? (
                <table className="mb-4 w-full text-sm">
                  <thead>
                    <tr>
                      <th>{tr("docDate")}</th>
                      <th>{tr("type")}</th>
                      <th>{tr("amount")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {moves.sales.map((m) => (
                      <tr key={`${m.kind}-${m.id}`} className="border-t border-line">
                        <td>{String(m.doc_date).slice(0, 10)}</td>
                        <td>{docName(m.kind)[lang]} {isolate(`#${m.number}`)}</td>
                        <td><Money value={m.amount} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : null}
            </li>
          ))}
        </ul>
      </Card>
      <Modal open={open} onOpenChange={setOpen} title={tr("customer")}>
        <form
          className="form-grid"
          onSubmit={async (e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            const name = String(fd.get("name") ?? "").trim();
            const phone = String(fd.get("phone") ?? "").trim();
            const dup = balances.some((c) => c.name.trim().toLowerCase() === name.toLowerCase());
            if (dup && !phone) {
              toast.warning(tr("duplicateCustomer"));
              return;
            }
            try {
              const created = await createCustomer({
                data: {
                  name,
                  customerType: String(fd.get("type")) as "Local" | "Export",
                  phone,
                },
              });
              if (created.warning) toast.warning(tr("duplicateCustomerWarn"));
              else toast.success(tr("success"));
              setOpen(false);
              await reload();
              await loadBalances();
            } catch (err) {
              toast.error(errorText(err));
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
          <div className="form-actions"><Button type="submit">{tr("save")}</Button></div>
        </form>
      </Modal>
    </PageStack>
  );
}
