import { definePlugin, HttpError, Refusal } from "@get-bb/plugin/server";
import type { ServerContext } from "@get-bb/plugin/server";
import {
  Agents,
  Cli,
  Files,
  Hosts,
  Http,
  Interactions,
  Mentions,
  Projects,
  Server,
  Storage,
  System,
  Threads,
} from "@get-bb/plugin";
import type { Context } from "hono";
import { z } from "zod";
import { ACCESS_MIGRATIONS, createAccessStore } from "./access.js";
import { registerAgentTools } from "./agent-tools.js";
import { AppNotFoundError, createAppsService } from "./apps/service.js";
import { APP_MIGRATIONS, createAppSnapshotStore } from "./apps/store.js";
import { APP_EXTENSIONS } from "./engine/apps.js";
import { createAskUser } from "./ask-user.js";
import { createCli } from "./cli.js";
import { McpGateway } from "./contract.js";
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
import { IMPORT_MIGRATIONS, setUpImport } from "./import/plugin.js";
import { nativeMcpServer } from "./native.js";
import { setUpSignIn } from "./oauth/plugin.js";
import { signInRpcHandlers } from "./oauth/rpc.js";
import {
  CHOICE_MIGRATIONS,
  IDP_MIGRATIONS,
  MACHINE_MIGRATIONS,
  OAUTH_MIGRATIONS,
} from "./oauth/store.js";
import { loadSecretBox } from "./secrets.js";
import { createServerCards } from "./server-card.js";
import { StdioHost } from "./stdio/contract.js";
import {
  STDIO_MIGRATIONS,
  STDIO_SETTINGS,
  createLaunchService,
} from "./stdio/launch.js";
import {
  THREAD_INSTRUCTIONS_MIGRATIONS,
  createThreadInstructions,
} from "./engine/instructions.js";
import {
  LEGACY_SESSION_MIGRATIONS,
  createLegacySessionStore,
} from "./engine/legacy-sessions.js";
import type { MachineInfo } from "./stdio/launch.js";
import { createSignInPrompt } from "./sign-in-card.js";
import { createSignInWatch } from "./oauth/watch.js";
import { createSkillLoader } from "./skill-loader.js";
import { registerSkillMentions } from "./skill-tools.js";
import type { SignInPrompt } from "./sign-in-card.js";
import { createConnectionService, toTarget } from "./service.js";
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
const APP_CALL_TIMEOUT_MS = 5 * 60_000;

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

