import { mkdirSync, unlinkSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { plantDataDir } from "./persist.ts";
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
  const plant = plantDataDir();
  if (plant) return join(dirname(plant), "container-files");
  return join(process.cwd(), "Data", "container-files");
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

export function writeContainerFile(shipmentId: number, fileId: number, bytes: Buffer): string {
  const dir = join(containerFilesRoot(), String(shipmentId));
  mkdirSync(dir, { recursive: true });
  const stored = String(fileId);
  writeFileSync(join(dir, stored), bytes);
  return stored;
}

export function readContainerFile(shipmentId: number, storedName: string): Buffer {
  return readFileSync(join(containerFilesRoot(), String(shipmentId), storedName));
}

export function removeContainerFile(shipmentId: number, storedName: string) {
  try {
    unlinkSync(join(containerFilesRoot(), String(shipmentId), storedName));
  } catch {
    /* missing is fine */
  }
}

export function removeShipmentFiles(shipmentId: number) {
  try {
    rmSync(join(containerFilesRoot(), String(shipmentId)), { recursive: true, force: true });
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
