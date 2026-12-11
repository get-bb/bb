import { open } from "node:fs/promises";
import {
  listPluginMarketplaceIcons,
  type DbConnection,
  type PluginMarketplaceIconRow,
  type UpsertPluginMarketplaceIconInput,
} from "@bb/db";
import { assertValidPluginCompactIconSvg } from "@bb/plugin-build";
import {
  assertPublicMarketplaceUrl,
  boundedResponseBytes,
  marketplaceErrorMessage,
  type MarketplaceFetch,
} from "./marketplace-http.js";
import { brandingAssetHash } from "../plugins/app-bundle.js";
import { realPathInside } from "../plugins/install-sources.js";
import {
  resolveEntryIcon,
  type MarketplaceEntry,
  type MarketplaceIconBase,
  type MarketplaceIconLocation,
} from "./marketplace-manifest.js";

const MARKETPLACE_ICON_MAX_BYTES = 256 * 1024;

export async function readBoundedMarketplaceIconFile(
  path: string,
): Promise<Uint8Array> {
  return readBoundedImageFile(path, MARKETPLACE_ICON_MAX_BYTES, "icon");
}

export async function readBoundedImageFile(
  path: string,
  maxBytes: number,
  label: string,
): Promise<Uint8Array> {
  const handle = await open(path, "r");
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile()) throw new Error(`${label} is not a regular file`);
    const buffer = Buffer.allocUnsafe(maxBytes + 1);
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
    if (offset > maxBytes) {
      throw new Error(`${label} exceeds ${maxBytes} bytes`);
    }
    return buffer.subarray(0, offset);
  } finally {
    await handle.close();
  }
}

const MARKETPLACE_ICON_CONCURRENCY = 6;

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_MAGIC = [0xff, 0xd8, 0xff];

function startsWithBytes(bytes: Uint8Array, magic: number[]): boolean {
  return (
    bytes.length >= magic.length &&
    magic.every((byte, index) => bytes[index] === byte)
  );
}

export function isPng(bytes: Uint8Array): boolean {
  return startsWithBytes(bytes, PNG_MAGIC);
}

export function isJpeg(bytes: Uint8Array): boolean {
  return startsWithBytes(bytes, JPEG_MAGIC);
}

export function isWebp(bytes: Uint8Array): boolean {
  const ascii = (offset: number, text: string): boolean =>
    bytes.length >= offset + text.length &&
    text
      .split("")
      .every((char, index) => bytes[offset + index] === char.charCodeAt(0));
  return ascii(0, "RIFF") && ascii(8, "WEBP");
}

export function marketplaceIconContentType(
  iconUrl: string,
  bytes: Uint8Array,
): string {
  return marketplaceIconContentTypeForPath(new URL(iconUrl).pathname, bytes);
}

function marketplaceIconContentTypeForPath(
  filePath: string,
  bytes: Uint8Array,
): string {
  const pathname = filePath.toLowerCase();
  if (pathname.endsWith(".svg")) {
    assertValidPluginCompactIconSvg(bytes, "icon");
    return "image/svg+xml";
  }
  if (pathname.endsWith(".png")) {
    if (!isPng(bytes)) throw new Error("icon is not a PNG file");
    return "image/png";
  }
  if (pathname.endsWith(".webp")) {
    if (!isWebp(bytes)) throw new Error("icon is not a WebP file");
    return "image/webp";
  }
  throw new Error("icon must be a .svg, .png, or .webp file");
}

