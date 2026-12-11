import {
  defineRpcContract,
  experimental_BbHttpError,
  experimental_PluginRpcRefusal,
} from "@get-bb/plugin-sdk";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Context } from "hono";
import { z } from "zod";
import { ACCESS_MIGRATIONS, createAccessStore } from "./access.js";
import {
  ACTIVITY_CHANNEL,
  ACTIVITY_MIGRATIONS,
  createActivity,
  serverLogSchema,
  toolCallSchema,
} from "./activity.js";
import { registerAgentTools } from "./agent-tools.js";
import {
  USAGE_MIGRATIONS,
  connectionUsageSchema,
  createUsage,
  exposureModeSchema,
  usageLineSchema,
} from "./usage.js";
import type { SignInFailure } from "./usage.js";
import {
  SUGGESTION_MIGRATIONS,
  createSuggestions,
  suggestionKindSchema,
  suggestionSchema,
} from "./suggestions.js";
import { createAskUser } from "./ask-user.js";
import { createCli } from "./cli.js";
import {
  ConnectionError,
  MIGRATIONS,
  createConnectionStore,
} from "./connections.js";
import { createGateway } from "./engine/gateway.js";
import { createToolSnapshots } from "./projected.js";
import type { ImportService } from "./import/contract.js";
import { createManage } from "./manage.js";
import type { AskLaunch, Gateway, View } from "./engine/gateway.js";
import type { UpstreamTarget } from "./engine/upstream.js";
import type { ResolvedConnection } from "./connections.js";
import { LaunchRefusedError } from "./stdio/launch.js";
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
import { stdioHostContract } from "./stdio/contract.js";
import { STDIO_MIGRATIONS, createLaunchService } from "./stdio/launch.js";
import {
  LEGACY_SESSION_MIGRATIONS,
  createLegacySessionStore,
} from "./engine/legacy-sessions.js";
import type { MachineInfo } from "./stdio/launch.js";
import { createSignInPrompt } from "./sign-in-card.js";
import { connectionSkillsSchema, createSkillLoader } from "./skill-loader.js";
import { registerSkillMentions } from "./skill-tools.js";
import type { SignInPrompt } from "./sign-in-card.js";
import {
  accessEntrySchema,
  addCommandInputSchema,
  addConnectionInputSchema,
  approveLaunchInputSchema,
  commandReviewSchema,
  reviewCommandInputSchema,
  setEnvValuesInputSchema,
  connectionReferenceSchema,
  connectionSchema,
  createConnectionService,
  probeResultSchema,
  projectAccessInputSchema,
  projectSchema,
  setHeaderValuesInputSchema,
  setProjectAccessInputSchema,
  setThreadAccessInputSchema,
  setToolInputSchema,
  threadAccessInputSchema,
  toTarget,
  toolListSchema,
  updateConnectionInputSchema,
} from "./service.js";
import type { ConnectionService, ProjectSummary } from "./service.js";
import {
  CLI_TOKEN_MIGRATIONS,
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
const threadPlaceSchema = z.looseObject({
  host: z.looseObject({ id: z.string() }).nullable().optional(),
  environment: z
    .looseObject({ hostId: z.string(), path: z.string().nullable() })
    .nullable()
    .optional(),
});
const machineSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  status: z.string(),
  maxPermissionMode: z.string().optional(),
});
const projectListSchema = z.array(
  z.looseObject({ id: z.string(), name: z.string() }),
);

