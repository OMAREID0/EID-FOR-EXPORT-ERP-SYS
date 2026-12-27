import { AppShell } from "@/components/shell";
import { CorrectNote, RowActions, useSave } from "@/components/form-kit";
import { usePlant } from "@/components/plant-state";
import { Button, Card, CardGrid, DateInput, Field, Input, Modal, Money, nonce, PageHead, PageStack, Select, todayISO } from "@/components/ui";
import { walletName, walletOptions } from "@/components/wallet-options";
import { listTreasury, saveOwnerMove, saveReconcile } from "@/lib/plant/api";
import type { Wallet } from "@/lib/plant/types";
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

type OwnerMove = Awaited<ReturnType<typeof listTreasury>>["ownerMoves"][number];

function Inner() {
  const { tr } = usePlant();
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [wallet, setWallet] = useState<Wallet>("Vault");
  const [countDate, setCountDate] = useState(todayISO());
  const [countWallet, setCountWallet] = useState<Wallet>("Vault");
  const [owner, setOwner] = useState<OwnerMove | "new" | null>(null);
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
      <PageHead title={tr("treasury")}>
        <Button onClick={() => setOwner("new")}>{tr("ownerMoney")}</Button>
      </PageHead>
      <CardGrid className="sm:grid-cols-2">
        {(data?.balances ?? []).map((b) => (
          <Card key={b.wallet}>
            <p className="text-xs text-ink-faint">{walletName(tr, b.wallet)}</p>
            <p className="font-display text-2xl whitespace-nowrap"><Money value={b.balance} /></p>
          </Card>
        ))}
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
            <Select value={wallet} onChange={(e) => setWallet(e.target.value as Wallet)}>
              {walletOptions(tr)}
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
                const next = e.target.value as Wallet;
                setCountWallet(next);
                void load(from, to, wallet, countDate, next).catch((err) =>
                  toast.error(String(err.message ?? err)),
                );
              }}
            >
              {walletOptions(tr)}
            </Select>
          </Field>
          <Field label={tr("counted")}><Input name="counted" /></Field>
          <div className="form-align-end"><Button type="submit">{tr("save")}</Button></div>
        </form>
        <p className="mt-2 text-xs text-ink-faint">
          {tr("bookAtStart")} {countDate} ({walletName(tr, countWallet)}):{" "}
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
                  {r.direction === "Inflow" ? tr("inflow") : tr("outflow")} {walletName(tr, r.wallet)}
                </td>
                <td><Money value={String(r.amount)} /></td>
                <td>{String(r.description)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      {data?.ownerMoves.length ? (
        <Card className="overflow-x-auto">
          <h2 className="mb-3 font-medium">{tr("ownerMoney")}</h2>
          <table className="w-full text-sm">
            <tbody>
              {data.ownerMoves.map((m) => (
                <tr key={m.id} className="border-t border-line">
                  <td>{m.doc_date.slice(0, 10)}</td>
                  <td>{m.direction === "Took" ? tr("ownerTook") : tr("ownerPutIn")} · {walletName(tr, m.wallet)}</td>
                  <td><Money value={m.amount} /></td>
                  <td>{m.notes}</td>
                  <td><RowActions kind="OwnerMove" id={m.id} replaces={m.replaces_id} onCorrect={() => setOwner(m)} onDone={() => load()} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      ) : null}
      <Modal open={owner != null} onOpenChange={(o) => !o && setOwner(null)} title={tr("ownerMoney")}>
        {owner ? (
          <OwnerForm
            correct={owner === "new" ? undefined : owner}
            onDone={async () => {
              setOwner(null);
              await load();
            }}
          />
        ) : null}
      </Modal>
    </PageStack>
  );
}

function OwnerForm({ correct, onDone }: { correct?: OwnerMove; onDone: () => void }) {
  const { tr } = usePlant();
  const { busy, save } = useSave();
  const [clientNonce] = useState(nonce);
  return (
    <form
      className="form-grid"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        void save(async () => {
          await saveOwnerMove({
            data: {
              docDate: String(fd.get("docDate")),
              direction: String(fd.get("direction")) as "Took" | "PutIn",
              wallet: String(fd.get("wallet")) as Wallet,
              amount: String(fd.get("amount")),
              notes: String(fd.get("notes") ?? ""),
              clientNonce,
              corrects: correct?.id,
            },
          });
          toast.success(tr("success"));
          onDone();
        });
      }}
    >
      <p className="span-all text-sm text-ink-soft">{tr("ownerHint")}</p>
      <CorrectNote show={correct != null} />
      <Field label={tr("docDate")}><DateInput name="docDate" defaultValue={correct?.doc_date.slice(0, 10) ?? todayISO()} /></Field>
      <Field label={tr("movement")}>
        <Select name="direction" defaultValue={correct?.direction ?? "Took"}>
          <option value="Took">{tr("ownerTook")}</option>
          <option value="PutIn">{tr("ownerPutIn")}</option>
        </Select>
      </Field>
      <Field label={tr("wallet")}>
        <Select name="wallet" defaultValue={correct?.wallet ?? "Vault"}>{walletOptions(tr)}</Select>
      </Field>
      <Field label={tr("amount")}><Input name="amount" inputMode="decimal" defaultValue={correct?.amount} required /></Field>
      <Field label={tr("notes")}><Input name="notes" defaultValue={correct?.notes} /></Field>
      <div className="form-actions"><Button type="submit" disabled={busy}>{tr("confirm")}</Button></div>
    </form>
  );
}
