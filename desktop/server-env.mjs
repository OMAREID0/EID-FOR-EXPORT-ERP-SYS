import { DESKTOP_PORT } from "./data-dir.mjs";

/** The books are served to this PC only. */
export const HOST = "127.0.0.1";

export const serverUrl = (port = DESKTOP_PORT) => `http://${HOST}:${port}`;

/**
 * What the server of the books is told when it starts. The window and the check of a new build
 * (scripts/desktop-check.mjs) use the same list, so what was checked is what he gets.
 * @param {{
 *   paths: ReturnType<typeof import("./data-dir.mjs").plantPaths>,
 *   exeDir: string,
 *   version: string,
 *   closeToken: string,
 *   windowPid: number,
 *   port?: number,
 *   env?: NodeJS.ProcessEnv,
 * }} opts
 */
export function serverEnv({ paths, exeDir, version, closeToken, windowPid, port = DESKTOP_PORT, env = process.env }) {
  const all = {
    ...env,
    ELECTRON_RUN_AS_NODE: "1",
    PLANT_DESKTOP: "1",
    PLANT_GO_LIVE: "1",
    PLANT_VERSION: version,
    PLANT_DATA_DIR: paths.plant,
    PLANT_ROOT: paths.root,
    PLANT_FILES_DIR: paths.files,
    PLANT_EXE_DIR: exeDir,
    PLANT_CLOSE_TOKEN: closeToken,
    // The server ends when this process is gone.
    PLANT_WINDOW_PID: String(windowPid),
    // The only address a sign-in is taken from.
    BETTER_AUTH_URL: serverUrl(port),
    HOST,
    PORT: String(port),
    NITRO_HOST: HOST,
    NITRO_PORT: String(port),
    NODE_ENV: "production",
  };
  // The factory program always opens the books in its own folder, whatever is set on this PC.
  delete all.DATABASE_URL;
  delete all.PLANT_DEMO;
  return all;
}
