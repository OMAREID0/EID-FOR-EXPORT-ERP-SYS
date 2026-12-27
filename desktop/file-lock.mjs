import { execFileSync } from "node:child_process";
import { openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { basename } from "node:path";

/** True when the pid is still a process. EPERM counts as alive. */
export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === "EPERM");
  }
}

/** The name of the program behind a pid on Windows, or null when it cannot be told. */
function programOnWindows(pid) {
  if (process.platform !== "win32") return null;
  try {
    const list = execFileSync("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 10_000,
    });
    return /^\s*"([^"]+)"/.exec(list.replaceAll("\0", ""))?.[1] ?? null;
  } catch {
    return null;
  }
}

function tryCreate(lockPath) {
  try {
    const fd = openSync(lockPath, "wx");
    writeFileSync(fd, String(process.pid));
    return fd;
  } catch (err) {
    if (err && err.code === "EEXIST") return null;
    return null;
  }
}

/**
 * Take plant.lock. A dead pid is replaced, and so is one that Windows gave to another program after
 * a power cut. A live pid keeps the file and returns null.
 * The caller closes the fd and unlinks the file on exit.
 */
export function acquirePlantLock(lockPath, programOf = programOnWindows) {
  const created = tryCreate(lockPath);
  if (created != null) return created;
  let recorded = NaN;
  try {
    recorded = Number(String(readFileSync(lockPath, "utf8")).trim());
  } catch {
    return null;
  }
  if (pidAlive(recorded)) {
    const program = programOf(recorded);
    if (program == null || program.toLowerCase() === basename(process.execPath).toLowerCase()) return null;
  }
  try {
    unlinkSync(lockPath);
  } catch {
    return null;
  }
  return tryCreate(lockPath);
}
