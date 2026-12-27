import { errorText } from "@/components/language";
import { AppShell } from "@/components/shell";
import { usePlant } from "@/components/plant-state";
import { RatesPanel } from "@/components/rates-panel";
import { BackupPanel } from "@/components/backup-panel";
import { PasswordPanel } from "@/components/password-panel";
import { Button, Card, Field, Input, PageHead, PageStack, confirmAction } from "@/components/ui";
import { getDesktopInfo, getInvariants, resetDemoBooks, saveSettings, zeroAllBooks } from "@/lib/plant/api";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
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
  const { tr, lang, boot, reload } = usePlant();
  const c = boot?.company as Record<string, string> | undefined;
  const demo = Boolean((boot as { demo?: boolean } | null)?.demo);
  const [checks, setChecks] = useState<Awaited<ReturnType<typeof getInvariants>> | null>(null);
  const [busy, setBusy] = useState(false);
  const [desk, setDesk] = useState<Awaited<ReturnType<typeof getDesktopInfo>> | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const hasShell = typeof window !== "undefined" && Boolean((window as { plantDesktop?: unknown }).plantDesktop);

  useEffect(() => {
    void getInvariants().then(setChecks).catch(() => undefined);
    void getDesktopInfo().then(setDesk).catch(() => undefined);
  }, []);

  return (
    <PageStack>
      <PageHead title={tr("settings")}>
        <Button
          type="button"
          disabled={busy}
          onClick={() => formRef.current?.requestSubmit()}
        >
          {tr("save")}
        </Button>
      </PageHead>
      <Card>
        <form
          ref={formRef}
          className="form-grid"
          onSubmit={async (e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            setBusy(true);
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
                  siftPercent: String(fd.get("siftPercent") ?? "15.00"),
                },
              });
              toast.success(tr("success"));
              await reload();
            } catch (err) {
              toast.error(errorText(err));
            } finally {
              setBusy(false);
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
          <Field label={tr("siftRate")}>
            <Input name="siftPercent" defaultValue={c?.sift_percent ?? c?.sift_per_10 ?? "15.00"} inputMode="decimal" />
          </Field>
          <p className="span-all text-sm text-ink-soft">{tr("siftRateHint")}</p>
          <input type="hidden" name="ymin" defaultValue={c?.yield_warn_min ?? "20"} />
          <input type="hidden" name="ymax" defaultValue={c?.yield_warn_max ?? "40"} />
        </form>
      </Card>
      <RatesPanel />
      <BackupPanel />
      {demo ? null : <PasswordPanel />}
      {demo ? (
      <Card>
        <div className="page-actions" style={{ justifyContent: "start" }}>
          <Button
            variant="danger"
            disabled={busy}
            onClick={async () => {
              if (!confirmAction(tr("confirmZeroBooks"))) return;
              setBusy(true);
              try {
                await zeroAllBooks();
                toast.success(tr("success"));
                await reload();
                void getInvariants().then(setChecks).catch(() => undefined);
              } catch (err) {
                toast.error(errorText(err));
              } finally {
                setBusy(false);
              }
            }}
          >
            {tr("zeroBooks")}
          </Button>
            <Button
              variant="ghost"
              disabled={busy}
              onClick={async () => {
                if (!confirmAction(tr("demoReset"))) return;
                try {
                  await resetDemoBooks();
                  toast.success(tr("success"));
                  await reload();
                } catch (err) {
                  toast.error(errorText(err));
                }
              }}
            >
              {tr("demoReset")}
            </Button>
        </div>
      </Card>
      ) : null}
      <Card>
        <h2 className="font-medium">{tr("aboutApp")}</h2>
        <p className="mt-2 text-sm text-ink-soft">
          {tr("desktopVersion")}: {desk?.version ?? "—"}
        </p>
        <p className="mt-1 break-all text-sm">{tr("dataFolder")}: {desk?.root ?? "—"}</p>
        <div className="page-actions mt-3" style={{ justifyContent: "start" }}>
          {hasShell ? (
            <Button
              variant="ghost"
              type="button"
              onClick={() => {
                const api = (window as { plantDesktop?: { openDataFolder: () => void } }).plantDesktop;
                api?.openDataFolder();
              }}
            >
              {tr("openDataFolder")}
            </Button>
          ) : null}
        </div>
      </Card>
      <Card>
        <h2 className="font-medium">
          {tr("invariant")}
          {checks?.length && checks.every((row) => row.ok) ? <span className="ms-2 text-ok">{tr("allGood")}</span> : null}
        </h2>
        <ul className="mt-3 space-y-1 text-sm">
          {(checks ?? []).map((row) => (
            <li key={row.id} className={row.ok ? "text-ink-soft" : "text-danger"}>
              {row.name[lang]}
              {row.ok ? null : <span dir="ltr" className="block text-start">{tr("notRight")} · {row.id} · {row.detail}</span>}
            </li>
          ))}
        </ul>
      </Card>
    </PageStack>
  );
}
