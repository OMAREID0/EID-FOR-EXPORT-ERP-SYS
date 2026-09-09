import { AppShell } from "@/components/shell";
import { usePlant } from "@/components/plant-state";
import { Button, Card, Field, Input, Select, todayISO } from "@/components/ui";
import { listTreasury, saveReconcile } from "@/lib/plant/api";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";

export const Route = createFileRoute("/treasury")({ component: Page });

function Page() {
  return (
    <AppShell>
      <Inner />
    </AppShell>
  );
}

function Inner() {
  const { tr } = usePlant();
  const [data, setData] = useState<Awaited<ReturnType<typeof listTreasury>> | null>(null);
  async function load() {
    setData(await listTreasury());
  }
  useEffect(() => {
    void load().catch((e) => toast.error(String(e.message ?? e)));
  }, []);
  return (
    <div className="space-y-4">
      <h1 className="font-display text-3xl">{tr("treasury")}</h1>
      <div className="grid gap-3 md:grid-cols-2">
        <Card>
          <p className="text-xs text-ink-faint">{tr("vault")}</p>
          <p className="font-display text-3xl tabular">{data?.vault} EGP</p>
        </Card>
        <Card>
          <p className="text-xs text-ink-faint">{tr("bank")}</p>
          <p className="font-display text-3xl tabular">{data?.bank} EGP</p>
        </Card>
      </div>
      <Card>
        <h2 className="font-medium">{tr("reconcile")}</h2>
        <form
          className="mt-3 grid gap-3 sm:grid-cols-4"
          onSubmit={async (e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            try {
              const r = await saveReconcile({
                data: {
                  docDate: String(fd.get("docDate")),
                  wallet: String(fd.get("wallet")) as "Vault" | "Bank",
                  countedCash: String(fd.get("counted")),
                  notes: String(fd.get("notes") ?? ""),
                },
              });
              toast.success(`${tr("variance")} ${r.variance}`);
              await load();
            } catch (err) {
              toast.error(err instanceof Error ? err.message : "Error");
            }
          }}
        >
          <Field label={tr("docDate")}><Input name="docDate" type="date" defaultValue={todayISO()} /></Field>
          <Field label={tr("vault")}>
            <Select name="wallet">
              <option value="Vault">{tr("vault")}</option>
              <option value="Bank">{tr("bank")}</option>
            </Select>
          </Field>
          <Field label={tr("counted")}><Input name="counted" /></Field>
          <div className="flex items-end"><Button type="submit">{tr("save")}</Button></div>
        </form>
        <p className="mt-2 text-xs text-ink-faint">{tr("openingBook")}: {data?.vaultOpenToday}</p>
      </Card>
      <Card className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-left text-ink-faint">
            <tr>
              <th className="py-2">{tr("docDate")}</th>
              <th></th>
              <th>{tr("amount")}</th>
              <th>{tr("description")}</th>
            </tr>
          </thead>
          <tbody>
            {(data?.rows ?? []).map((r) => (
              <tr key={r.id as number} className="border-t border-line">
                <td className="py-2">{String(r.doc_date).slice(0, 10)}</td>
                <td>{String(r.direction)} {String(r.wallet)}</td>
                <td className="tabular">{String(r.amount)}</td>
                <td>{String(r.description)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
