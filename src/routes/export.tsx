import { AppShell } from "@/components/shell";
import { usePlant } from "@/components/plant-state";
import { Badge, Button, Card, DateInput, EmptyState, Field, Input, Modal, Money, PageHead, PageStack, Select, WeightPair, confirmAction, nonce, todayISO } from "@/components/ui";
import {
  createCustomer,
  getContainer,
  getContainerFile,
  getContainerPreview,
  listExport,
  saveContainer,
  saveContainerCost,
  saveContainerFile,
  saveContainerHeader,
  saveContainerInvoice,
  saveContainerLines,
  saveDeleteContainer,
  saveDeleteContainerFile,
  saveExportPayment,
  saveReverseContainer,
  saveShipContainer,
} from "@/lib/plant/api";
import { bagsTimesPrice, formatCents, parseCents } from "@/lib/plant/decimal";
import { locName } from "@/lib/plant/i18n";
import { planPack } from "@/lib/plant/pack-math";
import { weightLabel } from "@/lib/plant/units";
import type { DictKey } from "@/lib/plant/i18n";
import { CONTAINER_COST_KINDS, CONTAINER_FILE_TYPES, type ContainerCostKind, type ContainerFileType } from "@/lib/plant/types";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

export const Route = createFileRoute("/export")({ component: Page });

type PackDraft = { packSizeKg: string; bags: string; unitPrice: string; custom: boolean };

function Page() {
  return (
    <AppShell>
      <Inner />
    </AppShell>
  );
}

function kindLabel(tr: (k: DictKey) => string, kind: string) {
  const map: Record<string, "labor" | "thc" | "permit" | "localShipping" | "broker" | "other"> = {
    Labor: "labor",
    THC: "thc",
    Permit: "permit",
    LocalShipping: "localShipping",
    Broker: "broker",
    Other: "other",
  };
  return tr(map[kind] ?? "other");
}

