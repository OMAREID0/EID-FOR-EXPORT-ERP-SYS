import { AppShell } from "@/components/shell";
import { usePlant } from "@/components/plant-state";
import { RatesPanel } from "@/components/rates-panel";
import { Button, Card, Field, Input, PageHead, PageStack, backupFileName, confirmAction, downloadText } from "@/components/ui";
import { backupJson, backupToFolder, closeFiscalPeriod, getDesktopInfo, getInvariants, listFiscalPeriods, reopenFiscalPeriod, resetDemoBooks, restoreJson, reversePlantDocument, saveSettings, zeroAllBooks } from "@/lib/plant/api";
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
  const { tr, boot, reload, role } = usePlant();
  const c = boot?.company as Record<string, string> | undefined;
  const demo = Boolean((boot as { demo?: boolean } | null)?.demo);
  const [periods, setPeriods] = useState<{ id: number; code: string; status: string }[]>([]);
  const [periodId, setPeriodId] = useState("");
  const [reopenReason, setReopenReason] = useState("");
  const [revType, setRevType] = useState("WoodDelivery");
  const [revId, setRevId] = useState("");
  const [revDate, setRevDate] = useState("");
  const [revReason, setRevReason] = useState("");
  const [checks, setChecks] = useState<{ id: string; ok: boolean; detail: string }[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [desk, setDesk] = useState<Awaited<ReturnType<typeof getDesktopInfo>> | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const hasShell = typeof window !== "undefined" && Boolean((window as { plantDesktop?: unknown }).plantDesktop);

  useEffect(() => {
    void getInvariants().then(setChecks).catch(() => undefined);
    void getDesktopInfo().then(setDesk).catch(() => undefined);
    if (role === "Admin") {
      void listFiscalPeriods()
        .then((rows) => setPeriods(rows ?? []))
        .catch(() => undefined);
    }
  }, [role]);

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
              toast.error(err instanceof Error ? err.message : "Error");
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
      <Card>
        <div className="page-actions" style={{ justifyContent: "start" }}>
          <Button
            variant="ghost"
            onClick={async () => {
              const dump = await backupJson();
              downloadText(backupFileName(), JSON.stringify(dump, null, 2), "application/json");
            }}
          >
            {tr("backup")}
          </Button>
          <Button variant="ghost" onClick={() => fileRef.current?.click()}>
            {tr("replaceBooks")}
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept="application/json"
            className="hidden"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (!file) return;
              if (!confirmAction(tr("confirmRestore"))) return;
              try {
                const dump = JSON.parse(await file.text()) as Record<string, unknown>;
                await restoreJson({ data: { dump } });
                toast.success(tr("success"));
                await reload();
              } catch (err) {
                toast.error(err instanceof Error ? err.message : "Error");
              }
            }}
          />
          {demo ? (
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
                toast.error(err instanceof Error ? err.message : "Error");
              } finally {
                setBusy(false);
              }
            }}
          >
            {tr("zeroBooks")}
          </Button>
          ) : null}
          {demo ? (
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
                  toast.error(err instanceof Error ? err.message : "Error");
                }
              }}
            >
              {tr("demoReset")}
            </Button>
          ) : null}
        </div>
        <p className="mt-3 text-sm text-ink-soft">{tr("backupHint")}</p>
      </Card>
      <Card>
        <h2 className="font-medium">{tr("aboutApp")}</h2>
        <p className="mt-2 text-sm text-ink-soft">
          {tr("desktopVersion")}: {desk?.version ?? "—"}
          {desk?.desktop ? " · desktop" : ""}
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
          <Button
            variant="ghost"
            type="button"
            onClick={async () => {
              try {
                const r = await backupToFolder();
                toast.success(r.file);
              } catch (err) {
                toast.error(err instanceof Error ? err.message : "Error");
              }
            }}
          >
            {tr("backupNow")}
          </Button>
        </div>
      </Card>
      {role === "Admin" ? (
      <Card>
        <h2 className="font-medium">{tr("periods")}</h2>
        <div className="form-stack mt-3">
          <Field label={tr("periods")}>
            <select className="input" value={periodId} onChange={(e) => setPeriodId(e.target.value)}>
              <option value="">—</option>
              {periods.map((p) => (
                <option key={p.id} value={String(p.id)}>{p.code} · {p.status}</option>
              ))}
            </select>
          </Field>
          <div className="page-actions" style={{ justifyContent: "start" }}>
            <Button variant="ghost" disabled={busy || !periodId} onClick={async () => {
              setBusy(true);
              try {
                await closeFiscalPeriod({ data: { periodId: Number(periodId), mode: "SoftClosed" } });
                toast.success(tr("success"));
                setPeriods((await listFiscalPeriods()) ?? []);
              } catch (err) {
                toast.error(err instanceof Error ? err.message : "Error");
              } finally { setBusy(false); }
            }}>{tr("softClose")}</Button>
            <Button variant="ghost" disabled={busy || !periodId} onClick={async () => {
              setBusy(true);
              try {
                await closeFiscalPeriod({ data: { periodId: Number(periodId), mode: "HardClosed" } });
                toast.success(tr("success"));
                setPeriods((await listFiscalPeriods()) ?? []);
              } catch (err) {
                toast.error(err instanceof Error ? err.message : "Error");
              } finally { setBusy(false); }
            }}>{tr("hardClose")}</Button>
          </div>
          <Field label={tr("reopenReason")}>
            <Input value={reopenReason} onChange={(e) => setReopenReason(e.target.value)} />
          </Field>
          <Button variant="ghost" disabled={busy || !periodId || !reopenReason.trim()} onClick={async () => {
            setBusy(true);
            try {
              await reopenFiscalPeriod({ data: { periodId: Number(periodId), reason: reopenReason.trim() } });
              toast.success(tr("success"));
              setPeriods((await listFiscalPeriods()) ?? []);
            } catch (err) {
              toast.error(err instanceof Error ? err.message : "Error");
            } finally { setBusy(false); }
          }}>{tr("reopenPeriod")}</Button>
        </div>
        <h2 className="mt-6 font-medium">{tr("reverseDocument")}</h2>
        <p className="mt-1 text-sm text-ink-soft">{tr("reverseHint")}</p>
        <div className="form-stack mt-3">
          <Field label={tr("document")}>
            <select className="input" value={revType} onChange={(e) => setRevType(e.target.value)}>
              <option value="WoodDelivery">{tr("delivery")}</option>
              <option value="Sale">{tr("localSale")}</option>
              <option value="SupplierPayment">{tr("supplierPay")}</option>
              <option value="CustomerPayment">{tr("receipt")}</option>
            </select>
          </Field>
          <Field label="ID"><Input value={revId} onChange={(e) => setRevId(e.target.value)} inputMode="numeric" /></Field>
          <Field label={tr("docDate")}><Input type="date" value={revDate} onChange={(e) => setRevDate(e.target.value)} /></Field>
          <Field label={tr("reopenReason")}><Input value={revReason} onChange={(e) => setRevReason(e.target.value)} /></Field>
          <Button variant="danger" disabled={busy || !revId || !revDate || !revReason.trim()} onClick={async () => {
            if (!confirmAction(tr("confirmReverse"))) return;
            setBusy(true);
            try {
              await reversePlantDocument({
                data: {
                  sourceType: revType as "WoodDelivery" | "Sale" | "SupplierPayment" | "CustomerPayment",
                  sourceId: Number(revId),
                  docDate: revDate,
                  reason: revReason.trim(),
                },
              });
              toast.success(tr("success"));
            } catch (err) {
              toast.error(err instanceof Error ? err.message : "Error");
            } finally { setBusy(false); }
          }}>{tr("reverseDocument")}</Button>
        </div>
      </Card>
      ) : null}
      <Card>
        <h2 className="font-medium">
          {tr("invariant")}
          {checks != null && checks.length > 0 && checks.every((row) => row.ok) ? (
            <span className="ms-2 text-ok">Green</span>
          ) : null}
        </h2>
        <ul className="form-stack mt-2 text-sm">
          {(checks ?? []).map((row) => (
            <li key={row.id} className={row.ok ? "text-ok" : "text-danger"}>
              {row.id} {row.ok ? "ok" : "FAIL"} — {row.detail}
            </li>
          ))}
        </ul>
      </Card>
    </PageStack>
  );
}
