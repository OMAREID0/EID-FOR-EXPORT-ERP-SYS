import { AppShell } from "@/components/shell";
import { usePlant } from "@/components/plant-state";
import { Button, Card, DateInput, EmptyState, Field, Input, Modal, Money, PageHead, PageStack, Select, WeightPair, todayISO } from "@/components/ui";
import { getShipmentDoc, listExport, saveShipment } from "@/lib/plant/api";
import { locName } from "@/lib/plant/i18n";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";

export const Route = createFileRoute("/export")({ component: Page });

function Page() {
  return (
    <AppShell>
      <Inner />
    </AppShell>
  );
}

function Inner() {
  const { tr, boot, allow, lang } = usePlant();
  const [rows, setRows] = useState<Awaited<ReturnType<typeof listExport>>>([]);
  const [open, setOpen] = useState(false);
  const [doc, setDoc] = useState<Awaited<ReturnType<typeof getShipmentDoc>> | null>(null);
  const bagTypes = boot?.bagTypes ?? [];
  const [bagTypeId, setBagTypeId] = useState<number>(bagTypes[0]?.id ?? 0);
  const selectedBag = bagTypes.find((b) => b.id === bagTypeId) ?? bagTypes[0];

  async function load() {
    setRows(await listExport());
  }
  useEffect(() => {
    void load().catch((e) => toast.error(String(e.message ?? e)));
  }, []);

  return (
    <PageStack>
      <PageHead title={tr("export")}>
        <Button onClick={() => setOpen(true)}>{tr("addShipment")}</Button>
      </PageHead>
      {!rows.length ? (
        <EmptyState
          text={tr("emptyExport")}
          action={<Button onClick={() => setOpen(true)}>{tr("addShipment")}</Button>}
        />
      ) : (
      <Card className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-start text-ink-faint">
            <tr>
              <th>{tr("docDate")}</th>
              <th>{tr("customer")}</th>
              <th>{tr("revenue")}</th>
              {allow("seeProfit") ? <th>Margin</th> : null}
              <th></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id as number} className="border-t border-line">
                <td>{String(r.doc_date).slice(0, 10)}</td>
                <td>{String(r.customer)}</td>
                <td><Money value={String(r.revenue_egp)} /></td>
                {allow("seeProfit") ? <td><Money value={String(r.margin ?? "—")} /></td> : null}
                <td className="text-end align-middle">
                  <Button
                    variant="ghost"
                    className="my-2 min-h-11 px-4"
                    onClick={async () => {
                      setDoc(await getShipmentDoc({ data: { id: r.id as number } }));
                    }}
                  >
                    {tr("printPdf")}
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      )}
      {doc ? <PrintBlock doc={doc} onClose={() => setDoc(null)} /> : null}
      <Modal open={open} onOpenChange={setOpen} title={tr("shipment")}>
        <form
          className="form-grid"
          onSubmit={async (e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            try {
              await saveShipment({
                data: {
                  customerId: Number(fd.get("customerId")),
                  docDate: String(fd.get("docDate")),
                  containerType: String(fd.get("containerType")),
                  containerNumber: String(fd.get("containerNumber")),
                  loadingPort: String(fd.get("loadingPort")),
                  dischargePort: String(fd.get("dischargePort")),
                  bookingRef: String(fd.get("bookingRef")),
                  incoterm: String(fd.get("incoterm")),
                  currencyUsd: String(fd.get("usd") || "") || null,
                  revenueEgp: String(fd.get("revenueEgp")),
                  notes: "",
                  loads: [
                    {
                      gradeId: Number(fd.get("gradeId")),
                      bagWeightKg: String(selectedBag?.weight_kg ?? fd.get("bagWeightKg") ?? "20.000"),
                      bags: Number(fd.get("bags")),
                    },
                  ],
                  costs: fd.get("shipCost")
                    ? [
                        {
                          kind: "Ocean",
                          amount: String(fd.get("shipCost")),
                          paymentMethod: "CashVault",
                          docDate: String(fd.get("docDate")),
                        },
                      ]
                    : [],
                },
              });
              toast.success(tr("success"));
              setOpen(false);
              await load();
            } catch (err) {
              toast.error(err instanceof Error ? err.message : "Error");
            }
          }}
        >
          <Field label={tr("docDate")}><Input name="docDate" type="date" defaultValue={todayISO()} /></Field>
          <Field label={tr("customer")}>
            <Select name="customerId">{(boot?.customers ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
          </Field>
          <Field label={tr("container")}>
            <div className="form-stack">
              <Input name="containerNumber" />
              <Input name="containerType" placeholder="20'" />
            </div>
          </Field>
          <Field label="POL"><Input name="loadingPort" /></Field>
          <Field label="POD"><Input name="dischargePort" /></Field>
          <Field label={tr("incoterm")}><Input name="incoterm" defaultValue="FOB" /></Field>
          <Field label="Booking"><Input name="bookingRef" /></Field>
          <Field label="USD (info)"><Input name="usd" /></Field>
          <Field label={tr("revenue")}><Input name="revenueEgp" /></Field>
          <Field label={tr("grade")}>
            <Select name="gradeId">{(boot?.grades ?? []).map((g) => <option key={g.id} value={g.id}>{locName(lang, g)}</option>)}</Select>
          </Field>
          <Field label={tr("bagType")}>
            {bagTypes.length ? (
              <Select value={String(selectedBag?.id ?? "")} onChange={(e) => setBagTypeId(Number(e.target.value))}>
                {bagTypes.map((b) => (
                  <option key={b.id} value={b.id}>
                    {locName(lang, b)} · {b.weight_kg} {tr("kg")}
                  </option>
                ))}
              </Select>
            ) : (
              <Select name="bagWeightKg">{(boot?.bags ?? []).map((b) => <option key={b.id} value={String(b.kg)}>{String(b.kg)}</option>)}</Select>
            )}
          </Field>
          <Field label={tr("bags")}><Input name="bags" defaultValue="50" /></Field>
          <Field label="Ocean cost"><Input name="shipCost" /></Field>
          <div className="form-actions"><Button type="submit">{tr("confirm")}</Button></div>
        </form>
      </Modal>
    </PageStack>
  );
}

function PrintBlock({
  doc,
  onClose,
}: {
  doc: Awaited<ReturnType<typeof getShipmentDoc>>;
  onClose: () => void;
}) {
  const { tr, lang } = usePlant();
  const company = doc.company as { legal_name: string; slogan_en?: string; slogan_ar?: string; address: string; default_bag_tare_kg: string };
  const ship = doc.ship as Record<string, unknown>;
  const tare = Number(company.default_bag_tare_kg ?? 0.3);
  const slogan = lang === "ar" ? company.slogan_ar : company.slogan_en;
  return (
    <Card className="print:border-0 print:shadow-none">
      <div className="flex justify-between">
        <h2 className="font-display text-2xl">{tr("commercialInvoice")}</h2>
        <Button variant="ghost" onClick={() => window.print()}>{tr("printPdf")}</Button>
      </div>
      <p className="mt-2 text-sm">{company.legal_name}<br />{slogan ? <span className="text-ink-soft">{slogan}<br /></span> : null}{company.address}</p>
      <p className="mt-2 text-sm">{tr("customer")}: {String(ship.customer)}</p>
      <p className="text-sm">{tr("container")}: {String(ship.container_number)} {String(ship.container_type)}</p>
      <p className="text-sm">{tr("incoterm")}: {String(ship.incoterm)}</p>
      <table className="mt-3 w-full text-sm">
        <thead className="text-start text-ink-faint">
          <tr>
            <th>{tr("grade")}</th>
            <th>{tr("bags")}</th>
            <th>{tr("netKg")}</th>
            <th>{tr("grossKg")}</th>
          </tr>
        </thead>
        <tbody>
          {(doc.loads as { grade: string; grade_ar?: string; bag_weight_kg: string; bags: number }[]).map((l, i) => {
            const net = l.bags * Number(l.bag_weight_kg);
            const gross = net + l.bags * tare;
            return (
              <tr key={i} className="border-t border-line">
                <td>{lang === "ar" ? (l.grade_ar ?? l.grade) : l.grade} · <WeightPair kg={l.bag_weight_kg} kgLabel={tr("kg")} tonLabel={tr("ton")} /></td>
                <td>{l.bags}</td>
                <td className="tabular"><WeightPair kg={net} kgLabel={tr("kg")} tonLabel={tr("ton")} /></td>
                <td className="tabular"><WeightPair kg={gross} kgLabel={tr("kg")} tonLabel={tr("ton")} /></td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="mt-3 font-medium">{tr("revenue")}: <Money value={String(ship.revenue_egp)} /></p>
      <Button className="mt-3 print:hidden" variant="ghost" onClick={onClose}>{tr("cancel")}</Button>
    </Card>
  );
}
