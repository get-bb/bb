import { z } from "zod";
import {
  ConnectionError,
  connectionSchema,
  connectionUpdateSchema,
  newConnectionSchema,
} from "./connections.js";
import type {
  Connection,
  ConnectionStore,
  ResolvedConnection,
} from "./connections.js";
import type { Gateway, ProbeResult } from "./engine/gateway.js";
import type { UpstreamTarget } from "./engine/upstream.js";

export const probeResultSchema = z.discriminatedUnion("ok", [
  z.strictObject({
    ok: z.literal(true),
    era: z.enum(["modern", "legacy"]),
    protocolVersion: z.string(),
    serverName: z.string(),
    serverVersion: z.string(),
    toolCount: z.number(),
  }),
  z.strictObject({ ok: z.literal(false), error: z.string() }),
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
export { connectionSchema };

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
    : result;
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
): ConnectionService {
  const get = (reference: string): Connection => {
    const connection = store.find(reference);
    if (connection === null) {
      throw new ConnectionError("not_found", `no connection "${reference}"`);
    }
    return connection;
  };
  const probe = async (id: string): Promise<ConnectionProbe> => {
    const resolved = store.resolve(id);
    if (resolved === null)
      throw new ConnectionError("not_found", `no connection "${id}"`);
    return toProbe(await gateway.probe(toTarget(resolved)));
  };
  return {
    list: () => store.list(),
    get,
    async add(input) {
      const connection = store.add(input);
      return { connection, probe: await probe(connection.id) };
    },
    async update(reference, update) {
      const connection = store.update(get(reference).id, update);
      await gateway.forget(connection.id);
      return connection;
    },
    async remove(reference) {
      const connection = get(reference);
      store.remove(connection.id);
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
