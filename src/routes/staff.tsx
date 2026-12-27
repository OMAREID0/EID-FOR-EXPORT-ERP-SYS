import { errorText } from "@/components/language";
import { AppShell } from "@/components/shell";
import { usePlant } from "@/components/plant-state";
import { Card, PageHead, PageStack } from "@/components/ui";
import { listStaff } from "@/lib/plant/api";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";

export const Route = createFileRoute("/staff")({ component: Page });

function Page() {
  return (
    <AppShell>
      <Inner />
    </AppShell>
  );
}

function Inner() {
  const { tr } = usePlant();
  const [rows, setRows] = useState<Awaited<ReturnType<typeof listStaff>>>([]);
  useEffect(() => {
    void listStaff()
      .then(setRows)
      .catch((e) => toast.error(errorText(e)));
  }, []);
  const active = rows.filter((s) => s.is_active);
  return (
    <PageStack>
      <PageHead title={tr("staff")} />
      <Card>
        <p className="mb-3 text-sm text-ink-soft">{tr("soleAdminNote")}</p>
        <ul className="divide-y divide-line">
          {active.map((s) => (
            <li key={s.user_id as string} className="split-row split-row-wrap py-4">
              <div>
                <p>{String(s.display_name)}</p>
                <p className="text-xs text-ink-faint">{tr("admin")}</p>
              </div>
            </li>
          ))}
        </ul>
      </Card>
    </PageStack>
  );
}
