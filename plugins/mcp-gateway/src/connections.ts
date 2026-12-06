import { randomBytes } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { SecretBox } from "./secrets.js";

type Database = ReturnType<BbPluginApi["storage"]["database"]>;

export const SLUG_PATTERN = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/u;
export const SLUG_MAX_LENGTH = 32;
export const slugSchema = z
  .string()
  .max(SLUG_MAX_LENGTH)
  .regex(SLUG_PATTERN, "use lowercase letters, digits and single underscores");

export const eraPreferenceSchema = z.enum(["auto", "modern", "legacy"]);
export type EraPreference = z.infer<typeof eraPreferenceSchema>;

const HEADER_NAME_PATTERN = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/u;

const RESERVED_HEADERS = new Set([
  "accept",
  "connection",
  "content-length",
  "content-type",
  "host",
  "last-event-id",
  "mcp-method",
  "mcp-name",
  "mcp-protocol-version",
  "mcp-session-id",
  "transfer-encoding",
]);
export const headersSchema = z
  .record(z.string(), z.string().max(8192))
  .superRefine((headers, context) => {
    for (const name of Object.keys(headers)) {
      const lower = name.toLowerCase();
      if (!HEADER_NAME_PATTERN.test(name)) {
        context.addIssue({
          code: "custom",
          message: `"${name}" is not a header name`,
        });
      } else if (
        RESERVED_HEADERS.has(lower) ||
        lower.startsWith("mcp-param-")
      ) {
        context.addIssue({
          code: "custom",
          message: `the gateway sets "${name}" itself`,
        });
      }
    }
  });

export const serverUrlSchema = z.url().superRefine((value, context) => {
  const url = new URL(value);
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    context.addIssue({
      code: "custom",
      message: "use an http or https address",
    });
  }
  if (url.username !== "" || url.password !== "") {
    context.addIssue({
      code: "custom",
      message: "put credentials in a header, not in the address",
    });
  }
});

export const connectionSchema = z.strictObject({
  id: z.string(),
  slug: slugSchema,
  name: z.string(),
  url: z.string(),
  era: eraPreferenceSchema,
  enabled: z.boolean(),
  headerNames: z.array(z.string()),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type Connection = z.infer<typeof connectionSchema>;

export const newConnectionSchema = z.strictObject({
  name: z.string().trim().min(1).max(80),
  slug: slugSchema.optional(),
  url: serverUrlSchema,
  era: eraPreferenceSchema.default("auto"),
  headers: headersSchema.default({}),
});
export type NewConnection = z.input<typeof newConnectionSchema>;

export const connectionUpdateSchema = z.strictObject({
  name: z.string().trim().min(1).max(80).optional(),
  url: serverUrlSchema.optional(),
  era: eraPreferenceSchema.optional(),
  enabled: z.boolean().optional(),
  headers: headersSchema.optional(),
});
export type ConnectionUpdate = z.infer<typeof connectionUpdateSchema>;

const rowSchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  url: z.string(),
  era: eraPreferenceSchema,
  enabled: z.number(),
  headers_sealed: z.string().nullable(),
  header_names: z.string(),
  created_at: z.number(),
  updated_at: z.number(),
});
type Row = z.infer<typeof rowSchema>;

export const MIGRATIONS = [
  `CREATE TABLE connections (
    id TEXT PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    url TEXT NOT NULL,
    era TEXT NOT NULL,
    enabled INTEGER NOT NULL,
    headers_sealed TEXT,
    header_names TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  ) STRICT`,
];

export class ConnectionError extends Error {
  constructor(
    readonly code: "not_found" | "conflict" | "invalid",
    message: string,
  ) {
    super(message);
    this.name = "ConnectionError";
  }
}

export interface ResolvedConnection extends Connection {
  headers: Record<string, string>;
}

export interface ConnectionStore {
  list(): Connection[];

  find(reference: string): Connection | null;
  resolve(id: string): ResolvedConnection | null;
  listEnabled(): ResolvedConnection[];
  add(input: NewConnection): Connection;
  update(id: string, update: ConnectionUpdate): Connection;
  remove(id: string): void;
}

export function suggestSlug(name: string, url: string): string {
  const fromText = (text: string): string =>
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/gu, "_")
      .replace(/^[^a-z]+/u, "")
      .replace(/_+$/u, "")
      .slice(0, SLUG_MAX_LENGTH)
      .replace(/_+$/u, "");
  const host = new URL(url).hostname
    .split(".")
    .filter(
      (label) =>
        ![
          "www",
          "mcp",
          "api",
          "com",
          "app",
          "dev",
          "io",
          "net",
          "org",
        ].includes(label),
    );
  return fromText(name) || fromText(host.join("_")) || "server";
}

