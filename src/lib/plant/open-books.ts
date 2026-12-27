/**
 * Opens the books on the disk. PGLite leaves it to Windows when its files reach the disk, and in
 * which order, so a power cut could leave half of a day behind. Here the database asks for each file,
 * as it does on a server: what was posted is on the disk before the screen says so, and what was cut
 * in the middle is taken back at the next start.
 */
import { fsyncSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { NodeFS } from "@electric-sql/pglite/nodefs";
import { PGLITE_PARSERS } from "../db-parsers.ts";

type FileLayer = {
  FS: { filesystems: { NODEFS: { tryFSOperation(work: () => void): void; stream_ops: { fsync?: (file: { nfd?: number }) => number } } } };
};

class DiskFS extends NodeFS {
  override async init(...args: Parameters<NodeFS["init"]>) {
    const { emscriptenOpts } = await super.init(...args);
    const answerSync = (engine: unknown) => {
      const { NODEFS } = (engine as FileLayer).FS.filesystems;
      NODEFS.stream_ops.fsync = ({ nfd }) => {
        // A folder has no number. Its list of files is kept by the disk itself.
        if (nfd != null) NODEFS.tryFSOperation(() => fsyncSync(nfd));
        return 0;
      };
    };
    return { emscriptenOpts: { ...emscriptenOpts, preRun: [...(emscriptenOpts.preRun ?? []), answerSync] } };
  }
}

/** Without a folder the books are in memory only, for the demo. */
export async function openBooks(folder: string | undefined): Promise<PGlite> {
  const books = folder
    ? new PGlite({
        fs: new DiskFS(folder),
        parsers: PGLITE_PARSERS,
        // -F would switch all of it off. The usual way to ask for the journal has no answer here.
        startParams: [...PGlite.defaultStartParams.filter((param) => param !== "-F"), "-c", "wal_sync_method=fsync"],
      })
    : new PGlite({ parsers: PGLITE_PARSERS });
  await books.waitReady;
  return books;
}
