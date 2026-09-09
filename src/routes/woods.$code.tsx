import { AppShell } from "@/components/shell";
import { usePlant } from "@/components/plant-state";
import { Button, Card, Modal, WeightPair } from "@/components/ui";
import { listWoodType } from "@/lib/plant/api";
import { locName } from "@/lib/plant/i18n";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { DeliveryForm } from "./wood";

export const Route = createFileRoute("/woods/$code")({ component: Page });

function Page() {
  return (
    <AppShell>
      <WoodTypeInner />
    </AppShell>
  );
}

function WoodTypeInner() {
  const { code } = Route.useParams();
  const { tr, lang, reload, allow } = usePlant();
  const [data, setData] = useState<Awaited<ReturnType<typeof listWoodType>> | null>(null);
  const [open, setOpen] = useState(false);

  async function load() {
    setData(await listWoodType({ data: { code } }));
  }
  useEffect(() => {
    void load().catch((e) => toast.error(String(e.message ?? e)));
  }, [code]);

  const type = data?.type;
  const title = type ? locName(lang, type) : code;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-sm text-ink-faint">
            <Link to="/wood" className="underline-offset-2 hover:underline">{tr("wood")}</Link>
          </p>
          <h1 className="mt-1 font-display text-3xl tracking-tight">{title}</h1>
        </div>
        {allow("wood") ? <Button onClick={() => setOpen(true)}>{tr("delivery")}</Button> : null}
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <Card>
          <p className="text-xs font-medium tracking-wide text-ink-faint uppercase">{tr("incoming")}</p>
          <p className="mt-2 font-display text-2xl">
            <WeightPair tons={data?.incoming_tons ?? "0"} kgLabel={tr("kg")} tonLabel={tr("ton")} />
          </p>
        </Card>
        <Card>
          <p className="text-xs font-medium tracking-wide text-ink-faint uppercase">{tr("remaining")}</p>
          <p className="mt-2 font-display text-2xl">
            <WeightPair tons={data?.remaining_tons ?? "0"} kgLabel={tr("kg")} tonLabel={tr("ton")} />
          </p>
        </Card>
      </div>

      <Card className="overflow-x-auto">
        <h2 className="mb-2 font-medium">{tr("woodInventory")}</h2>
        <table className="w-full text-sm">
          <thead className="text-left text-ink-faint">
            <tr>
              <th className="py-2">Lot</th>
              <th>{tr("docDate")}</th>
              <th>{tr("incoming")}</th>
              <th>{tr("remaining")}</th>
              {allow("seeCost") ? <th>{tr("unitPrice")}</th> : null}
            </tr>
          </thead>
          <tbody>
            {(data?.lots ?? []).map((l) => (
              <tr key={l.id} className="border-t border-line">
                <td className="py-2">{l.id}</td>
                <td>{String(l.doc_date).slice(0, 10)}</td>
                <td><WeightPair tons={l.tons_original} kgLabel={tr("kg")} tonLabel={tr("ton")} /></td>
                <td><WeightPair tons={l.tons_remaining} kgLabel={tr("kg")} tonLabel={tr("ton")} /></td>
                {allow("seeCost") ? <td className="tabular">{l.unit_cost ?? "—"}</td> : null}
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      <Card className="overflow-x-auto">
        <h2 className="mb-2 font-medium">{tr("delivery")}</h2>
        <table className="w-full text-sm">
          <thead className="text-left text-ink-faint">
            <tr>
              <th className="py-2">{tr("docDate")}</th>
              <th>{tr("supplier")}</th>
              <th>{tr("weight")}</th>
              <th>{tr("amount")}</th>
            </tr>
          </thead>
          <tbody>
            {(data?.deliveries ?? []).map((d) => (
              <tr key={d.id} className="border-t border-line">
                <td className="py-2">{String(d.doc_date).slice(0, 10)}</td>
                <td>{d.supplier}</td>
                <td><WeightPair tons={d.weight_tons} kgLabel={tr("kg")} tonLabel={tr("ton")} /></td>
                <td className="tabular">{d.total_amount}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      <Modal open={open} onOpenChange={setOpen} title={tr("delivery")}>
        {type ? (
          <DeliveryForm
            lockTypeId={type.id}
            onDone={async () => {
              setOpen(false);
              await load();
              await reload();
            }}
          />
        ) : null}
      </Modal>
    </div>
  );
}
