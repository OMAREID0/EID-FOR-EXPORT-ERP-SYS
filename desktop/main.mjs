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
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { copyBeforeUpgrade, isOlderThanBooks, versionOfBooks } from "./books-version.mjs";
import { acquirePlantLock } from "./file-lock.mjs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DESKTOP_PORT, plantPaths, PRODUCT_NAME } from "./data-dir.mjs";
import { HOST, serverEnv, serverUrl } from "./server-env.mjs";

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
/** The address of the books, once they are open. */
let url = null;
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

const both = (ar, en) => `${ar}\n${en}`;

function answers(port) {
  return new Promise((resolve) => {
    const socket = createConnection({ port, host: HOST });
    socket.once("connect", () => {
      socket.end();
      resolve(true);
    });
    socket.once("error", () => {
      socket.destroy();
      resolve(false);
    });
  });
}

/** The first start on a slow PC, with a virus scan, can take a while. */
async function waitForServer(port, timeoutMs = 90_000) {
  const end = Date.now() + timeoutMs;
  while (!(await answers(port))) {
    if (child?.exitCode != null || Date.now() > end) {
      throw new Error(both(
        "البرنامج لم يبدأ. التفاصيل في مجلد logs داخل مجلد البيانات.",
        "The program did not start. See the logs folder in the data folder.",
      ));
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

const LOG_LIMIT = 5_000_000;

/** The log of the server. The one before it is kept once, so it never fills the disk. */
function openLog() {
  const file = join(paths.logs, "server.log");
  try {
    if (statSync(file, { throwIfNoEntry: false })?.size > LOG_LIMIT) renameSync(file, join(paths.logs, "server-before.log"));
  } catch {
    /* the old log stays */
  }
  return (text) => {
    try {
      writeFileSync(file, text, { flag: "a" });
    } catch {
      /* a full disk must not stop the books */
    }
  };
}

/** A new version changes the tables of the books, so the books are copied before it opens them. */
function prepareBooks(log) {
  if (isOlderThanBooks(paths.plant, VERSION)) {
    const books = versionOfBooks(paths.plant);
    throw new Error(both(
      `هذه الدفاتر فتحها إصدار أحدث (${books}). هذا الإصدار ${VERSION}. افتح البرنامج الأحدث.`,
      `These books were opened by a newer version (${books}). This one is ${VERSION}. Open the newer program.`,
    ));
  }
  try {
    const copy = copyBeforeUpgrade({ root: paths.root, plant: paths.plant, version: VERSION });
    if (copy) log(`[desktop] books copied to ${copy}\n`);
  } catch (err) {
    throw new Error(both(
      "لم نستطع نسخ الدفاتر قبل التحديث، لذلك لم يتغير شيء. وفّر مساحة على القرص ثم افتح البرنامج مرة أخرى.",
      "The books could not be copied before the update, so nothing was changed. Make some room on the disk and open the program again.",
    ) + `\n\n${err instanceof Error ? err.message : err}`);
  }
}

async function startApi() {
  const entry = serverEntry();
  const port = Number(process.env.PLANT_DESKTOP_PORT || DESKTOP_PORT);
  if (!existsSync(entry)) {
    throw new Error(
      `Server bundle missing (${entry}). Build with npm run desktop:build first.`,
    );
  }
  // Two servers on the same books would damage them. One that lost its window ends by itself.
  for (let tries = 0; await answers(port); tries += 1) {
    if (tries < 20) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      continue;
    }
    throw new Error(both(
      "نسخة قديمة من البرنامج ما زالت تعمل في الخلفية. أعد تشغيل الكمبيوتر ثم افتح البرنامج.",
      "An old copy of the program still runs in the background. Restart the PC, then open the program.",
    ));
  }
  const log = openLog();
  prepareBooks(log);
  child = spawn(process.execPath, [entry], {
    env: serverEnv({ paths, exeDir: exeDir(), version: VERSION, closeToken: CLOSE_TOKEN, windowPid: process.pid, port }),
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  child.stdout?.on("data", log);
  child.stderr?.on("data", log);
  child.on("exit", (code) => {
    if (url && code && mainWindow && !mainWindow.isDestroyed()) {
      dialog.showErrorBox(PRODUCT_NAME, both(
        "توقف البرنامج. أغلقه وافتحه مرة أخرى. ما رحّلته محفوظ.",
        `The program stopped (${code}). Close it and open it again. What was posted is kept.`,
      ));
    }
  });
  await waitForServer(port);
  return serverUrl(port);
}

const TITLE = `${PRODUCT_NAME} ${VERSION}`;

/** What went wrong, or null. The server makes no new file when the books did not change. */
async function lastBackup() {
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
function backupBeforeClosing() {
  let saving = false;
  let done = false;
  mainWindow.on("close", (event) => {
    // Closed while it was still opening: there is nothing to save yet.
    if (done || !url || !child || child.exitCode != null) return;
    event.preventDefault();
    if (saving) return;
    saving = true;
    mainWindow.setTitle(`${TITLE} — جاري حفظ نسخة احتياطية… Saving a backup…`);
    lastBackup()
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

/** What stands in the window until the books are open. */
const OPENING = `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8">
<body style="margin:0;height:100vh;display:grid;place-content:center;text-align:center;background:#14110f;color:#efe7da;font:20px 'Segoe UI',sans-serif">
<p style="margin:0">جاري فتح الدفاتر…</p><p dir="ltr" style="margin:8px 0 0;font-size:15px;opacity:.65">Opening the books…</p></body></html>`)}`;

function createWindow() {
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
  // The tables of the day page are wide.
  mainWindow.once("ready-to-show", () => mainWindow?.maximize());
  backupBeforeClosing();
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
  const shown = mainWindow.loadURL(OPENING).catch(() => undefined);
  // The books do not wait for it longer than this.
  return Promise.race([shown, new Promise((resolve) => setTimeout(resolve, 3000))]);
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

ipcMain.handle("open-data-folder", () => shell.openPath(paths.root));
ipcMain.handle("open-backups-folder", () => {
  mkdirSync(paths.backups, { recursive: true });
  return shell.openPath(paths.backups);
});

ipcMain.handle("choose-folder", async () => {
  const picked = await dialog.showOpenDialog(mainWindow, { properties: ["openDirectory", "createDirectory"] });
  return picked.canceled ? null : (picked.filePaths[0] ?? null);
});

// The question box of the browser leaves the page without the keyboard on Windows, so this one asks.
ipcMain.on("confirm", (event, question, yes, no) => {
  const choice = dialog.showMessageBoxSync(mainWindow, {
    type: "question", title: TITLE, message: String(question), buttons: [String(yes), String(no)], defaultId: 0, cancelId: 1, noLink: true,
  });
  event.returnValue = choice === 0;
  mainWindow?.webContents.focus();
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
      dialog.showErrorBox(PRODUCT_NAME, both(
        "البرنامج مفتوح بالفعل، أو نسخة أخرى تستعمل نفس مجلد البيانات. أغلق النافذة الأخرى أولًا.",
        "The program is already open, or another copy uses the same data folder. Close the other window first.",
      ));
      app.quit();
      return;
    }
    try {
      await createWindow();
      url = await startApi();
      await mainWindow?.loadURL(url);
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
