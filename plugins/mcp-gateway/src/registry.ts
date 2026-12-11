import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { SignInError } from "./oauth/errors.js";
import { createAddressGuard, systemResolve } from "./oauth/guard.js";
import type { Resolve } from "./oauth/guard.js";
import { PLACEHOLDER_VALUE } from "./registry-text.js";
import type { ServerCards } from "./server-card.js";

type Database = ReturnType<BbPluginApi["storage"]["database"]>;

export const OFFICIAL_REGISTRY = "https://registry.modelcontextprotocol.io";
const OFFICIAL_META = "io.modelcontextprotocol.registry/official";
const PAGE_SIZE = 30;
const DEADLINE_MS = 5_000;
const BODY_MAX_BYTES = 1024 * 1024;
const PAGE_TTL_MS = 5 * 60 * 1000;
const ENTRY_TTL_MS = 10 * 60 * 1000;
const CACHE_ENTRIES = 64;
const TEXT_MAX = 300;
const TITLE_MAX = 100;
const LIST_MAX = 5;
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_|~-]{1,64}$/u;
const PLACEHOLDER = /\{([A-Za-z_][A-Za-z0-9_]*)\}/gu;
export const REGISTRY_TOOL_NAMES = ["bb_mcp_search_registry"] as const;
export const AGENT_QUERY = /^[A-Za-z0-9._/-]{3,64}$/u;

export const REGISTRY_MIGRATIONS = [
  `CREATE TABLE registry_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    address TEXT,
    agents_can_search INTEGER NOT NULL DEFAULT 0
  ) STRICT`,
];

export const registrySettingsSchema = z.strictObject({
  address: z.string(),
  host: z.string(),
  official: z.boolean(),
  agentsCanSearch: z.boolean(),
});
export type RegistrySettings = z.infer<typeof registrySettingsSchema>;

export const setRegistrySettingsSchema = z.strictObject({
  address: z.string().max(2048).nullable().optional(),
  agentsCanSearch: z.boolean().optional(),
});

export const registryEntrySchema = z.strictObject({
  name: z.string(),
  title: z.string().nullable(),
  description: z.string().nullable(),
  version: z.string().nullable(),
  website: z.string().nullable(),
  repository: z.string().nullable(),
  address: z.string(),
  transport: z.enum(["streamable-http", "sse"]),
  placeholders: z.array(
    z.strictObject({
      name: z.string(),
      description: z.string().nullable(),
      choices: z.array(z.string()),
    }),
  ),
  keyHeaders: z.array(z.string()),
  optionalKeyHeaders: z.array(z.string()),
  status: z.enum(["active", "deprecated"]),
  statusMessage: z.string().nullable(),
  publisher: z.string().nullable(),
});
export type RegistryEntry = z.infer<typeof registryEntrySchema>;

export const registrySearchInputSchema = z.strictObject({
  query: z.string().max(100),
  cursor: z.string().max(500).nullable(),
});
export const registrySearchOutputSchema = z.strictObject({
  host: z.string(),
  official: z.boolean(),
  entries: z.array(registryEntrySchema),
  packageOnly: z.number(),
  nextCursor: z.string().nullable(),
});
export type RegistrySearch = z.infer<typeof registrySearchOutputSchema>;

export const registryEntryInputSchema = z.strictObject({
  name: z.string().min(3).max(200),
});
export const registryEntryOutputSchema = z.strictObject({
  host: z.string(),
  official: z.boolean(),
  entry: registryEntrySchema.nullable(),
  icon: z.string().nullable(),
});

export class RegistryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RegistryError";
  }
}

