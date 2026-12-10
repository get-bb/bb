import { randomBytes } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { SecretBox } from "./secrets.js";
import {
  envNameSchema,
  envValueSchema,
  launchSpecSchema,
  normalizeSpec,
} from "./stdio/spec.js";
import type { LaunchSpec } from "./stdio/spec.js";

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

export const importedFromSchema = z.strictObject({
  hostId: z.string(),
  agent: z.string(),
  path: z.string(),
  name: z.string(),
});
export type ImportedFrom = z.infer<typeof importedFromSchema>;

export const createdBySchema = z.union([
  z.literal("user"),
  z.string().regex(/^thread:.+$/u),
]);

export const transportSchema = z.enum(["http", "stdio"]);
export type TransportKind = z.infer<typeof transportSchema>;

export const envValuesSchema = z.record(envNameSchema, envValueSchema);

export const connectionSchema = z.strictObject({
  id: z.string(),
  slug: slugSchema,
  name: z.string(),
  transport: transportSchema,
  url: z.string(),
  command: launchSpecSchema.nullable(),
  era: eraPreferenceSchema,
  enabled: z.boolean(),
  homeProjectId: z.string().nullable(),
  headerNames: z.array(z.string()),
  createdBy: createdBySchema,
  importedFrom: importedFromSchema.nullable(),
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
  enabled: z.boolean().default(true),
  homeProjectId: z.string().min(1).nullable().default(null),
});
export type NewConnection = z.input<typeof newConnectionSchema>;

export const newCommandConnectionSchema = z.strictObject({
  name: z.string().trim().min(1).max(80),
  slug: slugSchema.optional(),
  command: launchSpecSchema,
  env: envValuesSchema.default({}),
  era: eraPreferenceSchema.default("auto"),
  enabled: z.boolean().default(true),
  homeProjectId: z.string().min(1).nullable().default(null),
});
export type NewCommandConnection = z.input<typeof newCommandConnectionSchema>;

export interface ConnectionOrigin {
  createdBy: z.infer<typeof createdBySchema>;
  importedFrom: ImportedFrom | null;
}

const BY_USER: ConnectionOrigin = { createdBy: "user", importedFrom: null };

