import { AppShell } from "@/components/shell";
import { usePlant } from "@/components/plant-state";
import { Button, Card, CardGrid, DateInput, Field, Input, Modal, Money, PageHead, PageStack, Select, WeightInput, WeightPair, nonce, onEnterNext, todayISO } from "@/components/ui";
import { createSupplier, createWoodType, listWood, saveSupplierPayment, saveWoodDelivery } from "@/lib/plant/api";
import { locName } from "@/lib/plant/i18n";
import { kgInputToTons, kgPriceToPerTon } from "@/lib/plant/units";
import { displayMoney } from "@/lib/plant/decimal";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";

export const Route = createFileRoute("/wood")({ component: Page });

function Page() {
  return (
    <AppShell>
      <WoodInner />
    </AppShell>
  );
}

function WoodInner() {
  const { tr, boot, reload, lang } = usePlant();
  const [data, setData] = useState<Awaited<ReturnType<typeof listWood>> | null>(null);
  const [open, setOpen] = useState<"d" | "p" | "s" | "t" | "more" | null>(null);
  const [lockTypeId, setLockTypeId] = useState<number | undefined>(undefined);
  async function load() {
    setData(await listWood());
  }
  useEffect(() => {
    void load().catch((e) => toast.error(String(e.message ?? e)));
  }, []);

  return (
    <PageStack>
      <PageHead title={tr("wood")}>
        <Button onClick={() => { setLockTypeId(undefined); setOpen("d"); }}>{tr("delivery")}</Button>
        <div className="relative">
          <Button variant="ghost" type="button" onClick={() => setOpen(open === "more" ? null : "more")}>{tr("moreActions")}</Button>
          {open === "more" ? (
            <div className="absolute end-0 z-20 mt-2 min-w-48 rounded-[var(--radius-md)] border border-line bg-surface p-2 shadow-[var(--shadow-card)]">
              <button type="button" className="flex min-h-11 w-full items-center rounded-[var(--radius-sm)] px-3 text-start text-sm hover:bg-surface-2" onClick={() => setOpen("p")}>{tr("supplierPay")}</button>
              <button type="button" className="flex min-h-11 w-full items-center rounded-[var(--radius-sm)] px-3 text-start text-sm hover:bg-surface-2" onClick={() => setOpen("s")}>{tr("add")} {tr("supplier")}</button>
              <button type="button" className="flex min-h-11 w-full items-center rounded-[var(--radius-sm)] px-3 text-start text-sm hover:bg-surface-2" onClick={() => setOpen("t")}>{tr("addWoodType")}</button>
            </div>
          ) : null}
        </div>
      </PageHead>

      <CardGrid min="sm">
        {(data?.types ?? boot?.woodTypes ?? []).map((b) => {
          const incoming = "incoming_tons" in b ? String(b.incoming_tons) : "0";
          const remaining = "remaining_tons" in b ? String(b.remaining_tons) : "0";
          return (
            <Link
              key={b.code}
              to="/woods/$code"
              params={{ code: b.code }}
              className="block"
            >
              <Card className="h-full transition-colors hover:border-accent/40">
                <p className="font-display text-2xl tracking-tight">{locName(lang, b)}</p>
                <p className="mt-3 text-xs font-medium tracking-wide text-ink-faint uppercase">{tr("incoming")}</p>
                <p className="mt-1 text-sm"><WeightPair tons={incoming} kgLabel={tr("kg")} tonLabel={tr("ton")} /></p>
                <p className="mt-3 text-xs font-medium tracking-wide text-ink-faint uppercase">{tr("remaining")}</p>
                <p className="mt-1 font-display text-xl tabular">
                  <WeightPair tons={remaining} kgLabel={tr("kg")} tonLabel={tr("ton")} />
                </p>
              </Card>
            </Link>
          );
        })}
      </CardGrid>

      <CardGrid min="sm">
        {(data?.balances ?? []).map((b) => (
          <Card key={b.id}>
            <p className="text-sm text-ink-soft">{b.name}</p>
            <p className="text-xs text-ink-faint">{tr("payable")}</p>
            <p className="font-display text-2xl"><Money value={b.balance} /></p>
          </Card>
        ))}
      </CardGrid>
      <Card className="overflow-x-auto">
        <h2 className="mb-3 font-medium">{tr("delivery")}</h2>
        <table className="w-full text-sm">
          <thead className="text-start text-ink-faint">
            <tr>
              <th>{tr("docDate")}</th>
              <th>{tr("supplier")}</th>
              <th>{tr("woodType")}</th>
              <th>{tr("weight")}</th>
              <th>{tr("amount")}</th>
            </tr>
          </thead>
          <tbody>
            {(data?.deliveries ?? []).map((d) => (
              <tr key={d.id as number} className="border-t border-line">
                <td>{String(d.doc_date).slice(0, 10)}</td>
                <td>{String(d.supplier)}</td>
                <td>{lang === "ar" ? String(d.wood_type_ar ?? d.wood_type) : String(d.wood_type)}</td>
                <td><WeightPair tons={String(d.weight_tons)} kgLabel={tr("kg")} tonLabel={tr("ton")} /></td>
                <td><Money value={String(d.total_amount)} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <Modal open={open === "d"} onOpenChange={(o) => !o && setOpen(null)} title={tr("delivery")}>
        <DeliveryForm
          lockTypeId={lockTypeId}
          onDone={async () => {
            setOpen(null);
            await load();
            await reload();
          }}
        />
      </Modal>
      <Modal open={open === "p"} onOpenChange={(o) => !o && setOpen(null)} title={tr("supplierPay")}>
        <PayForm
          onDone={async () => {
            setOpen(null);
            await load();
          }}
        />
      </Modal>
      <Modal open={open === "s"} onOpenChange={(o) => !o && setOpen(null)} title={tr("supplier")}>
        <form
          className="form-grid"
          onSubmit={async (e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            try {
              await createSupplier({ data: { name: String(fd.get("name")), phone: String(fd.get("phone") ?? "") } });
              toast.success(tr("success"));
              setOpen(null);
              await reload();
              await load();
            } catch (err) {
              toast.error(err instanceof Error ? err.message : "Error");
            }
          }}
        >
          <Field label={tr("name")}><Input name="name" required /></Field>
          <Field label={tr("phone")}><Input name="phone" /></Field>
          <div className="form-actions"><Button type="submit">{tr("save")}</Button></div>
        </form>
      </Modal>
      <Modal open={open === "t"} onOpenChange={(o) => !o && setOpen(null)} title={tr("addWoodType")}>
        <form
          className="form-grid"
          onSubmit={async (e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            try {
              await createWoodType({
                data: {
                  nameEn: String(fd.get("nameEn") ?? ""),
                  nameAr: String(fd.get("nameAr") ?? ""),
                },
              });
              toast.success(tr("success"));
              setOpen(null);
              await reload();
              await load();
            } catch (err) {
              toast.error(err instanceof Error ? err.message : "Error");
            }
          }}
        >
          <Field label={tr("nameEn")}><Input name="nameEn" required /></Field>
          <Field label={tr("nameAr")}><Input name="nameAr" /></Field>
          <div className="form-actions"><Button type="submit">{tr("save")}</Button></div>
        </form>
      </Modal>
    </PageStack>
  );
}

export function DeliveryForm({
  onDone,
  lockTypeId,
}: {
  onDone: () => void;
  lockTypeId?: number;
}) {
  const { tr, boot, lang } = usePlant();
  const [docDate, setDocDate] = useState(todayISO());
  const [weight, setWeight] = useState("10000");
  const [price, setPrice] = useState("2.00");
  const types = boot?.woodTypes ?? [];
  const defaultType = lockTypeId ?? types[0]?.id;
  return (
    <form
      className="form-grid"
      onKeyDown={onEnterNext}
      onSubmit={async (e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        try {
          await saveWoodDelivery({
            data: {
              docDate,
              supplierId: Number(fd.get("supplierId")),
              woodTypeId: Number(fd.get("woodTypeId")),
              weightTons: kgInputToTons(weight),
              pricePerTon: kgPriceToPerTon(price),
              notes: String(fd.get("notes") ?? ""),
              clientNonce: nonce(),
            },
          });
          toast.success(tr("success"));
          onDone();
        } catch (err) {
          toast.error(err instanceof Error ? err.message : "Error");
        }
      }}
    >
      <Field label={tr("docDate")}><DateInput value={docDate} onChange={(e) => setDocDate(e.target.value)} /></Field>
      <Field label={tr("supplier")}>
        <Select name="supplierId">{(boot?.suppliers ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select>
      </Field>
      <Field label={tr("woodType")}>
        <Select name="woodTypeId" defaultValue={defaultType ? String(defaultType) : undefined} disabled={lockTypeId != null}>
          {types.map((s) => <option key={s.id} value={s.id}>{locName(lang, s)}</option>)}
        </Select>
        {lockTypeId != null ? <input type="hidden" name="woodTypeId" value={lockTypeId} /> : null}
      </Field>
      <WeightInput
        label={tr("weightKg")}
        value={weight}
        onChange={setWeight}
      />
      <Field label={tr("pricePerKg")}>
        <Input value={price} onChange={(e) => setPrice(e.target.value)} inputMode="decimal" />
      </Field>
      <p className="span-all text-sm text-ink-soft">
        {tr("computedTotal")}: {(() => {
          try {
            const tons = Number(kgInputToTons(weight));
            const perTon = Number(kgPriceToPerTon(price));
            return displayMoney((tons * perTon).toFixed(2));
          } catch {
            return "—";
          }
        })()}
      </p>
      <Field label={tr("notes")}><Input name="notes" /></Field>
      <div className="form-actions"><Button type="submit">{tr("confirm")}</Button></div>
    </form>
  );
}

function PayForm({ onDone }: { onDone: () => void }) {
  const { tr, boot } = usePlant();
  const [docDate, setDocDate] = useState(todayISO());
  return (
    <form
      className="form-grid"
      onKeyDown={onEnterNext}
      onSubmit={async (e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        try {
          await saveSupplierPayment({
            data: {
              docDate,
              supplierId: Number(fd.get("supplierId")),
              amount: String(fd.get("amount")),
              paymentMethod: String(fd.get("paymentMethod")) as "CashVault" | "Bank",
              notes: "",
              clientNonce: nonce(),
            },
          });
          toast.success(tr("success"));
          onDone();
        } catch (err) {
          toast.error(err instanceof Error ? err.message : "Error");
        }
      }}
    >
      <Field label={tr("docDate")}><DateInput value={docDate} onChange={(e) => setDocDate(e.target.value)} /></Field>
      <Field label={tr("supplier")}>
        <Select name="supplierId">{(boot?.suppliers ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select>
      </Field>
      <Field label={tr("amount")}><Input name="amount" defaultValue="0.00" /></Field>
      <Field label={tr("paymentMethod")}>
        <Select name="paymentMethod">
          <option value="CashVault">{tr("cashVault")}</option>
          <option value="Bank">{tr("bank")}</option>
        </Select>
      </Field>
      <div className="form-actions"><Button type="submit">{tr("confirm")}</Button></div>
    </form>
  );
}
