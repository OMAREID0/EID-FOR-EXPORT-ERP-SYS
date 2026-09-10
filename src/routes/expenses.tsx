import { AppShell } from "@/components/shell";
import { usePlant } from "@/components/plant-state";
import { Button, Card, DateInput, Field, Input, Modal, Money, PageHead, PageStack, Select, nonce, todayISO } from "@/components/ui";
import { listExpenses, saveExpense } from "@/lib/plant/api";
import { locName } from "@/lib/plant/i18n";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";

export const Route = createFileRoute("/expenses")({ component: Page });

function Page() {
  return (
    <AppShell>
      <Inner />
    </AppShell>
  );
}

function Inner() {
  const { tr, boot, lang } = usePlant();
  const [rows, setRows] = useState<Awaited<ReturnType<typeof listExpenses>>>([]);
  const [open, setOpen] = useState(false);
  const [pay, setPay] = useState<"CashVault" | "Bank" | "CreditOnAccount">("CashVault");
  const [busy, setBusy] = useState(false);
  async function load() {
    setRows(await listExpenses());
  }
  useEffect(() => {
    void load().catch((e) => toast.error(String(e.message ?? e)));
  }, []);
  const methodLabel = (m: string) =>
    m === "Bank" ? tr("bank") : m === "CreditOnAccount" ? tr("credit") : tr("cashVault");
  return (
    <PageStack>
      <PageHead title={tr("expenses")}>
        <Button onClick={() => setOpen(true)}>{tr("add")}</Button>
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
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id as number} className="border-t border-line">
                <td>{String(r.doc_date).slice(0, 10)}</td>
                <td>{lang === "ar" ? String(r.category_ar ?? r.category) : String(r.category)}</td>
                <td>{methodLabel(String(r.payment_method))}{r.supplier ? ` · ${r.supplier}` : ""}</td>
                <td><Money value={String(r.amount)} /></td>
                <td>{String(r.description)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <Modal open={open} onOpenChange={setOpen} title={tr("expenses")}>
        <form
          className="form-grid"
          onSubmit={async (e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            if (pay === "CreditOnAccount" && !fd.get("supplierId")) {
              toast.error(tr("supplierRequired"));
              return;
            }
            setBusy(true);
            try {
              await saveExpense({
                data: {
                  docDate: String(fd.get("docDate")),
                  categoryId: Number(fd.get("categoryId")),
                  amount: String(fd.get("amount")),
                  paymentMethod: pay,
                  description: String(fd.get("description") ?? ""),
                  chamberId: null,
                  batchId: fd.get("batchId") ? Number(fd.get("batchId")) : null,
                  clientNonce: nonce(),
                  supplierId: pay === "CreditOnAccount" ? Number(fd.get("supplierId")) : null,
                },
              });
              toast.success(tr("success"));
              setOpen(false);
              await load();
            } catch (err) {
              toast.error(err instanceof Error ? err.message : "Error");
            } finally {
              setBusy(false);
            }
          }}
        >
          <Field label={tr("docDate")}><DateInput name="docDate" defaultValue={todayISO()} /></Field>
          <Field label={tr("category")}>
            <Select name="categoryId">
              {(boot?.categories ?? []).map((c) => (
                <option key={c.id} value={c.id}>{locName(lang, c)}</option>
              ))}
            </Select>
          </Field>
          <Field label={tr("amount")}><Input name="amount" /></Field>
          <Field label={tr("paymentMethod")}>
            <Select value={pay} onChange={(e) => setPay(e.target.value as typeof pay)}>
              <option value="CashVault">{tr("cashVault")}</option>
              <option value="Bank">{tr("bank")}</option>
              <option value="CreditOnAccount">{tr("credit")}</option>
            </Select>
          </Field>
          {pay === "CreditOnAccount" ? (
            <Field label={tr("supplier")}>
              <Select name="supplierId">
                {(boot?.suppliers ?? []).map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </Select>
            </Field>
          ) : null}
          <Field label={tr("description")}><Input name="description" /></Field>
          <div className="form-actions"><Button type="submit" disabled={busy}>{tr("confirm")}</Button></div>
        </form>
      </Modal>
    </PageStack>
  );
}