export function createConnectionStore(
  db: Database,
  box: SecretBox,
  now: () => number = Date.now,
): ConnectionStore {
  const toConnection = (row: Row): Connection => ({
    id: row.id,
    slug: row.slug,
    name: row.name,
    url: row.url,
    era: row.era,
    enabled: row.enabled === 1,
    headerNames: z.array(z.string()).parse(JSON.parse(row.header_names)),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
  const purpose = (id: string): string => `connection-headers:${id}`;
  const openHeaders = (row: Row): Record<string, string> => {
    if (row.headers_sealed === null) return {};
    const opened = box.open(row.headers_sealed, purpose(row.id));
    if (opened === null) {
      throw new ConnectionError(
        "invalid",
        `the stored headers of "${row.name}" cannot be read; enter them again`,
      );
    }
    return z.record(z.string(), z.string()).parse(JSON.parse(opened));
  };
  const sealHeaders = (
    id: string,
    headers: Record<string, string>,
  ): string | null =>
    Object.keys(headers).length === 0
      ? null
      : box.seal(JSON.stringify(headers), purpose(id));
  const one = (sql: string, value: string): Row | null => {
    const row: unknown = db.prepare(sql).get(value);
    return row === undefined ? null : rowSchema.parse(row);
  };
  const byId = (id: string): Row | null =>
    one("SELECT * FROM connections WHERE id = ?", id);
  const bySlug = (slug: string): Row | null =>
    one("SELECT * FROM connections WHERE slug = ?", slug);
  const freeSlug = (wanted: string): string => {
    for (let attempt = 1; attempt < 100; attempt += 1) {
      const suffix = attempt === 1 ? "" : `_${attempt}`;
      const slug = `${wanted.slice(0, SLUG_MAX_LENGTH - suffix.length)}${suffix}`;
      if (bySlug(slug) === null) return slug;
    }
    throw new ConnectionError(
      "conflict",
      `no free short name like "${wanted}"`,
    );
  };

  return {
    list: () =>
      z
        .array(rowSchema)
        .parse(
          db
            .prepare(
              "SELECT * FROM connections ORDER BY name COLLATE NOCASE, id",
            )
            .all(),
        )
        .map(toConnection),
    find(reference) {
      const row = byId(reference) ?? bySlug(reference);
      return row === null ? null : toConnection(row);
    },
    resolve(id) {
      const row = byId(id);
      return row === null
        ? null
        : { ...toConnection(row), headers: openHeaders(row) };
    },
    listEnabled: () =>
      z
        .array(rowSchema)
        .parse(
          db
            .prepare(
              "SELECT * FROM connections WHERE enabled = 1 ORDER BY slug",
            )
            .all(),
        )
        .map((row) => ({ ...toConnection(row), headers: openHeaders(row) })),
    add(input) {
      const parsed = newConnectionSchema.parse(input);
      if (parsed.slug !== undefined && bySlug(parsed.slug) !== null) {
        throw new ConnectionError(
          "conflict",
          `the short name "${parsed.slug}" is taken`,
        );
      }
      const id = `mcpc_${randomBytes(9).toString("base64url")}`;
      const slug =
        parsed.slug ?? freeSlug(suggestSlug(parsed.name, parsed.url));
      const at = now();
      db.prepare(
        `INSERT INTO connections (id, slug, name, url, era, enabled, headers_sealed, header_names, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
      ).run(
        id,
        slug,
        parsed.name,
        parsed.url,
        parsed.era,
        sealHeaders(id, parsed.headers),
        JSON.stringify(Object.keys(parsed.headers).sort()),
        at,
        at,
      );
      const row = byId(id);
      if (row === null) throw new Error("the new connection was not stored");
      return toConnection(row);
    },
    update(id, update) {
      const parsed = connectionUpdateSchema.parse(update);
      const row = byId(id);
      if (row === null)
        throw new ConnectionError("not_found", `no connection "${id}"`);
      db.prepare(
        `UPDATE connections SET name = ?, url = ?, era = ?, enabled = ?, headers_sealed = ?, header_names = ?, updated_at = ?
         WHERE id = ?`,
      ).run(
        parsed.name ?? row.name,
        parsed.url ?? row.url,
        parsed.era ?? row.era,
        parsed.enabled === undefined ? row.enabled : Number(parsed.enabled),
        parsed.headers === undefined
          ? row.headers_sealed
          : sealHeaders(id, parsed.headers),
        parsed.headers === undefined
          ? row.header_names
          : JSON.stringify(Object.keys(parsed.headers).sort()),
        now(),
        id,
      );
      const next = byId(id);
      if (next === null)
        throw new Error("the connection disappeared during the update");
      return toConnection(next);
    },
    remove(id) {
      const result = db.prepare("DELETE FROM connections WHERE id = ?").run(id);
      if (result.changes === 0) {
        throw new ConnectionError("not_found", `no connection "${id}"`);
      }
    },
  };
}