export const connectionUpdateSchema = z.strictObject({
  name: z.string().trim().min(1).max(80).optional(),
  url: serverUrlSchema.optional(),
  era: eraPreferenceSchema.optional(),
  enabled: z.boolean().optional(),
  homeProjectId: z.string().min(1).nullable().optional(),
  headers: headersSchema.optional(),
  command: launchSpecSchema.optional(),
  env: envValuesSchema.optional(),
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
  home_project_id: z.string().nullable(),
  created_by: z.string(),
  imported_from: z.string().nullable(),
  command: z.string().nullable().optional(),
  env_sealed: z.string().nullable().optional(),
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
  env: Record<string, string>;
}

export interface ConnectionStore {
  list(): Connection[];

  find(reference: string): Connection | null;
  resolve(id: string): ResolvedConnection | null;
  listEnabled(): ResolvedConnection[];
  resolveMany(ids: ReadonlySet<string>): ResolvedConnection[];
  add(input: NewConnection, origin?: ConnectionOrigin): Connection;
  addCommand(
    input: NewCommandConnection,
    origin?: ConnectionOrigin,
  ): Connection;
  update(id: string, update: ConnectionUpdate): Connection;
  remove(id: string): void;
}

export function suggestSlug(name: string, url: string | null): string {
  const fromText = (text: string): string =>
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/gu, "_")
      .replace(/^[^a-z]+/u, "")
      .replace(/_+$/u, "")
      .slice(0, SLUG_MAX_LENGTH)
      .replace(/_+$/u, "");
  const host = (url === null ? "" : (URL.parse(url)?.hostname ?? ""))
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
  const commandOf = (row: Row): LaunchSpec | null =>
    row.command === null || row.command === undefined
      ? null
      : launchSpecSchema.parse(JSON.parse(row.command));
  const toConnection = (row: Row): Connection => ({
    id: row.id,
    slug: row.slug,
    name: row.name,
    transport:
      row.command === null || row.command === undefined ? "http" : "stdio",
    url: row.url,
    command: commandOf(row),
    era: row.era,
    enabled: row.enabled === 1,
    homeProjectId: row.home_project_id,
    headerNames: z.array(z.string()).parse(JSON.parse(row.header_names)),
    createdBy: createdBySchema.parse(row.created_by),
    importedFrom:
      row.imported_from === null
        ? null
        : importedFromSchema.parse(JSON.parse(row.imported_from)),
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
  const envPurpose = (id: string): string => `connection-env:${id}`;
  const openEnv = (row: Row): Record<string, string> => {
    if (row.env_sealed === null || row.env_sealed === undefined) return {};
    const opened = box.open(row.env_sealed, envPurpose(row.id));
    if (opened === null) {
      throw new ConnectionError(
        "invalid",
        `the stored environment values of "${row.name}" cannot be read; enter them again`,
      );
    }
    return envValuesSchema.parse(JSON.parse(opened));
  };
  const sealEnv = (id: string, env: Record<string, string>): string | null =>
    Object.keys(env).length === 0
      ? null
      : box.seal(JSON.stringify(env), envPurpose(id));
  const resolveRow = (row: Row): ResolvedConnection => ({
    ...toConnection(row),
    headers: openHeaders(row),
    env: openEnv(row),
  });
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
      return row === null ? null : resolveRow(row);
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
        .map(resolveRow),
    resolveMany(ids) {
      if (ids.size === 0) return [];
      const wanted = [...ids];
      return z
        .array(rowSchema)
        .parse(
          db
            .prepare(
              `SELECT * FROM connections WHERE id IN (${wanted.map(() => "?").join(", ")}) ORDER BY slug`,
            )
            .all(...wanted),
        )
        .map(resolveRow);
    },
    add(input, origin = BY_USER) {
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
        `INSERT INTO connections (id, slug, name, url, era, enabled, headers_sealed, header_names, home_project_id, created_by, imported_from, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        slug,
        parsed.name,
        parsed.url,
        parsed.era,
        Number(parsed.enabled),
        sealHeaders(id, parsed.headers),
        JSON.stringify(Object.keys(parsed.headers).sort()),
        parsed.homeProjectId,
        origin.createdBy,
        origin.importedFrom === null
          ? null
          : JSON.stringify(importedFromSchema.parse(origin.importedFrom)),
        at,
        at,
      );
      const row = byId(id);
      if (row === null) throw new Error("the new connection was not stored");
      return toConnection(row);
    },
    addCommand(input, origin = BY_USER) {
      const parsed = newCommandConnectionSchema.parse(input);
      if (parsed.slug !== undefined && bySlug(parsed.slug) !== null) {
        throw new ConnectionError(
          "conflict",
          `the short name "${parsed.slug}" is taken`,
        );
      }
      const command = normalizeSpec(parsed.command);
      const extra = Object.keys(parsed.env).filter(
        (name) => !command.env.includes(name),
      );
      if (extra.length > 0) {
        throw new ConnectionError(
          "invalid",
          `${extra.join(", ")} is not one of the command's environment variables`,
        );
      }
      const id = `mcpc_${randomBytes(9).toString("base64url")}`;
      const base = command.command.split(/[\\/]/u).pop() ?? "";
      const slug =
        parsed.slug ??
        freeSlug(suggestSlug(parsed.name, null) || suggestSlug(base, null));
      const at = now();
      db.prepare(
        `INSERT INTO connections (id, slug, name, url, era, enabled, headers_sealed, header_names, home_project_id, created_by, imported_from, command, env_sealed, created_at, updated_at)
         VALUES (?, ?, ?, '', ?, ?, NULL, '[]', ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        slug,
        parsed.name,
        parsed.era,
        Number(parsed.enabled),
        parsed.homeProjectId,
        origin.createdBy,
        origin.importedFrom === null
          ? null
          : JSON.stringify(importedFromSchema.parse(origin.importedFrom)),
        JSON.stringify(command),
        sealEnv(id, parsed.env),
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
      const isCommand = row.command !== null && row.command !== undefined;
      if (
        isCommand &&
        (parsed.url !== undefined || parsed.headers !== undefined)
      ) {
        throw new ConnectionError(
          "invalid",
          "a connection that runs a command has no address or headers",
        );
      }
      if (
        !isCommand &&
        (parsed.command !== undefined || parsed.env !== undefined)
      ) {
        throw new ConnectionError(
          "invalid",
          "a connection to an address has no command or environment",
        );
      }
      if (parsed.command !== undefined || parsed.env !== undefined) {
        const current = parsed.command ?? commandOf(row);
        if (current === null) {
          throw new ConnectionError("invalid", "the connection has no command");
        }
        const command = normalizeSpec(current);
        const env = parsed.env ?? openEnv(row);
        const kept = Object.fromEntries(
          Object.entries(env).filter(([name]) => command.env.includes(name)),
        );
        db.prepare(
          "UPDATE connections SET command = ?, env_sealed = ? WHERE id = ?",
        ).run(JSON.stringify(command), sealEnv(id, kept), id);
      }
      db.prepare(
        `UPDATE connections SET name = ?, url = ?, era = ?, enabled = ?, home_project_id = ?, headers_sealed = ?, header_names = ?, updated_at = ?
         WHERE id = ?`,
      ).run(
        parsed.name ?? row.name,
        parsed.url ?? row.url,
        parsed.era ?? row.era,
        parsed.enabled === undefined ? row.enabled : Number(parsed.enabled),
        parsed.homeProjectId === undefined
          ? row.home_project_id
          : parsed.homeProjectId,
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
