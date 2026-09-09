import { AppShell } from "@/components/shell";
import { usePlant } from "@/components/plant-state";
import { Card, Money } from "@/components/ui";
import { listInventory } from "@/lib/plant/api";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";

export const Route = createFileRoute("/inventory")({ component: Page });

function Page() {
  return (
    <AppShell>
      <Inv />
    </AppShell>
  );
}

function Inv() {
  const { tr, allow } = usePlant();
  const [data, setData] = useState<Awaited<ReturnType<typeof listInventory>> | null>(null);
  useEffect(() => {
    void listInventory().then(setData).catch((e) => toast.error(String(e.message ?? e)));
  }, []);
  return (
    <div className="space-y-4">
      <h1 className="font-display text-3xl">{tr("inventory")}</h1>
      <Card className="overflow-x-auto">
        <h2 className="font-medium">{tr("woodOnHand")}</h2>
        <table className="mt-2 w-full text-sm">
          <thead className="text-left text-ink-faint"><tr><th className="py-2">Lot</th><th>{tr("woodType")}</th><th>{tr("tons")}</th>{allow("seeCost") ? <th>{tr("unitPrice")}</th> : null}</tr></thead>
          <tbody>
            {(data?.wood ?? []).map((l) => (
              <tr key={l.id as number} className="border-t border-line">
                <td className="py-2">{String(l.id)}</td>
                <td>{String(l.wood_type)}</td>
                <td className="tabular">{String(l.tons_remaining)}</td>
                {allow("seeCost") ? <td className="tabular">{String(l.unit_cost)}</td> : null}
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <Card className="overflow-x-auto">
        <h2 className="font-medium">{tr("bagsOnHand")}</h2>
        <table className="mt-2 w-full text-sm">
          <thead className="text-left text-ink-faint"><tr><th className="py-2">Lot</th><th>{tr("grade")}</th><th>{tr("bags")}</th>{allow("seeCost") ? <th>{tr("costPerBag")}</th> : null}</tr></thead>
          <tbody>
            {(data?.charcoal ?? []).map((l) => (
              <tr key={l.id as number} className="border-t border-line">
                <td className="py-2">{String(l.id)}</td>
                <td>{String(l.grade)} {String(l.bag_weight_kg)}kg</td>
                <td className="tabular">{String(l.bags_remaining)}</td>
                {allow("seeCost") ? <td className="tabular">{String(l.cost_per_bag)}</td> : null}
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <Card className="overflow-x-auto">
        <h2 className="font-medium">{tr("chambers")}</h2>
        <table className="mt-2 w-full text-sm">
          <thead className="text-left text-ink-faint">
            <tr>
              <th className="py-2">B</th>
              <th>{tr("chamber")}</th>
              <th>{tr("yield")}</th>
              {allow("seeCost") ? <th>{tr("totalBatchCost")}</th> : null}
            </tr>
          </thead>
          <tbody>
            {(data?.batches ?? []).map((b) => (
              <tr key={b.id as number} className="border-t border-line">
                <td className="py-2">{String(b.id)}</td>
                <td>{String(b.chamber)} · {String(b.status)}</td>
                <td className="tabular">{b.yield_percent ? `${Number(b.yield_percent).toFixed(2)}%` : "\u2014"}</td>
                {allow("seeCost") ? <td><Money value={b.total_batch_cost ? String(b.total_batch_cost) : null} /></td> : null}
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