const officialMetaSchema = z.object({
  status: z.string().optional(),
  statusMessage: z.string().optional(),
});
const serverSchema = z.object({
  name: z
    .string()
    .min(3)
    .max(200)
    .regex(/^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/u),
  title: z.string().optional().catch(undefined),
  description: z.string().optional().catch(undefined),
  version: z.string().optional().catch(undefined),
  websiteUrl: z.string().optional().catch(undefined),
  repository: z.object({ url: z.string() }).optional().catch(undefined),
  icons: z.array(z.unknown()).optional().catch(undefined),
  remotes: z.array(z.unknown()).optional().catch(undefined),
  packages: z.array(z.unknown()).optional().catch(undefined),
});
const recordSchema = z.object({
  server: z.unknown(),
  _meta: z.record(z.string(), z.unknown()).optional().catch(undefined),
});
const listSchema = z.object({
  servers: z.array(z.unknown()),
  metadata: z
    .object({ nextCursor: z.string().nullable().optional() })
    .optional()
    .catch(undefined),
});
const remoteSchema = z.object({
  type: z.string(),
  url: z.string().max(2048),
  headers: z.array(z.unknown()).optional().catch(undefined),
  variables: z.record(z.string(), z.unknown()).optional().catch(undefined),
});
const variableSchema = z.object({
  description: z.string().optional().catch(undefined),
  choices: z.array(z.unknown()).optional().catch(undefined),
});
const headerSchema = z.object({
  name: z.string(),
  isRequired: z.boolean().optional(),
  isSecret: z.boolean().optional(),
});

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

export function publisherOf(name: string): string | null {
  const namespace = name.split("/", 1)[0] ?? "";
  const labels = namespace.split(".").filter((label) => label !== "");
  if (labels.length < 2) return null;
  if (labels[0] === "io" && labels[1] === "github") {
    const account = labels.slice(2).join(".");
    return account === "" ? null : `the GitHub account ${account}`;
  }
  return labels.reverse().join(".");
}

function addressOk(url: string): boolean {
  if (/\s/u.test(url)) return false;
  const filled = url.replace(PLACEHOLDER, "x");
  try {
    const parsed = new URL(filled);
    return (
      (parsed.protocol === "https:" || parsed.protocol === "http:") &&
      parsed.username === "" &&
      parsed.password === ""
    );
  } catch {
    return false;
  }
}

export function placeholdersOf(url: string): string[] {
  const names: string[] = [];
  for (const match of url.matchAll(PLACEHOLDER)) {
    const name = match[1];
    if (name !== undefined && !names.includes(name)) names.push(name);
  }
  return names;
}

type Parsed =
  | { kind: "entry"; entry: RegistryEntry; icons: readonly unknown[] }
  | { kind: "package_only" }
  | { kind: "skip" };

export function entryOf(record: unknown, official: boolean): Parsed {
  const outer = recordSchema.safeParse(record);
  if (!outer.success) return { kind: "skip" };
  const server = serverSchema.safeParse(outer.data.server);
  if (!server.success) return { kind: "skip" };
  const meta = officialMetaSchema.safeParse(outer.data._meta?.[OFFICIAL_META]);
  const status = meta.success ? (meta.data.status ?? "active") : "active";
  if (status === "deleted") return { kind: "skip" };
  const remotes = (server.data.remotes ?? [])
    .map((raw) => remoteSchema.safeParse(raw))
    .flatMap((parsed) => (parsed.success ? [parsed.data] : []))
    .filter(
      (remote) =>
        (remote.type === "streamable-http" || remote.type === "sse") &&
        addressOk(remote.url),
    );
  const remote =
    remotes.find((candidate) => candidate.type === "streamable-http") ??
    remotes[0];
  if (remote === undefined) {
    return (server.data.packages ?? []).length > 0
      ? { kind: "package_only" }
      : { kind: "skip" };
  }
  const keyHeaders: string[] = [];
  const optionalKeyHeaders: string[] = [];
  for (const raw of remote.headers ?? []) {
    const header = headerSchema.safeParse(raw);
    if (
      !header.success ||
      header.data.isSecret !== true ||
      !HEADER_NAME.test(header.data.name)
    ) {
      continue;
    }
    const list =
      header.data.isRequired === true ? keyHeaders : optionalKeyHeaders;
    if (!list.includes(header.data.name)) list.push(header.data.name);
  }
  const placeholders = placeholdersOf(remote.url).map((name) => {
    const variable = variableSchema.safeParse(remote.variables?.[name]);
    const choices = variable.success ? (variable.data.choices ?? []) : [];
    return {
      name,
      description: clip(
        variable.success ? variable.data.description : undefined,
        200,
      ),
      choices: choices
        .filter(
          (choice): choice is string =>
            typeof choice === "string" && PLACEHOLDER_VALUE.test(choice),
        )
        .slice(0, 10),
    };
  });
  return {
    kind: "entry",
    icons: server.data.icons ?? [],
    entry: {
      name: server.data.name,
      title: clip(server.data.title, TITLE_MAX),
      description: clip(server.data.description, TEXT_MAX),
      version: clip(server.data.version, 40),
      website: linkOf(server.data.websiteUrl),
      repository: linkOf(server.data.repository?.url),
      address: remote.url,
      transport: remote.type === "sse" ? "sse" : "streamable-http",
      placeholders,
      keyHeaders: keyHeaders.slice(0, LIST_MAX),
      optionalKeyHeaders: optionalKeyHeaders
        .filter((name) => !keyHeaders.includes(name))
        .slice(0, LIST_MAX),
      status: status === "deprecated" ? "deprecated" : "active",
      statusMessage:
        status === "deprecated"
          ? clip(meta.success ? meta.data.statusMessage : undefined, TEXT_MAX)
          : null,
      publisher: official ? publisherOf(server.data.name) : null,
    },
  };
}

