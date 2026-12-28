/**
 * eid erp desktop shell.
 * Window + local API on 127.0.0.1 only. Data stays in AppData or .\data.
 */
import { app, BrowserWindow, dialog, ipcMain, Menu, session, shell } from "electron";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { request } from "node:http";
import { createConnection } from "node:net";
import {
  closeSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { copyBeforeUpgrade, isOlderThanBooks, stamp, versionOfBooks } from "./books-version.mjs";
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
/** The books are open, and the window shows them. */
let open = false;
let lockFd = null;
const PORT = Number(process.env.PLANT_DESKTOP_PORT || DESKTOP_PORT);
/** Only this window may ask the server what is in src/routes/api/window.ts. */
const TOKEN = randomBytes(24).toString("hex");

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Not with fetch, which gives up after five minutes. An old disk may need longer after a power cut. */
function ask(what, ms) {
  return new Promise((resolve, reject) => {
    const options = { method: "POST", headers: { "x-window-token": TOKEN }, signal: AbortSignal.timeout(ms) };
    const asked = request(`${serverUrl(PORT)}/api/window?ask=${what}`, options, (answer) => {
      let text = "";
      answer.on("data", (part) => (text += part));
      answer.on("end", () => (answer.statusCode === 200 ? resolve(JSON.parse(text)) : reject(new Error(`Server answer ${answer.statusCode}`))));
    });
    asked.on("error", reject);
    asked.end();
  });
}

const MINUTE = 60_000;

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

function answers() {
  return new Promise((resolve) => {
    const socket = createConnection({ port: PORT, host: HOST });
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
async function waitForServer(timeoutMs = 90_000) {
  const end = Date.now() + timeoutMs;
  while (!(await answers())) {
    if (child?.exitCode != null || Date.now() > end) {
      throw new Error(both(
        "البرنامج لم يبدأ. التفاصيل في مجلد logs داخل مجلد البيانات.",
        "The program did not start. See the logs folder in the data folder.",
      ));
    }
    await wait(150);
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

async function startServer(log) {
  const entry = serverEntry();
  if (!existsSync(entry)) {
    throw new Error(
      `Server bundle missing (${entry}). Build with npm run desktop:build first.`,
    );
  }
  // Two servers on the same books would damage them. One that lost its window ends by itself.
  for (let tries = 0; await answers(); tries += 1) {
    if (tries < 20) {
      await wait(250);
      continue;
    }
    throw new Error(both(
      "نسخة قديمة من البرنامج ما زالت تعمل في الخلفية. أعد تشغيل الكمبيوتر ثم افتح البرنامج.",
      "An old copy of the program still runs in the background. Restart the PC, then open the program.",
    ));
  }
  prepareBooks(log);
  child = spawn(process.execPath, [entry], {
    env: serverEnv({ paths, exeDir: exeDir(), version: VERSION, token: TOKEN, windowPid: process.pid, port: PORT }),
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  child.stdout?.on("data", log);
  child.stderr?.on("data", log);
  child.on("exit", (code) => {
    if (open && code && mainWindow && !mainWindow.isDestroyed()) {
      dialog.showErrorBox(PRODUCT_NAME, diskIsFull()
        ? both(
            "القرص ممتلئ، فتوقف البرنامج. وفّر مساحة عليه، ثم أغلق البرنامج وافتحه مرة أخرى. ما رحّلته محفوظ.",
            "The disk is full, so the program stopped. Make some room on it, then close the program and open it again. What was posted is kept.",
          )
        : both(
            "توقف البرنامج. أغلقه وافتحه مرة أخرى. ما رحّلته محفوظ. راجع آخر ما كتبته قبل أن تكتبه من جديد.",
            `The program stopped (${code}). Close it and open it again. What was posted is kept. Look for the last thing you typed before you type it again.`,
          ));
    }
  });
  await waitForServer();
}

const gone = () => new Promise((resolve) => {
  if (child.exitCode != null || child.signalCode != null) resolve();
  else child.once("exit", resolve);
});

const TITLE = `${PRODUCT_NAME} ${VERSION}`;

/** With less than 200 MB the books cannot write what they have to. */
function diskIsFull() {
  try {
    const { bavail, bsize } = statfsSync(paths.root);
    return bavail * bsize < 200_000_000;
  } catch {
    return false;
  }
}

/** When a backup was made, and what is in it. */
const about = ({ at, until }) => [
  `${at.slice(0, 16)}${until ? `، وفيها الدفاتر حتى يوم ${until}` : until === "" ? "، وفيها ما كُتب قبل أول ترحيل" : ""}`,
  `${at.slice(0, 16)}${until ? `, with the books until ${until}` : until === "" ? ", with what was typed before anything was posted" : ""}`,
];

/** What to do with books that do not open: "again", "back" or "close". */
function askAboutBooks(error, backup) {
  const [ar, en] = backup === null
    ? [
        "حاول مرة أخرى أولًا. لا توجد نسخة احتياطية على هذا الكمبيوتر. يمكنك أن تبدأ بدفاتر فارغة، ثم تختار مجلد النسخ في الإعدادات وتسترجع آخر نسخة منه.",
        "Try again first. There is no backup on this PC. You can start with empty books, then choose the folder of your backups in Settings and restore the last one.",
      ]
    : [
        `حاول مرة أخرى أولًا. ${backup ? `آخر نسخة احتياطية: ${about(backup)[0]}. ` : ""}عند استرجاعها تبقى الدفاتر التالفة محفوظة في مجلد آخر، وتختار كلمة مرور من جديد.`,
        `Try again first. ${backup ? `The last backup: ${about(backup)[1]}. ` : ""}When it is put back, the damaged books are kept in another folder, and you choose a password again.`,
      ];
  const choice = dialog.showMessageBoxSync(mainWindow, {
    type: "error",
    title: TITLE,
    message: diskIsFull()
      ? both("لم تُفتح الدفاتر، لأن القرص ممتلئ. وفّر مساحة عليه، ثم حاول مرة أخرى.", "The books do not open, because the disk is full. Make some room on it, then try again.")
      : both("لم تُفتح الدفاتر. ربما انقطعت الكهرباء أثناء الكتابة على القرص.", "The books do not open. Perhaps the power went while they were being written."),
    detail: `${both(ar, en)}\n\n${error}`,
    buttons: ["حاول مرة أخرى · Try again", backup === null ? "ابدأ بدفاتر فارغة · Empty books" : "استرجاع آخر نسخة · Put the last backup back", "إغلاق · Close"],
    defaultId: 0,
    cancelId: 2,
    noLink: true,
  });
  return ["again", "back", "close"][choice];
}

const ASIDE = "plant-damaged-";
/**
 * Lies in the folder of the damaged books until a backup is in their place, and names the one that
 * he chose. It goes aside together with them, so a start after a power cut goes on with it.
 */
const PUT_BACK = "put-back.txt";

const waitingNotes = () =>
  readdirSync(paths.root)
    .filter((name) => name.startsWith(ASIDE))
    .map((name) => join(paths.root, name, PUT_BACK))
    .filter((note) => existsSync(note));

/** A virus scanner can hold a file for a moment. */
function forgetBack() {
  for (const note of waitingNotes()) rmSync(note, { force: true, recursive: true, maxRetries: 20, retryDelay: 100 });
}

function chosenBackup(note) {
  try {
    return readFileSync(note, "utf8");
  } catch {
    // It only helps to say that an older one was put back.
    return "";
  }
}

/** "done", or what he chose when the program behind the window ended before the backup was back: "again" or "close". */
async function putLastBack(chosen) {
  const back = await ask("putBack", 60 * MINUTE).catch((err) => ({ ok: false, error: String(err) }));
  // The window was closed in the middle. The next start goes on with it, also after a power cut.
  if (!mainWindow) return "close";
  // A server that ended gives no answer. That is seen a moment later.
  if (!back.ok) await Promise.race([gone(), wait(1000)]);
  if (!back.ok && (child.exitCode != null || child.signalCode != null)) {
    const choice = dialog.showMessageBoxSync(mainWindow, {
      type: "error",
      title: TITLE,
      message: diskIsFull()
        ? both("القرص ممتلئ، فلم تُسترجع النسخة. وفّر مساحة عليه، ثم حاول مرة أخرى.", "The disk is full, so the backup was not put back. Make some room on it, then try again.")
        : both("توقف البرنامج قبل أن تُسترجع النسخة.", "The program stopped before the backup was put back."),
      detail: both(
        "إذا أغلقته فسيكمل عند فتحه مرة أخرى. ويمكنك أن تفتح دفاتر فارغة، ثم تختار نسخة أخرى من الإعدادات.",
        "If you close it, it goes on when you open it again. Or open empty books, and choose another backup in Settings.",
      ),
      buttons: ["حاول مرة أخرى · Try again", "افتح دفاتر فارغة · Empty books", "إغلاق · Close"],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    });
    if (choice === 1) forgetBack();
    return choice === 2 ? "close" : "again";
  }
  forgetBack();
  if (!back.ok) {
    dialog.showErrorBox(PRODUCT_NAME, `${both(
      "لم تُسترجع النسخة. الدفاتر الآن فارغة. اختر نسخة أخرى من الإعدادات.",
      "The backup was not put back. The books are empty now. Choose another one in Settings.",
    )}\n\n${back.error}`);
  } else if (chosen && chosen !== back.backup.name) {
    const [ar, en] = about(back.backup);
    dialog.showErrorBox(PRODUCT_NAME, both(
      `هذه النسخة تالفة أيضًا، فرجعت نسخة أقدم: ${ar}. اكتب ما بعدها من جديد.`,
      `That backup is damaged too, so an older one was put back: ${en}. Type again what came after it.`,
    ));
  }
  return "done";
}

/** Windows can hold the files for a moment after the server is gone. */
async function setBooksAside(backup) {
  const note = join(paths.plant, PUT_BACK);
  if (backup === null) rmSync(note, { force: true });
  else writeFileSync(note, backup?.name ?? "", { flush: true });
  const aside = join(paths.root, `${ASIDE}${stamp(new Date())}`);
  for (let tries = 1; ; tries += 1) {
    try {
      renameSync(paths.plant, aside);
      break;
    } catch (err) {
      if (tries < 40) {
        await wait(250);
        continue;
      }
      rmSync(note, { force: true });
      throw new Error(`${both(
        "برنامج آخر يستعمل ملفات الدفاتر، فلم يتغير شيء. أعد تشغيل الكمبيوتر، ثم افتح البرنامج مرة أخرى.",
        "Another program holds the files of the books, so nothing was changed. Restart the PC, then open the program again.",
      )}\n\n${err.message}`);
    }
  }
  mkdirSync(paths.plant, { recursive: true });
}

/** Returns false when they do not open and he closes the program. */
async function openBooks() {
  const log = openLog();
  await startServer(log);
  for (;;) {
    // After a power cut the engine first goes through all its files, which can take minutes on an old disk.
    const { ok, error, backup } = await ask("open", 60 * MINUTE).catch((err) => ({ ok: false, error: String(err) }));
    if (!mainWindow) return false;
    if (ok) {
      const [note] = waitingNotes();
      const next = note ? await putLastBack(chosenBackup(note)) : "done";
      if (next !== "again") return next === "done" && mainWindow != null;
      await startServer(log);
      continue;
    }
    log(`[desktop] the books do not open: ${error}\n`);
    const choice = askAboutBooks(error, backup);
    child.kill("SIGKILL");
    await gone();
    if (choice === "close") return false;
    if (choice === "back") await setBooksAside(backup);
    await startServer(log);
  }
}

/** What went wrong, or null. The server makes no new file when the books did not change. */
async function lastBackup() {
  // The day page keeps what was typed in the last moment.
  await mainWindow.webContents.executeJavaScript(`window.dispatchEvent(new Event("plant-closing"))`).catch(() => undefined);
  await wait(400);
  return (await ask("backup", 3 * MINUTE)).error;
}

/** The server closes the books and ends by itself, so the next start has nothing to repair. */
async function endServer() {
  const ended = gone();
  await ask("end", MINUTE / 2).catch(() => undefined);
  await Promise.race([ended, wait(5000)]);
}

/** The window waits for the backup before it goes, and says so when it failed. */
function backupBeforeClosing() {
  let saving = false;
  let done = false;
  mainWindow.on("close", (event) => {
    // Closed while it was still opening: there is nothing to save yet.
    if (done || !open || child.exitCode != null) return;
    event.preventDefault();
    if (saving) return;
    saving = true;
    mainWindow.setTitle(`${TITLE} — جاري حفظ نسخة احتياطية… Saving a backup…`);
    lastBackup()
      .catch((err) => (err instanceof Error ? err.message : String(err)))
      .then(async (error) => {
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
        await endServer();
        mainWindow.close();
      });
  });
  // He shuts the PC down with the program open. Windows waits for it for a moment.
  mainWindow.on("query-session-end", (event) => {
    if (done || !open) return;
    event.preventDefault();
    mainWindow.close();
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
    webPreferences: {
      preload: join(here, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow.setMenuBarVisibility(false);
  // The tables of the day page are wide.
  mainWindow.once("ready-to-show", () => mainWindow?.maximize());
  backupBeforeClosing();
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
  const shown = mainWindow.loadURL(OPENING).catch(() => undefined);
  // The books do not wait for it longer than this.
  return Promise.race([shown, wait(3000)]);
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

// The menu is not shown. Its keys work: Ctrl with + - 0 for the size of the letters, Ctrl+R to read
// the page again, and Ctrl+Shift+I for who repairs the program.
Menu.setApplicationMenu(Menu.buildFromTemplate([{
  label: PRODUCT_NAME,
  submenu: [
    { role: "zoomIn" }, { role: "zoomIn", accelerator: "CommandOrControl+=" }, { role: "zoomOut" }, { role: "resetZoom" },
    { role: "reload" }, { role: "toggleDevTools" },
  ],
}]));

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
    // The spell checker would fetch a word list from the internet, and mark names as wrong.
    session.defaultSession.setSpellCheckerLanguages([]);
    try {
      await createWindow();
      if (await openBooks()) {
        open = true;
        await mainWindow?.loadURL(serverUrl(PORT));
      } else {
        app.quit();
      }
    } catch (err) {
      dialog.showErrorBox(PRODUCT_NAME, err instanceof Error ? err.message : String(err));
      app.quit();
    }
  });
}

app.on("window-all-closed", () => app.quit());

// Only after the window is gone. It asks the server for the last backup before it goes.
app.on("will-quit", () => {
  stopChild();
  releaseFileLock();
});

process.on("exit", () => {
  stopChild();
  releaseFileLock();
});
