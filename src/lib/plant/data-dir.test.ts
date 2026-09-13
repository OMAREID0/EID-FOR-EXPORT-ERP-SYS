import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { join } from "node:path";
import { isDesktopMode, isPortableLock, plantPaths, resolvePlantRoot } from "../../../desktop/data-dir.mjs";

describe("desktop data dir", () => {
  it("preview/dev stays {cwd}/Data", () => {
    const root = resolvePlantRoot({
      env: {},
      cwd: "/work",
      home: "/home/u",
      platform: "linux",
      exists: () => false,
      packaged: false,
    });
    assert.equal(root, join("/work", "Data"));
  });

  it("Windows AppData when desktop", () => {
    const root = resolvePlantRoot({
      env: { PLANT_DESKTOP: "1", APPDATA: "C:\\\\Users\\\\sam\\\\AppData\\\\Roaming" },
      cwd: "C:\\\\app",
      home: "C:\\\\Users\\\\sam",
      platform: "win32",
      exists: () => false,
      packaged: true,
    });
    assert.match(root, /PlantLedger$/);
    assert.match(root, /AppData/);
  });

  it("portable.lock next to exe uses .\\data", () => {
    const exe = "/usb/PlantLedger";
    const root = resolvePlantRoot({
      env: { PLANT_DESKTOP: "1", PLANT_EXE_DIR: exe },
      cwd: exe,
      home: "/home/u",
      platform: "win32",
      exists: (p: string) => String(p).endsWith("portable.lock"),
      packaged: true,
    });
    assert.equal(root, join(exe, "data"));
    const paths = plantPaths({
      env: { PLANT_DESKTOP: "1", PLANT_EXE_DIR: exe },
      cwd: exe,
      home: "/home/u",
      platform: "win32",
      exists: (p: string) => String(p).endsWith("portable.lock"),
      packaged: true,
    });
    assert.equal(paths.plant, join(exe, "data", "plant"));
    assert.equal(paths.files, join(exe, "data", "container-files"));
    assert.equal(paths.backups, join(exe, "data", "backups"));
  });

  it("PLANT_ROOT wins", () => {
    const root = resolvePlantRoot({
      env: { PLANT_ROOT: "/opt/books", PLANT_DESKTOP: "1" },
      cwd: "/x",
      home: "/h",
      platform: "linux",
      exists: () => false,
    });
    assert.equal(root, "/opt/books");
  });

  it("isDesktopMode", () => {
    assert.equal(isDesktopMode({}), false);
    assert.equal(isDesktopMode({ PLANT_DESKTOP: "1" }), true);
  });

  it("portable lock names", () => {
    assert.equal(isPortableLock("/app", (p: string) => p.endsWith("PlantLedger.portable")), true);
    assert.equal(isPortableLock("/app", () => false), false);
  });
});