function Inner() {
  const { tr, boot, allow, role } = usePlant();
  const packOnly = role === "SiteSupervisor";
  const [rows, setRows] = useState<Awaited<ReturnType<typeof listExport>>>([]);
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const [doc, setDoc] = useState<Awaited<ReturnType<typeof getContainer>> | null>(null);
  const [printKind, setPrintKind] = useState<"pack" | "invoice" | null>(null);

  async function load() {
    setRows(await listExport());
  }
  async function loadDoc(id: number) {
    setDoc(await getContainer({ data: { id } }));
    setSelected(id);
  }
  useEffect(() => {
    void load().catch((e) => toast.error(String(e.message ?? e)));
  }, []);

  if (selected && doc?.ship) {
    return (
      <ContainerSheet
        doc={doc}
        packOnly={packOnly}
        onBack={() => {
          setSelected(null);
          setDoc(null);
          setPrintKind(null);
          void load();
        }}
        onReload={async () => {
          if (selected) await loadDoc(selected);
          await load();
        }}
        printKind={printKind}
        setPrintKind={setPrintKind}
      />
    );
  }

  return (
    <PageStack>
      <PageHead title={tr("export")}>
        <Button onClick={() => setOpen(true)}>{tr("addContainer")}</Button>
      </PageHead>
      {!rows.length ? (
        <EmptyState
          text={tr("emptyContainers")}
          action={<Button onClick={() => setOpen(true)}>{tr("addContainer")}</Button>}
        />
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-start text-ink-faint">
              <tr>
                <th>{tr("containerNo")}</th>
                <th>{tr("customer")}</th>
                <th>{tr("status")}</th>
                <th>{tr("netKg")}</th>
                <th>{tr("shipDate")}</th>
                {allow("seeMoney") ? <th>{tr("amountPaid")}</th> : null}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr
                  key={r.id}
                  className="cursor-pointer border-t border-line hover:bg-surface-2"
                  onClick={() => void loadDoc(r.id).catch((e) => toast.error(String(e.message ?? e)))}
                >
                  <td>{r.container_number}</td>
                  <td>{r.customer}</td>
                  <td>
                    {r.status === "Shipped" ? (
                      <Badge tone="ok">{tr("shipped")}</Badge>
                    ) : (
                      <Badge>{tr("preparing")}</Badge>
                    )}
                  </td>
                  <td><WeightPair kg={r.net_kg} kgLabel={tr("kg")} tonLabel={tr("ton")} /></td>
                  <td>{r.ship_date ?? "—"}</td>
                  {allow("seeMoney") ? <td><Money value={r.amount_paid} /></td> : null}
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      <Modal open={open} onOpenChange={(o) => !o && setOpen(false)} title={tr("addContainer")} wide>
        <NewContainerForm
          onDone={async (id) => {
            setOpen(false);
            await load();
            await loadDoc(id);
          }}
        />
      </Modal>
    </PageStack>
  );
}

function NewContainerForm({ onDone }: { onDone: (id: number) => void }) {
  const { tr, boot, lang, reload } = usePlant();
  const customers = boot?.customers ?? [];
  const yardTypes = (boot?.bagTypes ?? []).filter((b) => b.code !== "small_dust");
  const defaultSource = yardTypes.find((b) => Number(b.weight_kg) === 20) ?? yardTypes[0];
  const packSizes = boot?.packSizes ?? [];
  const [sourceKg, setSourceKg] = useState(defaultSource?.weight_kg ?? "20.000");
  const [lines, setLines] = useState<PackDraft[]>([
    { packSizeKg: packSizes[1]?.kg ?? "5.000", bags: "10", unitPrice: "0.00", custom: false },
  ]);
  const [customerId, setCustomerId] = useState(customers[0]?.id ?? 0);
  const [showNew, setShowNew] = useState(false);
  const [newName, setNewName] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [newType, setNewType] = useState<"Local" | "Export">("Export");
  const [busy, setBusy] = useState(false);
  const preview = useYardPreview(sourceKg, lines);

  useEffect(() => {
    if (customerId > 0) return;
    const first = customers[0]?.id ?? 0;
    if (first) setCustomerId(first);
  }, [customers, customerId]);

  async function addCustomer() {
    const name = newName.trim();
    const phone = newPhone.trim();
    if (!name) {
      toast.error(tr("required"));
      return;
    }
    const dup = customers.some((c) => c.name.trim().toLowerCase() === name.toLowerCase());
    if (dup && !phone) {
      toast.warning(tr("duplicateCustomer"));
      return;
    }
    setBusy(true);
    try {
      const r = await createCustomer({
        data: { name, customerType: newType, phone },
      });
      if (!r.id) throw new Error(tr("required"));
      await reload();
      setCustomerId(r.id);
      setShowNew(false);
      setNewName("");
      setNewPhone("");
      setNewType("Export");
      if (r.warning) toast.warning(tr("duplicateCustomerWarn"));
      else toast.success(tr("success"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="form-grid"
      onSubmit={async (e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        const packed = packLines(lines);
        if (!packed.length) {
          toast.error(tr("required"));
          return;
        }
        if (!Number.isInteger(customerId) || customerId < 1) {
          toast.error(tr("addCustomerFirst"));
          return;
        }
        setBusy(true);
        try {
          const r = await saveContainer({
            data: {
              customerId,
              docDate: String(fd.get("docDate")),
              containerNo: String(fd.get("containerNo")),
              containerType: String(fd.get("containerType") ?? ""),
              sealNo: String(fd.get("sealNo") ?? ""),
              booking: String(fd.get("booking") ?? ""),
              vesselBl: String(fd.get("vesselBl") ?? ""),
              loadingPort: String(fd.get("loadingPort") ?? ""),
              dischargePort: String(fd.get("dischargePort") ?? ""),
              incoterm: String(fd.get("incoterm") ?? "FOB"),
              sourceBagWeightKg: sourceKg,
              laborNotes: String(fd.get("laborNotes") ?? ""),
              notes: "",
              lines: packed,
              clientNonce: nonce(),
            },
          });
          toast.success(tr("success"));
          onDone(r.id);
        } catch (err) {
          toast.error(err instanceof Error ? err.message : "Error");
        } finally {
          setBusy(false);
        }
      }}
    >
      <Field label={tr("packedDate")}><DateInput name="docDate" defaultValue={todayISO()} /></Field>
      <Field label={tr("customer")}>
        <div className="flex gap-2">
          <Select
            className="min-w-0 flex-1"
            value={customerId > 0 ? String(customerId) : ""}
            onChange={(e) => setCustomerId(Number(e.target.value))}
          >
            {customers.length ? (
              customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} · {c.customer_type === "Export" ? tr("export") : tr("local")}
                </option>
              ))
            ) : (
              <option value="">{tr("addCustomerFirst")}</option>
            )}
          </Select>
          <Button type="button" variant="ghost" onClick={() => setShowNew((v) => !v)}>
            {tr("newCustomer")}
          </Button>
        </div>
      </Field>
      {showNew ? (
        <div className="span-all form-grid rounded-[var(--radius-md)] border border-line p-4">
          <Field label={tr("name")}>
            <Input value={newName} onChange={(e) => setNewName(e.target.value)} required={false} />
          </Field>
          <Field label={tr("phone")}>
            <Input value={newPhone} onChange={(e) => setNewPhone(e.target.value)} />
          </Field>
          <Field label={tr("type")}>
            <Select value={newType} onChange={(e) => setNewType(e.target.value as "Local" | "Export")}>
              <option value="Export">{tr("export")}</option>
              <option value="Local">{tr("local")}</option>
            </Select>
          </Field>
          <div className="form-actions">
            <Button type="button" variant="ghost" onClick={() => setShowNew(false)}>{tr("cancel")}</Button>
            <Button type="button" onClick={() => void addCustomer()} disabled={busy}>{tr("save")}</Button>
          </div>
        </div>
      ) : null}
      <Field label={tr("containerNo")}><Input name="containerNo" required /></Field>
      <Field label={tr("container")}><Input name="containerType" placeholder="20'" /></Field>
      <Field label={tr("sealNo")}><Input name="sealNo" /></Field>
      <Field label={tr("booking")}><Input name="booking" /></Field>
      <Field label={tr("vesselBl")}><Input name="vesselBl" /></Field>
      <Field label={tr("sourceBags")}>
        <Select value={sourceKg} onChange={(e) => setSourceKg(e.target.value)}>
          {yardTypes.map((b) => (
            <option key={b.id} value={b.weight_kg}>
              {locName(lang, b)} · {weightLabel(b.weight_kg, "kg", tr("kg"), tr("ton"))}
            </option>
          ))}
        </Select>
      </Field>
      <div className="span-all">
        <PackGrid lines={lines} setLines={setLines} showPrice={false} />
      </div>
      {preview ? (
        <p className="span-all text-sm text-ink-soft">
          {tr("willTake")} {preview.yardBags} × {weightLabel(preview.sourceKg, "kg", tr("kg"), tr("ton"))}
          {" "}({weightLabel(preview.yardKg ?? preview.netKg, "kg", tr("kg"), tr("ton"))}) {tr("fromCharcoalBags")}
          {" · "}{tr("packedGood")} {weightLabel(preview.netKg, "kg", tr("kg"), tr("ton"))}
          {" · "}{tr("dustPlus")} {weightLabel(preview.dustKg ?? preview.dustBags, "kg", tr("kg"), tr("ton"))}
          {preview.short ? <span className="ms-2 text-danger">{tr("yardShort")}</span> : null}
        </p>
      ) : null}
      <Field label={tr("laborNotes")}><Input name="laborNotes" /></Field>
      <div className="form-actions">
        <Button type="submit" disabled={busy || !(customerId > 0)}>{tr("confirm")}</Button>
      </div>
    </form>
  );
}

function PackGrid({
  lines,
  setLines,
  showPrice,
}: {
  lines: PackDraft[];
  setLines: (n: PackDraft[]) => void;
  showPrice: boolean;
}) {
  const { tr, boot } = usePlant();
  const packSizes = boot?.packSizes ?? [];
  return (
    <div className="form-stack">
      <p className="text-sm font-medium">{tr("pack")}</p>
      {lines.map((line, i) => (
        <div key={i} className="form-grid">
          <Field label={tr("packSize")}>
            <Select
              value={line.custom ? "custom" : line.packSizeKg}
              onChange={(e) => {
                const next = [...lines];
                if (e.target.value === "custom") {
                  next[i] = { ...line, custom: true };
                } else {
                  next[i] = { ...line, packSizeKg: e.target.value, custom: false };
                }
                setLines(next);
              }}
            >
              {packSizes.map((p) => (
                <option key={p.id} value={p.kg}>{weightLabel(p.kg, "kg", tr("kg"), tr("ton"))}</option>
              ))}
              <option value="custom">{tr("customSize")}</option>
            </Select>
          </Field>
          {line.custom ? (
            <Field label={tr("customSize")}>
              <Input
                value={line.packSizeKg}
                onChange={(e) => {
                  const next = [...lines];
                  next[i] = { ...line, packSizeKg: e.target.value };
                  setLines(next);
                }}
                inputMode="decimal"
              />
            </Field>
          ) : null}
          <Field label={tr("bags")}>
            <Input
              value={line.bags}
              onChange={(e) => {
                const next = [...lines];
                next[i] = { ...line, bags: e.target.value };
                setLines(next);
              }}
              inputMode="numeric"
            />
          </Field>
          {showPrice ? (
            <Field label={tr("unitPrice")}>
              <Input
                value={line.unitPrice}
                onChange={(e) => {
                  const next = [...lines];
                  next[i] = { ...line, unitPrice: e.target.value };
                  setLines(next);
                }}
                inputMode="decimal"
              />
            </Field>
          ) : null}
          <p className="text-sm text-ink-soft">
            {tr("netKg")}: <WeightPair kg={Number(line.bags || 0) * Number(line.packSizeKg || 0)} kgLabel={tr("kg")} tonLabel={tr("ton")} />
          </p>
        </div>
      ))}
      <Button
        type="button"
        variant="ghost"
        onClick={() =>
          setLines([
            ...lines,
            { packSizeKg: packSizes[0]?.kg ?? "20.000", bags: "1", unitPrice: "0.00", custom: false },
          ])
        }
      >
        {tr("addLine")}
      </Button>
    </div>
  );
}

function packLines(lines: PackDraft[]) {
  return lines
    .map((l) => ({
      packSizeKg: l.packSizeKg,
      bags: Number(l.bags),
      unitPrice: l.unitPrice || "0.00",
    }))
    .filter((l) => Number.isFinite(l.bags) && l.bags > 0 && Number(l.packSizeKg) > 0);
}

function useYardPreview(sourceKg: string, lines: PackDraft[]) {
  const { boot } = usePlant();
  const rate = String((boot?.company as { sift_percent?: string } | null)?.sift_percent ?? "15.00");
  const packed = packLines(lines);
  const packedKey = packed.map((l) => `${l.packSizeKg}:${l.bags}`).join("|");
  const local = useMemo(() => {
    if (!packed.length) return null;
    try {
      const plan = planPack({ lines: packed, sourceBagWeightKg: sourceKg, siftPercent: rate });
      return {
        netKg: Number(plan.netKgText),
        yardBags: plan.yardBags,
        dustBags: plan.dustBags,
        dustKg: plan.dustKgText,
        yardKg: plan.yardKgText,
        sourceKg: plan.sourceKgText,
        short: false,
      };
    } catch {
      return null;
    }
  }, [packedKey, sourceKg, rate]);
  const [server, setServer] = useState<Awaited<ReturnType<typeof getContainerPreview>> | null>(null);
  useEffect(() => {
    if (!packed.length) {
      setServer(null);
      return;
    }
    void getContainerPreview({ data: { sourceBagWeightKg: sourceKg, lines: packed } })
      .then(setServer)
      .catch(() => setServer(null));
  }, [packedKey, sourceKg]);
  if (server) {
    return {
      netKg: Number(server.netKg),
      yardBags: server.yardBags,
      dustBags: server.dustBags,
      dustKg: server.dustKg,
      yardKg: server.yardKg,
      sourceKg: server.sourceKg,
      short: Boolean(server.short),
    };
  }
  return local;
}

function ContainerSheet({
  doc,
  packOnly,
  onBack,
  onReload,
  printKind,
  setPrintKind,
}: {
  doc: NonNullable<Awaited<ReturnType<typeof getContainer>>>;
  packOnly: boolean;
  onBack: () => void;
  onReload: () => Promise<void>;
  printKind: "pack" | "invoice" | null;
  setPrintKind: (k: "pack" | "invoice" | null) => void;
}) {
  const { tr, allow, boot, role } = usePlant();
  const ship = doc.ship!;
  const preparing = ship.status === "Preparing";
  const headerEdit = preparing || (ship.status === "Shipped" && role === "Admin");
  const [lines, setLines] = useState<PackDraft[]>(() =>
    doc.packs.map((p) => ({
      packSizeKg: p.pack_size_kg,
      bags: String(p.bags),
      unitPrice: p.unit_price ?? "0.00",
      custom: !(boot?.packSizes ?? []).some((s) => Number(s.kg) === Number(p.pack_size_kg)),
    })),
  );
  const [laborNotes, setLaborNotes] = useState(ship.labor_notes ?? "");
  const [sealNo, setSealNo] = useState(ship.seal_no ?? "");
  const [booking, setBooking] = useState(ship.booking_ref ?? "");
  const [vesselBl, setVesselBl] = useState(ship.vessel_bl ?? "");
  const [containerNo, setContainerNo] = useState(ship.container_number ?? "");
  const [busy, setBusy] = useState(false);
  const preview = useYardPreview(ship.source_bag_weight_kg, lines);
  const tare = Number(doc.company?.default_bag_tare_kg ?? 0.3);
  const packed = packLines(lines);
  const packBags = packed.reduce((s, l) => s + l.bags, 0);
  const netKg = packed.reduce((s, l) => s + l.bags * Number(l.packSizeKg), 0);
  const grossKg = netKg + packBags * tare;
  const invoiced = Boolean(ship.invoice_date);
  const paid = parseCents(ship.amount_paid ?? "0");
  const total = parseCents(ship.revenue_egp ?? "0");
  const remaining = total - paid;

  useEffect(() => {
    setLines(
      doc.packs.map((p) => ({
        packSizeKg: p.pack_size_kg,
        bags: String(p.bags),
        unitPrice: p.unit_price ?? "0.00",
        custom: !(boot?.packSizes ?? []).some((s) => Number(s.kg) === Number(p.pack_size_kg)),
      })),
    );
    setLaborNotes(ship.labor_notes ?? "");
    setSealNo(ship.seal_no ?? "");
    setBooking(ship.booking_ref ?? "");
    setVesselBl(ship.vessel_bl ?? "");
    setContainerNo(ship.container_number ?? "");
  }, [doc.packs, ship.id]);

  async function saveDraft(silent = false) {
    const packedLines = packLines(lines);
    if (!packedLines.length) {
      toast.error(tr("required"));
      return false;
    }
    setBusy(true);
    try {
      await saveContainerLines({
        data: {
          shipmentId: ship.id,
          lines: packedLines,
          laborNotes,
          sealNo,
          booking,
          vesselBl,
          containerNo,
        },
      });
      if (!silent) toast.success(tr("success"));
      await onReload();
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Error");
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (printKind) {
    return (
      <PrintDocs
        doc={doc}
        kind={printKind}
        onClose={() => setPrintKind(null)}
      />
    );
  }

  return (
    <PageStack>
      <PageHead
        title={`${tr("container")} ${ship.container_number}`}
        sub={`${ship.customer} · ${preparing ? tr("preparing") : tr("shipped")}`}
      >
        <Button variant="ghost" onClick={onBack}>{tr("cancel")}</Button>
        {ship.status === "Shipped" ? (
          <>
            <Button variant="ghost" onClick={() => setPrintKind("pack")}>{tr("packingList")}</Button>
            <Button variant="ghost" onClick={() => setPrintKind("invoice")}>{tr("commercialInvoice")}</Button>
          </>
        ) : null}
      </PageHead>

      <Card>
        <div className="form-grid">
          <Field label={tr("containerNo")}>
            <Input value={containerNo} onChange={(e) => setContainerNo(e.target.value)} disabled={!headerEdit} />
          </Field>
          <Field label={tr("sealNo")}>
            <Input value={sealNo} onChange={(e) => setSealNo(e.target.value)} disabled={!headerEdit} />
          </Field>
          <Field label={tr("booking")}>
            <Input value={booking} onChange={(e) => setBooking(e.target.value)} disabled={!headerEdit} />
          </Field>
          <Field label={tr("vesselBl")}>
            <Input value={vesselBl} onChange={(e) => setVesselBl(e.target.value)} disabled={!headerEdit} />
          </Field>
          <Field label={tr("sourceBags")}>
            <p className="min-h-11 content-center text-sm">
              <WeightPair kg={ship.source_bag_weight_kg} kgLabel={tr("kg")} tonLabel={tr("ton")} />
            </p>
          </Field>
          <Field label={tr("packedDate")}>
            <p className="min-h-11 content-center text-sm">{ship.doc_date}</p>
          </Field>
        </div>
        {headerEdit && !preparing ? (
          <div className="form-actions mt-4">
            <Button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await saveContainerHeader({
                    data: { shipmentId: ship.id, containerNo, sealNo, booking, vesselBl, laborNotes },
                  });
                  toast.success(tr("success"));
                  await onReload();
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : "Error");
                } finally {
                  setBusy(false);
                }
              }}
            >
              {tr("save")}
            </Button>
          </div>
        ) : null}
      </Card>

      <Card>
        <PackGrid lines={lines} setLines={setLines} showPrice={!packOnly && allow("seeMoney") && preparing} />
        <dl className="mt-4 max-w-sm text-sm">
          <div className="split-row py-1">
            <dt className="text-ink-soft">{tr("bags")}</dt>
            <dd className="tabular">{packBags}</dd>
          </div>
          <div className="split-row py-1">
            <dt className="text-ink-soft">{tr("netKg")}</dt>
            <dd><WeightPair kg={netKg} kgLabel={tr("kg")} tonLabel={tr("ton")} /></dd>
          </div>
          <div className="split-row py-1">
            <dt className="text-ink-soft">{tr("grossKg")}</dt>
            <dd><WeightPair kg={grossKg} kgLabel={tr("kg")} tonLabel={tr("ton")} /></dd>
          </div>
        </dl>
        {preview ? (
          <p className="mt-3 text-sm text-ink-soft">
            {tr("yardPreview")}: {tr("willTake")} {preview.yardBags} × {weightLabel(preview.sourceKg, "kg", tr("kg"), tr("ton"))}
            {" "}({weightLabel(preview.yardKg ?? "", "kg", tr("kg"), tr("ton"))}) {tr("fromCharcoalBags")}
            {" · "}{tr("packedGood")} {weightLabel(preview.netKg, "kg", tr("kg"), tr("ton"))}
            {" · "}{tr("dustPlus")} {weightLabel(preview.dustKg ?? preview.dustBags, "kg", tr("kg"), tr("ton"))}
            {preview.short ? <span className="ms-2 text-danger">{tr("yardShort")}</span> : null}
          </p>
        ) : null}
        <Field label={tr("laborNotes")}>
          <Input value={laborNotes} onChange={(e) => setLaborNotes(e.target.value)} disabled={!preparing} />
        </Field>
        {preparing ? (
          <div className="form-actions mt-4">
            <Button type="button" onClick={() => void saveDraft()} disabled={busy}>{tr("save")}</Button>
          </div>
        ) : null}
      </Card>

      {allow("expenses") && preparing ? (
        <Card>
          <h2 className="font-medium">{tr("otherCosts")}</h2>
          <CostTable costs={doc.costs} />
          <CostForm shipmentId={ship.id} onDone={onReload} />
        </Card>
      ) : allow("seeMoney") && doc.costs.length ? (
        <Card>
          <h2 className="font-medium">{tr("otherCosts")}</h2>
          <CostTable costs={doc.costs} />
        </Card>
      ) : null}

      {allow("seeProfit") && ship.status === "Shipped" ? (
        <Card>
          <p className="text-sm text-ink-soft">
            Margin: <Money
              value={
                ship.revenue_egp != null && ship.product_cogs != null && ship.logistics_cogs != null
                  ? formatCents(
                      parseCents(ship.revenue_egp) -
                        parseCents(ship.product_cogs) -
                        parseCents(ship.logistics_cogs),
                    )
                  : null
              }
            />
          </p>
        </Card>
      ) : null}

      {preparing && !packOnly ? (
        <Card>
          <div className="form-actions" style={{ justifyContent: "start" }}>
            <Button
              disabled={busy || Boolean(preview?.short)}
              onClick={async () => {
                setBusy(true);
                try {
                  const ok = await saveDraft(true);
                  if (!ok) return;
                  await saveShipContainer({
                    data: { shipmentId: ship.id, shipDate: todayISO() },
                  });
                  toast.success(tr("success"));
                  await onReload();
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : "Error");
                } finally {
                  setBusy(false);
                }
              }}
            >
              {tr("shipNow")}
            </Button>
          </div>
        </Card>
      ) : null}

      {!packOnly && allow("seeMoney") && ship.status === "Shipped" ? (
        <Card>
          <h2 className="font-medium">{tr("invoice")}</h2>
          {!invoiced ? (
            <InvoiceForm shipmentId={ship.id} onDone={onReload} />
          ) : (
            <>
              <dl className="mt-3 max-w-sm text-sm">
                <div className="split-row py-1">
                  <dt className="text-ink-soft">{tr("totalDue")}</dt>
                  <dd><Money value={formatCents(total)} /></dd>
                </div>
                <div className="split-row py-1">
                  <dt className="text-ink-soft">{tr("amountPaid")}</dt>
                  <dd><Money value={formatCents(paid)} /></dd>
                </div>
                <div className="split-row py-1 font-medium">
                  <dt>{tr("balanceDue")}</dt>
                  <dd><Money value={formatCents(remaining)} /></dd>
                </div>
              </dl>
              <table className="mt-4 w-full text-sm">
                <thead className="text-start text-ink-faint">
                  <tr>
                    <th>{tr("docDate")}</th>
                    <th>{tr("amount")}</th>
                    <th>{tr("wallet")}</th>
                    <th>{tr("memo")}</th>
                  </tr>
                </thead>
                <tbody>
                  {doc.payments.map((p) => (
                    <tr key={p.id} className="border-t border-line">
                      <td>{p.doc_date}</td>
                      <td><Money value={p.amount} /></td>
                      <td>{p.wallet === "Bank" ? tr("bank") : tr("vault")}</td>
                      <td className="text-ink-soft">{p.notes}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {remaining > 0n ? (
                <ExportPayForm shipmentId={ship.id} remaining={formatCents(remaining)} onDone={onReload} />
              ) : null}
            </>
          )}
        </Card>
      ) : null}

      {allow("reopen") && ship.status === "Shipped" && paid <= 0n ? (
        <Card>
          <Button
            variant="danger"
            onClick={async () => {
              try {
                await saveReverseContainer({ data: { shipmentId: ship.id, docDate: todayISO() } });
                toast.success(tr("success"));
                await onReload();
              } catch (err) {
                toast.error(err instanceof Error ? err.message : "Error");
              }
            }}
          >
            {tr("unship")}
          </Button>
        </Card>
      ) : null}

      <FileTray doc={doc} onReload={onReload} packOnly={packOnly} />

      {allow("export") && ship.status !== "Void" ? (
        <Card>
          <Button
            variant="danger"
            onClick={async () => {
              const msg = tr("confirmDeleteContainer").replace("{no}", ship.container_number);
              if (!confirmAction(msg)) return;
              const reverseCosts = role === "Admin" && confirmAction(tr("reverseCosts"));
              const writeOff = paid > 0n && role === "Admin" && confirmAction(tr("writeOffPayments"));
              try {
                const r = await saveDeleteContainer({
                  data: {
                    shipmentId: ship.id,
                    docDate: todayISO(),
                    reverseCosts: Boolean(reverseCosts),
                    writeOff: Boolean(writeOff),
                  },
                });
                toast.success(tr("success"));
                if (r && "deleted" in r && r.deleted) onBack();
                else await onReload();
              } catch (err) {
                toast.error(err instanceof Error ? err.message : "Error");
              }
            }}
          >
            {tr("deleteContainer")}
          </Button>
        </Card>
      ) : null}
    </PageStack>
  );
}

function FileTray({
  doc,
  onReload,
  packOnly,
}: {
  doc: NonNullable<Awaited<ReturnType<typeof getContainer>>>;
  onReload: () => Promise<void>;
  packOnly: boolean;
}) {
  const { tr, role } = usePlant();
  const ship = doc.ship!;
  const files = doc.files ?? [];
  const [fileType, setFileType] = useState<ContainerFileType>("CommercialInvoice");
  const [busy, setBusy] = useState(false);
  if (ship.status === "Void") return null;
  const canDelete = role === "Admin" || role === "Accountant";
  function typeLabel(t: string) {
    const map: Record<string, DictKey> = {
      CommercialInvoice: "commercialInvoiceFile",
      PackingList: "packingListFile",
      ShippingRequest: "shippingRequestFile",
      BillOfLading: "billOfLading",
      Other: "other",
    };
    return tr(map[t] ?? "other");
  }
  return (
    <Card>
      <h2 className="font-medium">{tr("containerFiles")}</h2>
      {files.length ? (
        <table className="mt-3 w-full text-sm">
          <thead className="text-start text-ink-faint">
            <tr>
              <th>{tr("fileType")}</th>
              <th>{tr("name")}</th>
              <th>{tr("docDate")}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {files.map((f) => (
              <tr key={f.id} className="border-t border-line">
                <td><Badge>{typeLabel(f.file_type)}</Badge></td>
                <td>{f.original_name}</td>
                <td>{String(f.uploaded_at).slice(0, 16).replace("T", " ")}</td>
                <td className="text-end">
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={async () => {
                      const d = await getContainerFile({ data: { fileId: f.id } });
                      const a = document.createElement("a");
                      a.href = `data:${d.mime};base64,${d.base64}`;
                      a.download = d.name;
                      a.click();
                    }}
                  >
                    {tr("download")}
                  </Button>
                  {canDelete ? (
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={async () => {
                        await saveDeleteContainerFile({ data: { fileId: f.id } });
                        await onReload();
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
      {!packOnly ? (
        <div className="form-grid mt-4">
          <Field label={tr("fileType")}>
            <Select value={fileType} onChange={(e) => setFileType(e.target.value as ContainerFileType)}>
              {CONTAINER_FILE_TYPES.map((t) => (
                <option key={t} value={t}>{typeLabel(t)}</option>
              ))}
            </Select>
          </Field>
          <Field label={tr("uploadFile")}>
            <input
              type="file"
              accept="application/pdf,image/jpeg,image/png,image/webp"
              disabled={busy}
              onChange={async (e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (!file) return;
                setBusy(true);
                try {
                  const buf = await file.arrayBuffer();
                  const bytes = new Uint8Array(buf);
                  let bin = "";
                  for (const b of bytes) bin += String.fromCharCode(b);
                  const base64 = btoa(bin);
                  await saveContainerFile({
                    data: {
                      shipmentId: ship.id,
                      fileType,
                      originalName: file.name,
                      mime: file.type || "application/pdf",
                      base64,
                    },
                  });
                  toast.success(tr("success"));
                  await onReload();
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : "Error");
                } finally {
                  setBusy(false);
                }
              }}
            />
          </Field>
        </div>
      ) : null}
    </Card>
  );
}

function CostTable({ costs }: { costs: { id: number; kind: string; doc_date: string; amount: string; notes: string }[] }) {
  const { tr } = usePlant();
  if (!costs.length) return null;
  return (
    <table className="mt-3 w-full text-sm">
      <thead className="text-start text-ink-faint">
        <tr>
          <th>{tr("docDate")}</th>
          <th>{tr("category")}</th>
          <th>{tr("amount")}</th>
          <th>{tr("notes")}</th>
        </tr>
      </thead>
      <tbody>
        {costs.map((c) => (
          <tr key={c.id} className="border-t border-line">
            <td>{c.doc_date}</td>
            <td>{kindLabel(tr, c.kind)}</td>
            <td><Money value={c.amount} /></td>
            <td className="text-ink-soft">{c.notes}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function CostForm({ shipmentId, onDone }: { shipmentId: number; onDone: () => Promise<void> }) {
  const { tr, boot } = usePlant();
  const [kind, setKind] = useState<ContainerCostKind>("Labor");
  const [amount, setAmount] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="form-grid mt-4 border-t border-line pt-5"
      onSubmit={async (e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        setBusy(true);
        try {
          await saveContainerCost({
            data: {
              shipmentId,
              kind,
              docDate: String(fd.get("docDate")),
              amount,
              paymentMethod: String(fd.get("paymentMethod")) as "CashVault" | "Bank" | "CreditOnAccount",
              supplierId: fd.get("supplierId") ? Number(fd.get("supplierId")) : null,
              notes,
              clientNonce: nonce(),
            },
          });
          toast.success(tr("success"));
          setAmount("");
          setNotes("");
          await onDone();
        } catch (err) {
          toast.error(err instanceof Error ? err.message : "Error");
        } finally {
          setBusy(false);
        }
      }}
    >
      <Field label={tr("docDate")}><DateInput name="docDate" defaultValue={todayISO()} /></Field>
      <Field label={tr("category")}>
        <Select value={kind} onChange={(e) => setKind(e.target.value as ContainerCostKind)}>
          {CONTAINER_COST_KINDS.map((k) => (
            <option key={k} value={k}>{kindLabel(tr, k)}</option>
          ))}
        </Select>
      </Field>
      <Field label={tr("amount")}>
        <Input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" />
      </Field>
      <Field label={tr("paymentMethod")}>
        <Select name="paymentMethod" defaultValue="CashVault">
          <option value="CashVault">{tr("cashVault")}</option>
          <option value="Bank">{tr("bank")}</option>
          <option value="CreditOnAccount">{tr("credit")}</option>
        </Select>
      </Field>
      <Field label={tr("supplier")}>
        <Select name="supplierId" defaultValue="">
          <option value="">—</option>
          {(boot?.suppliers ?? []).map((s) => (
            <option key={s.id} value={s.id}>{s.name}</option>
          ))}
        </Select>
      </Field>
      <Field label={kind === "Other" ? tr("memo") : tr("notes")}>
        <Input value={notes} onChange={(e) => setNotes(e.target.value)} required={kind === "Other"} />
      </Field>
      <div className="form-actions"><Button type="submit" disabled={busy}>{tr("confirm")}</Button></div>
    </form>
  );
}

function InvoiceForm({ shipmentId, onDone }: { shipmentId: number; onDone: () => Promise<void> }) {
  const { tr } = usePlant();
  const [pricePerTon, setPricePerTon] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="form-grid mt-3"
      onSubmit={async (e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        setBusy(true);
        try {
          await saveContainerInvoice({
            data: {
              shipmentId,
              invoiceDate: String(fd.get("invoiceDate")),
              pricePerTon: pricePerTon.trim() ? pricePerTon : null,
            },
          });
          toast.success(tr("success"));
          await onDone();
        } catch (err) {
          toast.error(err instanceof Error ? err.message : "Error");
        } finally {
          setBusy(false);
        }
      }}
    >
      <Field label={tr("docDate")}><DateInput name="invoiceDate" defaultValue={todayISO()} /></Field>
      <Field label={tr("pricePerTon")}>
        <Input value={pricePerTon} onChange={(e) => setPricePerTon(e.target.value)} inputMode="decimal" />
      </Field>
      <div className="form-actions"><Button type="submit" disabled={busy}>{tr("issueInvoice")}</Button></div>
    </form>
  );
}

function ExportPayForm({
  shipmentId,
  remaining,
  onDone,
}: {
  shipmentId: number;
  remaining: string;
  onDone: () => Promise<void>;
}) {
  const { tr } = usePlant();
  const [amount, setAmount] = useState(remaining);
  const [busy, setBusy] = useState(false);
  useEffect(() => setAmount(remaining), [remaining]);
  return (
    <form
      className="form-grid mt-4 border-t border-line pt-5"
      onSubmit={async (e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        setBusy(true);
        try {
          await saveExportPayment({
            data: {
              shipmentId,
              docDate: String(fd.get("docDate")),
              amount,
              wallet: String(fd.get("wallet")) as "Vault" | "Bank",
              notes: String(fd.get("notes") ?? ""),
              clientNonce: nonce(),
            },
          });
          toast.success(tr("success"));
          await onDone();
        } catch (err) {
          toast.error(err instanceof Error ? err.message : "Error");
        } finally {
          setBusy(false);
        }
      }}
    >
      <Field label={tr("docDate")}><DateInput name="docDate" defaultValue={todayISO()} /></Field>
      <Field label={tr("amount")}>
        <Input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" />
      </Field>
      <Field label={tr("wallet")}>
        <Select name="wallet" defaultValue="Vault">
          <option value="Vault">{tr("vault")}</option>
          <option value="Bank">{tr("bank")}</option>
        </Select>
      </Field>
      <Field label={tr("memo")}><Input name="notes" /></Field>
      <div className="form-actions"><Button type="submit" disabled={busy}>{tr("addPayment")}</Button></div>
    </form>
  );
}

function PrintDocs({
  doc,
  kind,
  onClose,
}: {
  doc: NonNullable<Awaited<ReturnType<typeof getContainer>>>;
  kind: "pack" | "invoice";
  onClose: () => void;
}) {
  const { tr } = usePlant();
  const company = doc.company;
  const ship = doc.ship;
  if (!company || !ship) return null;
  const tare = Number(company.default_bag_tare_kg ?? 0.3);
  const slogan = company.slogan_en;
  const paid = parseCents(ship.amount_paid ?? "0");
  const due = parseCents(ship.revenue_egp ?? "0");
  const balance = due - paid;
  return (
    <Card className="print-sheet">
      <div className="flex justify-between gap-4">
        <div>
          <p className="font-display text-2xl">{company.legal_name}</p>
          {slogan ? <p className="text-sm text-ink-soft">{slogan}</p> : null}
          <p className="mt-1 text-sm text-ink-soft">{company.address}</p>
        </div>
        <div className="page-actions print:hidden">
          <Button variant="ghost" onClick={() => window.print()}>{tr("printPdf")}</Button>
          <Button variant="ghost" onClick={onClose}>{tr("cancel")}</Button>
        </div>
      </div>
      <h2 className="mt-5 font-display text-xl">{kind === "pack" ? tr("packingList") : tr("commercialInvoice")}</h2>
      <p className="mt-2 text-sm">{tr("customer")}: {ship.customer} {ship.customer_phone}</p>
      <p className="text-sm">{tr("container")}: {ship.container_number} {ship.container_type} · {tr("sealNo")}: {ship.seal_no}</p>
      <p className="text-sm">{tr("vesselBl")}: {ship.vessel_bl} · {tr("booking")}: {ship.booking_ref}</p>
      <p className="text-sm">{tr("shipDate")}: {ship.ship_date ?? "—"}</p>
      <table className="mt-4 w-full text-sm">
        <thead className="text-start text-ink-faint">
          <tr>
            <th>{tr("packSize")}</th>
            <th>{tr("bags")}</th>
            <th>{tr("netKg")}</th>
            <th>{tr("grossKg")}</th>
            {kind === "invoice" ? <th>{tr("unitPrice")}</th> : null}
            {kind === "invoice" ? <th>{tr("lineTotal")}</th> : null}
          </tr>
        </thead>
        <tbody>
          {doc.packs.map((p) => {
            const net = Number(p.line_net_kg);
            const gross = net + p.bags * tare;
            const lineTotal = bagsTimesPrice(p.bags, parseCents(p.unit_price ?? "0"));
            return (
              <tr key={p.id} className="border-t border-line">
                <td><WeightPair kg={p.pack_size_kg} kgLabel={tr("kg")} tonLabel={tr("ton")} /></td>
                <td className="tabular">{p.bags}</td>
                <td><WeightPair kg={net} kgLabel={tr("kg")} tonLabel={tr("ton")} /></td>
                <td><WeightPair kg={gross} kgLabel={tr("kg")} tonLabel={tr("ton")} /></td>
                {kind === "invoice" ? <td><Money value={p.unit_price} /></td> : null}
                {kind === "invoice" ? <td><Money value={formatCents(lineTotal)} /></td> : null}
              </tr>
            );
          })}
        </tbody>
      </table>
      {kind === "invoice" ? (
        <dl className="mt-4 max-w-sm text-sm">
          <div className="split-row py-1">
            <dt className="text-ink-soft">{tr("totalDue")}</dt>
            <dd><Money value={formatCents(due)} /></dd>
          </div>
          <div className="split-row py-1">
            <dt className="text-ink-soft">{tr("amountPaid")}</dt>
            <dd><Money value={formatCents(paid)} /></dd>
          </div>
          <div className="split-row py-1 font-medium">
            <dt>{tr("balanceDue")}</dt>
            <dd><Money value={formatCents(balance)} /></dd>
          </div>
        </dl>
      ) : null}
    </Card>
  );
}
