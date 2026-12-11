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
import { AppNotFoundError, createAppsService } from "./apps/service.js";
import {
  APP_MIGRATIONS,
  appUiSchema,
  createAppSnapshotStore,
} from "./apps/store.js";
import { APP_EXTENSIONS } from "./engine/apps.js";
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
import { AppRefusedError, createGateway } from "./engine/gateway.js";
import { createToolSnapshots } from "./projected.js";
import { registerToolSource } from "./tool-source.js";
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
import {
  CHOICE_MIGRATIONS,
  IDP_MIGRATIONS,
  MACHINE_MIGRATIONS,
  OAUTH_MIGRATIONS,
} from "./oauth/store.js";
import { loadSecretBox } from "./secrets.js";
import {
  createServerCards,
  previewInputSchema,
  previewOutputSchema,
  serverPreviewSchema,
} from "./server-card.js";
import {
  REGISTRY_MIGRATIONS,
  RegistryError,
  catalogHost,
  createRegistry,
  registerRegistryTool,
  registryEntryInputSchema,
  registryEntryOutputSchema,
  registrySearchInputSchema,
  registrySearchOutputSchema,
  registrySettingsSchema,
  setRegistrySettingsSchema,
} from "./registry.js";
import { stdioHostContract } from "./stdio/contract.js";
import { STDIO_MIGRATIONS, createLaunchService } from "./stdio/launch.js";
import { createToolChangeNotices } from "./tool-change-card.js";
import { TOOL_REVIEW_MIGRATIONS, createToolReview } from "./tool-review.js";
import {
  LEGACY_SESSION_MIGRATIONS,
  createLegacySessionStore,
} from "./engine/legacy-sessions.js";
import type { MachineInfo } from "./stdio/launch.js";
import { createSignInPrompt } from "./sign-in-card.js";
import { createSignInWatch } from "./oauth/watch.js";
import { connectionSkillsSchema, createSkillLoader } from "./skill-loader.js";
import { registerSkillMentions } from "./skill-tools.js";
import type { SignInPrompt } from "./sign-in-card.js";
import {
  askFirstSchema,
  setAskFirstInputSchema,
  setManagementInputSchema,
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
  reviewToolsInputSchema,
  setToolReviewInputSchema,
  toolReviewSummarySchema,
  updateConnectionInputSchema,
} from "./service.js";
import type { ConnectionService, ProjectSummary } from "./service.js";
import {
  CLI_TOKEN_MIGRATIONS,
  TOKEN_HEADER,
  MACHINE_ONLY_MIGRATIONS,
  TOKEN_MIGRATIONS,
  machineOnlySince,
  createSessionTokens,
} from "./tokens.js";
import {
  createPolicyControls,
  createThreadPolicy,
  managementSchema,
  POLICY_MIGRATIONS,
} from "./thread-policy.js";
import { createToolApprover } from "./tool-approval.js";
import { threadOnSchema, threadsOn } from "./thread-reach.js";

export const EXPERIMENT_KEY = "mcpGateway";
const VERSION = "0.1.0";
const ROUTE_PATH = "/mcp";

const CONNECTION_QUERY = "connection";
const QUESTION_TIMEOUT_MS = 10 * 60_000;
const SIGN_IN_TIMEOUT_MS = 15 * 60_000;
const APP_CALL_TIMEOUT_MS = 5 * 60_000;
const APP_MESSAGE_MAX = 16_384;
const TOOL_CHANGE_CARD_TIMEOUT_MS = 24 * 60 * 60_000;
export const ACCESS_CHANNEL = "access";

