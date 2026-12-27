#!/usr/bin/env node
/**
 * Starts the built server the way the desktop program starts it, on an empty data folder: the
 * first sign-in, the last backup and the end, a second start, books that are damaged, and the end of
 * the server when its window is gone. A build that cannot do this stops here, and not on the factory PC.
 */
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
const env = serverEnv({ paths, exeDir: root, version: "check", token: "check", windowPid: window.pid, port: PORT });
delete env.PLANT_ADMIN_PASSWORD;

let server = null;
let ended = null;
let said = "";
function start() {
  server = spawn(process.execPath, [join(process.cwd(), ".output", "server", "index.mjs")], { env, stdio: ["ignore", "pipe", "pipe"] });
  for (const stream of [server.stdout, server.stderr]) stream.on("data", (text) => (said += text));
  ended = new Promise((resolve) => server.once("exit", resolve));
}
const gone = () => server.exitCode != null || server.signalCode != null;
async function end(what) {
  await Promise.race([ended, new Promise((resolve) => setTimeout(resolve, 10_000))]);
  if (!gone()) throw new Error(`The server goes on ${what}.`);
}

async function until(what, test) {
  for (let tries = 0; tries < 300; tries += 1) {
    const got = await test().catch(() => undefined);
    if (got) return got;
    if (gone()) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`${what} did not come.`);
}

/** What the window asks: src/routes/api/window.ts. */
const ask = async (what) => (await fetch(`${url}/api/window?ask=${what}`, { method: "POST", headers: { "x-window-token": "check" } })).json();
const opened = () => until("The answer of the server", () => ask("open"));

async function signIn(password) {
  const answer = await fetch(`${url}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: url },
    body: JSON.stringify({ email: "0m-ar", password }),
  });
  if (!answer.ok) throw new Error(`The sign-in answers ${answer.status}: ${await answer.text()}`);
}

async function check() {
  start();
  const first = await opened();
  if (!first.ok) throw new Error(`New books do not open: ${first.error}`);
  const page = await (await fetch(url)).text();
  if (!page.includes("<html")) throw new Error("The first page is not a page.");
  const password = await until("The first password", async () => readFileSync(join(paths.plant, "admin.secret"), "utf8").trim());
  await signIn(password);
  const { error } = await ask("backup");
  if (error || !readdirSync(paths.backups).some((name) => name.endsWith(".json.gz"))) throw new Error(`No backup was made: ${error}`);
  await ask("end");
  await end("after its end");

  start();
  const second = await opened();
  if (!second.ok) throw new Error(`The books do not open again: ${second.error}`);
  await signIn(password);
  await ask("end");
  await end("after its second end");

  // As a disk leaves them that wrote only a part.
  writeFileSync(join(paths.plant, "global", "pg_control"), "");
  start();
  const damaged = await opened();
  if (damaged.ok !== false || !damaged.error || damaged.backup !== null) throw new Error(`Damaged books are not named: ${JSON.stringify(damaged)}`);
  window.kill();
  await end("without its window");
}

let failed = null;
try {
  await check();
} catch (err) {
  failed = err;
}
window.kill();
server.kill();
await ended;
rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
if (failed) {
  console.error(`[desktop] the build does not work. ${failed.message}\n${said.slice(-3000)}`);
  process.exit(1);
}
console.info("[desktop] the build opens new books, signs in, makes a backup, ends, opens them again, and says when they are damaged");
