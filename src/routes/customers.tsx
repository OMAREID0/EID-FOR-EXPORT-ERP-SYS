import { AppShell } from "@/components/shell";
import { usePlant } from "@/components/plant-state";
import { Button, Card, Field, Input, Modal, Money, PageHead, PageStack, Select } from "@/components/ui";
import { createCustomer, getCustomerMovements, listSales } from "@/lib/plant/api";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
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
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<number | null>(null);
  const [moves, setMoves] = useState<Awaited<ReturnType<typeof getCustomerMovements>> | null>(null);
  const [balances, setBalances] = useState<
    { id: number; name: string; balance: string; customer_type?: string; phone?: string }[]
  >([]);
  useEffect(() => {
    void listSales()
      .then((d) => setBalances(d.balances as typeof balances))
      .catch((e) => toast.error(String(e.message ?? e)));
  }, []);
  const filtered = useMemo(() => {
    const n = q.trim().toLowerCase();
    if (!n) return balances;
    return balances.filter(
      (c) =>
        c.name.toLowerCase().includes(n) ||
        (c.phone ?? "").includes(n) ||
        (c.customer_type ?? "").toLowerCase().includes(n),
    );
  }, [balances, q]);

  useEffect(() => {
    if (picked == null) {
      setMoves(null);
      return;
    }
    void getCustomerMovements({ data: { customerId: picked } })
      .then(setMoves)
      .catch((e) => toast.error(String(e.message ?? e)));
  }, [picked]);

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
                        <td>{m.kind}</td>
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
              const d = await listSales();
              setBalances(d.balances as typeof balances);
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
          <div className="form-actions"><Button type="submit">{tr("save")}</Button></div>
        </form>
      </Modal>
    </PageStack>
  );
}
