import { errorText } from "@/components/language";
import { CorrectNote, PayField, RowActions, SupplierField, useSave } from "@/components/form-kit";
import { usePlant } from "@/components/plant-state";
import { AppShell } from "@/components/shell";
import { Button, Card, DateInput, EmptyState, Field, Input, Modal, Money, PageHead, PageStack, Select, nonce, todayISO } from "@/components/ui";
import { walletOptions } from "@/components/wallet-options";
import { listAssets, saveAsset, saveAssetBack, saveAssetOut } from "@/lib/plant/api";
import type { Wallet } from "@/lib/plant/types";
import { savedNumber } from "@/lib/plant/units";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";

export const Route = createFileRoute("/assets")({ component: Page });

type Asset = Awaited<ReturnType<typeof listAssets>>[number];

function Page() {
  return (
    <AppShell>
      <Inner />
    </AppShell>
  );
}

function Inner() {
  const { tr } = usePlant();
  const { busy, save } = useSave();
  const [rows, setRows] = useState<Asset[] | null>(null);
  const [open, setOpen] = useState<Asset | "new" | null>(null);
  const [leaving, setLeaving] = useState<Asset | null>(null);
  const load = async () => setRows(await listAssets());
  useEffect(() => {
    void load().catch((e) => toast.error(errorText(e)));
  }, []);
  const add = <Button onClick={() => setOpen("new")}>{tr("addAsset")}</Button>;
  return (
    <PageStack>
      <PageHead title={tr("assets")} sub={tr("assetsHint")}>{add}</PageHead>
      {rows && !rows.length ? <EmptyState text={tr("emptyAssets")} action={add} /> : null}
      {rows?.length ? (
        <Card className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-start text-ink-faint">
              <tr>
                <th>{tr("name")}</th>
                <th>{tr("usedBy")}</th>
                <th>{tr("whatItCost")}</th>
                <th>{tr("valueLeft")}</th>
                <th>{tr("thisMonthPart")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((a) => (
                <tr key={a.id} className="border-t border-line">
                  <td>{a.name}</td>
                  <td>{a.center === "Factory" ? tr("theFactory") : tr("theTrading")}</td>
                  <td><Money value={a.value} /></td>
                  {a.disposed_on ? (
                    <>
                      <td colSpan={2} className="text-ink-soft">
                        {tr("leftOn")} {a.disposed_on}
                        {Number(a.disposal_amount) > 0 ? <> · <Money value={a.disposal_amount} /></> : null}
                      </td>
                      <td className="text-end">
                        <Button
                          variant="ghost"
                          disabled={busy}
                          onClick={() =>
                            void save(async () => {
                              await saveAssetBack({ data: { id: a.id } });
                              await load();
                            })
                          }
                        >
                          {tr("putBack")}
                        </Button>
                      </td>
                    </>
                  ) : (
                    <>
                      <td><Money value={a.left} /></td>
                      <td>{a.life_months == null ? tr("keepsValue") : <Money value={a.month} />}</td>
                      <td>
                        <span className="flex items-center justify-end">
                          <Button variant="ghost" onClick={() => setLeaving(a)}>{tr("soldOrBroken")}</Button>
                          <RowActions kind="Asset" id={a.id} replaces={a.replaces_id} onCorrect={() => setOpen(a)} onDone={load} />
                        </span>
                      </td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      ) : null}
      <Modal open={open != null} onOpenChange={(o) => !o && setOpen(null)} title={tr("addAsset")}>
        {open ? (
          <AssetForm
            correct={open === "new" ? undefined : open}
            onDone={async () => {
              setOpen(null);
              await load();
            }}
          />
        ) : null}
      </Modal>
      <Modal open={leaving != null} onOpenChange={(o) => !o && setLeaving(null)} title={tr("soldOrBroken")}>
        {leaving ? (
          <LeaveForm
            asset={leaving}
            onDone={async () => {
              setLeaving(null);
              await load();
            }}
          />
        ) : null}
      </Modal>
    </PageStack>
  );
}

function AssetForm({ correct, onDone }: { correct?: Asset; onDone: () => Promise<void> }) {
  const { tr, boot } = usePlant();
  const { busy, save } = useSave();
  const [clientNonce] = useState(nonce);
  const [docDate, setDocDate] = useState(correct?.doc_date.slice(0, 10) ?? todayISO());
  const [startMonth, setStartMonth] = useState(correct?.start_month.slice(0, 7) ?? "");
  const [pay, setPay] = useState<Asset["payment_method"]>(correct?.payment_method ?? "Owned");
  const [supplierId, setSupplierId] = useState(String(correct?.supplier_id ?? boot?.suppliers[0]?.id ?? ""));
  return (
    <form
      className="form-grid"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        const life = String(fd.get("life") ?? "").trim();
        void save(async () => {
          await saveAsset({
            data: {
              docDate,
              name: String(fd.get("name")),
              center: String(fd.get("center")) as Asset["center"],
              value: String(fd.get("value")),
              startMonth: startMonth || docDate.slice(0, 7),
              lifeMonths: life ? savedNumber(life) : null,
              paymentMethod: pay,
              supplierId: pay === "CreditOnAccount" ? Number(supplierId) : null,
              notes: String(fd.get("notes") ?? ""),
              clientNonce,
              corrects: correct?.id,
            },
          });
          toast.success(tr("success"));
          await onDone();
        });
      }}
    >
      <CorrectNote show={correct != null} />
      <Field label={tr("name")}><Input name="name" defaultValue={correct?.name} required /></Field>
      <Field label={tr("usedBy")}>
        <Select name="center" defaultValue={correct?.center ?? "Factory"}>
          <option value="Factory">{tr("theFactory")}</option>
          <option value="Trading">{tr("theTrading")}</option>
        </Select>
      </Field>
      <PayField value={pay} onChange={setPay} credit>
        <option value="Owned">{tr("hadItBefore")}</option>
      </PayField>
      <Field label={tr("whatItCost")}>
        <Input name="value" inputMode="decimal" defaultValue={correct?.value} required />
        {pay === "Owned" ? <span className="text-xs text-ink-faint">{tr("hadItBeforeHint")}</span> : null}
      </Field>
      {pay === "CreditOnAccount" ? <SupplierField value={supplierId} onChange={setSupplierId} /> : null}
      <Field label={tr("docDate")}><DateInput value={docDate} onChange={(e) => setDocDate(e.target.value)} /></Field>
      <Field label={tr("startMonth")}>
        <Input type="month" value={startMonth || docDate.slice(0, 7)} onChange={(e) => setStartMonth(e.target.value)} />
      </Field>
      <Field label={tr("lifeMonths")}>
        <Input name="life" inputMode="numeric" defaultValue={correct?.life_months ?? ""} />
        <span className="text-xs text-ink-faint">{tr("lifeHint")}</span>
      </Field>
      <Field label={tr("notes")}><Input name="notes" defaultValue={correct?.notes} /></Field>
      <div className="form-actions"><Button type="submit" disabled={busy}>{tr("confirm")}</Button></div>
    </form>
  );
}

function LeaveForm({ asset, onDone }: { asset: Asset; onDone: () => Promise<void> }) {
  const { tr } = usePlant();
  const { busy, save } = useSave();
  return (
    <form
      className="form-grid"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        void save(async () => {
          await saveAssetOut({
            data: {
              id: asset.id,
              docDate: String(fd.get("docDate")),
              amount: String(fd.get("amount") ?? ""),
              wallet: String(fd.get("wallet")) as Wallet,
            },
          });
          toast.success(tr("success"));
          await onDone();
        });
      }}
    >
      <p className="span-all text-sm">{asset.name} · {tr("valueLeft")} <Money value={asset.left} /></p>
      <p className="span-all text-sm text-ink-soft">{tr("soldOrBrokenHint")}</p>
      <Field label={tr("docDate")}><DateInput name="docDate" defaultValue={todayISO()} /></Field>
      <Field label={tr("moneyReceived")}><Input name="amount" inputMode="decimal" placeholder="0" /></Field>
      <Field label={tr("wallet")}><Select name="wallet" defaultValue="Vault">{walletOptions(tr)}</Select></Field>
      <div className="form-actions"><Button type="submit" disabled={busy}>{tr("confirm")}</Button></div>
    </form>
  );
}
