import { AppShell } from "@/components/shell";
import { usePlant } from "@/components/plant-state";
import { Button, Card, Field, Input, downloadText } from "@/components/ui";
import { backupJson, getInvariants, saveSettings } from "@/lib/plant/api";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";

export const Route = createFileRoute("/settings")({ component: Page });

function Page() {
  return (
    <AppShell>
      <Inner />
    </AppShell>
  );
}

function Inner() {
  const { tr, boot, reload } = usePlant();
  const c = boot?.company as Record<string, string> | undefined;
  const [checks, setChecks] = useState<{ id: string; ok: boolean; detail: string }[] | null>(null);

  useEffect(() => {
    void getInvariants().then(setChecks).catch(() => undefined);
  }, []);

  return (
    <div className="space-y-4">
      <h1 className="font-display text-3xl">{tr("settings")}</h1>
      <Card>
        <form
          className="grid gap-3 sm:grid-cols-2"
          onSubmit={async (e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            try {
              await saveSettings({
                data: {
                  legalName: String(fd.get("legalName")),
                  sloganEn: String(fd.get("sloganEn") ?? ""),
                  sloganAr: String(fd.get("sloganAr") ?? ""),
                  address: String(fd.get("address")),
                  taxId: String(fd.get("taxId")),
                  phones: String(fd.get("phones")),
                  defaultBagTareKg: String(fd.get("tare")),
                  yieldWarnMin: String(fd.get("ymin")),
                  yieldWarnMax: String(fd.get("ymax")),
                },
              });
              toast.success(tr("success"));
              await reload();
            } catch (err) {
              toast.error(err instanceof Error ? err.message : "Error");
            }
          }}
        >
          <Field label={tr("legalName")}><Input name="legalName" defaultValue={c?.legal_name} /></Field>
          <Field label={tr("address")}><Input name="address" defaultValue={c?.address} /></Field>
          <Field label={tr("sloganEn")}><Input name="sloganEn" defaultValue={c?.slogan_en} /></Field>
          <Field label={tr("sloganAr")}><Input name="sloganAr" defaultValue={c?.slogan_ar} /></Field>
          <Field label={tr("taxId")}><Input name="taxId" defaultValue={c?.tax_id} /></Field>
          <Field label={tr("phones")}><Input name="phones" defaultValue={c?.phones} /></Field>
          <Field label={tr("tare")}><Input name="tare" defaultValue={c?.default_bag_tare_kg} /></Field>
          <Field label={tr("yieldWarn")}>
            <div className="flex gap-2">
              <Input name="ymin" defaultValue={c?.yield_warn_min} />
              <Input name="ymax" defaultValue={c?.yield_warn_max} />
            </div>
          </Field>
          <div className="sm:col-span-2">
            <Button type="submit">{tr("save")}</Button>
          </div>
        </form>
      </Card>
      <Card className="flex flex-wrap gap-2">
        <Button
          variant="ghost"
          onClick={async () => {
            const dump = await backupJson();
            downloadText(`plant-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(dump, null, 2), "application/json");
          }}
        >
          {tr("backup")}
        </Button>
      </Card>
      <Card>
        <h2 className="font-medium">{tr("invariant")}</h2>
        <ul className="mt-2 space-y-1 text-sm">
          {(checks ?? []).map((c) => (
            <li key={c.id} className={c.ok ? "text-ok" : "text-danger"}>
              {c.id} {c.ok ? "ok" : "FAIL"} — {c.detail}
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
