import { AppShell } from "@/components/shell";
import { ChamberBoard } from "@/components/chamber-board";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/chambers")({ component: Page });

function Page() {
  return (
    <AppShell>
      <ChamberBoard />
    </AppShell>
  );
}
