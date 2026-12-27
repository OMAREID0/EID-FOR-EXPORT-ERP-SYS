/**
 * Opens the books on the disk. PGLite leaves it to Windows when its files reach the disk, and in
 * which order, so a power cut could leave half of a day behind. Here the database asks for each file,
 * as it does on a server: what was posted is on the disk before the screen says so, and what was cut
 * in the middle is taken back at the next start.
 */
import { closeSync, existsSync, fsyncSync, openSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { NodeFS } from "@electric-sql/pglite/nodefs";
import { PGLITE_PARSERS } from "../db-parsers.ts";

type OpenFile = { nfd?: number; flags: number; path?: string };
type FileLayer = {
  FS: {
    filesystems: {
      NODEFS: { stream_ops: { write: (file: OpenFile, ...what: unknown[]) => number; fsync?: (file: OpenFile) => number } };
    };
  };
};
/** The last two bits of the flags of an open file: 0 is for reading only. */
const WRITING = 3;

/**
 * The disk is full, or it fails. The engine cannot go on after that: it would turn in a circle, or
 * refuse everything. The program ends, and what was posted is there at the next start.
 */
function endNow(what: string, why: unknown): never {
  console.error(`[db] the disk refused ${what}. The program ends.`, why);
  process.exit(1);
}

class DiskFS extends NodeFS {
  override async init(...args: Parameters<NodeFS["init"]>) {
    const { emscriptenOpts } = await super.init(...args);
    const useDisk = (engine: unknown) => {
      const { stream_ops: files } = (engine as FileLayer).FS.filesystems.NODEFS;
      const { write } = files;
      files.write = (file, ...what) => {
        try {
          return write(file, ...what);
        } catch (e) {
          if (file.path?.includes("/pg_wal/")) endNow("the journal", e);
          throw e;
        }
      };
      files.fsync = ({ nfd, flags, path }) => {
        // A folder has no number, and its list of files is kept by the disk itself. After a power cut the
        // engine goes through all its files twice, the first time only reading. Windows would refuse those.
        if (nfd == null || !(flags & WRITING)) return 0;
        try {
          fsyncSync(nfd);
        } catch (e) {
          endNow(path ?? "a file", e);
        }
        return 0;
      };
    };
    return { emscriptenOpts: { ...emscriptenOpts, preRun: [...(emscriptenOpts.preRun ?? []), useDisk] } };
  }
}

/** New books are unpacked from the program, and the engine does not ask for the files it did not write. */
function putOnDisk(folder: string) {
  for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = openSync(join(entry.parentPath, entry.name), "r+");
    fsyncSync(file);
    closeSync(file);
  }
}

/** Without a folder the books are in memory only, for the demo. */
export async function openBooks(folder: string | undefined): Promise<PGlite> {
  const isNew = folder && !existsSync(join(folder, "PG_VERSION"));
  const books = folder
    ? new PGlite({
        fs: new DiskFS(folder),
        parsers: PGLITE_PARSERS,
        // -F would switch all of it off. The usual way to ask for the journal has no answer here.
        startParams: [...PGlite.defaultStartParams.filter((param) => param !== "-F"), "-c", "wal_sync_method=fsync"],
      })
    : new PGlite({ parsers: PGLITE_PARSERS });
  await books.waitReady;
  if (isNew) putOnDisk(folder);
  return books;
}
