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

type OpenFile = { nfd?: number; flags: number };
type FileLayer = {
  FS: { filesystems: { NODEFS: { tryFSOperation(work: () => void): void; stream_ops: { fsync?: (file: OpenFile) => number } } } };
};
/** The last two bits of the flags of an open file: 0 is for reading only. */
const WRITING = 3;

class DiskFS extends NodeFS {
  override async init(...args: Parameters<NodeFS["init"]>) {
    const { emscriptenOpts } = await super.init(...args);
    const answerSync = (engine: unknown) => {
      const { NODEFS } = (engine as FileLayer).FS.filesystems;
      NODEFS.stream_ops.fsync = ({ nfd, flags }) => {
        // A folder has no number, and its list of files is kept by the disk itself. After a power cut the
        // engine goes through all its files twice, the first time only reading. Windows would refuse those.
        if (nfd != null && flags & WRITING) NODEFS.tryFSOperation(() => fsyncSync(nfd));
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
