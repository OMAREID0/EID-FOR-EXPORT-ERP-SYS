#!/usr/bin/env node
/**
 * Starts the built server the way the desktop program starts it, on an empty data folder: the
 * first sign-in, the backup that is made when the window closes, and the end of the server when its
 * window is gone. A build that cannot do this stops here, and not on the factory PC.
 */
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { plantPaths } from "../desktop/data-dir.mjs";
import { serverEnv, serverUrl } from "../desktop/server-env.mjs";

const PORT = 17399;
const url = serverUrl(PORT);
const root = mkdtempSync(join(tmpdir(), "eid-erp-check-"));
const paths = plantPaths({ env: { PLANT_ROOT: root } });
for (const folder of [paths.plant, paths.files, paths.backups, paths.logs]) mkdirSync(folder, { recursive: true });

// Stands for the window.
const window = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"]);
const env = serverEnv({ paths, exeDir: root, version: "check", closeToken: "check", windowPid: window.pid, port: PORT });
delete env.PLANT_ADMIN_PASSWORD;
const server = spawn(process.execPath, [join(process.cwd(), ".output", "server", "index.mjs")], { env, stdio: ["ignore", "pipe", "pipe"] });
let said = "";
for (const stream of [server.stdout, server.stderr]) stream.on("data", (text) => (said += text));

async function until(what, test) {
  for (let tries = 0; tries < 300; tries += 1) {
    const got = await test().catch(() => undefined);
    if (got) return got;
    if (server.exitCode != null) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`${what} did not come.`);
}

async function check() {
  const page = await until("The first page", async () => (await fetch(url)).text());
  if (!page.includes("<html")) throw new Error("The first page is not a page.");
  const password = await until("The first password", async () => readFileSync(join(paths.plant, "admin.secret"), "utf8").trim());
  const signIn = await fetch(`${url}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: url },
    body: JSON.stringify({ email: "0m-ar", password }),
  });
  if (!signIn.ok) throw new Error(`The sign-in answers ${signIn.status}: ${await signIn.text()}`);
  const closing = await fetch(`${url}/api/closing`, { method: "POST", headers: { "x-close-token": "check" } });
  const { error } = await closing.json();
  if (error || !readdirSync(paths.backups).some((name) => name.endsWith(".json.gz"))) throw new Error(`No backup was made: ${error}`);
}

const gone = () => server.exitCode != null || server.signalCode != null;
const exit = new Promise((resolve) => server.once("exit", resolve));
let failed = null;
try {
  await check();
  window.kill();
  await Promise.race([exit, new Promise((resolve) => setTimeout(resolve, 10_000))]);
  if (!gone()) throw new Error("The server goes on without its window.");
} catch (err) {
  failed = err;
}
window.kill();
server.kill();
if (!gone()) await exit;
rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
if (failed) {
  console.error(`[desktop] the build does not work. ${failed.message}\n${said.slice(-3000)}`);
  process.exit(1);
}
console.info("[desktop] the build opens new books, signs in and makes a backup");