const SIGN_IN_FAILURES: Partial<Record<string, SignInFailure>> = {
  "oauth-sign-in-refused": "refused",
  "oauth-sign-in-denied": "denied",
  "oauth-issuer-mismatch": "issuer_mismatch",
  "oauth-exchange-failed": "exchange_failed",
  "oauth-refresh-failed": "refresh_failed",
};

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
  "connections.reviewCommand": {
    input: reviewCommandInputSchema,
    output: commandReviewSchema,
  },
  "connections.addCommand": {
    input: addCommandInputSchema,
    output: z.strictObject({
      connection: connectionSchema,
      probe: probeResultSchema.nullable(),
    }),
  },
  "connections.approveLaunch": {
    input: approveLaunchInputSchema,
    output: z.strictObject({
      connection: connectionSchema,
      probe: probeResultSchema,
    }),
  },
  "connections.revokeLaunch": {
    input: connectionReferenceSchema,
    output: z.strictObject({ connection: connectionSchema }),
  },
  "connections.setEnvValues": {
    input: setEnvValuesInputSchema,
    output: z.strictObject({ connection: connectionSchema }),
  },
  "connections.logs": {
    input: connectionReferenceSchema,
    output: z.strictObject({ lines: z.array(z.string()) }),
  },
  "connections.update": {
    input: updateConnectionInputSchema,
    output: z.strictObject({ connection: connectionSchema }),
  },
  "connections.setHeaderValues": {
    input: setHeaderValuesInputSchema,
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
  "activity.calls": {
    input: connectionReferenceSchema,
    output: z.strictObject({ calls: z.array(toolCallSchema) }),
  },
  "activity.logs": {
    input: connectionReferenceSchema,
    output: z.strictObject({ messages: z.array(serverLogSchema) }),
  },
  "usage.get": {
    input: connectionReferenceSchema,
    output: z.strictObject({
      usage: connectionUsageSchema,
      exposure: exposureModeSchema,
      suggestion: suggestionSchema.nullable(),
    }),
  },
  "usage.dismiss": {
    input: z.strictObject({
      connection: z.string(),
      kind: suggestionKindSchema,
    }),
    output: z.strictObject({}),
  },
  "usage.list": {
    input: z.strictObject({}),
    output: z.strictObject({ connections: z.array(usageLineSchema) }),
  },
  "usage.setExposure": {
    input: z.strictObject({
      connection: z.string(),
      exposure: exposureModeSchema,
    }),
    output: z.strictObject({ exposure: exposureModeSchema }),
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
  "skills.list": {
    input: connectionReferenceSchema,
    output: connectionSkillsSchema,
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
    if (error instanceof LaunchRefusedError) {
      throw new experimental_PluginRpcRefusal({
        code: "forbidden",
        message: error.message,
      });
    }
    throw error;
  }
}

export interface GatewayPluginOptions {
  imports?(context: { service: ConnectionService }): ImportService | null;
  signInPrompt?(context: { service: ConnectionService }): SignInPrompt | null;
}

export default function plugin(bb: BbPluginApi): void {
  setUpGateway(bb, {});
}

export function setUpGateway(
  bb: BbPluginApi,
  options: GatewayPluginOptions,
): void {
  if (!bb.experimental_experiment(EXPERIMENT_KEY)) return;

  const box = loadSecretBox(bb.storage.experimental_directory());
  const db = bb.storage.database();
  bb.storage.migrate(db, [
    ...MIGRATIONS,
    ...OAUTH_MIGRATIONS,
    ...ACCESS_MIGRATIONS,
    ...TOKEN_MIGRATIONS,
    ...IMPORT_MIGRATIONS,
    ...STDIO_MIGRATIONS,
    ...CLI_TOKEN_MIGRATIONS,
    ...LEGACY_SESSION_MIGRATIONS,
    ...ACTIVITY_MIGRATIONS,
    ...USAGE_MIGRATIONS,
    ...SUGGESTION_MIGRATIONS,
  ]);
  const usage = createUsage(db);
  const suggestions = createSuggestions(db);
  const activity = createActivity(db, {
    publish: (connectionId) =>
      bb.realtime.publish(ACTIVITY_CHANNEL, { connectionId }),
  });
  const store = createConnectionStore(db, box);
  const switches = createAccessStore(db);
  const tokens = createSessionTokens(box, { db });
  for (const event of ["thread.archived", "thread.deleted"] as const) {
    bb.events.on(event, ({ thread }) => {
      tokens.revokeThread(thread.id);
      void gateway.threadEnded(thread.id);
    });
  }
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
    log: (event, detail) => {
      const kind = SIGN_IN_FAILURES[event];
      const slug = detail?.slug;
      const connection =
        kind === undefined || typeof slug !== "string"
          ? null
          : store.find(slug);
      if (kind !== undefined && connection !== null) {
        usage.recordSignInFailure(connection.id, kind);
      }
      log(event, detail);
    },
  });
  const machine = async (hostId: string): Promise<MachineInfo | null> => {
    let host: z.infer<typeof machineSchema>;
    try {
      host = machineSchema.parse(await bb.sdk.hosts.get({ hostId }));
    } catch (error) {
      if (error instanceof experimental_BbHttpError && error.status === 404)
        return null;
      throw error;
    }
    return {
      id: host.id,
      name: host.name,
      online: host.status === "connected",
      permission: host.maxPermissionMode ?? "full",
    };
  };
  const launch = createLaunchService({
    db,
    host: bb.hosts.experimental_client({ contract: stdioHostContract }),
    machine,
    log,
  });
  bb.onDispose(() => launch.close());
  const targetOf = (connection: ResolvedConnection): UpstreamTarget =>
    connection.command === null
      ? access.target(connection)
      : launch.target({ ...connection, command: connection.command });
  let askLaunch: AskLaunch = async () => false;
  const signInPrompt = createSignInPrompt({
    ui: bb.ui,
    connection: (id) => store.find(id),
    isSignedIn: (id) => {
      const summary = access.oauth.summaries().get(id);
      return summary !== undefined && !summary.needsMoreAccess;
    },
    onSignedIn: (listener) =>
      access.onChanged((event) => {
        if (event.outcome === "signed_in") listener(event.connectionId);
      }),
    timeoutMs: SIGN_IN_TIMEOUT_MS,
  });
  const snapshots = createToolSnapshots({
    list: async (scope) =>
      (await gateway.listTools(scope, { startNothing: true })).tools,
    log,
  });
  const gateway = createGateway({
    legacySessions: createLegacySessionStore(db),
    connections: (scope) =>
      (scope === null
        ? store.list().flatMap((connection) => {
            const resolved = store.resolve(connection.id);
            return resolved === null ? [] : [resolved];
          })
        : store.resolveMany(switches.visible(scope))
      ).map(targetOf),
    disabledTools: (ids) => switches.disabledTools(ids),
    box,
    version: VERSION,
    askUser: createAskUser(bb.ui, { timeoutMs: QUESTION_TIMEOUT_MS }),
    askLaunch: (input) => askLaunch(input),
    askSignIn: async ({ threadId, connection, need, tool }) =>
      (await signInPrompt.ask({
        threadId,
        connectionId: connection.id,
        need,
        reason: `An agent in this thread wants to use ${tool}.`,
      })) === "signed_in",
    log,
    onCatalogChanged: () => snapshots.invalidate(),
    onToolCall: (call) => {
      activity.recordCall(call);
      usage.recordCall(call);
    },
    onServerLog: (message) => activity.recordLog(message),
    onListed: (connectionId, kind, count, bytes) =>
      usage.recordList(connectionId, kind, count, bytes),
    exposure: (principal, connections) =>
      usage.exposureFor(principal.threadId, connections),
  });
  bb.onDispose(() => gateway.close());
  bb.onDispose(() => activity.close());
  bb.onDispose(() => usage.close());
  for (const event of ["thread.archived", "thread.deleted"] as const) {
    bb.events.on(event, ({ thread }) => {
      gateway.stopThread(thread.id);
      usage.forgetThread(thread.id);
    });
  }
  const changed = (): void => {
    gateway.catalogChanged();
    bb.realtime.publish(ACCESS_CHANNEL, { at: Date.now() });
  };
  const skills = createSkillLoader({ gateway, log });
  for (const event of ["thread.archived", "thread.deleted"] as const) {
    bb.events.on(event, ({ thread }) => skills.forgetThread(thread.id));
  }
  const service = createConnectionService(store, gateway, {
    ...access,
    target: targetOf,
    launch,
    switches,
    changed,
    removed: (connectionId) => {
      activity.forget(connectionId);
      usage.forget(connectionId);
      suggestions.forget(connectionId);
    },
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
    const caller = bb.http.experimental_caller(context);
    const allowed =
      principal !== null &&
      (caller.kind === "machine"
        ? principal.hostId !== null && principal.hostId === caller.hostId
        : caller.kind === "owner" &&
          (principal.hostId === null ||
            principal.hostId === caller.serverHostId));
    if (!allowed) {
      return Response.json(
        {
          jsonrpc: "2.0",
          error: {
            code: -32001,
            message:
              principal !== null
                ? "This gateway token is not valid for the calling machine or owner"
                : `Send a gateway token in the ${TOKEN_HEADER} header; \`bb mcp-gateway token\` prints one`,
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
    "connections.setHeaderValues": ({ connection, values }) =>
      refusing(async () => ({
        connection: await service.setHeaderValues(connection, values),
      })),
    "connections.reviewCommand": (input) =>
      refusing(() => service.reviewCommand(input)),
    "connections.addCommand": ({ connection, approveDigest }) =>
      refusing(() =>
        service.addCommand(
          connection,
          approveDigest === null
            ? null
            : { digest: approveDigest, approvedBy: "user:settings" },
        ),
      ),
    "connections.approveLaunch": ({ connection, digest }) =>
      refusing(() =>
        service.approveLaunch(connection, digest, "user:settings"),
      ),
    "connections.revokeLaunch": ({ connection }) =>
      refusing(async () => ({
        connection: await service.revokeLaunch(connection),
      })),
    "connections.setEnvValues": ({ connection, values }) =>
      refusing(async () => ({
        connection: await service.setEnvValues(connection, values),
      })),
    "connections.logs": ({ connection }) =>
      refusing(() => ({ lines: service.logs(connection) })),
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
    "activity.calls": ({ connection }) =>
      refusing(() => ({
        calls: activity.calls(service.get(connection).id),
      })),
    "activity.logs": ({ connection }) =>
      refusing(() => ({
        messages: activity.logs(service.get(connection).id),
      })),
    "usage.get": ({ connection }) =>
      refusing(() => {
        const { id } = service.get(connection);
        const summary = usage.summary(id);
        const exposure = usage.exposureMode(id);
        return {
          usage: summary,
          exposure,
          suggestion: suggestions.of(id, summary, exposure),
        };
      }),
    "usage.dismiss": ({ connection, kind }) =>
      refusing(() => {
        suggestions.dismiss(service.get(connection).id, kind);
        return {};
      }),
    "usage.list": () => refusing(() => ({ connections: usage.summaries() })),
    "usage.setExposure": ({ connection, exposure }) =>
      refusing(() => {
        const { id } = service.get(connection);
        usage.setExposureMode(id, exposure);
        log("exposure-changed", { connection: id, exposure });
        return { exposure: usage.exposureMode(id) };
      }),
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
    "skills.list": ({ connection }) =>
      refusing(() => {
        const found = service.get(connection);
        return skills.ofConnection({
          id: found.id,
          slug: found.slug,
          name: found.name,
        });
      }),
    "imports.machines": machines,
    "imports.scan": (input) => refusing(() => imports.scan(input)),
    "imports.apply": (input) =>
      refusing(() => imports.apply(input, { createdBy: "user" })),
    "imports.needsValues": ({ connection }) =>
      refusing(() => needsValues(connection)),
    ...signInRpcHandlers(access.signIn),
  });

  const manage = createManage({
    service,
    ui: bb.ui,
    overridesOf: (id) => switches.overrides(id),
    disabledTools: (id) => switches.disabledTools([id]).get(id) ?? new Set(),
    projectName: async (projectId) =>
      (await projects()).find((project) => project.id === projectId)?.name ??
      null,
    threadPlace: async (threadId) => {
      const thread = threadPlaceSchema.parse(
        await bb.sdk.threads.get({ threadId, include: "host,environment" }),
      );
      return {
        hostId: thread.host?.id ?? thread.environment?.hostId ?? null,
        projectPath: thread.environment?.path ?? null,
      };
    },
    imports: options.imports?.({ service }) ?? imports,
    importMachines: machines,
    signInPrompt: options.signInPrompt?.({ service }) ?? signInPrompt,
    machineName: async (hostId) => (await machine(hostId))?.name ?? null,
  });

  askLaunch = ({ threadId, connection, signal }) =>
    manage.askLaunch({ threadId, connectionId: connection.id, signal });

  registerAgentTools(bb, { service, gateway, manage, snapshots, skills });
  registerSkillMentions(bb, skills);

  bb.cli.register(
    createCli({
      needsValues,
      imports,
      machines,
      service,
      gateway,
      tokens,
      signIn: access.signIn,
      manage,
      skills,
      endpoint: () =>
        `${bb.server.loopbackBaseUrl}/api/v1/plugins/${bb.pluginId}/http${ROUTE_PATH}`,
      projectOfThread,
    }),
  );
}
