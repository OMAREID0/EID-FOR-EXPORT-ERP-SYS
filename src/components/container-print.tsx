/** Papers for the customer and customs. They are always in English, whatever language the screens use. */
import { usePlant } from "@/components/plant-state";
import { Button, Card } from "@/components/ui";
import type { getContainer } from "@/lib/plant/api";
import { bagsTimesPrice, displayMoney, formatCents, parseCents } from "@/lib/plant/decimal";

type Doc = NonNullable<Awaited<ReturnType<typeof getContainer>>>;

const kilos = (kg: number) => `${kg.toLocaleString("en-US", { maximumFractionDigits: 3 })} kg`;

export function PrintDocs({ doc, kind, onClose }: { doc: Doc; kind: "pack" | "invoice"; onClose: () => void }) {
  const { tr } = usePlant();
  const { company, ship, packs, invoice } = doc;
  if (!company) return null;
  const priced = kind === "invoice" && invoice != null;
  const byBag = priced && invoice.price_per_ton == null;
  const tare = Number(company.default_bag_tare_kg ?? 0);
  const bags = packs.reduce((sum, p) => sum + p.bags, 0);
  const net = packs.reduce((sum, p) => sum + Number(p.line_net_kg), 0);
  const facts: [string, string][] = [
    ["Customer", [ship.customer, ship.customer_phone].filter(Boolean).join(" · ")],
    ["Container", [ship.container_number, ship.container_type].filter(Boolean).join(" · ")],
    ["Seal no.", ship.seal_no],
    ["Vessel / B/L", ship.vessel_bl],
    ["Booking", ship.booking_ref],
    ["Loading port", ship.loading_port],
    ["Discharge port", ship.discharge_port],
    ["Terms", ship.incoterm],
    ["Shipping date", ship.ship_date ?? ""],
  ];
  if (priced) facts.unshift(["Invoice no.", String(invoice.paper_number)], ["Invoice date", invoice.paper_date]);
  return (
    <Card className="print-sheet">
      <div dir="ltr" lang="en">
        <div className="flex justify-between gap-4">
          <div>
            <p className="font-display text-2xl">{company.legal_name}</p>
            {company.slogan_en ? <p className="text-sm text-ink-soft">{company.slogan_en}</p> : null}
            <p className="mt-1 text-sm text-ink-soft">{[company.address, company.phones].filter(Boolean).join(" · ")}</p>
            {company.tax_id ? <p className="text-sm text-ink-soft">Tax ID: {company.tax_id}</p> : null}
          </div>
          <div className="page-actions print:hidden">
            <Button variant="ghost" onClick={() => window.print()}>{tr("printPdf")}</Button>
            <Button variant="ghost" onClick={onClose}>{tr("goBack")}</Button>
          </div>
        </div>
        <h2 className="mt-5 font-display text-xl">{kind === "pack" ? "Packing list" : "Commercial invoice"}</h2>
        <dl className="mt-3 grid gap-x-8 gap-y-1 text-sm sm:grid-cols-2">
          {facts.filter(([, value]) => value).map(([name, value]) => (
            <div key={name} className="flex gap-2">
              <dt className="text-ink-soft">{name}:</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        <table className="mt-4 w-full text-sm">
          <thead className="text-start text-ink-faint">
            <tr>
              <th>Goods</th>
              <th>Bag</th>
              <th>Bags</th>
              <th>Net weight</th>
              <th>Gross weight</th>
              {byBag ? <th>Price of a bag</th> : null}
              {byBag ? <th>Total</th> : null}
            </tr>
          </thead>
          <tbody>
            {packs.map((p) => (
              <tr key={p.id} className="border-t border-line">
                <td>{p.grade}</td>
                <td>{kilos(Number(p.pack_size_kg))}</td>
                <td className="tabular">{p.bags}</td>
                <td className="tabular">{kilos(Number(p.line_net_kg))}</td>
                <td className="tabular">{kilos(Number(p.line_net_kg) + p.bags * tare)}</td>
                {byBag ? <td className="tabular">{displayMoney(p.unit_price, invoice.currency)}</td> : null}
                {byBag ? (
                  <td className="tabular">
                    {displayMoney(formatCents(bagsTimesPrice(p.bags, parseCents(p.unit_price ?? "0"))), invoice.currency)}
                  </td>
                ) : null}
              </tr>
            ))}
            <tr className="border-t border-line font-medium">
              <td colSpan={2}>Total</td>
              <td className="tabular">{bags}</td>
              <td className="tabular">{kilos(net)}</td>
              <td className="tabular">{kilos(net + bags * tare)}</td>
              {byBag ? <td /> : null}
              {byBag ? <td className="tabular">{displayMoney(invoice.total_fc, invoice.currency)}</td> : null}
            </tr>
          </tbody>
        </table>
        {priced && !byBag ? (
          <p className="mt-4 text-sm">
            {displayMoney(invoice.price_per_ton, invoice.currency)} per ton ×{" "}
            {(net / 1000).toLocaleString("en-US", { maximumFractionDigits: 6 })} tons ={" "}
            <strong>{displayMoney(invoice.total_fc, invoice.currency)}</strong>
          </p>
        ) : null}
      </div>
    </Card>
  );
}
