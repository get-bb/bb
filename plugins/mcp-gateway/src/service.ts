import { z } from "zod";
import {
  ConnectionError,
  connectionSchema as storedConnectionSchema,
  connectionUpdateSchema,
  newConnectionSchema,
} from "./connections.js";
import type {
  Connection as StoredConnection,
  ConnectionStore,
  ResolvedConnection,
} from "./connections.js";
import type { Gateway, ProbeResult } from "./engine/gateway.js";
import type { UpstreamTarget } from "./engine/upstream.js";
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
  connection: z.string(),
  title: z.string().nullable(),
  description: z.string().nullable(),
  inputSchema: z.record(z.string(), z.unknown()),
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
}

export interface ConnectionService {
  list(): Connection[];

  get(reference: string): Connection;
  add(
    input: z.input<typeof newConnectionSchema>,
  ): Promise<{ connection: Connection; probe: ConnectionProbe }>;
  update(
    reference: string,
    update: z.infer<typeof connectionUpdateSchema>,
  ): Promise<Connection>;
  remove(reference: string): Promise<Connection>;
  test(reference: string): Promise<ConnectionProbe>;
  tools(reference?: string): Promise<z.infer<typeof toolListSchema>>;
}

export function createConnectionService(
  store: ConnectionStore,
  gateway: Gateway,
  access: ConnectionAccess,
): ConnectionService {
  const view = (connection: StoredConnection): Connection => ({
    ...connection,
    signIn: access.oauth.summaries().get(connection.id) ?? null,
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
  return {
    list() {
      const signIns = access.oauth.summaries();
      return store.list().map((connection) => ({
        ...connection,
        signIn: signIns.get(connection.id) ?? null,
      }));
    },
    get,
    async add(input) {
      const connection = view(store.add(input));
      return { connection, probe: await probe(connection.id) };
    },
    async update(reference, update) {
      const before = get(reference);
      const connection = store.update(before.id, update);
      if (connection.url !== before.url) access.oauth.forget(connection.id);
      await gateway.forget(connection.id);
      return view(connection);
    },
    async remove(reference) {
      const connection = get(reference);
      store.remove(connection.id);
      access.oauth.forget(connection.id);
      await gateway.forget(connection.id);
      return connection;
    },
    test: (reference) => probe(get(reference).id),
    async tools(reference) {
      const only = reference === undefined ? null : get(reference);
      const { tools, failed } = await gateway.listTools();
      return {
        tools: tools
          .filter((entry) => only === null || entry.connection.id === only.id)
          .map((entry) => ({
            name: entry.name,
            connection: entry.connection.slug,
            title: entry.tool.title ?? null,
            description: entry.tool.description ?? null,
            inputSchema: entry.tool.inputSchema,
          })),
        failed: failed
          .filter((entry) => only === null || entry.slug === only.slug)
          .map((entry) => ({ connection: entry.slug, error: entry.error })),
      };
    },
  };
}