const threadProjectSchema = z.looseObject({
  id: z.string(),
  projectId: z.string(),
});
const threadStateSchema = threadProjectSchema.extend({
  archivedAt: z.number().nullable().optional(),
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

const appViewSchema = z.strictObject({
  appId: z.string(),
  connection: z.strictObject({ slug: z.string(), name: z.string() }),
  tool: z.strictObject({ name: z.string(), title: z.string().nullable() }),
  html: z.string(),
  digest: z.string(),
  ui: appUiSchema,
  input: z.record(z.string(), z.unknown()),
  result: z.unknown(),
});

const appToolAnswerSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("done"), result: z.unknown() }),
  z.strictObject({
    status: z.literal("ask"),
    tool: z.strictObject({
      name: z.string(),
      title: z.string().nullable(),
      description: z.string().nullable(),
    }),
  }),
]);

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
      threadsOn: z.record(z.string(), z.array(threadOnSchema)).optional(),
      toolReview: toolReviewSummarySchema.optional(),
    }),
  },
  "connections.add": {
    input: addConnectionInputSchema,
    output: z.strictObject({
      connection: connectionSchema,
      probe: probeResultSchema,
    }),
  },
  "connections.preview": {
    input: previewInputSchema,
    output: previewOutputSchema,
  },
  "registry.settings": { input: z.null(), output: registrySettingsSchema },
  "registry.setSettings": {
    input: setRegistrySettingsSchema,
    output: registrySettingsSchema,
  },
  "registry.search": {
    input: registrySearchInputSchema,
    output: registrySearchOutputSchema,
  },
  "registry.entry": {
    input: registryEntryInputSchema,
    output: registryEntryOutputSchema,
  },
  "registry.catalog": {
    input: z.strictObject({ domain: z.string().min(1).max(300) }),
    output: z.strictObject({
      host: z.string(),
      servers: z.array(serverPreviewSchema),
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
  "tools.review": {
    input: reviewToolsInputSchema,
    output: z.strictObject({
      connection: connectionSchema,
      tools: z.array(z.string()),
    }),
  },
  "connections.setToolReview": {
    input: setToolReviewInputSchema,
    output: z.strictObject({ reviewing: z.boolean() }),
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
      management: managementSchema,
    }),
  },
  "access.setManagement": {
    input: setManagementInputSchema,
    output: z.strictObject({ management: managementSchema }),
  },
  "tools.askFirst": {
    input: connectionReferenceSchema,
    output: askFirstSchema,
  },
  "tools.setAskFirst": {
    input: setAskFirstInputSchema,
    output: askFirstSchema,
  },
  "access.setThread": {
    input: setThreadAccessInputSchema,
    output: z.strictObject({ connection: connectionSchema }),
  },
  "skills.list": {
    input: connectionReferenceSchema,
    output: connectionSkillsSchema,
  },
  "apps.get": {
    input: z.strictObject({ threadId: z.string(), callId: z.string() }),
    output: z.strictObject({ app: appViewSchema.nullable() }),
  },
  "apps.callTool": {
    input: z.strictObject({
      appId: z.string(),
      name: z.string().min(1).max(256),
      arguments: z.record(z.string(), z.unknown()),
      confirmed: z.boolean(),
    }),
    output: appToolAnswerSchema,
  },
  "apps.readResource": {
    input: z.strictObject({
      appId: z.string(),
      uri: z.string().min(1).max(4096),
    }),
    output: z.strictObject({ result: z.unknown() }),
  },
  "apps.sendMessage": {
    input: z.strictObject({
      appId: z.string(),
      text: z.string().min(1).max(APP_MESSAGE_MAX),
    }),
    output: z.strictObject({ sent: z.literal(true) }),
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
    if (error instanceof AppNotFoundError) {
      throw new experimental_PluginRpcRefusal({
        code: "not_found",
        message: error.message,
      });
    }
    if (error instanceof AppRefusedError) {
      throw new experimental_PluginRpcRefusal({
        code: "forbidden",
        message: error.message,
      });
    }
    if (error instanceof RegistryError) {
      throw new experimental_PluginRpcRefusal({
        code: "invalid",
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
    ...ACTIVITY_MIGRATIONS,
    ...POLICY_MIGRATIONS,
    ...APP_MIGRATIONS,
    ...MACHINE_MIGRATIONS,
    ...CHOICE_MIGRATIONS,
    ...TOOL_REVIEW_MIGRATIONS,
    ...IDP_MIGRATIONS,
    ...MACHINE_ONLY_MIGRATIONS,
    ...CLI_TOKEN_MIGRATIONS,
    ...LEGACY_SESSION_MIGRATIONS,
    ...USAGE_MIGRATIONS,
    ...SUGGESTION_MIGRATIONS,
    ...REGISTRY_MIGRATIONS,
  ]);
  const usage = createUsage(db);
  const suggestions = createSuggestions(db);
  const activity = createActivity(db, {
    publish: (connectionId) =>
      bb.realtime.publish(ACTIVITY_CHANNEL, { connectionId }),
  });
  const store = createConnectionStore(db, box);
  const switches = createAccessStore(db);
  const policy = createThreadPolicy(db);
  const tokens = createSessionTokens(box, { db });
  const ownerHandoverBefore = machineOnlySince(db, Date.now());
  const mintedForOwnerHandover = (tokenId: string): boolean => {
    const mintedAt = tokens.mintedAt(tokenId);
    return mintedAt !== null && mintedAt < ownerHandoverBefore;
  };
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
      return (
        summary !== undefined &&
        !summary.needsMoreAccess &&
        !access.oauth.needsSignIn().has(id)
      );
    },
    organization: () => {
      const status = access.organization.status();
      if (!status.configured || status.label === null) return null;
      return {
        label: status.label,
        ready: status.signedIn,
        covers: store
          .list()
          .filter(
            (connection) =>
              connection.command === null &&
              access.oauth.organizationUse(connection.id),
          ).length,
      };
    },
    onSignedIn: (listener) =>
      access.onChanged((event) => {
        if (event.outcome === "signed_in") listener(event.connectionId);
      }),
    timeoutMs: SIGN_IN_TIMEOUT_MS,
  });
  const watch = createSignInWatch({
    oauth: access.oauth,
    connections: () =>
      store
        .list()
        .filter((connection) => connection.command === null)
        .map(({ id, slug, name, url }) => ({ id, slug, name, url })),
    reachable: async (threadId, connectionId) => {
      const thread = threadStateSchema.parse(
        await bb.sdk.threads.get({ threadId }),
      );
      return (
        (thread.archivedAt ?? null) === null &&
        switches
          .visible({ threadId, projectId: thread.projectId })
          .has(connectionId)
      );
    },
    ended: (connection, threadIds) => {
      void gateway.forget(connection.id).catch(() => undefined);
      const organization =
        access.oauth.organizationUse(connection.id) &&
        !access.organization.ready()
          ? access.organization.label()
          : null;
      for (const threadId of threadIds) {
        void signInPrompt
          .ask(
            organization === null
              ? {
                  threadId,
                  connectionId: connection.id,
                  reason: `The sign-in to ${connection.name} ended and bb could not renew it. Sign in again so agents in this thread can keep using it.`,
                }
              : {
                  threadId,
                  connectionId: connection.id,
                  need: "organization",
                  reason: `The sign-in to your organization (${organization}) ended. Sign in again so agents in this thread can keep using ${connection.name} and the other connections that sign in through it.`,
                },
          )
          .catch(() => undefined);
      }
    },
    log,
  });
  bb.onDispose(() => watch.close());
  const review = createToolReview({
    db,
    log,
    onChanged: () => bb.realtime.publish(ACCESS_CHANNEL, { at: Date.now() }),
  });
  const notices = createToolChangeNotices({
    ui: bb.ui,
    review,
    log,
    timeoutMs: TOOL_CHANGE_CARD_TIMEOUT_MS,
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
    reviewTools: (target, tools, complete) =>
      review.observe(target, tools, complete),
    mayCallUnlisted: (target, tool) => review.mayCallUnlisted(target.id, tool),
    onHeldCall: ({ threadId, target, tool, kind }) =>
      notices.held({
        threadId,
        connection: { id: target.id, name: target.name },
        tool,
        kind,
      }),
    box,
    version: VERSION,
    askUser: createAskUser(bb.ui, { timeoutMs: QUESTION_TIMEOUT_MS }),
    askLaunch: (input) => askLaunch(input),
    approveCall: createToolApprover({ policy, ui: bb.ui }),
    askSignIn: async ({ threadId, connection, need, tool }) =>
      (await signInPrompt.ask({
        threadId,
        connectionId: connection.id,
        need,
        reason:
          tool === `${connection.slug}__sign_in`
            ? `An agent in this thread asked to sign in to ${connection.name}.`
            : `An agent in this thread wants to use ${tool}.`,
      })) === "signed_in",
    log,
    clientExtensions: APP_EXTENSIONS,
    onCatalogChanged: () => snapshots.invalidate(),
    onToolCall: (call) => {
      activity.recordCall(call);
      usage.recordCall(call);
    },
    onServerLog: (message) => activity.recordLog(message),
    onUse: (threadId, connectionId) => watch.used(threadId, connectionId),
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
      policy.forgetThread(thread.id);
      watch.forgetThread(thread.id);
      usage.forgetThread(thread.id);
    });
  }
  const changed = (): void => {
    gateway.catalogChanged();
    bb.realtime.publish(ACCESS_CHANNEL, { at: Date.now() });
  };
  const apps = createAppsService({
    gateway,
    store: createAppSnapshotStore(db),
    send: async (threadId, text) => {
      await bb.sdk.threads.send({
        threadId,
        mode: "auto",
        input: [{ type: "text", text, mentions: [] }],
      });
    },
    log,
  });
  bb.events.on("thread.deleted", ({ thread }) => apps.forgetThread(thread.id));
  const skills = createSkillLoader({ gateway, log });
  const serverCards = createServerCards({
    log: (event, detail) => bb.log.debug(`${event} ${JSON.stringify(detail)}`),
  });
  const registry = createRegistry(db, serverCards, {
    log: (event, detail) => bb.log.debug(`${event} ${JSON.stringify(detail)}`),
  });
  for (const event of ["thread.archived", "thread.deleted"] as const) {
    bb.events.on(event, ({ thread }) => skills.forgetThread(thread.id));
  }
  const service = createConnectionService(store, gateway, {
    ...access,
    target: targetOf,
    launch,
    switches,
    review,
    changed,
    removed: (connectionId) => {
      activity.forget(connectionId);
      policy.forgetConnection(connectionId);
      usage.forget(connectionId);
      suggestions.forget(connectionId);
    },
  });
  const controls = createPolicyControls({
    policy,
    connectionId: (reference) => service.get(reference).id,
    changed: () => bb.realtime.publish(ACCESS_CHANNEL, { at: Date.now() }),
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
  const threadsOnFor = (connectionIds: readonly string[]) =>
    threadsOn({
      switches,
      connectionIds,
      thread: (threadId) => bb.sdk.threads.get({ threadId }),
    });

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
            (principal.hostId === caller.serverHostId &&
              mintedForOwnerHandover(principal.tokenId))));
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
    "connections.list": async () => {
      const connections = service.list();
      const on = await threadsOnFor(connections.map((entry) => entry.id));
      return {
        connections,
        projects: await projects(),
        ...(Object.keys(on).length === 0 ? {} : { threadsOn: on }),
        toolReview: service.toolReview(),
      };
    },
    "connections.add": (input) => refusing(() => service.add(input)),
    "connections.preview": ({ url, reach }) =>
      serverCards.preview(url, { reach }),
    "registry.settings": () => registry.settings(),
    "registry.setSettings": (update) =>
      refusing(() => registry.setSettings(update)),
    "registry.search": (input) => refusing(() => registry.search(input)),
    "registry.entry": ({ name }) => refusing(() => registry.entry(name)),
    "registry.catalog": ({ domain }) =>
      refusing(async () => {
        const host = catalogHost(domain);
        return {
          host,
          servers: await serverCards.readCatalog(`https://${host}`, {
            reach: "person",
          }),
        };
      }),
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
    "tools.review": ({ connection, decision, tools }) =>
      refusing(() =>
        service.reviewTools(connection, decision, tools, "user:settings"),
      ),
    "connections.setToolReview": ({ connection, reviewing }) =>
      refusing(() => {
        service.setToolReview(connection, reviewing, "user:settings");
        return { reviewing: service.reviewing(connection) };
      }),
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
        management: controls.management(threadId),
      };
    },
    "access.setManagement": ({ threadId, management }) => ({
      management: controls.setManagement(threadId, management),
    }),
    "tools.askFirst": ({ connection }) =>
      refusing(() => controls.askFirst(connection)),
    "tools.setAskFirst": ({ connection, tool, on }) =>
      refusing(() => controls.setAskFirst(connection, tool, on)),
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
    "apps.get": ({ threadId, callId }) => {
      const found = apps.find(threadId, callId);
      return {
        app:
          found === null
            ? null
            : {
                appId: found.id,
                connection: {
                  slug: found.connection.slug,
                  name: found.connection.name,
                },
                tool: found.tool,
                html: found.html,
                digest: found.digest,
                ui: found.ui,
                input: found.input,
                result: found.result,
              },
      };
    },
    "apps.callTool": (input) =>
      refusing(async () => {
        const answer = await apps.callTool({
          ...input,
          signal: AbortSignal.timeout(APP_CALL_TIMEOUT_MS),
        });
        return answer.status === "done"
          ? answer
          : {
              status: "ask" as const,
              tool: {
                name: answer.tool.name,
                title: answer.tool.title ?? null,
                description: answer.tool.description ?? null,
              },
            };
      }),
    "apps.readResource": (input) =>
      refusing(async () => ({
        result: await apps.readResource({
          ...input,
          signal: AbortSignal.timeout(APP_CALL_TIMEOUT_MS),
        }),
      })),
    "apps.sendMessage": (input) =>
      refusing(async () => {
        await apps.sendMessage(input);
        return { sent: true as const };
      }),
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
    clientCredentials: (input) => access.signIn.setClientCredentials(input),
    machineName: async (hostId) => (await machine(hostId))?.name ?? null,
    management: (threadId) => policy.management(threadId),
  });

  askLaunch = ({ threadId, connection, signal }) =>
    manage.askLaunch({ threadId, connectionId: connection.id, signal });

  registerAgentTools(bb, {
    service,
    gateway,
    manage,
    snapshots,
    skills,
    management: (threadId) => policy.management(threadId),
    apps,
  });
  registerRegistryTool(bb, registry);
  registerSkillMentions(bb, skills);
  registerToolSource(bb, { service, gateway, snapshots });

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
      controls,
      endpoint: () =>
        `${bb.server.loopbackBaseUrl}/api/v1/plugins/${bb.pluginId}/http${ROUTE_PATH}`,
      projectOfThread,
      threadsOn: threadsOnFor,
    }),
  );
}
