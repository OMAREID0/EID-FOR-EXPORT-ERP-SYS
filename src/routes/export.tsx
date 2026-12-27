import { RebateForm, RebateTable } from "@/components/container-money";
import { NeedText, PackGrid, type PackDraft, packLines, useNeed } from "@/components/container-packs";
import { ContainerBadge, ContainerSheet, incotermOptions } from "@/components/container-sheet";
import { errorText } from "@/components/language";
import { useSave } from "@/components/form-kit";
import { usePlant } from "@/components/plant-state";
import { AppShell } from "@/components/shell";
import { Button, Card, DateInput, EmptyState, Field, Input, Modal, Money, PageHead, PageStack, Select, WeightPair, nonce, todayISO } from "@/components/ui";
import { createCustomer, getContainer, listExport, saveContainer } from "@/lib/plant/api";
import { CURRENCIES, type Currency } from "@/lib/plant/types";
import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { savedNumber } from "@/lib/plant/units";

export const Route = createFileRoute("/export")({ component: Page });

type Listed = Awaited<ReturnType<typeof listExport>>;
type Rebate = Listed["rebates"][number];

function Page() {
  return (
    <AppShell>
      <Inner />
    </AppShell>
  );
}

function Inner() {
  const { tr, allow } = usePlant();
  const [cancelled, setCancelled] = useState(false);
  const [data, setData] = useState<Listed | null>(null);
  const [adding, setAdding] = useState(false);
  const [rebate, setRebate] = useState<Rebate | "new" | null>(null);
  const [doc, setDoc] = useState<Awaited<ReturnType<typeof getContainer>> | null>(null);
  const [version, setVersion] = useState(0);

  const load = useCallback(async () => setData(await listExport({ data: { cancelled } })), [cancelled]);
  const open = async (id: number) => {
    setDoc(await getContainer({ data: { id } }));
    // The forms of the page start again from what is saved.
    setVersion((n) => n + 1);
  };
  useEffect(() => {
    void load().catch((e) => toast.error(errorText(e)));
  }, [load]);

  if (doc) {
    return (
      <ContainerSheet
        key={`${doc.ship.id}:${version}`}
        doc={doc}
        onBack={() => {
          setDoc(null);
          void load().catch((e) => toast.error(errorText(e)));
        }}
        onReload={() => open(doc.ship.id)}
      />
    );
  }
  const rows = data?.containers ?? [];
  const add = <Button onClick={() => setAdding(true)}>{tr("addContainer")}</Button>;
  return (
    <PageStack>
      <PageHead title={cancelled ? tr("cancelledContainers") : tr("export")}>
        {add}
        {allow("seeMoney") ? <Button variant="ghost" onClick={() => setRebate("new")}>{tr("rebateReceived")}</Button> : null}
        <Button variant="ghost" onClick={() => setCancelled(!cancelled)}>
          {cancelled ? tr("openContainers") : tr("cancelledContainers")}
        </Button>
      </PageHead>
      {data && !rows.length ? <EmptyState text={tr("emptyContainers")} action={cancelled ? undefined : add} /> : null}
      {rows.length ? (
        <Card className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-start text-ink-faint">
              <tr>
                <th>{tr("containerNo")}</th>
                <th>{tr("customer")}</th>
                <th>{tr("status")}</th>
                <th>{tr("netKg")}</th>
                <th>{tr("shipDate")}</th>
                {allow("seeMoney") ? <th>{tr("invoice")}</th> : null}
                {allow("seeMoney") ? <th>{tr("stillOwed")}</th> : null}
                {allow("seeProfit") ? <th>{tr("profit")}</th> : null}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr
                  key={r.id}
                  className="cursor-pointer border-t border-line hover:bg-surface-2"
                  onClick={() => void open(r.id).catch((e) => toast.error(errorText(e)))}
                >
                  <td>{r.container_number || `#${r.id}`}</td>
                  <td>{r.customer}</td>
                  <td><ContainerBadge status={r.status} invoiced={r.invoice != null} open={r.open_fc} /></td>
                  <td><WeightPair kg={r.net_kg} kgLabel={tr("kg")} tonLabel={tr("ton")} /></td>
                  <td>{r.ship_date ?? "—"}</td>
                  {allow("seeMoney") ? <td><Money value={r.invoice?.total_fc} currency={r.currency} /></td> : null}
                  {allow("seeMoney") ? <td><Money value={r.open_fc} currency={r.currency} /></td> : null}
                  {allow("seeProfit") ? <td><Money value={r.profit} /></td> : null}
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      ) : null}
      {data?.rebates.length && !cancelled ? (
        <Card className="overflow-x-auto">
          <h2 className="font-medium">{tr("rebates")}</h2>
          <RebateTable
            rows={data.rebates}
            onCorrect={(row) => setRebate(data.rebates.find((r) => r.id === row.id) ?? null)}
            onReload={load}
          />
        </Card>
      ) : null}
      <Modal open={adding} onOpenChange={setAdding} title={tr("addContainer")} wide>
        <NewContainerForm
          onDone={async (id) => {
            setAdding(false);
            await open(id);
          }}
        />
      </Modal>
      <Modal open={rebate != null} onOpenChange={(o) => !o && setRebate(null)} title={tr("rebateReceived")}>
        {rebate ? (
          <RebateSheet
            rebate={rebate === "new" ? null : rebate}
            containers={rows}
            onBack={() => setRebate(null)}
            onDone={async () => {
              setRebate(null);
              await load();
            }}
          />
        ) : null}
      </Modal>
    </PageStack>
  );
}

