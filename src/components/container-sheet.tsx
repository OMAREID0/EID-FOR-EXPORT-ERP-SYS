/** One container, from packing to the last payment. */
import { errorText } from "@/components/language";
import { sayCounts, useSave } from "@/components/form-kit";
import { CostsCard, type Doc, InvoiceCard, PaymentsCard, ProfitCard, RebatesCard } from "@/components/container-money";
import { NeedText, PackGrid, draftOf, packLines, useNeed } from "@/components/container-packs";
import { PrintDocs } from "@/components/container-print";
import { usePlant } from "@/components/plant-state";
import { Badge, Button, Card, DateInput, Field, Input, Modal, PageHead, PageStack, Select, WeightPair, confirmAction, todayISO } from "@/components/ui";
import {
  getContainerFile,
  saveContainerDetails,
  saveContainerFile,
  saveDeleteContainerFile,
  saveShipContainer,
  saveUnshipContainer,
  saveVoidContainer,
} from "@/lib/plant/api";
import type { DictKey } from "@/lib/plant/i18n";
import { CONTAINER_FILE_TYPES, CURRENCIES, type ContainerFileType, type Currency, INCOTERMS } from "@/lib/plant/types";
import { type FormEvent, useRef, useState } from "react";
import { toast } from "sonner";
import { savedNumber } from "@/lib/plant/units";

/** What a container waits for next. */
export function ContainerBadge({ status, invoiced, open }: { status: string; invoiced: boolean; open: string | null }) {
  const { tr } = usePlant();
  if (status === "Void") return <Badge tone="danger">{tr("cancelledStatus")}</Badge>;
  if (status === "Preparing") return <Badge>{tr("preparing")}</Badge>;
  if (!invoiced) return <Badge tone="warn">{tr("shippedNoInvoice")}</Badge>;
  return open != null && Number(open) <= 0
    ? <Badge tone="ok">{tr("fullyPaid")}</Badge>
    : <Badge tone="ember">{tr("invoiced")}</Badge>;
}