export function catalogHost(domain: string): string {
  const text = domain.trim().toLowerCase();
  let host = text;
  try {
    host = new URL(text.includes("://") ? text : `https://${text}`).host;
  } catch {
    host = "";
  }
  if (!/^[a-z0-9.-]+(:\d{1,5})?$/u.test(host) || !host.includes(".")) {
    throw new RegistryError("Give a domain, like example.com.");
  }
  return host;
}

export function registryAddressProblem(address: string): string | null {
  let url: URL;
  try {
    url = new URL(address.trim());
  } catch {
    return "Give the registry's address, for example https://registry.example.com.";
  }
  if (url.protocol !== "https:") return "A registry address must use https.";
  if (url.username !== "" || url.password !== "")
    return "A registry address cannot carry credentials.";
  if (url.search !== "" || url.hash !== "")
    return "A registry address has no query or fragment.";
  return null;
}

function normalAddress(address: string): string {
  const url = new URL(address.trim());
  const path = url.pathname.endsWith("/")
    ? url.pathname.slice(0, -1)
    : url.pathname;
  return url.origin + path;
}

interface Timed<Value> {
  value: Value;
  until: number;
}

function createCache<Value>(limit: number) {
  const entries = new Map<string, Timed<Value>>();
  return {
    get(key: string, now: number): Value | undefined {
      const hit = entries.get(key);
      if (hit === undefined) return undefined;
      entries.delete(key);
      if (hit.until <= now) return undefined;
      entries.set(key, hit);
      return hit.value;
    },
    set(key: string, value: Value, until: number): void {
      entries.delete(key);
      entries.set(key, { value, until });
      for (const oldest of entries.keys()) {
        if (entries.size <= limit) break;
        entries.delete(oldest);
      }
    },
  };
}

export interface RegistryOptions {
  resolve?: Resolve;
  fetch?: typeof fetch;
  now?: () => number;
  log?: (event: string, detail: Record<string, unknown>) => void;
}

export interface Registry {
  settings(): RegistrySettings;
  setSettings(
    update: z.infer<typeof setRegistrySettingsSchema>,
  ): RegistrySettings;
  search(
    input: { query: string; cursor: string | null },
    signal?: AbortSignal,
  ): Promise<RegistrySearch>;
  entry(
    name: string,
    signal?: AbortSignal,
  ): Promise<z.infer<typeof registryEntryOutputSchema>>;
}

