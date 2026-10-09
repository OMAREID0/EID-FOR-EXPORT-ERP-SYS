import { AppShell } from "@/components/shell";
import { usePlant } from "@/components/plant-state";
import { Button, Card, CardGrid, DateInput, Field, Input, Money, PageHead, PageStack, Select, todayISO } from "@/components/ui";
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
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [wallet, setWallet] = useState<"Vault" | "Bank">("Vault");
  const [countDate, setCountDate] = useState(todayISO());
  const [countWallet, setCountWallet] = useState<"Vault" | "Bank">("Vault");
  const [data, setData] = useState<Awaited<ReturnType<typeof listTreasury>> | null>(null);
  async function load(f = from, t = to, w = wallet, bd = countDate, bw = countWallet) {
    setData(
      await listTreasury({
        data: { from: f || undefined, to: t || undefined, wallet: w, bookDate: bd, bookWallet: bw },
      }),
    );
  }
  useEffect(() => {
    void load().catch((e) => toast.error(String(e.message ?? e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <PageStack>
      <PageHead title={tr("treasury")} />
      <CardGrid>
        <Card>
          <p className="text-xs text-ink-faint">{tr("vault")}</p>
          <p className="font-display text-3xl"><Money value={data?.vault} /></p>
        </Card>
        <Card>
          <p className="text-xs text-ink-faint">{tr("bank")}</p>
          <p className="font-display text-3xl"><Money value={data?.bank} /></p>
        </Card>
      </CardGrid>
      <Card>
        <form
          className="form-grid-pack"
          onSubmit={(e) => {
            e.preventDefault();
            void load().catch((err) => toast.error(String(err.message ?? err)));
          }}
        >
          <Field label={tr("from")}><DateInput value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label={tr("to")}><DateInput value={to} onChange={(e) => setTo(e.target.value)} /></Field>
          <Field label={tr("wallet")}>
            <Select value={wallet} onChange={(e) => setWallet(e.target.value as "Vault" | "Bank")}>
              <option value="Vault">{tr("vault")}</option>
              <option value="Bank">{tr("bank")}</option>
            </Select>
          </Field>
          <div className="form-align-end"><Button type="submit">{tr("filter")}</Button></div>
        </form>
      </Card>
      <Card>
        <h2 className="font-medium">{tr("countMemo")}</h2>
        <form
          className="form-grid-pack mt-4"
          onSubmit={async (e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            try {
              const r = await saveReconcile({
                data: {
                  docDate: countDate,
                  wallet: countWallet,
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
          <Field label={tr("docDate")}>
            <DateInput
              name="docDate"
              value={countDate}
              onChange={(e) => {
                const next = e.target.value;
                setCountDate(next);
                void load(from, to, wallet, next, countWallet).catch((err) =>
                  toast.error(String(err.message ?? err)),
                );
              }}
            />
          </Field>
          <Field label={tr("wallet")}>
            <Select
              name="wallet"
              value={countWallet}
              onChange={(e) => {
                const next = e.target.value as "Vault" | "Bank";
                setCountWallet(next);
                void load(from, to, wallet, countDate, next).catch((err) =>
                  toast.error(String(err.message ?? err)),
                );
              }}
            >
              <option value="Vault">{tr("vault")}</option>
              <option value="Bank">{tr("bank")}</option>
            </Select>
          </Field>
          <Field label={tr("counted")}><Input name="counted" /></Field>
          <div className="form-align-end"><Button type="submit">{tr("save")}</Button></div>
        </form>
        <p className="mt-2 text-xs text-ink-faint">
          {tr("bookAtStart")} {countDate} ({countWallet === "Bank" ? tr("bank") : tr("vault")}):{" "}
          <Money value={data?.openingBook} />
        </p>
      </Card>
      <Card className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-start text-ink-faint">
            <tr>
              <th>{tr("docDate")}</th>
              <th></th>
              <th>{tr("amount")}</th>
              <th>{tr("description")}</th>
            </tr>
          </thead>
          <tbody>
            {(data?.rows ?? []).map((r) => (
              <tr key={r.id as number} className="border-t border-line">
                <td>{String(r.doc_date).slice(0, 10)}</td>
                <td className={r.direction === "Inflow" ? "flow-in" : "flow-out"}>
                  {r.direction === "Inflow" ? tr("inflow") : tr("outflow")} {String(r.wallet)}
                </td>
                <td><Money value={String(r.amount)} /></td>
                <td>{String(r.description)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </PageStack>
  );
}
