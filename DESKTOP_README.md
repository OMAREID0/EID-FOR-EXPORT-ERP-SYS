# Plant Ledger on a factory PC

## How to run

Double-click **PlantLedger.exe**. No Node, Docker, or Python install.

First launch creates the data folder, applies database migrations, then opens the books. If there is no user yet, create the plant admin on the sign-in screen (same as before).

Windows Defender may scan the file the first time. That is normal. We do not ship an Authenticode certificate yet, so SmartScreen may warn; that is not a virus.

## Where data lives

The `.exe` is the program. **Your stock, lots, cut dates, and users are not inside it.**

Default (installed / copied to Program Files or Desktop):

```
%AppData%\PlantLedger\
  plant\              live books (PGLite — embedded Postgres files)
  container-files\    scanned BL / invoice PDFs
  backups\
  logs\
  plant.lock          stops a second copy writing the same books
```

Portable (USB / shared folder): put `portable.lock` next to `PlantLedger.exe`. Data is then:

```
.\data\plant\
.\data\container-files\
.\data\backups\
```

The zip **PlantLedger-Portable** already has `portable.lock`.

## Backup

In **Settings**:

- **Backup** downloads a JSON snapshot (use this to email or keep a copy).
- **Backup now** writes `data\backups\erp-YYYYMMDDHHMM.json` (or `%AppData%\PlantLedger\backups\`).

Copy the whole data folder while the app is **closed** if you want a full file-level copy.

## Move to another PC

1. Close Plant Ledger.
2. Copy `PlantLedger.exe`.
3. Copy the data folder (`%AppData%\PlantLedger` or `.\data`).
4. On the new PC, put the exe where you want it. For a USB-style copy, keep `portable.lock` next to the exe so it keeps using `.\data`.

## Update

Replace **only** `PlantLedger.exe`. Do not overwrite `plant\`, `data\`, or `backups\`. Newer versions run migrations on startup.

## What “one file” includes

Inside the exe: the app, the window, Node, Chromium, migrations, empty catalogs.

**Not** inside the exe: live quantities, wood lots, cut dates, customers, passwords, scans.

The portable Windows file is a **self-extracting** exe (Electron). First run unpacks a cache under LocalAppData. You still launch one file. Size of the current build is about **74 MB**.

The local API binds **127.0.0.1 only**. It is not a LAN server. A second double-click focuses the first window.

## Build (developers)

On a machine with Node 22:

```
npm install
npm run desktop:build
```

Output: `dist/desktop/PlantLedger.exe` and `dist/desktop/PlantLedger-Portable\`.

Needs a Windows machine or electron-builder’s Windows toolchain (Wine on Linux) to produce the `.exe`. This Linux preview keeps serving the same web app as before.
