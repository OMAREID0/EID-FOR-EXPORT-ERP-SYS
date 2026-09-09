import { AppShell } from "@/components/shell";
import { usePlant } from "@/components/plant-state";
import { Card } from "@/components/ui";
import { listLedgers } from "@/lib/plant/api";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";

export const Route = createFileRoute("/ledgers")({ component: Page });

function Page() {
  return (
    <AppShell>
      <Inner />
    </AppShell>
  );
}

function Inner() {
  const { tr } = usePlant();
  const [data, setData] = useState<Awaited<ReturnType<typeof listLedgers>> | null>(null);
  useEffect(() => {
    void listLedgers().then(setData).catch((e) => toast.error(String(e.message ?? e)));
  }, []);
  return (
    <div className="space-y-4">
      <h1 className="font-display text-3xl">{tr("ledgers")}</h1>
      <div className="space-y-3">
        {(data?.entries ?? []).map((e) => (
          <Card key={e.id as number}>
            <div className="flex justify-between text-sm">
              <span>{String(e.doc_date).slice(0, 10)} · {String(e.source_type)} #{String(e.source_id)}</span>
              <span className="text-ink-faint">{String(e.memo)}</span>
            </div>
            <table className="mt-2 w-full text-sm">
              <tbody>
                {((e.lines as { account: string; debit: string; credit: string }[]) ?? []).map((l, i) => (
                  <tr key={i}>
                    <td className="py-1">{l.account}</td>
                    <td className="tabular text-end">{Number(l.debit) ? l.debit : ""}</td>
                    <td className="tabular text-end">{Number(l.credit) ? l.credit : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        ))}
      </div>
    </div>
  );
}
