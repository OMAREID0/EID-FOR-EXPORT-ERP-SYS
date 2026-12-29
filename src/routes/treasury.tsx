import { errorText, isolate } from "@/components/language";
import { CorrectNote, RowActions, useSave } from "@/components/form-kit";
import { usePlant } from "@/components/plant-state";
import { AppShell } from "@/components/shell";
import { Button, Card, CardGrid, DateInput, Field, Input, Modal, Money, nonce, PageHead, PageStack, Select, todayISO } from "@/components/ui";
import { walletName, walletOptions } from "@/components/wallet-options";
import { listTreasury, saveBankFee, saveOwnerMove, saveReconcile, saveTransfer } from "@/lib/plant/api";
import { groupThousands } from "@/lib/plant/decimal";
import { docName } from "@/lib/plant/doc-names";
import type { Wallet } from "@/lib/plant/types";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";

export const Route = createFileRoute("/treasury")({ component: Page });

type Movement = Awaited<ReturnType<typeof listTreasury>>["rows"][number];
/** The documents this screen writes. The others are corrected on their own screens. */
const OWN = { OwnerMove: "ownerMoney", Transfer: "transferMoney", BankFee: "bankFee" } as const;
type OwnKind = keyof typeof OWN;
type Editing = { kind: OwnKind; row: Movement | null };

function Page() {
  return (
    <AppShell>
      <Inner />
    </AppShell>
  );
}

