import { openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";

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
 * Take plant.lock. A dead pid is replaced. A live pid keeps the file and returns null.
 * The caller closes the fd and unlinks the file on exit.
 */
export function acquirePlantLock(lockPath) {
  const created = tryCreate(lockPath);
  if (created != null) return created;
  let recorded = NaN;
  try {
    recorded = Number(String(readFileSync(lockPath, "utf8")).trim());
  } catch {
    return null;
  }
  if (pidAlive(recorded)) return null;
  try {
    unlinkSync(lockPath);
  } catch {
    return null;
  }
  return tryCreate(lockPath);
}
