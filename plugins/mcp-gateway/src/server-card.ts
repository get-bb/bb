import { z } from "zod";
import { SignInError } from "./oauth/errors.js";
import {
  addressKind,
  createAddressGuard,
  systemResolve,
} from "./oauth/guard.js";
import type { AddressGuard, Resolve } from "./oauth/guard.js";

export const CARD_MEDIA_TYPE = "application/mcp-server-card+json";
const CARD_SCHEMA_URI =
  "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json";
const CATALOG_PATH = "/.well-known/ai-catalog.json";
const CARD_MAX_BYTES = 64 * 1024;
const CATALOG_MAX_BYTES = 256 * 1024;
const ICON_MAX_BYTES = 100 * 1024;
const DEADLINE_MS = 3_000;
const MAX_REDIRECTS = 3;
const MAX_AGE_CAP_SECONDS = 60 * 60;
const DEFAULT_MAX_AGE_SECONDS = 5 * 60;
const MISS_TTL_MS = 10 * 60 * 1000;
const CACHE_ENTRIES = 64;
const CATALOG_MAX_ENTRIES = 20;
const LIST_MAX = 5;
const TITLE_MAX = 100;
const NAME_MAX = 200;
const VERSION_MAX = 40;
const DESCRIPTION_MAX = 200;
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_|~-]{1,64}$/u;

export type Reach = "person" | "agent";

export const serverPreviewSchema = z.strictObject({
  name: z.string(),
  title: z.string().nullable(),
  version: z.string().nullable(),
  description: z.string().nullable(),
  icon: z.string().nullable(),
  website: z.string().nullable(),
  repository: z.string().nullable(),
  keyHeaders: z.array(z.string()),
  remotes: z.array(z.strictObject({ type: z.string(), url: z.string() })),
  cardUrl: z.string(),
  publishedBy: z.string().nullable(),
  source: z.enum(["address", "catalog", "inline"]),
});
export type ServerPreview = z.infer<typeof serverPreviewSchema>;

export const previewInputSchema = z.strictObject({
  url: z.string().min(1).max(2048),
  reach: z.enum(["person", "agent"]),
});
export const previewOutputSchema = z.strictObject({
  preview: serverPreviewSchema.nullable(),
  skipped: z.enum(["not_public"]).nullable(),
});
export type PreviewOutput = z.infer<typeof previewOutputSchema>;

const cardSchema = z.object({
  $schema: z.literal(CARD_SCHEMA_URI),
  name: z
    .string()
    .min(3)
    .max(NAME_MAX)
    .regex(/^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/u),
  version: z.string().max(255),
  description: z.string(),
  title: z.string().optional().catch(undefined),
  websiteUrl: z.string().optional().catch(undefined),
  repository: z.object({ url: z.string() }).optional().catch(undefined),
  icons: z.array(z.unknown()).optional().catch(undefined),
  remotes: z.array(z.unknown()).optional().catch(undefined),
});
type Card = z.infer<typeof cardSchema>;

const iconSchema = z.object({
  src: z.string(),
  mimeType: z.string().optional(),
});
const remoteSchema = z.object({
  type: z.string(),
  url: z.string(),
  headers: z.array(z.unknown()).optional().catch(undefined),
});
const headerSchema = z.object({
  name: z.string(),
  isRequired: z.boolean().optional(),
  isSecret: z.boolean().optional(),
});
const catalogSchema = z.object({ entries: z.array(z.unknown()) });
const catalogEntrySchema = z.object({
  type: z.literal(CARD_MEDIA_TYPE),
  url: z.string().optional(),
  data: z.unknown().optional(),
});

type CatalogEntry = { kind: "url"; url: URL } | { kind: "data"; data: unknown };

