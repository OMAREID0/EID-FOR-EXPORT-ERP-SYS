import { CorrectNote, RowActions, SupplierField, errorText, useSave } from "@/components/form-kit";
import { usePlant } from "@/components/plant-state";
import { AppShell } from "@/components/shell";
import { Button, Card, DateInput, Field, Input, Modal, Money, PageHead, PageStack, Select, nonce, todayISO } from "@/components/ui";
import { methodName, methodOptions, type PayMethod } from "@/components/wallet-options";
import { listExpenses, saveExpense } from "@/lib/plant/api";
import { locName } from "@/lib/plant/i18n";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";

export const Route = createFileRoute("/expenses")({ component: Page });

type Expense = Awaited<ReturnType<typeof listExpenses>>[number];

function Page() {
  return (
    <AppShell>
      <Inner />
    </AppShell>
  );
}

function Inner() {
  const { tr, lang } = usePlant();
  const [rows, setRows] = useState<Expense[]>([]);
  const [open, setOpen] = useState<Expense | "new" | null>(null);
  async function load() {
    setRows(await listExpenses());
  }
  useEffect(() => {
    void load().catch((e) => toast.error(errorText(e)));
  }, []);
  return (
    <PageStack>
      <PageHead title={tr("expenses")}>
        <Button onClick={() => setOpen("new")}>{tr("add")}</Button>
      </PageHead>
      <Card className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-start text-ink-faint">
            <tr>
              <th>{tr("docDate")}</th>
              <th>{tr("category")}</th>
              <th>{tr("paymentMethod")}</th>
              <th>{tr("amount")}</th>
              <th>{tr("description")}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-t border-line">
                <td>{r.doc_date.slice(0, 10)}</td>
                <td>{lang === "ar" ? r.category_ar : r.category}</td>
                <td>{methodName(tr, r.payment_method)}{r.supplier ? ` · ${r.supplier}` : ""}</td>
                <td><Money value={r.amount} /></td>
                <td>{r.description}{r.batch_id ? ` · ${tr("kilnRun")} ${r.batch_id}` : ""}</td>
                <td><RowActions kind="Expense" id={r.id} replaces={r.replaces_id} onCorrect={() => setOpen(r)} onDone={load} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <Modal open={open != null} onOpenChange={(o) => !o && setOpen(null)} title={tr("expenses")}>
        {open ? (
          <ExpenseForm
            correct={open === "new" ? undefined : open}
            onDone={async () => {
              setOpen(null);
              await load();
            }}
          />
        ) : null}
      </Modal>
    </PageStack>
  );
}

function ExpenseForm({ correct, onDone }: { correct?: Expense; onDone: () => void }) {
  const { tr, boot, lang } = usePlant();
  const { busy, save } = useSave();
  const [clientNonce] = useState(nonce);
  const [pay, setPay] = useState<PayMethod>((correct?.payment_method as PayMethod) ?? "CashVault");
  const [supplierId, setSupplierId] = useState(String(correct?.supplier_id ?? boot?.suppliers[0]?.id ?? ""));
  return (
    <form
      className="form-grid"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        void save(async () => {
          await saveExpense({
            data: {
              docDate: String(fd.get("docDate")),
              categoryId: Number(fd.get("categoryId")),
              amount: String(fd.get("amount")),
              paymentMethod: pay,
              description: String(fd.get("description") ?? ""),
              chamberId: correct?.chamber_id ?? null,
              batchId: correct?.batch_id ?? null,
              clientNonce,
              supplierId: pay === "CreditOnAccount" && supplierId ? Number(supplierId) : null,
              corrects: correct?.id,
            },
          });
          toast.success(tr("success"));
          onDone();
        });
      }}
    >
      <CorrectNote show={correct != null} />
      <Field label={tr("docDate")}><DateInput name="docDate" defaultValue={correct?.doc_date.slice(0, 10) ?? todayISO()} /></Field>
      <Field label={tr("category")}>
        <Select name="categoryId" defaultValue={correct ? String(correct.category_id) : undefined}>
          {(boot?.categories ?? []).map((c) => <option key={c.id} value={c.id}>{locName(lang, c)}</option>)}
        </Select>
      </Field>
      <Field label={tr("amount")}><Input name="amount" inputMode="decimal" defaultValue={correct?.amount} required /></Field>
      <Field label={tr("paymentMethod")}>
        <Select value={pay} onChange={(e) => setPay(e.target.value as PayMethod)}>{methodOptions(tr, ["CreditOnAccount"])}</Select>
      </Field>
      {pay === "CreditOnAccount" ? <SupplierField value={supplierId} onChange={setSupplierId} /> : null}
      <Field label={tr("description")}><Input name="description" defaultValue={correct?.description} /></Field>
      <div className="form-actions"><Button type="submit" disabled={busy}>{tr("confirm")}</Button></div>
    </form>
  );
}