/** Which container a rebate is for comes first. One payment often covers many. */
function RebateSheet({
  rebate,
  containers,
  onBack,
  onDone,
}: {
  rebate: Rebate | null;
  containers: Listed["containers"];
  onBack: () => void;
  onDone: () => Promise<void>;
}) {
  const { tr } = usePlant();
  const [clientNonce] = useState(nonce);
  const [shipmentId, setShipmentId] = useState(rebate?.shipment_id ?? null);
  return (
    <div className="form-stack">
      <Field label={tr("container")}>
        <Select value={String(shipmentId ?? "")} onChange={(e) => setShipmentId(Number(e.target.value) || null)}>
          <option value="">{tr("manyContainers")}</option>
          {containers.filter((c) => c.status === "Shipped").map((c) => (
            <option key={c.id} value={c.id}>{c.container_number || `#${c.id}`} · {c.customer}</option>
          ))}
        </Select>
      </Field>
      <RebateForm shipmentId={shipmentId} clientNonce={clientNonce} correct={rebate} onBack={onBack} onDone={onDone} />
    </div>
  );
}

function NewContainerForm({ onDone }: { onDone: (id: number) => Promise<void> }) {
  const { tr, boot } = usePlant();
  const { busy, save } = useSave();
  const customers = boot?.customers ?? [];
  const [clientNonce] = useState(nonce);
  const [lines, setLines] = useState<PackDraft[]>([
    { packSizeKg: boot?.packSizes[1]?.kg ?? "5.000", bags: "", custom: false, gradeId: null },
  ]);
  const usual = customers.find((c) => c.customer_type === "Export") ?? customers[0];
  const [customerId, setCustomerId] = useState(usual?.id ?? 0);
  const [showNew, setShowNew] = useState(false);
  const need = useNeed(lines);
  return (
    <form
      className="form-grid"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        const text = (name: string) => String(fd.get(name) ?? "");
        void save(async () => {
          const packed = packLines(lines, savedNumber);
          if (!packed.length) throw new Error(tr("required"));
          if (!customerId) throw new Error(tr("addCustomerFirst"));
          const r = await saveContainer({
            data: {
              customerId,
              docDate: text("docDate"),
              containerNo: text("containerNo"),
              containerType: text("containerType"),
              sealNo: text("sealNo"),
              booking: text("booking"),
              incoterm: text("incoterm"),
              currency: text("currency") as Currency,
              lines: packed,
              clientNonce,
            },
          });
          toast.success(tr("success"));
          await onDone(r.id);
        });
      }}
    >
      <Field label={tr("packedDate")}><DateInput name="docDate" defaultValue={todayISO()} /></Field>
      <Field label={tr("customer")}>
        <Select value={String(customerId || "")} onChange={(e) => setCustomerId(Number(e.target.value))}>
          {customers.length ? null : <option value="">{tr("addCustomerFirst")}</option>}
          {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </Select>
      </Field>
      <button
        type="button"
        className="span-all -mt-2 min-h-11 justify-self-end text-sm underline underline-offset-4"
        onClick={() => setShowNew((v) => !v)}
      >
        {tr("newCustomer")}
      </button>
      {showNew ? (
        <NewCustomer
          onDone={(id) => {
            setCustomerId(id);
            setShowNew(false);
          }}
        />
      ) : null}
      <Field label={tr("containerNo")}><Input name="containerNo" /></Field>
      <Field label={tr("container")}><Input name="containerType" placeholder="20'" /></Field>
      <Field label={tr("sealNo")}><Input name="sealNo" /></Field>
      <Field label={tr("booking")}><Input name="booking" /></Field>
      <Field label={tr("deliveryTerms")}>
        <Select name="incoterm" defaultValue="FOB">{incotermOptions()}</Select>
      </Field>
      <Field label={tr("currency")}>
        <Select name="currency" defaultValue="USD">
          {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
        </Select>
      </Field>
      <p className="span-all text-sm text-ink-soft">{tr("incotermHint")}</p>
      <div className="span-all"><PackGrid lines={lines} setLines={setLines} /></div>
      <NeedText need={need} />
      <div className="form-actions"><Button type="submit" disabled={busy || !customerId}>{tr("confirm")}</Button></div>
    </form>
  );
}

function NewCustomer({ onDone }: { onDone: (id: number) => void }) {
  const { tr, boot, reload } = usePlant();
  const { busy, save } = useSave();
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const add = () =>
    save(async () => {
      if (!name.trim()) throw new Error(tr("required"));
      const known = (boot?.customers ?? []).some((c) => c.name.trim().toLowerCase() === name.trim().toLowerCase());
      if (known && !phone.trim()) throw new Error(tr("duplicateCustomer"));
      const r = await createCustomer({ data: { name: name.trim(), customerType: "Export", phone: phone.trim() } });
      if (!r.id) throw new Error(tr("required"));
      await reload();
      toast.success(tr("success"));
      onDone(r.id);
    });
  return (
    <div className="span-all form-grid rounded-[var(--radius-md)] border border-line p-4">
      <Field label={tr("name")}><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
      <Field label={tr("phone")}><Input value={phone} onChange={(e) => setPhone(e.target.value)} /></Field>
      <div className="form-actions"><Button type="button" onClick={() => void add()} disabled={busy}>{tr("save")}</Button></div>
    </div>
  );
}