export function ContainerSheet({ doc, onBack, onReload }: { doc: Doc; onBack: () => void; onReload: () => Promise<void> }) {
  const { tr, allow, boot, role } = usePlant();
  const { busy, save } = useSave();
  const { ship } = doc;
  const packOnly = role === "SiteSupervisor";
  const preparing = ship.status === "Preparing";
  const live = ship.status !== "Void";
  const papers = useRef<HTMLFormElement>(null);
  const [printKind, setPrintKind] = useState<"pack" | "invoice" | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [lines, setLines] = useState(() => draftOf(doc.packs, boot?.packSizes ?? []));
  const [shipDay, setShipDay] = useState<string | null>(null);
  const shipDate = shipDay ?? doc.offer.ship ?? todayISO();
  const need = useNeed(preparing ? lines : [], shipDate);
  const packed = packLines(lines);
  const bags = packed.reduce((sum, l) => sum + l.bags, 0);
  const netKg = packed.reduce((sum, l) => sum + l.bags * Number(l.packSizeKg), 0);
  const tare = Number(doc.company?.default_bag_tare_kg ?? 0);
  const paid = doc.payments.length > 0;

  async function saveDetails() {
    const fd = new FormData(papers.current!);
    const text = (name: string) => String(fd.get(name) ?? "");
    await saveContainerDetails({
      data: {
        shipmentId: ship.id,
        containerNo: text("containerNo"),
        containerType: text("containerType"),
        sealNo: text("sealNo"),
        booking: text("booking"),
        vesselBl: text("vesselBl"),
        loadingPort: text("loadingPort"),
        dischargePort: text("dischargePort"),
        incoterm: text("incoterm"),
        ...(paid || doc.invoiced ? {} : { currency: text("currency") as Currency }),
        ...(fd.has("expectedRebate") ? { expectedRebate: text("expectedRebate") } : {}),
        laborNotes: text("laborNotes"),
        ...(preparing ? { customerId: Number(text("customerId")) || undefined, lines: packLines(lines, savedNumber) } : {}),
      },
    });
  }
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void save(async () => {
      if (preparing && !packLines(lines, savedNumber).length) throw new Error(tr("required"));
      await saveDetails();
      toast.success(tr("success"));
      await onReload();
    });
  };

  if (printKind) return <PrintDocs doc={doc} kind={printKind} onClose={() => setPrintKind(null)} />;

  return (
    <PageStack>
      <PageHead
        title={`${tr("container")} ${ship.container_number || `#${ship.id}`}`}
        sub={
          <span className="flex flex-wrap items-center gap-2">
            {ship.customer} <ContainerBadge status={ship.status} invoiced={doc.invoiced} open={doc.openFc} />
          </span>
        }
      >
        <Button variant="ghost" onClick={onBack}>{tr("goBack")}</Button>
        <Button variant="ghost" onClick={() => setPrintKind("pack")}>{tr("packingList")}</Button>
        {doc.invoice ? <Button variant="ghost" onClick={() => setPrintKind("invoice")}>{tr("commercialInvoice")}</Button> : null}
      </PageHead>

      <Card>
        <h2 className="mb-4 font-medium">{tr("containerPapers")}</h2>
        <form ref={papers} className="form-grid-pack" onSubmit={submit}>
          <Field label={tr("customer")}>
            <Select name="customerId" defaultValue={String(ship.customer_id)} disabled={!preparing || paid}>
              {(boot?.customers ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </Field>
          <Field label={tr("containerNo")}><Input name="containerNo" defaultValue={ship.container_number} disabled={!live} /></Field>
          <Field label={tr("container")}><Input name="containerType" defaultValue={ship.container_type} disabled={!live} /></Field>
          <Field label={tr("sealNo")}><Input name="sealNo" defaultValue={ship.seal_no} disabled={!live} /></Field>
          <Field label={tr("booking")}><Input name="booking" defaultValue={ship.booking_ref} disabled={!live} /></Field>
          <Field label={tr("vesselBl")}><Input name="vesselBl" defaultValue={ship.vessel_bl} disabled={!live} /></Field>
          <Field label={tr("loadingPort")}><Input name="loadingPort" defaultValue={ship.loading_port} disabled={!live} /></Field>
          <Field label={tr("dischargePort")}><Input name="dischargePort" defaultValue={ship.discharge_port} disabled={!live} /></Field>
          <Field label={tr("deliveryTerms")}>
            <Select name="incoterm" defaultValue={ship.incoterm || "FOB"} disabled={!live}>{incotermOptions(ship.incoterm)}</Select>
          </Field>
          <Field label={tr("currency")}>
            <Select name="currency" defaultValue={ship.currency} disabled={!live || paid || doc.invoiced}>
              {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </Select>
          </Field>
          {ship.expected_rebate == null ? null : (
            <Field label={tr("expectedRebate")}>
              <Input
                name="expectedRebate"
                inputMode="decimal"
                defaultValue={Number(ship.expected_rebate) ? ship.expected_rebate : ""}
                disabled={!live}
              />
              <span className="text-xs text-ink-faint">{tr("expectedRebateHint")}</span>
            </Field>
          )}
          <Field label={tr("laborNotes")}><Input name="laborNotes" defaultValue={ship.labor_notes} disabled={!live} /></Field>
          <p className="span-all text-sm text-ink-soft">{tr("incotermHint")}</p>
          {live && !preparing ? (
            <div className="form-actions"><Button type="submit" disabled={busy}>{tr("save")}</Button></div>
          ) : null}
        </form>
      </Card>

      <Card>
        <PackGrid lines={lines} setLines={setLines} locked={!preparing} />
        <p className="mt-4 text-sm text-ink-soft">
          {bags} {tr("bags")} · {tr("netKg")} <WeightPair kg={netKg} kgLabel={tr("kg")} tonLabel={tr("ton")} /> · {tr("grossKg")}{" "}
          <WeightPair kg={netKg + bags * tare} kgLabel={tr("kg")} tonLabel={tr("ton")} />
        </p>
        <div className="mt-3"><NeedText need={need} /></div>
        {preparing ? (
          <div className="form-actions mt-4"><Button type="button" onClick={submit} disabled={busy}>{tr("save")}</Button></div>
        ) : null}
        {preparing && !packOnly ? (
          <form
            className="form-grid mt-5 border-t border-line pt-5"
            onSubmit={(e) => {
              e.preventDefault();
              void save(async () => {
                await saveDetails();
                const shipped = await saveShipContainer({ data: { shipmentId: ship.id, shipDate } });
                toast.success(tr("success"));
                if (shipped.tooEarly) toast.warning(tr("tooEarly"));
                sayCounts(tr, shipped.counts);
                await onReload();
              });
            }}
          >
            <Field label={tr("shipDate")}><DateInput value={shipDate} onChange={(e) => setShipDay(e.target.value)} /></Field>
            <div className="form-align-end">
              <Button type="submit" disabled={busy || !packed.length || Boolean(need?.short)}>{tr("shipNow")}</Button>
            </div>
          </form>
        ) : null}
      </Card>

      {allow("seeMoney") ? (
        <>
          <CostsCard doc={doc} onReload={onReload} />
          <InvoiceCard key={doc.invoice?.id ?? 0} doc={doc} onReload={onReload} />
          <PaymentsCard doc={doc} onReload={onReload} />
          <RebatesCard doc={doc} onReload={onReload} />
        </>
      ) : null}
      <ProfitCard doc={doc} />
      <FileTray doc={doc} onReload={onReload} canAdd={live && !packOnly} />

      {live && allow("reopen") ? (
        <Card>
          <div className="flex flex-wrap gap-3">
            {ship.status === "Shipped" ? (
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  if (!confirmAction(tr("backToPreparingHint"))) return;
                  void save(async () => {
                    const { counts } = await saveUnshipContainer({ data: { shipmentId: ship.id } });
                    toast.success(tr("success"));
                    sayCounts(tr, counts);
                    await onReload();
                  });
                }}
              >
                {tr("backToPreparing")}
              </Button>
            ) : null}
            <Button variant="danger" onClick={() => setCancelling(true)}>{tr("cancelContainer")}</Button>
          </div>
        </Card>
      ) : null}
      <Modal open={cancelling} onOpenChange={setCancelling} title={tr("cancelContainer")}>
        <CancelForm
          doc={doc}
          onDone={async () => {
            setCancelling(false);
            await onReload();
          }}
        />
      </Modal>
    </PageStack>
  );
}

/** Older containers may hold other terms. They stay as they are until he changes them. */
export function incotermOptions(current?: string) {
  const list: string[] = [...INCOTERMS];
  if (current && !list.includes(current)) list.push(current);
  return list.map((t) => <option key={t} value={t}>{t}</option>);
}

function CancelForm({ doc, onDone }: { doc: Doc; onDone: () => Promise<void> }) {
  const { tr } = usePlant();
  const { busy, save } = useSave();
  const spent = doc.costs.some((c) => c.payment_method !== "Wages");
  const paid = doc.payments.reduce((sum, p) => sum + Number(p.cash_egp), 0);
  return (
    <form
      className="form-stack"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        void save(async () => {
          const { counts } = await saveVoidContainer({
            data: {
              shipmentId: doc.ship.id,
              docDate: String(fd.get("docDate")),
              keepCosts: fd.get("costs") !== "back",
              refund: fd.get("refund") === "yes",
            },
          });
          toast.success(tr("success"));
          sayCounts(tr, counts);
          await onDone();
        });
      }}
    >
      <p className="text-sm text-ink-soft">{tr("cancelContainerHint")}</p>
      <Field label={tr("docDate")}><DateInput name="docDate" defaultValue={todayISO()} /></Field>
      {spent ? (
        <Field label={tr("costsSpent")}>
          <Select name="costs" defaultValue="keep">
            <option value="keep">{tr("costsKeep")}</option>
            <option value="back">{tr("costsBack")}</option>
          </Select>
        </Field>
      ) : null}
      {paid > 0 ? (
        <Field label={tr("refundCustomer")}>
          <Select name="refund" defaultValue="no">
            <option value="no">{tr("refundNo")}</option>
            <option value="yes">{tr("refundYes").replace("{amount}", paid.toLocaleString("en-US", { minimumFractionDigits: 2 }))}</option>
          </Select>
        </Field>
      ) : null}
      <div className="form-actions"><Button type="submit" variant="danger" disabled={busy}>{tr("cancelContainer")}</Button></div>
    </form>
  );
}

