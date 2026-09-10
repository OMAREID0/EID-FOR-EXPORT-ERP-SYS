import { AppShell } from "@/components/shell";
import { usePlant } from "@/components/plant-state";
import { Button, Card, PageHead, PageStack, downloadText } from "@/components/ui";
import { monthReportCsv, partyLedgerCsv } from "@/lib/plant/api";
import { createFileRoute } from "@tanstack/react-router";
import { toast } from "sonner";

export const Route = createFileRoute("/reports")({ component: Page });

function Page() {
  return (
    <AppShell>
      <Inner />
    </AppShell>
  );
}

function Inner() {
  const { tr } = usePlant();
  async function month() {
    try {
      const r = await monthReportCsv({ data: { year: 2026, month: 3 } });
      downloadText(r.fileName, r.csv);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Error");
    }
  }
  async function party(kind: "supplier" | "customer") {
    try {
      const r = await partyLedgerCsv({ data: { kind } });
      downloadText(r.fileName, r.csv);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Error");
    }
  }
  return (
    <PageStack>
      <PageHead title={tr("reports")} />
      <Card className="form-stack">
        <Button onClick={() => void month()}>{tr("reportMonth")} — {tr("downloadCsv")}</Button>
        <Button variant="ghost" onClick={() => void party("supplier")}>Supplier ledger CSV</Button>
        <Button variant="ghost" onClick={() => void party("customer")}>Customer ledger CSV</Button>
        <Button variant="ghost" onClick={() => window.print()}>{tr("printPdf")}</Button>
      </Card>
    </PageStack>
  );
}
