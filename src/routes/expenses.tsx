import { errorText } from "@/components/language";
import { CorrectNote, PayField, RowActions, SupplierField, useSave } from "@/components/form-kit";
import { ListHead } from "@/components/month-choice";
import { usePlant } from "@/components/plant-state";
import { AppShell } from "@/components/shell";
import { Button, Card, DateInput, Field, Input, Modal, Money, PageHead, PageStack, Select, nonce, todayISO } from "@/components/ui";
import { methodName, type PayMethod } from "@/components/wallet-options";
import { listExpenses, saveExpense } from "@/lib/plant/api";
import { locName } from "@/lib/plant/i18n";
import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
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
  const [month, setMonth] = useState("");
  const load = useCallback(async () => setRows(await listExpenses({ data: { month: month || undefined } })), [month]);
  useEffect(() => {
    void load().catch((e) => toast.error(errorText(e)));
  }, [load]);
  return (
    <PageStack>
      <PageHead title={tr("expenses")}>
        <Button onClick={() => setOpen("new")}>{tr("add")}</Button>
      </PageHead>
      <Card className="overflow-x-auto">
        <ListHead title={tr("expenses")} month={month} onMonth={setMonth} />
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
                <td>
                  {[r.description, r.chamber_id ? `${tr("kiln")} ${r.chamber_id}` : "", r.batch_id ? `${tr("kilnRun")} ${r.batch_id}` : ""]
                    .filter(Boolean).join(" · ")}
                </td>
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
  const categories = boot?.categories ?? [];
  const [categoryId, setCategoryId] = useState(String(correct?.category_id ?? categories[0]?.id ?? ""));
  const [chamberId, setChamberId] = useState(String(correct?.chamber_id ?? ""));
  // Repairs can name their kiln, so the report shows what each kiln costs.
  const isRepair = categories.find((c) => String(c.id) === categoryId)?.code === "ChamberMaintenance";
  // An older version had kinds that are typed on the container now.
  const oldKind = correct && !categories.some((c) => c.id === correct.category_id) ? correct : null;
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
              categoryId: Number(categoryId),
              amount: String(fd.get("amount")),
              paymentMethod: pay,
              description: String(fd.get("description") ?? ""),
              chamberId: isRepair && chamberId ? Number(chamberId) : null,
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
        <Select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
          {oldKind ? <option value={oldKind.category_id}>{lang === "ar" ? oldKind.category_ar : oldKind.category}</option> : null}
          {categories.map((c) => <option key={c.id} value={c.id}>{locName(lang, c)}</option>)}
        </Select>
      </Field>
      {isRepair ? (
        <Field label={tr("chamber")}>
          <Select value={chamberId} onChange={(e) => setChamberId(e.target.value)}>
            <option value="">{tr("allKilns")}</option>
            {(boot?.chambers ?? []).map((c) => <option key={c.id} value={c.id}>{locName(lang, c)}</option>)}
          </Select>
        </Field>
      ) : null}
      <Field label={tr("amount")}><Input name="amount" inputMode="decimal" defaultValue={correct?.amount} required /></Field>
      <PayField value={pay} onChange={setPay} credit />
      {pay === "CreditOnAccount" ? <SupplierField value={supplierId} onChange={setSupplierId} /> : null}
      <Field label={tr("description")}><Input name="description" defaultValue={correct?.description} /></Field>
      <div className="form-actions"><Button type="submit" disabled={busy}>{tr("confirm")}</Button></div>
    </form>
  );
}