export function parseCard(value: unknown): Card | null {
  const parsed = cardSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function cardUrlFor(address: string): URL | null {
  let url: URL;
  try {
    url = new URL(address.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username !== "" || url.password !== "") return null;
  const path = url.pathname.endsWith("/")
    ? url.pathname.slice(0, -1)
    : url.pathname;
  const card = new URL(url.origin);
  card.pathname = `${path}/server-card`;
  return card;
}

function clip(value: string | undefined, max: number): string | null {
  if (value === undefined) return null;
  const text = value.split(/\s+/u).join(" ").trim();
  if (text === "") return null;
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

function linkOf(value: string | undefined): string | null {
  if (value === undefined) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (url.username !== "" || url.password !== "") return null;
    return url.href;
  } catch {
    return null;
  }
}

function keyHeadersOf(card: Card): string[] {
  const names: string[] = [];
  for (const remote of card.remotes ?? []) {
    const parsed = remoteSchema.safeParse(remote);
    if (!parsed.success) continue;
    for (const header of parsed.data.headers ?? []) {
      const entry = headerSchema.safeParse(header);
      if (
        entry.success &&
        entry.data.isSecret === true &&
        entry.data.isRequired === true &&
        HEADER_NAME.test(entry.data.name) &&
        !names.includes(entry.data.name)
      ) {
        names.push(entry.data.name);
      }
    }
  }
  return names.slice(0, LIST_MAX);
}

function remotesOf(card: Card): ServerPreview["remotes"] {
  const remotes: ServerPreview["remotes"] = [];
  for (const remote of card.remotes ?? []) {
    const parsed = remoteSchema.safeParse(remote);
    if (!parsed.success) continue;
    if (parsed.data.type !== "streamable-http" && parsed.data.type !== "sse")
      continue;
    if (parsed.data.url.includes("{")) continue;
    const url = linkOf(parsed.data.url);
    if (url !== null) remotes.push({ type: parsed.data.type, url });
  }
  return remotes.slice(0, LIST_MAX);
}

type ImageType = "image/png" | "image/jpeg" | "image/webp";

export function sniffImage(bytes: Uint8Array): ImageType | null {
  const at = (index: number): number => bytes[index] ?? -1;
  if (at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47)
    return "image/png";
  if (at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return "image/jpeg";
  const ascii = (start: number, end: number): string =>
    Buffer.from(bytes.subarray(start, end)).toString("latin1");
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  return null;
}

const imageData = (type: ImageType, bytes: Uint8Array): string =>
  `data:${type};base64,${Buffer.from(bytes).toString("base64")}`;

function inlineIcon(src: string): string | null {
  const match =
    /^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/u.exec(src);
  if (match === null) return null;
  const bytes = Buffer.from(match[1] ?? "", "base64");
  if (bytes.byteLength === 0 || bytes.byteLength > ICON_MAX_BYTES) return null;
  const type = sniffImage(bytes);
  return type === null ? null : imageData(type, bytes);
}

interface Lru<Value> {
  get(key: string): Value | undefined;
  set(key: string, value: Value): void;
}

function createLru<Value>(limit: number): Lru<Value> {
  const entries = new Map<string, Value>();
  return {
    get(key) {
      const value = entries.get(key);
      if (value !== undefined) {
        entries.delete(key);
        entries.set(key, value);
      }
      return value;
    },
    set(key, value) {
      entries.delete(key);
      entries.set(key, value);
      for (const oldest of entries.keys()) {
        if (entries.size <= limit) break;
        entries.delete(oldest);
      }
    },
  };
}

interface Cached<Value> {
  value: Value | null;
  etag: string | null;
  freshUntil: number;
}

type Fetched =
  | {
      kind: "ok";
      bytes: Buffer;
      type: string;
      etag: string | null;
      maxAge: number;
    }
  | { kind: "not_modified"; maxAge: number }
  | { kind: "miss"; reason: string }
  | { kind: "failed"; reason: string };

export function maxAgeOf(cacheControl: string | null): number {
  if (cacheControl === null) return DEFAULT_MAX_AGE_SECONDS;
  const directives = cacheControl.toLowerCase().split(",");
  let maxAge = DEFAULT_MAX_AGE_SECONDS;
  for (const raw of directives) {
    const directive = raw.trim();
    if (directive === "no-store" || directive === "no-cache") return 0;
    const match = /^max-age=(\d+)$/u.exec(directive);
    if (match !== null) maxAge = Number(match[1]);
  }
  return Math.min(maxAge, MAX_AGE_CAP_SECONDS);
}

async function readCapped(
  response: Response,
  max: number,
): Promise<Buffer | null> {
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > max) {
    await response.body?.cancel();
    return null;
  }
  if (response.body === null) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    size += chunk.value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(chunk.value);
  }
  return Buffer.concat(chunks);
}

async function getBytes(
  start: URL,
  how: {
    guard: AddressGuard;
    accept: string;
    maxBytes: number;
    etag: string | null;
    signal: AbortSignal;
  },
): Promise<Fetched> {
  let url = start;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    let response: Response;
    try {
      response = await how.guard.fetch(url, {
        method: "GET",
        headers: {
          accept: how.accept,
          ...(how.etag === null ? {} : { "if-none-match": how.etag }),
        },
        credentials: "omit",
        redirect: "manual",
        signal: how.signal,
      });
    } catch (error) {
      return error instanceof SignInError
        ? { kind: "miss", reason: "refused" }
        : {
            kind: "failed",
            reason: how.signal.aborted ? "timeout" : "unreachable",
          };
    }
    const maxAge = maxAgeOf(response.headers.get("cache-control"));
    if (response.status === 304) {
      await response.body?.cancel();
      return { kind: "not_modified", maxAge };
    }
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      const location = response.headers.get("location");
      let next: URL | null = null;
      try {
        next = location === null ? null : new URL(location, url);
      } catch {
        next = null;
      }
      if (next === null || next.origin !== start.origin) {
        return { kind: "miss", reason: "redirect_elsewhere" };
      }
      url = next;
      continue;
    }
    if (response.status !== 200) {
      await response.body?.cancel();
      return { kind: "miss", reason: `status_${response.status}` };
    }
    try {
      const bytes = await readCapped(response, how.maxBytes);
      if (bytes === null) return { kind: "miss", reason: "too_large" };
      return {
        kind: "ok",
        bytes,
        type: (response.headers.get("content-type") ?? "").toLowerCase(),
        etag: response.headers.get("etag"),
        maxAge,
      };
    } catch {
      return {
        kind: "failed",
        reason: how.signal.aborted ? "timeout" : "unreadable",
      };
    }
  }
  return { kind: "miss", reason: "too_many_redirects" };
}

