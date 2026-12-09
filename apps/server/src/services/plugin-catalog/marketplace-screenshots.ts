import { open } from "node:fs/promises";
import type {
  DbConnection,
  UpsertPluginMarketplaceScreenshotInput,
} from "@bb/db";
import { marketplaceErrorMessage } from "./marketplace-http.js";
import { brandingAssetHash } from "../plugins/app-bundle.js";
import { realPathInside } from "../plugins/install-sources.js";
import {
  resolveEntryScreenshots,
  type MarketplaceEntry,
  type MarketplaceIconBase,
  type MarketplaceScreenshotLocation,
} from "./marketplace-manifest.js";

export const MARKETPLACE_SCREENSHOT_MAX_BYTES = 2 * 1024 * 1024;

const MARKETPLACE_SCREENSHOT_CONCURRENCY = 4;

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_MAGIC = [0xff, 0xd8, 0xff];

function startsWithBytes(bytes: Uint8Array, magic: number[]): boolean {
  return (
    bytes.length >= magic.length &&
    magic.every((byte, index) => bytes[index] === byte)
  );
}

function isWebp(bytes: Uint8Array): boolean {
  const ascii = (offset: number, text: string): boolean =>
    bytes.length >= offset + text.length &&
    text
      .split("")
      .every((char, index) => bytes[offset + index] === char.charCodeAt(0));
  return ascii(0, "RIFF") && ascii(8, "WEBP");
}

export function marketplaceScreenshotContentType(
  filePath: string,
  bytes: Uint8Array,
): string {
  const pathname = filePath.toLowerCase();
  if (pathname.endsWith(".png")) {
    if (!startsWithBytes(bytes, PNG_MAGIC)) {
      throw new Error("screenshot is not a PNG file");
    }
    return "image/png";
  }
  if (pathname.endsWith(".jpg") || pathname.endsWith(".jpeg")) {
    if (!startsWithBytes(bytes, JPEG_MAGIC)) {
      throw new Error("screenshot is not a JPEG file");
    }
    return "image/jpeg";
  }
  if (pathname.endsWith(".webp")) {
    if (!isWebp(bytes)) throw new Error("screenshot is not a WebP file");
    return "image/webp";
  }
  throw new Error("screenshot must be a .png, .jpg, .jpeg, or .webp file");
}

async function readBoundedScreenshotFile(path: string): Promise<Uint8Array> {
  const handle = await open(path, "r");
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile()) throw new Error("screenshot is not a regular file");
    if (metadata.size > MARKETPLACE_SCREENSHOT_MAX_BYTES) {
      throw new Error(
        `screenshot exceeds ${MARKETPLACE_SCREENSHOT_MAX_BYTES} bytes`,
      );
    }
    const buffer = Buffer.allocUnsafe(MARKETPLACE_SCREENSHOT_MAX_BYTES + 1);
    let offset = 0;
    while (offset < buffer.byteLength) {
      const result = await handle.read(
        buffer,
        offset,
        buffer.byteLength - offset,
        offset,
      );
      if (result.bytesRead === 0) break;
      offset += result.bytesRead;
    }
    if (offset > MARKETPLACE_SCREENSHOT_MAX_BYTES) {
      throw new Error(
        `screenshot exceeds ${MARKETPLACE_SCREENSHOT_MAX_BYTES} bytes`,
      );
    }
    return buffer.subarray(0, offset);
  } finally {
    await handle.close();
  }
}

export async function readMarketplaceScreenshots(args: {
  db: DbConnection;
  marketplaceName: string;
  base: MarketplaceIconBase;
  entries: readonly MarketplaceEntry[];
  warn?: (message: string) => void;
}): Promise<UpsertPluginMarketplaceScreenshotInput[]> {
  if (args.base.kind !== "dir") return [];
  const base = args.base;
  const pending: {
    entryId: string;
    screenshot: Extract<MarketplaceScreenshotLocation, { kind: "local" }>;
  }[] = [];
  for (const entry of args.entries) {
    let screenshots: MarketplaceScreenshotLocation[];
    try {
      screenshots = resolveEntryScreenshots(entry, base);
    } catch (error) {
      args.warn?.(
        `marketplace ${args.marketplaceName} entry "${entry.id}": ${marketplaceErrorMessage(error)}`,
      );
      continue;
    }
    for (const screenshot of screenshots) {
      if (screenshot.kind === "local") {
        pending.push({ entryId: entry.id, screenshot });
      }
    }
  }

  const stored: UpsertPluginMarketplaceScreenshotInput[] = [];
  const readOne = async (
    entryId: string,
    screenshot: Extract<MarketplaceScreenshotLocation, { kind: "local" }>,
  ): Promise<void> => {
    try {
      const path = await realPathInside(
        base.root,
        screenshot.path,
        `entry "${entryId}" screenshot`,
      );
      const bytes = await readBoundedScreenshotFile(path);
      stored.push({
        marketplaceName: args.marketplaceName,
        entryId,
        position: screenshot.position,
        sourceUrl: `file:${screenshot.relativePath}`,
        contentType: marketplaceScreenshotContentType(
          screenshot.relativePath,
          bytes,
        ),
        contentHash: brandingAssetHash(bytes),
        bytes: Buffer.from(bytes),
      });
    } catch (error) {
      args.warn?.(
        `marketplace ${args.marketplaceName} entry "${entryId}" screenshot ${screenshot.relativePath} was skipped: ${marketplaceErrorMessage(error)}`,
      );
    }
  };
  const worker = async (): Promise<void> => {
    for (;;) {
      const next = pending.shift();
      if (next === undefined) return;
      await readOne(next.entryId, next.screenshot);
    }
  };
  await Promise.all(
    Array.from(
      { length: Math.min(MARKETPLACE_SCREENSHOT_CONCURRENCY, pending.length) },
      worker,
    ),
  );

  return stored.sort(
    (a, b) => a.entryId.localeCompare(b.entryId) || a.position - b.position,
  );
}

export function storedScreenshotsByEntry(
  rows: readonly { entryId: string; position: number; contentHash: string }[],
): Map<string, Map<number, { contentHash: string }>> {
  const byEntry = new Map<string, Map<number, { contentHash: string }>>();
  for (const row of rows) {
    let positions = byEntry.get(row.entryId);
    if (positions === undefined) {
      positions = new Map();
      byEntry.set(row.entryId, positions);
    }
    positions.set(row.position, { contentHash: row.contentHash });
  }
  return byEntry;
}