const FILE_NAME: Record<ContainerFileType, DictKey> = {
  CommercialInvoice: "commercialInvoiceFile",
  PackingList: "packingListFile",
  ShippingRequest: "shippingRequestFile",
  BillOfLading: "billOfLading",
  Other: "other",
};

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(reader.error ?? new Error("File"));
    reader.readAsDataURL(file);
  });
}

function FileTray({ doc, onReload, canAdd }: { doc: Doc; onReload: () => Promise<void>; canAdd: boolean }) {
  const { tr } = usePlant();
  const { busy, save } = useSave();
  const [fileType, setFileType] = useState<ContainerFileType>("CommercialInvoice");
  const { files, ship } = doc;
  async function download(fileId: number) {
    const file = await getContainerFile({ data: { fileId } });
    const a = document.createElement("a");
    a.href = `data:${file.mime};base64,${file.base64}`;
    a.download = file.name;
    a.click();
  }
  return (
    <Card className="overflow-x-auto">
      <h2 className="font-medium">{tr("containerFiles")}</h2>
      {files.length ? (
        <table className="mt-3 w-full text-sm">
          <tbody>
            {files.map((f) => (
              <tr key={f.id} className="border-t border-line">
                <td><Badge>{tr(FILE_NAME[f.file_type as ContainerFileType] ?? "other")}</Badge></td>
                <td>{f.original_name}</td>
                <td>{f.uploaded_at.slice(0, 16)}</td>
                <td className="text-end">
                  <Button variant="ghost" onClick={() => void download(f.id).catch((e) => toast.error(errorText(e)))}>
                    {tr("download")}
                  </Button>
                  {canAdd ? (
                    <Button
                      variant="ghost"
                      disabled={busy}
                      onClick={() => {
                        if (!confirmAction(`${tr("delete")}: ${f.original_name}`)) return;
                        void save(async () => {
                          await saveDeleteContainerFile({ data: { fileId: f.id } });
                          await onReload();
                        });
                      }}
                    >
                      {tr("delete")}
                    </Button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="mt-2 text-sm text-ink-soft">{tr("empty")}</p>
      )}
      {canAdd ? (
        <div className="form-grid mt-4">
          <Field label={tr("fileType")}>
            <Select value={fileType} onChange={(e) => setFileType(e.target.value as ContainerFileType)}>
              {CONTAINER_FILE_TYPES.map((t) => <option key={t} value={t}>{tr(FILE_NAME[t])}</option>)}
            </Select>
          </Field>
          <Field label={tr("uploadFile")}>
            <input
              type="file"
              accept="application/pdf,image/jpeg,image/png,image/webp"
              disabled={busy}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (!file) return;
                void save(async () => {
                  await saveContainerFile({
                    data: {
                      shipmentId: ship.id,
                      fileType,
                      originalName: file.name,
                      mime: file.type || "application/pdf",
                      base64: await readBase64(file),
                    },
                  });
                  toast.success(tr("success"));
                  await onReload();
                });
              }}
            />
          </Field>
        </div>
      ) : null}
    </Card>
  );
}
