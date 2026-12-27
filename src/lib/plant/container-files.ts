import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, unlinkSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { plantFilesDir } from "./persist.ts";
import { PlantError } from "./errors.ts";

export const CONTAINER_FILE_TYPES = [
  "CommercialInvoice",
  "PackingList",
  "ShippingRequest",
  "BillOfLading",
  "Other",
] as const;
export type ContainerFileType = (typeof CONTAINER_FILE_TYPES)[number];

export const MAX_CONTAINER_FILE_BYTES = 15 * 1024 * 1024;

const ALLOWED_MIME = new Set([
  "application/pdf",
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
]);

export function containerFilesRoot(): string {
  return plantFilesDir();
}

export function assertContainerFile(args: { mime: string; size: number; name: string }) {
  const mime = args.mime.toLowerCase();
  const name = args.name.toLowerCase();
  if (name.endsWith(".exe") || name.endsWith(".bat") || name.endsWith(".js") || name.endsWith(".sh")) {
    throw new PlantError("VALIDATION", "That file type is not allowed.");
  }
  if (!ALLOWED_MIME.has(mime)) {
    throw new PlantError("VALIDATION", "Upload PDF, JPG, PNG, or WebP only.");
  }
  if (!(args.size > 0) || args.size > MAX_CONTAINER_FILE_BYTES) {
    throw new PlantError("VALIDATION", "File must be between 1 byte and 15 MB.");
  }
}

/**
 * Every paper gets a name of its own. The numbers start again when the books are emptied, or when
 * an older file is put back, and a paper must never take the place of another one.
 */
export function writeContainerFile(shipmentId: number, fileId: number, bytes: Buffer): string {
  const dir = join(containerFilesRoot(), String(shipmentId));
  mkdirSync(dir, { recursive: true });
  const stored = `${fileId}-${randomBytes(4).toString("hex")}`;
  writeFileSync(join(dir, stored), bytes, { flush: true });
  return stored;
}

export function readContainerFile(shipmentId: number, storedName: string): Buffer {
  const file = join(containerFilesRoot(), String(shipmentId), storedName);
  if (!existsSync(file)) {
    throw new PlantError("NOT_FOUND", "This scanned paper is not on this PC. Choose the folder of your backups in Settings, and it comes back.", 404);
  }
  return readFileSync(file);
}

export function removeContainerFile(shipmentId: number, storedName: string) {
  try {
    unlinkSync(join(containerFilesRoot(), String(shipmentId), storedName));
  } catch {
    /* missing is fine */
  }
}

export function removeAllContainerFiles() {
  try {
    rmSync(containerFilesRoot(), { recursive: true, force: true });
  } catch {
    /* missing is fine */
  }
}
