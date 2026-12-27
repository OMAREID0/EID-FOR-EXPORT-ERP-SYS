/** Backups: how the last one went, a new one, the files there are, and putting one back. */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { z } from "zod";
import { actor, fail } from "./api-shared";
import { listBackupFiles, newestFirst } from "./backup-file";
import { booksFaults, currentBackup, openBackup, restoreFrom, runBackup } from "./backup-run";
import { PlantError } from "./errors";
import { CHECK_NAMES } from "./invariants";
import { getQ, withTx } from "./tx";

/** A backup older than this many days is shown in red. */
const LATE_DAYS = 2;

export const getBackupState = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      await actor(await getQ(), context.userId, "settings");
      const { state, place } = await currentBackup();
      const late = (at: string | null | undefined) => !at || Date.now() - Date.parse(at) > LATE_DAYS * 86_400_000;
      return {
        goodAt: state.goodAt,
        error: state.error,
        late: late(state.goodAt),
        second: place.second,
        secondAt: state.secondAt ?? null,
        secondError: state.secondError ?? null,
        secondLate: Boolean(place.second) && late(state.secondAt),
        faults: (await booksFaults()).map((id) => CHECK_NAMES[id as keyof typeof CHECK_NAMES]),
      };
    } catch (e) {
      fail(e);
    }
  });

export const listBackups = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      await actor(await getQ(), context.userId, "settings");
      const { place } = await currentBackup();
      const all = [
        ...listBackupFiles(place.folder).map((f) => ({ ...f, where: "first" as const })),
        ...listBackupFiles(place.second).map((f) => ({ ...f, where: "second" as const })),
      ];
      return all.sort(newestFirst).slice(0, 60);
    } catch (e) {
      fail(e);
    }
  });

export const saveBackupNow = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      await actor(await getQ(), context.userId, "settings");
      const state = await runBackup();
      const error = state.error ?? state.secondError;
      if (error) throw new PlantError("BACKUP_FAILED", error);
      return { goodAt: state.goodAt };
    } catch (e) {
      fail(e);
    }
  });

export const saveBackupFolder = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ folder: z.string() }))
  .handler(async ({ context, data }) => {
    try {
      const { statSync } = await import("node:fs");
      const { resolve } = await import("node:path");
      const folder = data.folder.trim();
      if (folder) {
        if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory()) {
          throw new PlantError("BACKUP_FOLDER", `There is no folder ${folder}. Make it first, or check the name.`);
        }
        const { place } = await currentBackup();
        if (resolve(folder) === resolve(place.folder)) {
          throw new PlantError("BACKUP_FOLDER", "Choose another folder. This one holds the first copy already.");
        }
      }
      await withTx(async (q) => {
        await actor(q, context.userId, "settings");
        await q(`update company_settings set backup_folder_2 = $1 where id = 1`, [folder]);
      });
      return { ok: true };
    } catch (e) {
      fail(e);
    }
  });

/** Put back a file from one of the two folders. Its scanned papers come with it. */
export const restoreBackup = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ where: z.enum(["first", "second"]), name: z.string() }))
  .handler(async ({ context, data }) => {
    try {
      await actor(await getQ(), context.userId, "settings");
      const { place } = await currentBackup();
      const { dump, folder } = openBackup(place, data.where, data.name);
      return { lost: await restoreFrom(dump, folder) };
    } catch (e) {
      fail(e);
    }
  });

/** Put back a file the owner picked himself. */
export const restoreJson = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ dump: z.record(z.string(), z.any()) }))
  .handler(async ({ context, data }) => {
    try {
      await actor(await getQ(), context.userId, "settings");
      return { lost: await restoreFrom(data.dump, null) };
    } catch (e) {
      fail(e);
    }
  });
