/** The stock of empty bags: what is there, buying more, counting them. */
import { CorrectNote, RowActions, SupplierField, errorText, useSave } from "@/components/form-kit";
import { usePlant } from "@/components/plant-state";
import { Button, Card, DateInput, Field, Input, Modal, Money, Select, nonce, todayISO } from "@/components/ui";
import { methodOptions, type PayMethod } from "@/components/wallet-options";
import { listPacking, savePackingCount, savePackingKind, savePackingPurchase } from "@/lib/plant/api";
import { displayMoney } from "@/lib/plant/decimal";
import { typedNumber } from "@/lib/plant/units";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

type Packing = Awaited<ReturnType<typeof listPacking>>;
type Purchase = Packing["purchases"][number];
type Item = Packing["items"][number];

export function PackingPanel({ refresh = 0 }: { refresh?: number }) {
  const { tr, allow } = usePlant();
  const [data, setData] = useState<Packing | null>(null);
  const [buy, setBuy] = useState<Purchase | "new" | null>(null);
  const [open, setOpen] = useState<"kind" | "count" | null>(null);
  const load = useCallback(async () => setData(await listPacking()), []);
  useEffect(() => {
    void load().catch((e) => toast.error(errorText(e)));
  }, [load, refresh]);
  const items = data?.items ?? [];
  const done = async () => {
    setBuy(null);
    setOpen(null);
    await load();
  };
  const mayEdit = allow("wood") || allow("sales");
  return (
    <Card className="overflow-x-auto">
      <h2 className="font-medium">{tr("emptyBags")}</h2>
      <p className="mt-1 text-sm text-ink-soft">{tr("emptyBagsHint")}</p>
      {items.length ? (
        <table className="mt-4 w-full text-sm">
          <thead className="text-start text-ink-faint">
            <tr>
              <th>{tr("name")}</th>
              <th>{tr("onHand")}</th>
              {allow("seeCost") ? <th>{tr("priceEach")}</th> : null}
              {allow("seeCost") ? <th>{tr("onHandValue")}</th> : null}
            </tr>
          </thead>
          <tbody>
            {items.map((i) => (
              <tr key={i.id} className="border-t border-line">
                <td>{i.name}</td>
                <td className="tabular">{i.quantity}</td>
                {allow("seeCost") ? <td><Money value={i.quantity ? (Number(i.value) / i.quantity).toFixed(2) : null} /></td> : null}
                {allow("seeCost") ? <td><Money value={i.value} /></td> : null}
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {mayEdit ? (
        <div className="page-actions mt-4" style={{ justifyContent: "start" }}>
          {items.length ? <Button onClick={() => setBuy("new")}>{tr("buyEmptyBags")}</Button> : null}
          {items.length ? <Button variant="ghost" onClick={() => setOpen("count")}>{tr("countEmptyBags")}</Button> : null}
          <Button variant="ghost" onClick={() => setOpen("kind")}>{tr("newEmptyBag")}</Button>
        </div>
      ) : null}
      {data?.purchases.length ? (
        <table className="mt-5 w-full text-sm">
          <thead className="text-start text-ink-faint">
            <tr>
              <th>{tr("docDate")}</th>
              <th>{tr("supplier")}</th>
              <th>{tr("name")}</th>
              <th>{tr("howMany")}</th>
              <th>{tr("amount")}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data.purchases.map((p) => (
              <tr key={p.id} className="border-t border-line">
                <td>{p.doc_date.slice(0, 10)}</td>
                <td>{p.supplier}</td>
                <td>{p.item}</td>
                <td className="tabular">{p.quantity}</td>
                <td><Money value={p.total_amount} /></td>
                <td><RowActions kind="PackingPurchase" id={p.id} replaces={p.replaces_id} onCorrect={() => setBuy(p)} onDone={load} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      <Modal open={buy != null} onOpenChange={(o) => !o && setBuy(null)} title={tr("buyEmptyBags")}>
        {buy ? <BuyForm items={items} correct={buy === "new" ? undefined : buy} onDone={done} /> : null}
      </Modal>
      <Modal open={open === "count"} onOpenChange={(o) => !o && setOpen(null)} title={tr("countEmptyBags")}>
        {open === "count" ? <CountForm items={items} onDone={done} /> : null}
      </Modal>
      <Modal open={open === "kind"} onOpenChange={(o) => !o && setOpen(null)} title={tr("newEmptyBag")}>
        {open === "kind" ? <KindForm onDone={done} /> : null}
      </Modal>
    </Card>
  );
}

function BuyForm({ items, correct, onDone }: { items: Item[]; correct?: Purchase; onDone: () => Promise<void> }) {
  const { tr, boot } = usePlant();
  const { busy, save } = useSave();
  const [clientNonce] = useState(nonce);
  const [supplierId, setSupplierId] = useState(String(correct?.supplier_id ?? boot?.suppliers[0]?.id ?? ""));
  return (
    <form
      className="form-grid"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        void save(async () => {
          await savePackingPurchase({
            data: {
              docDate: String(fd.get("docDate")),
              itemId: Number(fd.get("itemId")),
              quantity: typedNumber(String(fd.get("quantity"))),
              totalAmount: String(fd.get("total")),
              paymentMethod: String(fd.get("paymentMethod")) as PayMethod,
              supplierId: supplierId ? Number(supplierId) : null,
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
      <Field label={tr("docDate")}><DateInput name="docDate" defaultValue={correct?.doc_date.slice(0, 10) ?? todayISO()} /></Field>
      <SupplierField value={supplierId} onChange={setSupplierId} />
      <Field label={tr("emptyBags")}>
        <Select name="itemId" defaultValue={correct ? String(correct.item_id) : undefined}>
          {items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
        </Select>
      </Field>
      <Field label={tr("howMany")}><Input name="quantity" inputMode="numeric" defaultValue={correct?.quantity} required /></Field>
      <Field label={tr("totalPrice")}><Input name="total" inputMode="decimal" defaultValue={correct?.total_amount} required /></Field>
      <Field label={tr("paymentMethod")}>
        <Select name="paymentMethod" defaultValue={correct?.payment_method ?? "CashVault"}>{methodOptions(tr, ["CreditOnAccount"])}</Select>
      </Field>
      <Field label={tr("notes")}><Input name="notes" defaultValue={correct?.notes} /></Field>
      <div className="form-actions"><Button type="submit" disabled={busy}>{tr("confirm")}</Button></div>
    </form>
  );
}

function CountForm({ items, onDone }: { items: Item[]; onDone: () => Promise<void> }) {
  const { tr } = usePlant();
  const { busy, save } = useSave();
  return (
    <form
      className="form-grid"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        void save(async () => {
          const r = await savePackingCount({
            data: { docDate: String(fd.get("docDate")), itemId: Number(fd.get("itemId")), counted: typedNumber(String(fd.get("counted"))) },
          });
          toast.success(`${tr("lossOrGain")}: ${displayMoney(r.valueDifference)}`);
          await onDone();
        });
      }}
    >
      <Field label={tr("docDate")}><DateInput name="docDate" defaultValue={todayISO()} /></Field>
      <Field label={tr("emptyBags")}>
        <Select name="itemId">{items.map((i) => <option key={i.id} value={i.id}>{i.name} · {i.quantity}</option>)}</Select>
      </Field>
      <Field label={tr("countedNow")}><Input name="counted" inputMode="numeric" required /></Field>
      <div className="form-actions"><Button type="submit" disabled={busy}>{tr("confirm")}</Button></div>
    </form>
  );
}

function KindForm({ onDone }: { onDone: () => Promise<void> }) {
  const { tr } = usePlant();
  const { busy, save } = useSave();
  return (
    <form
      className="form-grid"
      onSubmit={(e) => {
        e.preventDefault();
        const name = String(new FormData(e.currentTarget).get("name") ?? "");
        void save(async () => {
          await savePackingKind({ data: { name, bagTypeId: null } });
          toast.success(tr("success"));
          await onDone();
        });
      }}
    >
      <Field label={tr("name")}><Input name="name" required /></Field>
      <div className="form-actions"><Button type="submit" disabled={busy}>{tr("save")}</Button></div>
    </form>
  );
}