export async function fetchMarketplaceIcons(args: {
  db: DbConnection;
  marketplaceName: string;
  base: MarketplaceIconBase;
  entries: readonly MarketplaceEntry[];
  rereadLocalIcons: boolean;
  fetch: MarketplaceFetch;
  warn?: (message: string) => void;
}): Promise<UpsertPluginMarketplaceIconInput[]> {
  const wanted = new Map<string, MarketplaceIconLocation>();
  for (const entry of args.entries) {
    let icon: MarketplaceIconLocation | null;
    try {
      icon = resolveEntryIcon(entry, args.base);
    } catch (error) {
      args.warn?.(
        `marketplace ${args.marketplaceName} entry "${entry.id}": ${marketplaceErrorMessage(error)}`,
      );
      continue;
    }
    if (icon !== null) wanted.set(entry.id, icon);
  }

  const cachedByEntryId = new Map(
    listPluginMarketplaceIcons(args.db, args.marketplaceName).map((icon) => [
      icon.entryId,
      icon,
    ]),
  );
  const resolved = new Map<string, UpsertPluginMarketplaceIconInput>();
  const pending = [...wanted.entries()];

  const runOne = async (
    entryId: string,
    icon: MarketplaceIconLocation,
  ): Promise<void> => {
    const sourceUrl = iconSourceUrl(icon);
    const cached = cachedByEntryId.get(entryId);
    const reusable = cached !== undefined && cached.sourceUrl === sourceUrl;
    if (icon.kind === "local" && !args.rereadLocalIcons) {
      if (reusable) resolved.set(entryId, iconInputFromRow(cached));
      return;
    }
    if (icon.kind === "remote" && reusable) {
      resolved.set(entryId, iconInputFromRow(cached));
      return;
    }
    try {
      resolved.set(
        entryId,
        icon.kind === "local"
          ? await readOneLocalIcon({
              marketplaceName: args.marketplaceName,
              entryId,
              icon,
              base: args.base,
            })
          : await fetchOneIcon({
              marketplaceName: args.marketplaceName,
              entryId,
              iconUrl: icon.url,
              fetch: args.fetch,
            }),
      );
    } catch (error) {
      args.warn?.(
        `marketplace ${args.marketplaceName} entry "${entryId}" icon ${sourceUrl} was rejected: ${marketplaceErrorMessage(error)}`,
      );
      if (reusable) resolved.set(entryId, iconInputFromRow(cached));
    }
  };

  const worker = async (): Promise<void> => {
    for (;;) {
      const next = pending.shift();
      if (next === undefined) return;
      await runOne(next[0], next[1]);
    }
  };
  await Promise.all(
    Array.from(
      { length: Math.min(MARKETPLACE_ICON_CONCURRENCY, pending.length) },
      worker,
    ),
  );

  return [...wanted.keys()]
    .map((entryId) => resolved.get(entryId))
    .filter(
      (icon): icon is UpsertPluginMarketplaceIconInput => icon !== undefined,
    );
}

function iconSourceUrl(icon: MarketplaceIconLocation): string {
  return icon.kind === "remote" ? icon.url : `file:${icon.relativePath}`;
}

async function readOneLocalIcon(args: {
  marketplaceName: string;
  entryId: string;
  icon: Extract<MarketplaceIconLocation, { kind: "local" }>;
  base: MarketplaceIconBase;
}): Promise<UpsertPluginMarketplaceIconInput> {
  if (args.base.kind !== "dir") {
    throw new Error("local icons require a directory base");
  }
  const path = await realPathInside(
    args.base.root,
    args.icon.path,
    `entry "${args.entryId}" icon`,
  );
  const bytes = await readBoundedMarketplaceIconFile(path);
  return {
    marketplaceName: args.marketplaceName,
    entryId: args.entryId,
    sourceUrl: iconSourceUrl(args.icon),
    contentType: marketplaceIconContentTypeForPath(
      args.icon.relativePath,
      bytes,
    ),
    etag: null,
    contentHash: brandingAssetHash(bytes),
    bytes: Buffer.from(bytes),
  };
}

function iconInputFromRow(
  row: PluginMarketplaceIconRow,
): UpsertPluginMarketplaceIconInput {
  const { updatedAt: _updatedAt, ...input } = row;
  return input;
}

async function fetchOneIcon(args: {
  marketplaceName: string;
  entryId: string;
  iconUrl: string;
  fetch: MarketplaceFetch;
}): Promise<UpsertPluginMarketplaceIconInput> {
  assertPublicMarketplaceUrl(args.iconUrl);
  const response = await args.fetch(args.iconUrl, {
    method: "GET",
    headers: new Headers({ accept: "image/*" }),
    redirect: "error",
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`request failed with HTTP ${response.status}`);
  }
  const bytes = await boundedResponseBytes(
    response,
    MARKETPLACE_ICON_MAX_BYTES,
    "icon",
  );
  const contentType = marketplaceIconContentType(args.iconUrl, bytes);
  return {
    marketplaceName: args.marketplaceName,
    entryId: args.entryId,
    sourceUrl: args.iconUrl,
    contentType,
    etag: response.headers.get("etag"),
    contentHash: brandingAssetHash(bytes),
    bytes: Buffer.from(bytes),
  };
}
