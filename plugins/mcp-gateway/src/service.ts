import { z } from "zod";
import { isOn, overrideSchema } from "./access.js";
import type { AccessStore, Override, Scope } from "./access.js";
import {
  ConnectionError,
  connectionSchema as storedConnectionSchema,
  connectionUpdateSchema,
  newConnectionSchema,
} from "./connections.js";
import type {
  Connection as StoredConnection,
  ConnectionOrigin,
  ConnectionStore,
  ResolvedConnection,
} from "./connections.js";
import type { Gateway, ProbeResult } from "./engine/gateway.js";
import type { UpstreamTarget } from "./engine/upstream.js";
import { secretValueSchema } from "./cards.js";
import type { OAuthManager } from "./oauth/manager.js";

export const signInSummarySchema = z.strictObject({
  issuer: z.string(),
  scope: z.string().nullable(),
  expiresAt: z.number().nullable(),
  renews: z.boolean(),
  signedInAt: z.number(),
  needsMoreAccess: z.boolean(),
});
export const connectionSchema = storedConnectionSchema.extend({
  signIn: signInSummarySchema.nullable(),
  projects: z.array(
    z.strictObject({ projectId: z.string(), enabled: z.boolean() }),
  ),
});
export type Connection = z.infer<typeof connectionSchema>;

export const probeResultSchema = z.discriminatedUnion("ok", [
  z.strictObject({
    ok: z.literal(true),
    era: z.enum(["modern", "legacy"]),
    protocolVersion: z.string(),
    serverName: z.string(),
    serverVersion: z.string(),
    toolCount: z.number(),
  }),
  z.strictObject({
    ok: z.literal(false),
    reason: z.enum(["needs_sign_in", "unreachable"]),
    error: z.string(),
  }),
]);
export type ConnectionProbe = z.infer<typeof probeResultSchema>;

export const toolSummarySchema = z.strictObject({
  name: z.string(),
  tool: z.string(),
  connection: z.string(),
  title: z.string().nullable(),
  description: z.string().nullable(),
  inputSchema: z.record(z.string(), z.unknown()),
  enabled: z.boolean(),
});
export type ToolSummary = z.infer<typeof toolSummarySchema>;

export const toolListSchema = z.strictObject({
  tools: z.array(toolSummarySchema),
  failed: z.array(
    z.strictObject({ connection: z.string(), error: z.string() }),
  ),
});

export const addConnectionInputSchema = newConnectionSchema;
export const updateConnectionInputSchema = z.strictObject({
  connection: z.string(),
  update: connectionUpdateSchema,
});
export const connectionReferenceSchema = z.strictObject({
  connection: z.string(),
});

export const projectSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
});
export type ProjectSummary = z.infer<typeof projectSchema>;

export const accessEntrySchema = z.strictObject({
  connection: z.string(),
  id: z.string(),
  name: z.string(),
  url: z.string(),
  homeProjectId: z.string().nullable(),
  enabled: z.boolean(),
  override: overrideSchema,
  on: z.boolean(),
  signedIn: z.boolean(),
});
export type AccessEntry = z.infer<typeof accessEntrySchema>;

export const projectAccessInputSchema = z.strictObject({
  projectId: z.string().min(1),
});
export const threadAccessInputSchema = z.strictObject({
  threadId: z.string().min(1),
});
export const setProjectAccessInputSchema = z.strictObject({
  projectId: z.string().min(1),
  connection: z.string(),
  override: overrideSchema,
});
export const setThreadAccessInputSchema = z.strictObject({
  threadId: z.string().min(1),
  connection: z.string(),
  override: overrideSchema,
});
export const setToolInputSchema = z.strictObject({
  connection: z.string(),
  tool: z.string().min(1),
  enabled: z.boolean(),
});

export const setHeaderValuesInputSchema = z.strictObject({
  connection: z.string(),
  values: z.record(z.string(), secretValueSchema),
});

export function keyHeaderValue(name: string, value: string): string {
  return name.toLowerCase() === "authorization" && !/\s/u.test(value)
    ? `Bearer ${value}`
    : value;
}

export function toTarget(connection: ResolvedConnection): UpstreamTarget {
  return {
    id: connection.id,
    slug: connection.slug,
    name: connection.name,
    url: connection.url,
    headers: connection.headers,
    era: connection.era,
  };
}

function toProbe(result: ProbeResult): ConnectionProbe {
  return result.ok
    ? {
        ok: true,
        era: result.era,
        protocolVersion: result.protocolVersion,
        serverName: result.server.title ?? result.server.name,
        serverVersion: result.server.version,
        toolCount: result.toolCount,
      }
    : {
        ok: false,
        reason: result.needsSignIn ? "needs_sign_in" : "unreachable",
        error: result.error,
      };
}

export interface ConnectionAccess {
  target(connection: ResolvedConnection): UpstreamTarget;
  oauth: Pick<OAuthManager, "forget" | "summaries">;
  switches: AccessStore;

  changed(): void;

  removed?(connectionId: string): void;
}

export interface ConnectionService {
  list(): Connection[];

  visible(scope: Scope): Connection[];
  access(scope: Scope): AccessEntry[];
  setAccess(
    reference: string,
    target: { kind: "project" | "thread"; id: string },
    override: Override,
  ): Connection;
  setTool(reference: string, tool: string, enabled: boolean): Connection;

