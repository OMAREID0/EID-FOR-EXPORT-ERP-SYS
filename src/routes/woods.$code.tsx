import { AppShell } from "@/components/shell";
import { usePlant } from "@/components/plant-state";
import { Button, Card, CardGrid, Modal, Money, PageHead, PageStack, WeightPair } from "@/components/ui";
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
    <PageStack>
      <PageHead
        align="end"
        title={
          <div>
            <p className="text-sm text-ink-faint">
              <Link to="/wood" className="underline-offset-2 hover:underline">{tr("wood")}</Link>
            </p>
            <h1 className="mt-1 font-display text-3xl tracking-tight">{title}</h1>
          </div>
        }
      >
        {allow("wood") ? <Button onClick={() => setOpen(true)}>{tr("delivery")}</Button> : null}
      </PageHead>

      <CardGrid>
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
      </CardGrid>

      {(data?.buckets ?? []).some((b) => Number(b.remaining_tons) > 0) ? (
        <Card>
          <h2 className="mb-3 font-medium">{tr("agingBuckets")}</h2>
          <div className="flex flex-wrap gap-3">
            {(data?.buckets ?? []).map((b) => (
              <div key={b.id} className="min-w-28">
                <p className="text-xs font-medium tracking-wide text-ink-faint uppercase">{b.id} {tr("ageDays")}</p>
                <p className="mt-1 text-sm">
                  <WeightPair tons={b.remaining_tons} kgLabel={tr("kg")} tonLabel={tr("ton")} />
                </p>
              </div>
            ))}
          </div>
        </Card>
      ) : null}

      <Card className="overflow-x-auto">
        <h2 className="mb-3 font-medium">{tr("woodInventory")}</h2>
        <table className="w-full text-sm">
          <thead className="text-start text-ink-faint">
            <tr>
              <th>Lot</th>
              <th>{tr("cutDate")}</th>
              <th>{tr("currentAge")}</th>
              <th>{tr("docDate")}</th>
              <th>{tr("incoming")}</th>
              <th>{tr("remaining")}</th>
              {allow("seeCost") ? <th>{tr("costPerTon")}</th> : null}
            </tr>
          </thead>
          <tbody>
            {(data?.lots ?? []).map((l) => (
              <tr key={l.id} className="border-t border-line">
                <td>{l.id}{l.origin === "Count" ? ` · ${tr("foundWood")}` : l.age_assumed ? ` · ${tr("ageAssumed")}` : ""}</td>
                <td>{String(l.cut_date).slice(0, 10)}</td>
                <td>{l.age_label ?? "—"}</td>
                <td>{String(l.doc_date).slice(0, 10)}</td>
                <td><WeightPair tons={l.tons_original} kgLabel={tr("kg")} tonLabel={tr("ton")} /></td>
                <td><WeightPair tons={l.tons_remaining} kgLabel={tr("kg")} tonLabel={tr("ton")} /></td>
                {allow("seeCost") ? <td><Money value={l.cost_per_ton} /></td> : null}
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      <Card className="overflow-x-auto">
        <h2 className="mb-3 font-medium">{tr("delivery")}</h2>
        <table className="w-full text-sm">
          <thead className="text-start text-ink-faint">
            <tr>
              <th>{tr("docDate")}</th>
              <th>{tr("supplier")}</th>
              <th>{tr("weight")}</th>
              <th>{tr("amount")}</th>
              <th>{tr("unloadingCost")}</th>
            </tr>
          </thead>
          <tbody>
            {(data?.deliveries ?? []).map((d) => (
              <tr key={d.id} className="border-t border-line">
                <td>{String(d.doc_date).slice(0, 10)}</td>
                <td>{d.supplier}</td>
                <td><WeightPair tons={d.weight_tons} kgLabel={tr("kg")} tonLabel={tr("ton")} /></td>
                <td><Money value={d.total_amount} /></td>
                <td><Money value={d.unloading_cost} /></td>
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
    </PageStack>
  );
}
