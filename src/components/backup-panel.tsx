/** Backups in Settings: the last one, the second folder, and putting one back. */
import { errorText } from "@/components/language";
import { useSave } from "@/components/form-kit";
import { usePlant } from "@/components/plant-state";
import { Button, Card, confirmAction, Field, Input } from "@/components/ui";
import { getBackupState, listBackups, restoreBackup, restoreJson, saveBackupFolder, saveBackupNow } from "@/lib/plant/api";
import { cn } from "@/lib/utils";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";

type State = Awaited<ReturnType<typeof getBackupState>>;
type File = Awaited<ReturnType<typeof listBackups>>[number];
type DesktopWindow = { plantDesktop?: { chooseFolder: () => Promise<string | null>; openBackupsFolder: () => void } };

const localTime = (iso: string) => {
  const d = new Date(iso);
  const z = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}:${z(d.getMinutes())}`;
};

/** One line for Home and Settings. Red when the last try failed or is old. */
export function BackupLine({ state }: { state: State }) {
  const { tr } = usePlant();
  const bad = state.error != null || state.late;
  return (
    <p className={cn("text-sm", bad ? "text-danger" : "text-ink-soft")}>
      {state.goodAt ? <>{tr("lastBackup")}: <span dir="ltr" className="tabular">{localTime(state.goodAt)}</span>. </> : `${tr("noBackupYet")} `}
      {state.error ? `${tr("backupFailed")} ${state.error} ` : state.goodAt && state.late ? `${tr("backupLate")} ` : ""}
      {state.second ? "" : tr("oneFolderOnly")}
    </p>
  );
}

/** A file that ends in .gz is unpacked by the browser. */
async function readPicked(file: globalThis.File): Promise<Record<string, unknown>> {
  const bytes = new Uint8Array(await file.slice(0, 2).arrayBuffer());
  const zipped = bytes[0] === 0x1f && bytes[1] === 0x8b;
  const text = zipped
    ? await new Response(file.stream().pipeThrough(new DecompressionStream("gzip"))).text()
    : await file.text();
  return JSON.parse(text) as Record<string, unknown>;
}

export function BackupPanel() {
  const { tr, reload } = usePlant();
  const { busy, save } = useSave();
  const [state, setState] = useState<State | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [folder, setFolder] = useState("");
  const [desktop, setDesktop] = useState<DesktopWindow["plantDesktop"] | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const load = useCallback(async () => {
    const now = await getBackupState();
    setState(now);
    setFolder(now.second);
    setFiles(await listBackups());
  }, []);
  useEffect(() => {
    setDesktop((window as DesktopWindow).plantDesktop ?? null);
    void load().catch((e) => toast.error(errorText(e)));
  }, [load]);

  const putBack = (work: () => Promise<{ lost: string[] }>) => {
    if (!confirmAction(tr("confirmRestoreFile"))) return;
    void save(async () => {
      const { lost } = await work();
      toast.success(tr("restored"));
      if (lost.length) toast.error(tr("lostScans").replace("{list}", lost.join(", ")));
      await reload();
      await load();
    });
  };

  return (
    <Card>
      <h2 className="font-medium">{tr("backups")}</h2>
      {state ? <div className="mt-2"><BackupLine state={state} /></div> : null}
      <form
        className="mt-5 flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          void save(async () => {
            await saveBackupFolder({ data: { folder } });
            if (folder.trim()) await saveBackupNow();
            toast.success(tr("backupDone"));
            await load();
          });
        }}
      >
        <div className="min-w-64 flex-1">
          <Field label={tr("secondFolder")}>
            <Input dir="ltr" value={folder} onChange={(e) => setFolder(e.target.value)} />
          </Field>
        </div>
        {desktop ? (
          <Button
            type="button"
            variant="ghost"
            onClick={async () => {
              const chosen = await desktop.chooseFolder();
              if (chosen) setFolder(chosen);
            }}
          >
            {tr("chooseFolder")}
          </Button>
        ) : null}
        <Button type="submit" disabled={busy || folder.trim() === (state?.second ?? "")}>{tr("save")}</Button>
      </form>
      <p className="mt-2 text-sm text-ink-soft">{tr("secondFolderHint")}</p>
      <div className="page-actions mt-5" style={{ justifyContent: "start" }}>
        <Button
          disabled={busy}
          onClick={() =>
            void save(async () => {
              await saveBackupNow().finally(load);
              toast.success(tr("backupDone"));
            })
          }
        >
          {tr("backupNow")}
        </Button>
        {desktop ? <Button variant="ghost" onClick={() => desktop.openBackupsFolder()}>{tr("openBackups")}</Button> : null}
        <Button variant="ghost" disabled={busy} onClick={() => picker.current?.click()}>{tr("restoreOther")}</Button>
        <input
          ref={picker}
          type="file"
          accept=".json,.gz,application/json,application/gzip"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) putBack(async () => restoreJson({ data: { dump: await readPicked(file) } }));
          }}
        />
      </div>
      {files.length ? (
        <div className="mt-5 max-h-80 overflow-auto">
          <table className="w-full text-sm">
            <thead className="text-ink-faint">
              <tr><th className="text-start">{tr("savedAt")}</th><th className="text-start">{tr("dataFolder")}</th><th className="text-end">{tr("fileSize")}</th><th /></tr>
            </thead>
            <tbody>
              {files.map((f) => (
                <tr key={`${f.where}${f.name}`} className="border-t border-line">
                  <td dir="ltr" className="tabular text-start">{f.at.slice(0, 16)}</td>
                  <td>{tr(f.where === "first" ? "onThisPc" : "secondFolder")}</td>
                  <td dir="ltr" className="tabular text-end">{(f.size / 1024).toFixed(0)} KB</td>
                  <td className="text-end">
                    <Button
                      variant="ghost"
                      disabled={busy}
                      onClick={() => putBack(() => restoreBackup({ data: { where: f.where, name: f.name } }))}
                    >
                      {tr("restore")}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </Card>
  );
}
