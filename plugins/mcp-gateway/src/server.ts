import {
  defineRpcContract,
  experimental_PluginRpcRefusal,
} from "@get-bb/plugin-sdk";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Context } from "hono";
import { z } from "zod";
import { ACCESS_MIGRATIONS, createAccessStore } from "./access.js";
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
import {
  importRpcMethods,
  IMPORT_MIGRATIONS,
  setUpImport,
} from "./import/plugin.js";
import { contributeNativeMcpServer } from "./native.js";
import { setUpSignIn } from "./oauth/plugin.js";
import { signInRpcHandlers, signInRpcMethods } from "./oauth/rpc.js";
import { OAUTH_MIGRATIONS } from "./oauth/store.js";
import { loadSecretBox } from "./secrets.js";
import { createSignInPrompt } from "./sign-in-card.js";
import {
  accessEntrySchema,
  addConnectionInputSchema,
  connectionReferenceSchema,
  connectionSchema,
  createConnectionService,
  probeResultSchema,
  projectAccessInputSchema,
  projectSchema,
  setProjectAccessInputSchema,
  setThreadAccessInputSchema,
  setToolInputSchema,
  threadAccessInputSchema,
  toTarget,
  toolListSchema,
  updateConnectionInputSchema,
} from "./service.js";
import type { ProjectSummary } from "./service.js";
import {
  TOKEN_HEADER,
  TOKEN_MIGRATIONS,
  createSessionTokens,
} from "./tokens.js";

export const EXPERIMENT_KEY = "mcpGateway";
const VERSION = "0.1.0";
const ROUTE_PATH = "/mcp";

const CONNECTION_QUERY = "connection";
const QUESTION_TIMEOUT_MS = 10 * 60_000;
const SIGN_IN_TIMEOUT_MS = 15 * 60_000;
export const ACCESS_CHANNEL = "access";

const threadProjectSchema = z.looseObject({
  id: z.string(),
  projectId: z.string(),
});
const projectListSchema = z.array(
  z.looseObject({ id: z.string(), name: z.string() }),
);

export const rpcContract = defineRpcContract({
  "connections.list": {
    input: z.null(),
    output: z.strictObject({
      connections: z.array(connectionSchema),
      projects: z.array(projectSchema),
    }),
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
  "tools.setEnabled": {
    input: setToolInputSchema,
    output: z.strictObject({ connection: connectionSchema }),
  },
  "access.project": {
    input: projectAccessInputSchema,
    output: z.strictObject({
      project: projectSchema,
      connections: z.array(accessEntrySchema),
    }),
  },
  "access.setProject": {
    input: setProjectAccessInputSchema,
    output: z.strictObject({ connection: connectionSchema }),
  },
  "access.thread": {
    input: threadAccessInputSchema,
    output: z.strictObject({
      threadId: z.string(),
      projectId: z.string(),
      connections: z.array(accessEntrySchema),
    }),
  },
  "access.setThread": {
    input: setThreadAccessInputSchema,
    output: z.strictObject({ connection: connectionSchema }),
  },
  ...importRpcMethods,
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
  bb.storage.migrate(db, [
    ...MIGRATIONS,
    ...OAUTH_MIGRATIONS,
    ...ACCESS_MIGRATIONS,
    ...TOKEN_MIGRATIONS,
    ...IMPORT_MIGRATIONS,
  ]);
  const store = createConnectionStore(db, box);
  const switches = createAccessStore(db);
  const tokens = createSessionTokens(box, { db });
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
  const signInPrompt = createSignInPrompt({
    ui: bb.ui,
    connection: (id) => store.find(id),
    isSignedIn: (id) => {
      const summary = access.oauth.summaries().get(id);
      return summary !== undefined && !summary.needsMoreAccess;
    },
    timeoutMs: SIGN_IN_TIMEOUT_MS,
  });
  const gateway = createGateway({
    connections: (scope) =>
      (scope === null
        ? store.list().flatMap((connection) => {
            const resolved = store.resolve(connection.id);
            return resolved === null ? [] : [resolved];
          })
        : store.resolveMany(switches.visible(scope))
      ).map(access.target),
    disabledTools: (ids) => switches.disabledTools(ids),
    box,
    version: VERSION,
    askUser: createAskUser(bb.ui, { timeoutMs: QUESTION_TIMEOUT_MS }),
    askSignIn: async ({ threadId, connection, need, tool }) =>
      (await signInPrompt.ask({
        threadId,
        connectionId: connection.id,
        need,
        reason: `An agent in this thread wants to use ${tool}.`,
      })) === "signed_in",
    log,
  });
  bb.onDispose(() => gateway.close());
  const changed = (): void => {
    gateway.toolsChanged();
    bb.realtime.publish(ACCESS_CHANNEL, { at: Date.now() });
  };
  const service = createConnectionService(store, gateway, {
    ...access,
    switches,
    changed,
  });
  const { imports, machines, needsValues } = setUpImport(
    bb,
    db,
    store,
    service,
    changed,
  );
  const projects = async (): Promise<ProjectSummary[]> =>
    projectListSchema
      .parse(await bb.sdk.projects.list())
      .map((project) => ({ id: project.id, name: project.name }));
  const projectOfThread = async (threadId: string): Promise<string> =>
    threadProjectSchema.parse(await bb.sdk.threads.get({ threadId })).projectId;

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
    hasConnectionFor: (scope) => switches.visible(scope).size > 0,
  });

  bb.rpc.register(rpcContract, {
    "connections.list": async () => ({
      connections: service.list(),
      projects: await projects(),
    }),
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
    "tools.setEnabled": ({ connection, tool, enabled }) =>
      refusing(() => ({
        connection: service.setTool(connection, tool, enabled),
      })),
    "access.project": async ({ projectId }) => {
      const project = (await projects()).find(
        (candidate) => candidate.id === projectId,
      );
      if (project === undefined) {
        throw new experimental_PluginRpcRefusal({
          code: "not_found",
          message: `no project "${projectId}"`,
        });
      }
      return {
        project,
        connections: service.access({ threadId: null, projectId }),
      };
    },
    "access.setProject": ({ projectId, connection, override }) =>
      refusing(() => ({
        connection: service.setAccess(
          connection,
          { kind: "project", id: projectId },
          override,
        ),
      })),
    "access.thread": async ({ threadId }) => {
      const projectId = await projectOfThread(threadId);
      return {
        threadId,
        projectId,
        connections: service.access({ threadId, projectId }),
      };
    },
    "access.setThread": ({ threadId, connection, override }) =>
      refusing(() => ({
        connection: service.setAccess(
          connection,
          { kind: "thread", id: threadId },
          override,
        ),
      })),
    "imports.machines": machines,
    "imports.scan": (input) => refusing(() => imports.scan(input)),
    "imports.apply": (input) =>
      refusing(() => imports.apply(input, { createdBy: "user" })),
    "imports.needsValues": ({ connection }) =>
      refusing(() => needsValues(connection)),
    ...signInRpcHandlers(access.signIn),
  });

  registerAgentTools(bb, { service, gateway });

  bb.cli.register(
    createCli({
      needsValues,
      imports,
      machines,
      service,
      gateway,
      tokens,
      signIn: access.signIn,
      endpoint: () =>
        `${bb.server.loopbackBaseUrl}/api/v1/plugins/${bb.pluginId}/http${ROUTE_PATH}`,
      projectOfThread,
    }),
  );
}