function jsonOf(fetched: Fetched & { kind: "ok" }): unknown {
  if (!fetched.type.includes("json")) return undefined;
  try {
    const value: unknown = JSON.parse(fetched.bytes.toString("utf8"));
    return value;
  } catch {
    return undefined;
  }
}

export interface ServerCardOptions {
  resolve?: Resolve;
  fetch?: typeof fetch;
  now?: () => number;
  log?: (event: string, detail: Record<string, unknown>) => void;
}

export interface ReadOptions {
  reach: Reach;
  signal?: AbortSignal;
}

export interface ServerCards {
  preview(address: string, options: ReadOptions): Promise<PreviewOutput>;
  readCard(
    address: string,
    options: ReadOptions,
  ): Promise<ServerPreview | null>;
  readCatalog(address: string, options: ReadOptions): Promise<ServerPreview[]>;
  icon(
    icons: readonly unknown[] | undefined,
    base: URL,
    signal?: AbortSignal,
  ): Promise<string | null>;
}

export function createServerCards(
  options: ServerCardOptions = {},
): ServerCards {
  const resolve = options.resolve ?? systemResolve;
  const now = options.now ?? Date.now;
  const cards = createLru<Cached<ServerPreview>>(CACHE_ENTRIES);
  const catalogs = createLru<Cached<CatalogEntry[]>>(CACHE_ENTRIES);

  const guardFor = (address: URL, publicOnly: boolean): AddressGuard =>
    createAddressGuard({
      serverUrl: address.href,
      resolve,
      publicOnly,
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    });

  async function withDeadline<Value>(
    caller: AbortSignal | undefined,
    work: (signal: AbortSignal) => Promise<Value>,
  ): Promise<Value> {
    const controller = new AbortController();
    const stop = (): void => controller.abort();
    const timer = setTimeout(stop, DEADLINE_MS);
    if (caller?.aborted === true) stop();
    caller?.addEventListener("abort", stop);
    try {
      return await work(controller.signal);
    } finally {
      clearTimeout(timer);
      caller?.removeEventListener("abort", stop);
    }
  }

  const note = (url: URL, reason: string): void =>
    options.log?.("server-card-none", {
      url: url.origin + url.pathname,
      reason,
    });

  async function cached<Value>(
    cache: Lru<Cached<Value>>,
    key: string,
    url: URL,
    fetchIt: (etag: string | null) => Promise<Fetched>,
    decode: (fetched: Fetched & { kind: "ok" }) => Promise<Value | null>,
  ): Promise<Value | null> {
    const hit = cache.get(key);
    if (hit !== undefined && hit.freshUntil > now()) return hit.value;
    const fetched = await fetchIt(hit?.etag ?? null);
    if (fetched.kind === "not_modified" && hit !== undefined) {
      cache.set(key, { ...hit, freshUntil: now() + fetched.maxAge * 1000 });
      return hit.value;
    }
    if (fetched.kind === "ok") {
      const value = await decode(fetched);
      if (value === null) {
        note(url, "not_a_card");
        cache.set(key, {
          value: null,
          etag: null,
          freshUntil: now() + MISS_TTL_MS,
        });
        return null;
      }
      cache.set(key, {
        value,
        etag: fetched.etag,
        freshUntil: now() + fetched.maxAge * 1000,
      });
      return value;
    }
    if (fetched.kind === "failed") {
      note(url, fetched.reason);
      return null;
    }
    note(url, fetched.kind === "miss" ? fetched.reason : "not_modified");
    cache.set(key, {
      value: null,
      etag: null,
      freshUntil: now() + MISS_TTL_MS,
    });
    return null;
  }

  async function iconOf(
    icons: readonly unknown[] | undefined,
    cardUrl: URL,
    signal: AbortSignal,
  ): Promise<string | null> {
    for (const raw of icons ?? []) {
      const icon = iconSchema.safeParse(raw);
      if (!icon.success) continue;
      if (icon.data.src.startsWith("data:")) {
        const inline = inlineIcon(icon.data.src);
        if (inline !== null) return inline;
        continue;
      }
      if (
        icon.data.mimeType !== undefined &&
        !["image/png", "image/jpeg", "image/webp"].includes(icon.data.mimeType)
      )
        continue;
      let url: URL;
      try {
        url = new URL(icon.data.src, cardUrl);
      } catch {
        continue;
      }
      if (url.protocol !== "https:") continue;
      const fetched = await getBytes(url, {
        guard: guardFor(url, true),
        accept: "image/png, image/jpeg, image/webp",
        maxBytes: ICON_MAX_BYTES,
        etag: null,
        signal,
      });
      if (fetched.kind !== "ok") continue;
      const type = sniffImage(fetched.bytes);
      if (type !== null) return imageData(type, fetched.bytes);
    }
    return null;
  }

  async function previewOf(
    value: unknown,
    at: {
      cardUrl: URL;
      address: URL;
      source: ServerPreview["source"];
      signal: AbortSignal;
    },
  ): Promise<ServerPreview | null> {
    const card = parseCard(value);
    if (card === null) return null;
    return {
      name: card.name,
      title: clip(card.title, TITLE_MAX),
      version: clip(card.version, VERSION_MAX),
      description: clip(card.description, DESCRIPTION_MAX),
      icon: await iconOf(card.icons, at.cardUrl, at.signal),
      website: linkOf(card.websiteUrl),
      repository: linkOf(card.repository?.url),
      keyHeaders: keyHeadersOf(card),
      remotes: remotesOf(card),
      cardUrl: at.cardUrl.href,
      publishedBy: at.cardUrl.host === at.address.host ? null : at.cardUrl.host,
      source: at.source,
    };
  }

  const fetchCard = (
    cardUrl: URL,
    address: URL,
    reach: Reach,
    source: ServerPreview["source"],
    signal: AbortSignal,
  ): Promise<ServerPreview | null> =>
    cached(
      cards,
      `${reach}|${cardUrl.href}`,
      cardUrl,
      (etag) =>
        getBytes(cardUrl, {
          guard: guardFor(address, reach === "agent"),
          accept: `${CARD_MEDIA_TYPE}, application/json`,
          maxBytes: CARD_MAX_BYTES,
          etag,
          signal,
        }),
      async (fetched) => {
        const body = jsonOf(fetched);
        return body === undefined
          ? null
          : previewOf(body, { cardUrl, address, source, signal });
      },
    );

  const readCard: ServerCards["readCard"] = async (address, read) => {
    const cardUrl = cardUrlFor(address);
    if (cardUrl === null) return null;
    return withDeadline(read.signal, (signal) =>
      fetchCard(cardUrl, cardUrl, read.reach, "address", signal),
    );
  };

  return {
    readCard,
    icon: (icons, base, signal) =>
      withDeadline(signal, (deadline) => iconOf(icons, base, deadline)),
    async preview(address, read) {
      const cardUrl = cardUrlFor(address);
      if (cardUrl === null) return { preview: null, skipped: null };
      if (read.reach === "agent") {
        let kind: Awaited<ReturnType<typeof addressKind>>;
        try {
          kind = await addressKind(cardUrl.hostname, resolve);
        } catch {
          note(cardUrl, "unresolved");
          return { preview: null, skipped: null };
        }
        if (kind !== "public") return { preview: null, skipped: "not_public" };
      }
      return { preview: await readCard(address, read), skipped: null };
    },
    async readCatalog(address, read) {
      const start = cardUrlFor(address);
      if (start === null) return [];
      const catalogUrl = new URL(CATALOG_PATH, start.origin);
      return withDeadline(read.signal, (signal) =>
        catalogOf(catalogUrl, read.reach, signal),
      );
    },
  };

  async function catalogOf(
    catalogUrl: URL,
    reach: Reach,
    signal: AbortSignal,
  ): Promise<ServerPreview[]> {
    const entries = await cached(
      catalogs,
      `${reach}|${catalogUrl.href}`,
      catalogUrl,
      (etag) =>
        getBytes(catalogUrl, {
          guard: guardFor(catalogUrl, reach === "agent"),
          accept: "application/ai-catalog+json, application/json",
          maxBytes: CATALOG_MAX_BYTES,
          etag,
          signal,
        }),
      async (fetched) => {
        const catalog = catalogSchema.safeParse(jsonOf(fetched));
        if (!catalog.success) return null;
        const found: CatalogEntry[] = [];
        for (const raw of catalog.data.entries) {
          if (found.length >= CATALOG_MAX_ENTRIES) break;
          const entry = catalogEntrySchema.safeParse(raw);
          if (!entry.success) continue;
          if (entry.data.url !== undefined) {
            try {
              const url = new URL(entry.data.url, catalogUrl);
              if (url.protocol === "https:" || url.protocol === "http:")
                found.push({ kind: "url", url });
            } catch {
              continue;
            }
          } else if (entry.data.data !== undefined) {
            found.push({ kind: "data", data: entry.data.data });
          }
        }
        return found;
      },
    );
    const previews = await Promise.all(
      (entries ?? []).map((entry) =>
        entry.kind === "url"
          ? fetchCard(entry.url, catalogUrl, reach, "catalog", signal)
          : previewOf(entry.data, {
              cardUrl: catalogUrl,
              address: catalogUrl,
              source: "inline",
              signal,
            }),
      ),
    );
    return previews.filter((preview) => preview !== null);
  }
}
