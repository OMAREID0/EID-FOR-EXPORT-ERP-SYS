#!/usr/bin/env node
/**
 * The database engine reads three files from its own folder, and the bundler leaves them out.
 * `node scripts/pglite-assets.mjs <server folder>` puts them there after a build.
 */
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { projectRoot } from "./with-app-env.mjs";

const [server] = process.argv.slice(2);
if (!server) {
  console.error("usage: node scripts/pglite-assets.mjs <server folder>");
  process.exit(2);
}
const engine = join(projectRoot(), "node_modules", "@electric-sql", "pglite", "dist");
const target = join(projectRoot(), server, "_libs");
mkdirSync(target, { recursive: true });
for (const file of ["pglite.data", "pglite.wasm", "initdb.wasm"]) copyFileSync(join(engine, file), join(target, file));