  get(reference: string): Connection;
  add(
    input: z.input<typeof newConnectionSchema>,
    origin?: ConnectionOrigin,
  ): Promise<{ connection: Connection; probe: ConnectionProbe }>;
  update(
    reference: string,
    update: z.infer<typeof connectionUpdateSchema>,
  ): Promise<Connection>;
  setHeaderValues(
    reference: string,
    values: Record<string, string>,
  ): Promise<Connection>;
  remove(reference: string): Promise<Connection>;
  test(reference: string): Promise<ConnectionProbe>;
  tools(
    reference?: string,
    scope?: Scope | null,
  ): Promise<z.infer<typeof toolListSchema>>;
}

export function createConnectionService(
  store: ConnectionStore,
  gateway: Gateway,
  access: ConnectionAccess,
): ConnectionService {
  const { switches } = access;
  const view = (connection: StoredConnection): Connection => ({
    ...connection,
    signIn: access.oauth.summaries().get(connection.id) ?? null,
    projects: switches.overrides(connection.id).projects,
  });
  const get = (reference: string): Connection => {
    const connection = store.find(reference);
    if (connection === null) {
      throw new ConnectionError("not_found", `no connection "${reference}"`);
    }
    return view(connection);
  };
  const probe = async (id: string): Promise<ConnectionProbe> => {
    const resolved = store.resolve(id);
    if (resolved === null)
      throw new ConnectionError("not_found", `no connection "${id}"`);
    return toProbe(await gateway.probe(access.target(resolved)));
  };
  const list = (): Connection[] => {
    const signIns = access.oauth.summaries();
    return store.list().map((connection) => ({
      ...connection,
      signIn: signIns.get(connection.id) ?? null,
      projects: switches.overrides(connection.id).projects,
    }));
  };
  return {
    list,
    visible(scope) {
      const on = switches.visible(scope);
      return list().filter((connection) => on.has(connection.id));
    },
    access(scope) {
      const rows = new Map(
        switches.rows(scope).map((row) => [row.connectionId, row]),
      );
      const signIns = access.oauth.summaries();
      const ordered = store
        .list()
        .sort(
          (a, b) =>
            a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) ||
            a.slug.localeCompare(b.slug),
        );
      return ordered.flatMap((connection) => {
        const row = rows.get(connection.id);
        if (row === undefined) return [];
        const override = scope.threadId === null ? row.project : row.thread;
        return [
          {
            connection: connection.slug,
            id: connection.id,
            name: connection.name,
            url: connection.url,
            homeProjectId: connection.homeProjectId,
            enabled: connection.enabled,
            override,
            on: isOn(row, scope),
            signedIn: signIns.has(connection.id),
          },
        ];
      });
    },
    setAccess(reference, target, override) {
      const connection = get(reference);
      if (switches.set(connection.id, target, override)) access.changed();
      return get(connection.id);
    },
    setTool(reference, tool, enabled) {
      const connection = get(reference);
      if (switches.setTool(connection.id, tool, enabled)) access.changed();
      return get(connection.id);
    },
    get,
    async add(input, origin) {
      const connection = view(store.add(input, origin));
      access.changed();
      return { connection, probe: await probe(connection.id) };
    },
    async update(reference, update) {
      const before = get(reference);
      const connection = store.update(before.id, update);
      if (connection.url !== before.url) access.oauth.forget(connection.id);
      await gateway.forget(connection.id);
      access.changed();
      return view(connection);
    },
    async setHeaderValues(reference, values) {
      const before = get(reference);
      const resolved = store.resolve(before.id);
      if (resolved === null)
        throw new ConnectionError("not_found", `no connection "${reference}"`);
      const replaced = new Set(
        Object.keys(values).map((name) => name.toLowerCase()),
      );
      const headers = Object.fromEntries([
        ...Object.entries(resolved.headers).filter(
          ([name]) => !replaced.has(name.toLowerCase()),
        ),
        ...Object.entries(values).map(([name, value]) => [
          name,
          keyHeaderValue(name, value.trim()),
        ]),
      ]);
      const connection = store.update(before.id, { headers });
      await gateway.forget(connection.id);
      access.changed();
      return view(connection);
    },
    async remove(reference) {
      const connection = get(reference);
      store.remove(connection.id);
      switches.forget(connection.id);
      access.oauth.forget(connection.id);
      access.removed?.(connection.id);
      await gateway.forget(connection.id);
      access.changed();
      return connection;
    },
    test: (reference) => probe(get(reference).id),
    async tools(reference, scope = null) {
      const only = reference === undefined ? null : get(reference);
      const { tools, failed } = await gateway.listTools(scope, {
        includeDisabled: scope === null,
      });
      return {
        tools: tools
          .filter((entry) => only === null || entry.connection.id === only.id)
          .map((entry) => ({
            name: entry.name,
            tool: entry.tool.name,
            connection: entry.connection.slug,
            title: entry.tool.title ?? null,
            description: entry.tool.description ?? null,
            inputSchema: entry.tool.inputSchema,
            enabled: entry.enabled,
          })),
        failed: failed
          .filter((entry) => only === null || entry.slug === only.slug)
          .map((entry) => ({ connection: entry.slug, error: entry.error })),
      };
    },
  };
}