export function createRegistry(
  db: Database,
  cards: ServerCards,
  options: RegistryOptions = {},
): Registry {
  const resolve = options.resolve ?? systemResolve;
  const now = options.now ?? Date.now;
  const pages = createCache<RegistrySearch>(CACHE_ENTRIES);
  const details = createCache<{
    entry: RegistryEntry | null;
    icons: readonly unknown[];
  }>(CACHE_ENTRIES);
  const rowSchema = z
    .object({
      address: z.string().nullable(),
      agents_can_search: z.number(),
    })
    .optional();

  const settings = (): RegistrySettings => {
    const row = rowSchema.parse(
      db
        .prepare(
          "SELECT address, agents_can_search FROM registry_settings WHERE id = 1",
        )
        .get(),
    );
    const address = row?.address ?? OFFICIAL_REGISTRY;
    return {
      address,
      host: new URL(address).host,
      official: address === OFFICIAL_REGISTRY,
      agentsCanSearch: row?.agents_can_search === 1,
    };
  };

  const getJson = async (url: URL, signal?: AbortSignal): Promise<unknown> => {
    const base = settings().address;
    const guard = createAddressGuard({
      serverUrl: base,
      resolve,
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    });
    const controller = new AbortController();
    const stop = (): void => controller.abort();
    const timer = setTimeout(stop, DEADLINE_MS);
    if (signal?.aborted === true) stop();
    signal?.addEventListener("abort", stop);
    const host = new URL(base).host;
    try {
      const response = await guard.fetch(url, {
        method: "GET",
        headers: { accept: "application/json" },
        credentials: "omit",
        redirect: "manual",
        signal: controller.signal,
      });
      if (response.status === 404) {
        await response.body?.cancel();
        return null;
      }
      if (response.status !== 200) {
        await response.body?.cancel();
        throw new RegistryError(`${host} answered ${response.status}.`);
      }
      if (
        !(response.headers.get("content-type") ?? "")
          .toLowerCase()
          .includes("json")
      ) {
        await response.body?.cancel();
        throw new RegistryError(`${host} did not answer with JSON.`);
      }
      const text = await response.text();
      if (text.length > BODY_MAX_BYTES) {
        throw new RegistryError(`${host} sent too much.`);
      }
      const value: unknown = JSON.parse(text);
      return value;
    } catch (error) {
      if (error instanceof RegistryError) throw error;
      options.log?.("registry-failed", {
        host,
        reason:
          error instanceof SignInError
            ? "refused"
            : controller.signal.aborted
              ? "timeout"
              : "unreachable",
      });
      throw new RegistryError(
        error instanceof SignInError
          ? `bb does not reach ${host}: ${error.message}.`
          : `Can't reach ${host}.`,
      );
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
    }
  };

  return {
    settings,
    setSettings(update) {
      const current = settings();
      let address: string | null =
        current.address === OFFICIAL_REGISTRY ? null : current.address;
      if (update.address !== undefined) {
        if (update.address === null || update.address.trim() === "") {
          address = null;
        } else {
          const problem = registryAddressProblem(update.address);
          if (problem !== null) throw new RegistryError(problem);
          const normal = normalAddress(update.address);
          address = normal === OFFICIAL_REGISTRY ? null : normal;
        }
      }
      const agents =
        update.agentsCanSearch === undefined
          ? current.agentsCanSearch
          : update.agentsCanSearch;
      db.prepare(
        `INSERT INTO registry_settings (id, address, agents_can_search)
         VALUES (1, ?, ?)
         ON CONFLICT (id) DO UPDATE SET
           address = excluded.address,
           agents_can_search = excluded.agents_can_search`,
      ).run(address, agents ? 1 : 0);
      return settings();
    },
    async search({ query, cursor }, signal) {
      const current = settings();
      const text = query.trim();
      if (text !== "" && text.length < 3) {
        throw new RegistryError("Type at least three characters to search.");
      }
      const key = `${current.address}|${text}|${cursor ?? ""}`;
      const hit = pages.get(key, now());
      if (hit !== undefined) return hit;
      const url = new URL(`${current.address}/v0.1/servers`);
      url.searchParams.set("limit", String(PAGE_SIZE));
      url.searchParams.set("version", "latest");
      if (text !== "") url.searchParams.set("search", text);
      if (cursor !== null) url.searchParams.set("cursor", cursor);
      const parsed = listSchema.safeParse(await getJson(url, signal));
      if (!parsed.success) {
        throw new RegistryError(
          `${current.host} did not answer like an MCP registry.`,
        );
      }
      const entries: RegistryEntry[] = [];
      let packageOnly = 0;
      for (const record of parsed.data.servers) {
        const result = entryOf(record, current.official);
        if (result.kind === "entry") entries.push(result.entry);
        if (result.kind === "package_only") packageOnly += 1;
      }
      const next = parsed.data.metadata?.nextCursor ?? null;
      const page: RegistrySearch = {
        host: current.host,
        official: current.official,
        entries,
        packageOnly,
        nextCursor: next === "" ? null : next,
      };
      pages.set(key, page, now() + PAGE_TTL_MS);
      return page;
    },
    async entry(name, signal) {
      const current = settings();
      const key = `${current.address}|${name}`;
      let detail = details.get(key, now());
      if (detail === undefined) {
        const url = new URL(
          `${current.address}/v0.1/servers/${encodeURIComponent(name)}/versions/latest`,
        );
        const result = entryOf(await getJson(url, signal), current.official);
        detail =
          result.kind === "entry"
            ? { entry: result.entry, icons: result.icons }
            : { entry: null, icons: [] };
        details.set(key, detail, now() + ENTRY_TTL_MS);
      }
      const icon =
        detail.entry === null
          ? null
          : await cards.icon(detail.icons, new URL(current.address), signal);
      return {
        host: current.host,
        official: current.official,
        entry: detail.entry,
        icon,
      };
    },
  };
}

