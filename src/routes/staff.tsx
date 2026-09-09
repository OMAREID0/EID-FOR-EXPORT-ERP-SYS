import { AppShell } from "@/components/shell";
import { usePlant } from "@/components/plant-state";
import { Card, Select } from "@/components/ui";
import { listStaff, setStaffRole } from "@/lib/plant/api";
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
  async function load() {
    setRows(await listStaff());
  }
  useEffect(() => {
    void load().catch((e) => toast.error(String(e.message ?? e)));
  }, []);
  return (
    <div className="space-y-4">
      <h1 className="font-display text-3xl">{tr("staff")}</h1>
      <Card>
        <ul className="divide-y divide-line">
          {rows.map((s) => (
            <li key={s.user_id as string} className="flex flex-wrap items-center justify-between gap-2 py-3">
              <div>
                <p>{String(s.display_name)}</p>
                <p className="text-xs text-ink-faint">{String(s.email ?? "")}</p>
              </div>
              <Select
                value={String(s.role)}
                onChange={async (e) => {
                  try {
                    await setStaffRole({
                      data: {
                        userId: String(s.user_id),
                        role: e.target.value as "Admin" | "Accountant" | "SiteSupervisor",
                      },
                    });
                    toast.success(tr("success"));
                    await load();
                  } catch (err) {
                    toast.error(err instanceof Error ? err.message : "Error");
                  }
                }}
              >
                <option value="Admin">{tr("admin")}</option>
                <option value="Accountant">{tr("accountant")}</option>
                <option value="SiteSupervisor">{tr("supervisor")}</option>
              </Select>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
