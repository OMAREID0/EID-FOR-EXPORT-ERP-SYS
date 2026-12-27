#!/usr/bin/env node
/**
 * Build a Windows portable PlantLedger.exe (Electron + Nitro node_server).
 * Data is never baked into the exe.
 */
import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const root = process.cwd();
const out = join(root, "dist", "desktop");

function run(cmd, args, extraEnv = {}) {
  console.info(`[desktop] ${cmd} ${args.join(" ")}`);
  const pathKey = process.platform === "win32" ? "Path" : "PATH";
  const bin = join(root, "node_modules", ".bin");
  const r = spawnSync(cmd, args, {
    cwd: root,
    stdio: "inherit",
    env: {
      ...process.env,
      [pathKey]: `${bin}${process.platform === "win32" ? ";" : ":"}${process.env[pathKey] ?? process.env.PATH ?? ""}`,
      ...extraEnv,
    },
    shell: process.platform === "win32",
  });
  if (r.status !== 0) {
    process.exit(r.status ?? 1);
  }
}

process.env.PLANT_DESKTOP_BUILD = "1";
run("node", ["scripts/with-app-env.mjs", "vite", "build"], { PLANT_DESKTOP_BUILD: "1" });

const server = join(root, ".output", "server", "index.mjs");
if (!existsSync(server)) {
  console.error(`[desktop] missing ${server} — node_server preset did not emit a listener.`);
  process.exit(1);
}

// The database engine reads these three files from its own folder. The bundler leaves them out.
const engine = join(root, "node_modules", "@electric-sql", "pglite", "dist");
for (const file of ["pglite.data", "pglite.wasm", "initdb.wasm"]) {
  cpSync(join(engine, file), join(root, ".output", "server", "_libs", file));
}

// The bundle is started as the program starts it: new books, the first sign-in, a backup.
run("node", ["scripts/desktop-check.mjs"]);

const target = process.argv.includes("--linux")
  ? ["--linux", "dir"]
  : process.argv.includes("--dir")
    ? ["--linux", "dir"]
    : ["--win", "portable", "--x64"];

run("npx", ["electron-builder", ...target, "--config", "desktop/electron-builder.yml"]);

mkdirSync(out, { recursive: true });
const portableZipDir = join(out, "PlantLedger-Portable");
if (existsSync(join(out, "PlantLedger.exe"))) {
  mkdirSync(portableZipDir, { recursive: true });
  cpSync(join(out, "PlantLedger.exe"), join(portableZipDir, "PlantLedger.exe"));
  writeFileSync(join(portableZipDir, "portable.lock"), "portable\n");
  mkdirSync(join(portableZipDir, "data"), { recursive: true });
  writeFileSync(
    join(portableZipDir, "README.txt"),
    "Double-click PlantLedger.exe. Books are stored in the data folder next to this file.\nReplace the exe to update. Never overwrite the data folder.\n",
  );
  console.info(`[desktop] portable folder ${portableZipDir}`);
}

console.info("[desktop] done");
