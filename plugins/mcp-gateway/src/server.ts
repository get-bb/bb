import {
  defineRpcContract,
  experimental_PluginRpcRefusal,
} from "@get-bb/plugin-sdk";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Context } from "hono";
import { z } from "zod";
import { registerAgentTools } from "./agent-tools.js";
import { createAskUser } from "./ask-user.js";
import { createCli } from "./cli.js";
import {
  ConnectionError,
  MIGRATIONS,
  createConnectionStore,
} from "./connections.js";
import { createGateway } from "./engine/gateway.js";
import type { Gateway, View } from "./engine/gateway.js";
import { contributeNativeMcpServer } from "./native.js";
import { setUpSignIn } from "./oauth/plugin.js";
import { signInRpcHandlers, signInRpcMethods } from "./oauth/rpc.js";
import { OAUTH_MIGRATIONS } from "./oauth/store.js";
import { loadSecretBox } from "./secrets.js";
import {
  addConnectionInputSchema,
  connectionReferenceSchema,
  connectionSchema,
  createConnectionService,
  probeResultSchema,
  toTarget,
  toolListSchema,
  updateConnectionInputSchema,
} from "./service.js";
import { TOKEN_HEADER, createSessionTokens } from "./tokens.js";

export const EXPERIMENT_KEY = "mcpGateway";
const VERSION = "0.1.0";
const ROUTE_PATH = "/mcp";

const CONNECTION_QUERY = "connection";
const QUESTION_TIMEOUT_MS = 10 * 60_000;

export const rpcContract = defineRpcContract({
  "connections.list": {
    input: z.null(),
    output: z.strictObject({ connections: z.array(connectionSchema) }),
  },
  "connections.add": {
    input: addConnectionInputSchema,
    output: z.strictObject({
      connection: connectionSchema,
      probe: probeResultSchema,
    }),
  },
  "connections.update": {
    input: updateConnectionInputSchema,
    output: z.strictObject({ connection: connectionSchema }),
  },
  "connections.remove": {
    input: connectionReferenceSchema,
    output: z.strictObject({ removed: z.string() }),
  },
  "connections.test": {
    input: connectionReferenceSchema,
    output: probeResultSchema,
  },
  "tools.list": {
    input: z.strictObject({ connection: z.string().optional() }),
    output: toolListSchema,
  },
  ...signInRpcMethods,
});

async function refusing<T>(run: () => T | Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ConnectionError) {
      throw new experimental_PluginRpcRefusal({
        code: error.code,
        message: error.message,
      });
    }
    throw error;
  }
}

export default function plugin(bb: BbPluginApi): void {
  if (!bb.experimental_experiment(EXPERIMENT_KEY)) return;

  const box = loadSecretBox(bb.storage.experimental_directory());
  const db = bb.storage.database();
  bb.storage.migrate(db, [...MIGRATIONS, ...OAUTH_MIGRATIONS]);
  const store = createConnectionStore(db, box);
  const tokens = createSessionTokens(box);
  const log = (event: string, detail?: Record<string, unknown>): void =>
    bb.log.info(
      detail === undefined ? event : `${event} ${JSON.stringify(detail)}`,
    );
  const access = setUpSignIn(bb, {
    db,
    box,
    connections: store,
    gateway: (): Gateway => gateway,
    toTarget,
    log,
  });
  const gateway = createGateway({
    connections: () => store.listEnabled().map(access.target),
    box,
    version: VERSION,
    askUser: createAskUser(bb.ui, { timeoutMs: QUESTION_TIMEOUT_MS }),
    log,
  });
  bb.onDispose(() => gateway.close());
  const service = createConnectionService(store, gateway, access);

  const serve = (context: Context): Response | Promise<Response> => {
    const principal = tokens.verify(context.req.header(TOKEN_HEADER));
    if (principal === null) {
      return Response.json(
        {
          jsonrpc: "2.0",
          error: {
            code: -32001,
            message: `Send a gateway token in the ${TOKEN_HEADER} header; \`bb mcp-gateway token\` prints one`,
          },
          id: null,
        },
        { status: 401 },
      );
    }
    const slug = context.req.query(CONNECTION_QUERY);
    const view: View =
      slug === undefined ? { kind: "aggregate" } : { kind: "connection", slug };
    return gateway.handle(context.req.raw, view, principal);
  };
  bb.http.route("POST", ROUTE_PATH, serve, { auth: "local" });
  bb.http.route("GET", ROUTE_PATH, serve, { auth: "local" });
  bb.http.route("DELETE", ROUTE_PATH, serve, { auth: "local" });
  contributeNativeMcpServer(bb, {
    route: ROUTE_PATH,
    tokens,
    hasEnabledConnection: () =>
      store.list().some((connection) => connection.enabled),
  });

  bb.rpc.register(rpcContract, {
    "connections.list": () => ({ connections: service.list() }),
    "connections.add": (input) => refusing(() => service.add(input)),
    "connections.update": ({ connection, update }) =>
      refusing(async () => ({
        connection: await service.update(connection, update),
      })),
    "connections.remove": ({ connection }) =>
      refusing(async () => ({
        removed: (await service.remove(connection)).id,
      })),
    "connections.test": ({ connection }) =>
      refusing(() => service.test(connection)),
    "tools.list": ({ connection }) => refusing(() => service.tools(connection)),
    ...signInRpcHandlers(access.signIn),
  });

  registerAgentTools(bb, { service, gateway });

  bb.cli.register(
    createCli({
      service,
      gateway,
      tokens,
      signIn: access.signIn,
      endpoint: () =>
        `${bb.server.loopbackBaseUrl}/api/v1/plugins/${bb.pluginId}/http${ROUTE_PATH}`,
    }),
  );
}
