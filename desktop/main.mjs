/**
 * eid erp desktop shell.
 * Window + local API on 127.0.0.1 only. Data stays in AppData or .\data.
 */
import { app, BrowserWindow, dialog, ipcMain, shell } from "electron";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createConnection } from "node:net";
import {
  closeSync,
  existsSync,
  mkdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { acquirePlantLock } from "./file-lock.mjs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DESKTOP_PORT, plantPaths, PRODUCT_NAME } from "./data-dir.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const PACKAGED = app.isPackaged;
const VERSION = app.getVersion();

function exeDir() {
  if (process.env.PORTABLE_EXECUTABLE_DIR) return process.env.PORTABLE_EXECUTABLE_DIR;
  if (PACKAGED) return dirname(process.execPath);
  return process.cwd();
}

const paths = plantPaths({
  env: {
    ...process.env,
    PLANT_DESKTOP: "1",
    PLANT_EXE_DIR: exeDir(),
    PORTABLE_EXECUTABLE_DIR: process.env.PORTABLE_EXECUTABLE_DIR,
  },
  cwd: process.cwd(),
  packaged: PACKAGED,
  exists: existsSync,
});

mkdirSync(paths.plant, { recursive: true });
mkdirSync(paths.files, { recursive: true });
mkdirSync(paths.backups, { recursive: true });
mkdirSync(paths.logs, { recursive: true });

let child = null;
let mainWindow = null;
let lockFd = null;
/** Only this window may ask the server for the last backup. */
const CLOSE_TOKEN = randomBytes(24).toString("hex");

function takeFileLock() {
  const fd = acquirePlantLock(paths.lock);
  if (fd == null) return false;
  lockFd = fd;
  return true;
}

/** Only the copy that took the lock may remove it. A refused second copy must leave it. */
function releaseFileLock() {
  if (lockFd == null) return;
  const fd = lockFd;
  lockFd = null;
  try {
    closeSync(fd);
  } catch {
    /* ignore */
  }
  try {
    unlinkSync(paths.lock);
  } catch {
    /* ignore */
  }
}

function serverEntry() {
  if (PACKAGED) {
    return join(process.resourcesPath, "nitro", "server", "index.mjs");
  }
  return join(process.cwd(), ".output", "server", "index.mjs");
}

function waitPort(port, host, timeoutMs = 20000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const s = createConnection({ port, host }, () => {
        s.end();
        resolve(true);
      });
      s.on("error", () => {
        s.destroy();
        if (Date.now() - start > timeoutMs) {
          reject(new Error("Desktop server did not start. Check logs in the data folder."));
        } else {
          setTimeout(attempt, 150);
        }
      });
    };
    attempt();
  });
}

async function startApi() {
  const entry = serverEntry();
  const port = String(process.env.PLANT_DESKTOP_PORT || DESKTOP_PORT);
  const host = "127.0.0.1";
  if (!existsSync(entry)) {
    throw new Error(
      `Server bundle missing (${entry}). Build with npm run desktop:build first.`,
    );
  }
  const logFile = join(paths.logs, "server.log");
  const env = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: "1",
    PLANT_DESKTOP: "1",
    PLANT_GO_LIVE: "1",
    PLANT_DATA_DIR: paths.plant,
    PLANT_ROOT: paths.root,
    PLANT_FILES_DIR: paths.files,
    PLANT_EXE_DIR: exeDir(),
    PLANT_CLOSE_TOKEN: CLOSE_TOKEN,
    HOST: host,
    PORT: port,
    NITRO_HOST: host,
    NITRO_PORT: port,
    NODE_ENV: "production",
  };
  child = spawn(process.execPath, [entry], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  const log = (buf) => {
    try {
      writeFileSync(logFile, buf, { flag: "a" });
    } catch {
      /* ignore */
    }
  };
  child.stdout?.on("data", log);
  child.stderr?.on("data", log);
  child.on("exit", (code) => {
    if (mainWindow && !mainWindow.isDestroyed() && code && code !== 0) {
      dialog.showErrorBox(PRODUCT_NAME, `Local books server exited (${code}). See logs in the data folder.`);
    }
  });
  await waitPort(Number(port), host);
  return `http://${host}:${port}`;
}

