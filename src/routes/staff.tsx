import { AppShell } from "@/components/shell";
import { usePlant } from "@/components/plant-state";
import { Button, Card, Field, Input, Modal, PageHead, PageStack, Select } from "@/components/ui";
import { createStaffUser, listStaff, setStaffRole } from "@/lib/plant/api";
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
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  async function load() {
    setRows(await listStaff());
  }
  useEffect(() => {
    void load().catch((e) => toast.error(String(e.message ?? e)));
  }, []);
  const adminCount = rows.filter((s) => s.role === "Admin" && s.is_active).length;
  return (
    <PageStack>
      <PageHead title={tr("staff")}>
        <Button onClick={() => setOpen(true)}>{tr("addUser")}</Button>
      </PageHead>
      <Card>
        <ul className="divide-y divide-line">
          {rows.map((s) => {
            const lastAdmin = s.role === "Admin" && adminCount <= 1;
            return (
              <li key={s.user_id as string} className="split-row split-row-wrap py-4">
                <div>
                  <p>{String(s.display_name)}</p>
                  <p className="text-xs text-ink-faint">{String(s.email ?? "")}</p>
                </div>
                <Select
                  className="min-w-44"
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
                      toast.error(err instanceof Error ? err.message : tr("lastAdminGuard"));
                      await load();
                    }
                  }}
                >
                  <option value="Admin">{tr("admin")}</option>
                  <option value="Accountant" disabled={lastAdmin}>{tr("accountant")}</option>
                  <option value="SiteSupervisor" disabled={lastAdmin}>{tr("supervisor")}</option>
                </Select>
              </li>
            );
          })}
        </ul>
      </Card>
      <Modal open={open} onOpenChange={setOpen} title={tr("addUser")}>
        <form
          className="form-grid"
          onSubmit={async (e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            setBusy(true);
            try {
              await createStaffUser({
                data: {
                  email: String(fd.get("email")),
                  password: String(fd.get("password")),
                  displayName: String(fd.get("displayName")),
                  role: String(fd.get("role")) as "Admin" | "Accountant" | "SiteSupervisor",
                },
              });
              toast.success(tr("success"));
              setOpen(false);
              await load();
            } catch (err) {
              toast.error(err instanceof Error ? err.message : "Error");
            } finally {
              setBusy(false);
            }
          }}
        >
          <Field label={tr("displayName")}><Input name="displayName" required /></Field>
          <Field label={tr("email")}><Input name="email" type="email" required /></Field>
          <Field label={tr("tempPassword")}><Input name="password" type="password" minLength={8} required /></Field>
          <Field label={tr("role")}>
            <Select name="role">
              <option value="SiteSupervisor">{tr("supervisor")}</option>
              <option value="Accountant">{tr("accountant")}</option>
              <option value="Admin">{tr("admin")}</option>
            </Select>
          </Field>
          <div className="form-actions"><Button type="submit" disabled={busy}>{tr("save")}</Button></div>
        </form>
      </Modal>
    </PageStack>
  );
}