export function registryLabel(host: string): string {
  return `Listed in ${host}. These are the publishers' own descriptions; bb has not checked these servers.`;
}

export function registerRegistryTool(
  bb: Pick<BbPluginApi, "agents">,
  registry: Registry,
): void {
  bb.agents.registerTool({
    name: REGISTRY_TOOL_NAMES[0],
    description:
      "Search the MCP registry bb is set to for remote MCP servers by name. " +
      "Results are the publishers' own descriptions, not checked by bb. " +
      "To add one, use bb_mcp_add_connection with its address; the person approves it. " +
      "Works only if the person allowed agents to search the registry in Settings.",
    parameters: z.strictObject({
      query: z
        .string()
        .regex(AGENT_QUERY)
        .describe(
          "Part of the server's name: 3 to 64 letters, digits, '.', '_', '/' or '-'.",
        ),
    }),
    presentation: {
      label: {
        pending: "Searching the MCP registry",
        completed: "Searched the MCP registry",
      },
    },
    execute: async ({ query }, context) => {
      const current = registry.settings();
      if (!current.agentsCanSearch) {
        return "The person has not let agents search the MCP registry. They can turn it on in Settings → MCP connections → Add connection → Browse.";
      }
      const page = await registry.search(
        { query, cursor: null },
        context.signal,
      );
      return JSON.stringify(
        {
          registry: page.host,
          label: registryLabel(page.host),
          servers: page.entries.map((entry) => ({
            name: entry.name,
            title: entry.title,
            description: entry.description,
            version: entry.version,
            address: entry.address,
            ...(entry.placeholders.length === 0
              ? {}
              : {
                  fillIn: entry.placeholders.map(
                    (placeholder) => placeholder.name,
                  ),
                }),
            ...(entry.keyHeaders.length === 0
              ? {}
              : { asksForKeyIn: entry.keyHeaders }),
            ...(entry.status === "deprecated"
              ? { deprecated: entry.statusMessage ?? true }
              : {}),
          })),
          more: page.nextCursor !== null,
        },
        null,
        2,
      );
    },
  });
}