const TITLE = `${PRODUCT_NAME} ${VERSION}`;

/** What went wrong, or null. The server makes no new file when the books did not change. */
async function lastBackup(url) {
  // The day page keeps what was typed in the last moment.
  await mainWindow.webContents.executeJavaScript(`window.dispatchEvent(new Event("plant-closing"))`).catch(() => undefined);
  await new Promise((resolve) => setTimeout(resolve, 400));
  const response = await fetch(`${url}/api/closing`, {
    method: "POST",
    headers: { "x-close-token": CLOSE_TOKEN },
    signal: AbortSignal.timeout(180_000),
  });
  if (!response.ok) return `Server answer ${response.status}`;
  return (await response.json()).error;
}

/** The window waits for the backup before it goes, and says so when it failed. */
function backupBeforeClosing(url) {
  let saving = false;
  let done = false;
  mainWindow.on("close", (event) => {
    if (done || !child || child.exitCode != null) return;
    event.preventDefault();
    if (saving) return;
    saving = true;
    mainWindow.setTitle(`${TITLE} — جاري حفظ نسخة احتياطية… Saving a backup…`);
    lastBackup(url)
      .catch((err) => (err instanceof Error ? err.message : String(err)))
      .then((error) => {
        saving = false;
        if (error) {
          const choice = dialog.showMessageBoxSync(mainWindow, {
            type: "warning",
            title: PRODUCT_NAME,
            message: "لم تُحفظ النسخة الاحتياطية.\nThe backup was not saved.",
            detail: error,
            buttons: ["رجوع · Go back", "إغلاق بدون نسخة · Close without it"],
            defaultId: 0,
            cancelId: 0,
          });
          if (choice === 0) {
            mainWindow.setTitle(TITLE);
            return;
          }
        }
        done = true;
        mainWindow.close();
      });
  });
}

function createWindow(url) {
  mainWindow = new BrowserWindow({
    title: TITLE,
    width: 1280,
    height: 800,
    minWidth: 1100,
    minHeight: 700,
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(here, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow.once("ready-to-show", () => mainWindow?.show());
  backupBeforeClosing(url);
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
  return mainWindow.loadURL(url);
}

function stopChild() {
  if (child && !child.killed) {
    child.kill("SIGTERM");
    setTimeout(() => {
      try {
        child?.kill("SIGKILL");
      } catch {
        /* ignore */
      }
    }, 2000);
  }
}

ipcMain.handle("desktop-info", () => ({
  version: VERSION,
  root: paths.root,
  plant: paths.plant,
  files: paths.files,
  backups: paths.backups,
  portable: Boolean(process.env.PORTABLE_EXECUTABLE_DIR) || existsSync(join(exeDir(), "portable.lock")),
}));

ipcMain.handle("open-data-folder", () => shell.openPath(paths.root));
ipcMain.handle("open-backups-folder", () => {
  mkdirSync(paths.backups, { recursive: true });
  return shell.openPath(paths.backups);
});

ipcMain.handle("choose-folder", async () => {
  const picked = await dialog.showOpenDialog(mainWindow, { properties: ["openDirectory", "createDirectory"] });
  return picked.canceled ? null : (picked.filePaths[0] ?? null);
});

// Days as 27/12/2026 in the date boxes, with the digits 0-9, whatever language Windows has.
app.commandLine.appendSwitch("lang", "en-GB");

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
  app.whenReady().then(async () => {
    if (!takeFileLock()) {
      dialog.showErrorBox(
        PRODUCT_NAME,
        "eid erp is already open, or another copy is using this data folder.\nClose the other window first.",
      );
      app.quit();
      return;
    }
    try {
      const url = await startApi();
      await createWindow(url);
    } catch (err) {
      dialog.showErrorBox(PRODUCT_NAME, err instanceof Error ? err.message : String(err));
      app.quit();
    }
  });
}

app.on("window-all-closed", () => {
  stopChild();
  releaseFileLock();
  app.quit();
});

app.on("before-quit", () => {
  stopChild();
  releaseFileLock();
});

process.on("exit", () => {
  stopChild();
  releaseFileLock();
});