async function refusing<T>(run: () => T | Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ConnectionError) {
      throw new Refusal({
        code: error.code,
        message: error.message,
      });
    }
    if (error instanceof AppNotFoundError) {
      throw new Refusal({
        code: "not_found",
        message: error.message,
      });
    }
    if (error instanceof AppRefusedError) {
      throw new Refusal({
        code: "forbidden",
        message: error.message,
      });
    }
    if (error instanceof LaunchRefusedError) {
      throw new Refusal({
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

const inject = [
  Agents,
  Cli,
  Files,
  Hosts,
  Http,
  Interactions,
  Mentions,
  Projects,
  Server,
  StdioHost,
  Storage,
  System,
  Threads,
] as const;
const provides = [McpGateway] as const;
export function gatewayEntry(options: GatewayPluginOptions) {
  return definePlugin({
    experiment: EXPERIMENT_KEY,
    inject,
    provides,
    settings: STDIO_SETTINGS,
    apply(ctx) {
      setUpGateway(ctx, options);
    },
  });
}
export default gatewayEntry({});

function setUpGateway(
  ctx: ServerContext<
    typeof inject,
    typeof provides,
    readonly [],
    typeof STDIO_SETTINGS
  >,
  options: GatewayPluginOptions,
): void {
  const box = loadSecretBox(ctx.storage.directory());
  const db = ctx.storage.sqlite();
  ctx.storage.migrate(db, [
    ...MIGRATIONS,
    ...OAUTH_MIGRATIONS,
    ...ACCESS_MIGRATIONS,
    ...TOKEN_MIGRATIONS,
    ...IMPORT_MIGRATIONS,
    ...STDIO_MIGRATIONS,
    ...CLI_TOKEN_MIGRATIONS,
    ...LEGACY_SESSION_MIGRATIONS,
    ...MACHINE_MIGRATIONS,
    ...CHOICE_MIGRATIONS,
    ...IDP_MIGRATIONS,
    ...APP_MIGRATIONS,
    ...THREAD_INSTRUCTIONS_MIGRATIONS,
  ]);
  const store = createConnectionStore(db, box);
  const switches = createAccessStore(db);
  const tokens = createSessionTokens(box, { db });
  for (const event of ["threads/archived", "threads/deleted"] as const) {
    ctx.on(event, ({ thread }) => {
      tokens.revokeThread(thread.id);
      void gateway.threadEnded(thread.id);
    });
  }
  const log = (event: string, detail?: Record<string, unknown>): void =>
    ctx.log.info(
      detail === undefined ? event : `${event} ${JSON.stringify(detail)}`,
    );
  const access = setUpSignIn(ctx, {
    publish: (event) => void served.emit("signInChanged", event),
    db,
    box,
    connections: store,
    gateway: (): Gateway => gateway,
    toTarget,
    log,
  });
  const machine = async (hostId: string): Promise<MachineInfo | null> => {
    let host: z.infer<typeof machineSchema>;
    try {
      host = machineSchema.parse(await ctx.hosts.get(hostId));
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) return null;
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
    host: ctx.bbMcpGatewayStdio,
    machine,
    maxPerMachine: () => ctx.settings.maxProcesses,
    log,
  });
  ctx.effect(() => () => launch.close());
  const targetOf = (connection: ResolvedConnection): UpstreamTarget =>
    connection.command === null
      ? access.target(connection)
      : launch.target({ ...connection, command: connection.command });
  let askLaunch: AskLaunch = async () => false;
  const signInPrompt = createSignInPrompt({
    interactions: ctx.interactions,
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
      const thread = threadStateSchema.parse(await ctx.threads.get(threadId));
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
  ctx.effect(() => () => watch.close());
  const snapshots = createToolSnapshots({
    list: async (scope) =>
      (await gateway.listTools(scope, { startNothing: true })).tools,
    log,
  });
  const threadInstructions = createThreadInstructions(db);
  ctx.on("threads/deleted", ({ thread }) =>
    threadInstructions.forgetThread(thread.id),
  );
  const gateway = createGateway({
    legacySessions: createLegacySessionStore(db),
    threadInstructions,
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
    askUser: createAskUser(ctx.interactions, {
      timeoutMs: QUESTION_TIMEOUT_MS,
    }),
    askLaunch: (input) => askLaunch(input),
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
    onUse: (threadId, connectionId) => watch.used(threadId, connectionId),
  });
  ctx.effect(() => () => gateway.close());
  for (const event of ["threads/archived", "threads/deleted"] as const) {
    ctx.on(event, ({ thread }) => {
      gateway.stopThread(thread.id);
      watch.forgetThread(thread.id);
    });
  }
  const changed = (): void => {
    gateway.catalogChanged();
    void served.emit("accessChanged", { at: Date.now() });
  };
  const apps = createAppsService({
    gateway,
    store: createAppSnapshotStore(db),
    send: async (threadId, text) => {
      await ctx.threads.send(threadId, [{ type: "text", text, mentions: [] }], {
        mode: "auto",
      });
    },
    log,
  });
  ctx.on("threads/deleted", ({ thread }) => apps.forgetThread(thread.id));
  const skills = createSkillLoader({ gateway, log });
  const serverCards = createServerCards({
    log: (event, detail) => ctx.log.debug(`${event} ${JSON.stringify(detail)}`),
  });
  for (const event of ["threads/archived", "threads/deleted"] as const) {
    ctx.on(event, ({ thread }) => skills.forgetThread(thread.id));
  }
  const service = createConnectionService(store, gateway, {
    ...access,
    target: targetOf,
    launch,
    switches,
    changed,
  });
  const { imports, machines, needsValues } = setUpImport(
    ctx,
    db,
    store,
    service,
    changed,
  );
  const projects = async (): Promise<ProjectSummary[]> =>
    projectListSchema
      .parse(await ctx.projects.list())
      .map((project) => ({ id: project.id, name: project.name }));
  const projectOfThread = async (threadId: string): Promise<string> =>
    threadProjectSchema.parse(await ctx.threads.get(threadId)).projectId;

  const serve = (context: Context): Response | Promise<Response> => {
    const principal = tokens.verify(context.req.header(TOKEN_HEADER));
    const caller = ctx.http.caller(context);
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
  ctx.http.route("POST", ROUTE_PATH, serve, { auth: "local" });
  ctx.http.route("GET", ROUTE_PATH, serve, { auth: "local" });
  ctx.http.route("DELETE", ROUTE_PATH, serve, { auth: "local" });
  ctx.on(
    "agents/mcpServers",
    nativeMcpServer({
      route: ROUTE_PATH,
      tokens,
      hasConnectionFor: (scope) => switches.visible(scope).size > 0,
    }),
  );

  const served = ctx.provide(McpGateway, {
    connectionsList: async () => ({
      connections: service.list(),
      projects: await projects(),
    }),
    connectionsAdd: (input) => refusing(() => service.add(input)),
    connectionsPreview: ({ url, reach }) => serverCards.preview(url, { reach }),
    connectionsUpdate: ({ connection, update }) =>
      refusing(async () => ({
        connection: await service.update(connection, update),
      })),
    connectionsSetHeaderValues: ({ connection, values }) =>
      refusing(async () => ({
        connection: await service.setHeaderValues(connection, values),
      })),
    connectionsReviewCommand: (input) =>
      refusing(() => service.reviewCommand(input)),
    connectionsAddCommand: ({ connection, approveDigest }) =>
      refusing(() =>
        service.addCommand(
          connection,
          approveDigest === null
            ? null
            : { digest: approveDigest, approvedBy: "user:settings" },
        ),
      ),
    connectionsApproveLaunch: ({ connection, digest }) =>
      refusing(() =>
        service.approveLaunch(connection, digest, "user:settings"),
      ),
    connectionsRevokeLaunch: ({ connection }) =>
      refusing(async () => ({
        connection: await service.revokeLaunch(connection),
      })),
    connectionsSetEnvValues: ({ connection, values }) =>
      refusing(async () => ({
        connection: await service.setEnvValues(connection, values),
      })),
    connectionsLogs: ({ connection }) =>
      refusing(() => ({ lines: service.logs(connection) })),
    connectionsRemove: ({ connection }) =>
      refusing(async () => ({
        removed: (await service.remove(connection)).id,
      })),
    connectionsTest: ({ connection }) =>
      refusing(() => service.test(connection)),
    toolsList: ({ connection }) => refusing(() => service.tools(connection)),
    toolsSetEnabled: ({ connection, tool, enabled }) =>
      refusing(() => ({
        connection: service.setTool(connection, tool, enabled),
      })),
    accessProject: async ({ projectId }) => {
      const project = (await projects()).find(
        (candidate) => candidate.id === projectId,
      );
      if (project === undefined) {
        throw new Refusal({
          code: "not_found",
          message: `no project "${projectId}"`,
        });
      }
      return {
        project,
        connections: service.access({ threadId: null, projectId }),
      };
    },
    accessSetProject: ({ projectId, connection, override }) =>
      refusing(() => ({
        connection: service.setAccess(
          connection,
          { kind: "project", id: projectId },
          override,
        ),
      })),
    accessThread: async ({ threadId }) => {
      const projectId = await projectOfThread(threadId);
      return {
        threadId,
        projectId,
        connections: service.access({ threadId, projectId }),
      };
    },
    accessSetThread: ({ threadId, connection, override }) =>
      refusing(() => ({
        connection: service.setAccess(
          connection,
          { kind: "thread", id: threadId },
          override,
        ),
      })),
    skillsList: ({ connection }) =>
      refusing(() => {
        const found = service.get(connection);
        return skills.ofConnection({
          id: found.id,
          slug: found.slug,
          name: found.name,
        });
      }),
    importsMachines: machines,
    importsScan: (input) => refusing(() => imports.scan(input)),
    importsApply: (input) =>
      refusing(() => imports.apply(input, { createdBy: "user" })),
    importsNeedsValues: ({ connection }) =>
      refusing(() => needsValues(connection)),
    appsGet: ({ threadId, callId }) => {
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
    appsCallTool: (input) =>
      refusing(async () => {
        const result = await apps.callTool({
          ...input,
          signal: AbortSignal.timeout(APP_CALL_TIMEOUT_MS),
        });
        return { result };
      }),
    appsReadResource: (input) =>
      refusing(async () => ({
        result: await apps.readResource({
          ...input,
          signal: AbortSignal.timeout(APP_CALL_TIMEOUT_MS),
        }),
      })),
    appsSendMessage: (input) =>
      refusing(async () => {
        await apps.sendMessage(input);
        return { sent: true as const };
      }),
    ...signInRpcHandlers(access.signIn),
  });

  const manage = createManage({
    service,
    interactions: ctx.interactions,
    overridesOf: (id) => switches.overrides(id),
    disabledTools: (id) => switches.disabledTools([id]).get(id) ?? new Set(),
    projectName: async (projectId) =>
      (await projects()).find((project) => project.id === projectId)?.name ??
      null,
    threadPlace: async (threadId) => {
      const thread = threadPlaceSchema.parse(
        await ctx.threads.get(threadId, { include: "host,environment" }),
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
  });

  askLaunch = ({ threadId, connection, signal }) =>
    manage.askLaunch({ threadId, connectionId: connection.id, signal });

  const namespacedTools = registerToolSource(ctx.agents, {
    service,
    gateway,
    snapshots,
  });
  registerAgentTools(ctx, {
    service,
    gateway,
    manage,
    skills,
    namespacedTools,
    apps,
  });
  registerSkillMentions(ctx.mentions, skills);

  ctx.cli.register(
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
        `${ctx.server.loopbackBaseUrl}/api/v1/plugins/${ctx.pluginId}/http${ROUTE_PATH}`,
      projectOfThread,
    }),
  );
}