function Inner() {
  const { tr, lang } = usePlant();
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [wallet, setWallet] = useState<Wallet | "">("");
  const [countDate, setCountDate] = useState(todayISO());
  const [countWallet, setCountWallet] = useState<Wallet>("Vault");
  const [editing, setEditing] = useState<Editing | null>(null);
  const [data, setData] = useState<Awaited<ReturnType<typeof listTreasury>> | null>(null);
  async function load(date = countDate, box = countWallet) {
    setData(
      await listTreasury({
        data: { from: from || undefined, to: to || undefined, wallet: wallet || undefined, countDate: date, countWallet: box },
      }),
    );
  }
  const reload = (date?: string, box?: Wallet) => void load(date, box).catch((e) => toast.error(errorText(e)));
  useEffect(() => {
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <PageStack>
      <PageHead title={tr("treasury")}>
        <Button onClick={() => setEditing({ kind: "Transfer", row: null })}>{tr("transferMoney")}</Button>
        <Button variant="ghost" onClick={() => setEditing({ kind: "OwnerMove", row: null })}>{tr("ownerMoney")}</Button>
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
        <h2 className="font-medium">{tr("countMemo")}</h2>
        <form
          className="form-grid-pack mt-4"
          onSubmit={async (e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            try {
              const r = await saveReconcile({
                data: { docDate: countDate, wallet: countWallet, countedCash: String(fd.get("counted")) },
              });
              toast.success(`${tr("variance")} ${r.variance}`);
              await load();
            } catch (err) {
              toast.error(errorText(err));
            }
          }}
        >
          <Field label={tr("countEvening")}>
            <DateInput
              value={countDate}
              onChange={(e) => {
                setCountDate(e.target.value);
                reload(e.target.value);
              }}
            />
          </Field>
          <Field label={tr("wallet")}>
            <Select
              value={countWallet}
              onChange={(e) => {
                setCountWallet(e.target.value as Wallet);
                reload(undefined, e.target.value as Wallet);
              }}
            >
              {walletOptions(tr)}
            </Select>
          </Field>
          <Field label={tr("counted")}><Input name="counted" inputMode="decimal" required /></Field>
          <div className="form-align-end"><Button type="submit">{tr("save")}</Button></div>
        </form>
        <p className="mt-2 text-xs text-ink-faint">
          {tr("bookThatEvening")} ({walletName(tr, countWallet)}): <Money value={data?.book} />
        </p>
      </Card>
      <Card className="overflow-x-auto">
        <h2 className="font-medium">{tr("movements")}</h2>
        <form
          className="form-grid-pack mt-4"
          onSubmit={(e) => {
            e.preventDefault();
            reload();
          }}
        >
          <Field label={tr("from")}><DateInput value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label={tr("to")}><DateInput value={to} onChange={(e) => setTo(e.target.value)} /></Field>
          <Field label={tr("wallet")}>
            <Select value={wallet} onChange={(e) => setWallet(e.target.value as Wallet | "")}>
              <option value="">{tr("allWallets")}</option>
              {walletOptions(tr)}
            </Select>
          </Field>
          <div className="form-align-end"><Button type="submit">{tr("filter")}</Button></div>
        </form>
        <table className="mt-4 w-full text-sm">
          <thead className="text-start text-ink-faint">
            <tr>
              <th>{tr("docDate")}</th>
              <th></th>
              <th>{tr("amount")}</th>
              <th>{tr("description")}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {(data?.rows ?? []).map((r) => {
              const kind = r.source_type as OwnKind;
              return (
                <tr key={r.id} className="border-t border-line">
                  <td>{r.doc_date.slice(0, 10)}</td>
                  <td className={r.direction === "Inflow" ? "flow-in" : "flow-out"}>
                    {r.direction === "Inflow" ? tr("inflow") : tr("outflow")} {walletName(tr, r.wallet)}
                  </td>
                  <td><Money value={r.amount} /></td>
                  <td>
                    {docName(r.source_type)[lang]}
                    {r.about?.[lang] ? <p className="text-xs text-ink-faint">{r.about[lang]}</p> : null}
                  </td>
                  <td>
                    {r.doc ? (
                      <RowActions
                        kind={kind}
                        id={r.doc.id}
                        replaces={r.doc.replaces_id}
                        onCorrect={() => setEditing({ kind, row: r })}
                        onDone={() => load()}
                      />
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Card>
      <Modal open={editing != null} onOpenChange={(o) => !o && setEditing(null)} title={tr(OWN[editing?.kind ?? "Transfer"])}>
        {editing ? (
          <MoveForm
            {...editing}
            taxYear={data?.taxYear ?? null}
            onDone={async () => {
              setEditing(null);
              await load();
            }}
          />
        ) : null}
      </Modal>
    </PageStack>
  );
}

const HINT = { OwnerMove: "ownerHint", Transfer: "transferHint", BankFee: "bankFeeHint" } as const;

type OwnerMove = "Took" | "PutIn" | "Tax";

function MoveForm({ kind, row, taxYear, onDone }: Editing & { taxYear: number | null; onDone: () => void }) {
  const { tr } = usePlant();
  const { busy, save } = useSave();
  const [clientNonce] = useState(nonce);
  const doc = row?.doc;
  const [direction, setDirection] = useState<OwnerMove>(doc?.direction ?? "Took");
  return (
    <form
      className="form-grid"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        const text = (name: string) => String(fd.get(name) ?? "");
        const typed = { docDate: text("docDate"), amount: text("amount") };
        const more = { notes: text("notes"), clientNonce, corrects: doc?.id };
        void save(async () => {
          if (kind === "BankFee") {
            await saveBankFee({ data: { ...typed, corrects: doc!.id } });
          } else if (kind === "Transfer") {
            await saveTransfer({
              data: { ...typed, ...more, fromWallet: text("fromWallet") as Wallet, toWallet: text("toWallet") as Wallet },
            });
          } else {
            const { over } = await saveOwnerMove({
              data: { ...typed, ...more, direction, wallet: text("wallet") as Wallet, lastOfYear: fd.get("lastOfYear") === "on" },
            });
            if (over) toast.warning(tr(over.canEnd ? "taxOverLast" : "taxOver").replace("{text}", isolate(groupThousands(over.amount))));
          }
          toast.success(tr("success"));
          onDone();
        });
      }}
    >
      <p className="span-all text-sm text-ink-soft">{tr(HINT[kind])}</p>
      <CorrectNote show={doc != null} />
      <Field label={tr("docDate")}><DateInput name="docDate" defaultValue={row?.doc_date.slice(0, 10) ?? todayISO()} /></Field>
      {kind === "OwnerMove" ? (
        <>
          <Field label={tr("movement")}>
            <Select value={direction} onChange={(e) => setDirection(e.target.value as OwnerMove)}>
              <option value="Took">{tr("ownerTook")}</option>
              <option value="PutIn">{tr("ownerPutIn")}</option>
              <option value="Tax">{tr("taxPaid")}</option>
            </Select>
          </Field>
          <Field label={tr("wallet")}>
            <Select name="wallet" defaultValue={row?.wallet ?? "Vault"}>{walletOptions(tr)}</Select>
          </Field>
          {direction === "Tax" && taxYear != null ? (
            <label className="span-all flex items-center gap-2 text-sm">
              <input type="checkbox" name="lastOfYear" defaultChecked={doc?.last_of_year} />
              {tr("lastTaxPayment").replace("{year}", String(taxYear))}
            </label>
          ) : null}
        </>
      ) : null}
      {kind === "Transfer" ? (
        <>
          <Field label={tr("takeFrom")}>
            <Select name="fromWallet" defaultValue={doc?.from_wallet ?? "Shop"}>{walletOptions(tr)}</Select>
          </Field>
          <Field label={tr("putInto")}>
            <Select name="toWallet" defaultValue={doc?.to_wallet ?? "Vault"}>{walletOptions(tr)}</Select>
          </Field>
        </>
      ) : null}
      <Field label={tr("amount")}><Input name="amount" inputMode="decimal" defaultValue={row?.amount} required /></Field>
      {kind === "BankFee" ? null : <Field label={tr("notes")}><Input name="notes" defaultValue={doc?.notes} /></Field>}
      <div className="form-actions"><Button type="submit" disabled={busy}>{tr("confirm")}</Button></div>
    </form>
  );
}
