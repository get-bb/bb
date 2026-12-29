import { createThreadTitles } from "../../src/services/threads/thread-titles.js";
import { createPromptHistory } from "../../src/services/prompt-history.js";
import { createStoredTimelines } from "../../src/services/threads/stored-timelines.js";
import { createTestPromptHistory } from "./prompt-history.js";
import { createMessageQueue } from "../../src/services/threads/message-queue.js";
import { createTestMessageQueue } from "./message-queue.js";
import { createTestThreadTitles } from "./thread-titles.js";
import { installDefaultEnvironmentProviders } from "./environment-provider.js";
import { registerTestHarnessWarmup } from "./test-harness-warmup.js";
import {
  createAccessService,
  readOrCreateAccessSigningKey,
  readOrCreateLocalAccessToken,
} from "../../src/services/access/access-service.js";
import { setPluginEnvironmentProviderBridge } from "../../src/services/plugins/plugin-environment-provider-registry.js";
import { clearAllThreadProvisionSchedules } from "../../src/services/threads/thread-startup-store.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import type { AddressInfo } from "node:net";
import {
  ensurePersonalProject,
  getAppSettings,
  getDisabledProviderIds,
  getAutoAppUpdate,
  getSkippedAppUpdate,
  setAutoAppUpdate,
  setSkippedAppUpdate,
  listRunningThreads,
  setAppSettings,
  startWalCheckpointer,
  type DbConnection,
} from "@bb/db";
import { defaultFeatureFlags } from "@bb/domain";
import { createMigratedConnection } from "@bb/db/testing";
import { createApp } from "../../src/server.js";
import { PendingInteractionLifecycle } from "../../src/services/interactions/pending-interactions.js";
import { createMachineAuthService } from "../../src/services/machine-auth.js";
import { createThreadTokens } from "../../src/services/threads/thread-tokens.js";
import { createProviderRegistryService } from "../../src/services/providers/provider-registry.js";
import { registerFirstPartyProviders } from "./provider-registry.js";
import { validatePluginProviderDeclaration } from "@get-bb/plugin-sdk/internal/host-policy";
import type { PluginProviderDeclaration } from "@get-bb/plugin-sdk";
import { buildPluginProviderRegistration } from "../../src/services/providers/plugin-provider-registration.js";
import { SkillTreeRegistry } from "../../src/services/skills/injected-skills.js";
import { PluginHostArtifactRegistry } from "../../src/services/plugins/plugin-host-artifact-registry.js";
import { createProjectSkillIndexCache } from "../../src/services/skills/skill-listing.js";
import { createProviderLiveCommandsCache } from "../../src/services/providers/provider-live-commands.js";
import { createTestAiServices } from "./ai-services.js";
import {
  createAppUpdateService,
  type AppUpdateService,
} from "../../src/services/system/app-update.js";
import { createScheduledAppUpdateService } from "../../src/services/system/app-update-schedule.js";
import { createAppUpdateSendHold } from "../../src/services/system/app-update-send-hold.js";
import {
  createCliCommandService,
  type CliCommandService,
} from "../../src/services/system/cli-command.js";
import { createAppVersionService } from "../../src/services/system/app-version.js";
import { createBbAppManagedConfigReloader } from "../../src/services/system/bb-app-managed-config.js";
import { createNoopTelemetryService } from "../../src/services/system/telemetry.js";
import { createTestAgentSkills } from "./agent-skills.js";
import { createTestSkillRegistry } from "./skill-registry.js";
import { createTestTerminalSessions } from "./terminals.js";
import { TerminalShells } from "../../src/services/terminals/terminal-shells.js";
import { createLifecycleDedupers } from "../../src/lifecycle-dedupers.js";
import type { ServerAppDeps, ServerRuntimeConfig } from "../../src/types.js";
import {
  type NotificationHub,
  NotificationHub as NotificationHubImpl,
} from "../../src/ws/hub.js";
import { WatchInterestCoordinator } from "../../src/ws/watch-interests.js";
import { notifyThreadsOfWorkEnvironmentChanges } from "../../src/services/threads/thread-work-environment-changes.js";
import { HostSharedPortCoordinator } from "../../src/ws/host-shared-ports.js";
import {
  PluginToolCallRegistry,
  setPluginToolCallRegistry,
} from "../../src/services/plugins/plugin-tool-calls.js";

const TEST_MACHINE_KEY_PREFIX = "test-daemon-key";
const TEST_SERVER_HOST = "127.0.0.1";
const TEST_TERMINAL_RPC_TIMEOUT_MS = 10_000;

export interface TestAppHarness {
  app: ReturnType<typeof createApp>["app"];
  config: ServerRuntimeConfig;
  db: DbConnection;
  deps: ServerAppDeps;
  hub: NotificationHub;
  pluginService: ReturnType<typeof createApp>["pluginService"];
  pluginCatalogService: ReturnType<typeof createApp>["pluginCatalogService"];
  serverMove: ReturnType<typeof createApp>["serverMove"];
  cleanup(): Promise<void>;
  shutdown(): Promise<void>;
}

export interface RunningTestServer extends TestAppHarness {
  baseUrl: string;
  localAuthorization: string;
  /** Stop listening and shut the app down, keeping its data directory and database for a restart. */
  stop(): Promise<void>;
  close(): Promise<void>;
}

export async function installTestBuiltinPlugin(
  harness: Pick<TestAppHarness, "pluginService">,
  name: "keep-awake" | "git",
): Promise<void> {
  const entry = await harness.pluginService.install(`builtin:${name}`, {
    kind: "root",
  });
  if (entry.status !== "running") {
    throw new Error(
      `test builtin ${name} did not start: ${entry.statusDetail ?? entry.status}`,
    );
  }
}

export type TestAppHarnessConfigOverrides = Partial<ServerRuntimeConfig> & {
  appUpdateService?: AppUpdateService;
  cliCommandService?: CliCommandService;
  terminalAttachTimeoutMs?: number;
  terminalCloseTimeoutMs?: number;
  terminalOpenTimeoutMs?: number;
  skillIndexClock?: () => number;
  liveCommandsClock?: () => number;
  seedFirstPartyProviders?: boolean;
  /** Off for a test that starts the Prompt history plugin itself. */
  rememberPrompts?: boolean;
  /** Off for a test that starts the Threads plugin itself. */
  threadsPlugin?: boolean;
  restartOn?: { dataDir: string; db: DbConnection };
  deferProviderRegistrations?: boolean;
  logSink?: (line: string) => void;
  extraProviders?: readonly {
    declaration: PluginProviderDeclaration;
    pluginId: string;
  }[];
};

function createTestLogger(sink?: (line: string) => void) {
  const write = (...said: unknown[]): void => {
    sink?.(
      said
        .map((part) =>
          part instanceof Error
            ? `${part.message} ${part.stack ?? ""}`
            : typeof part === "string"
              ? part
              : JSON.stringify(part),
        )
        .join(" "),
    );
  };
  return { debug: write, error: write, info: write, warn: write };
}

export const testLogger = createTestLogger();

interface TestDaemonKeyParts {
  hostId: string;
}

function encodeTestDaemonKey(args: TestDaemonKeyParts): string {
  return `${TEST_MACHINE_KEY_PREFIX}:${args.hostId}`;
}

function decodeTestDaemonKey(token: string): TestDaemonKeyParts | null {
  const parts = token.split(":");
  if (parts.length !== 2 || parts[0] !== TEST_MACHINE_KEY_PREFIX) {
    return null;
  }

  const hostId = parts[1];
  if (hostId.length === 0) {
    return null;
  }

  return { hostId };
}

export function createTestDaemonHostKey(
  args: Partial<TestDaemonKeyParts> = {},
): string {
  return encodeTestDaemonKey({
    hostId: args.hostId ?? "host-1",
  });
}

export function createTestDb(): DbConnection {
  const db = createMigratedConnection();
  ensurePersonalProject(db);
  return db;
}

export async function createTestAppHarness(
  overrides: TestAppHarnessConfigOverrides = {},
): Promise<TestAppHarness> {
  const {
    appUpdateService,
    cliCommandService,
    terminalAttachTimeoutMs = TEST_TERMINAL_RPC_TIMEOUT_MS,
    terminalCloseTimeoutMs,
    terminalOpenTimeoutMs = TEST_TERMINAL_RPC_TIMEOUT_MS,
    skillIndexClock,
    liveCommandsClock,
    seedFirstPartyProviders = true,
    rememberPrompts = true,
    threadsPlugin = true,
    restartOn,
    deferProviderRegistrations = false,
    logSink,
    ...configOverrides
  } = overrides;
  const logger = createTestLogger(logSink);
  const dataDir =
    restartOn?.dataDir ?? (await mkdtemp(join(tmpdir(), "bb-server-test-")));
  const db = restartOn?.db ?? createTestDb();
  setAppSettings(db, {
    ...getAppSettings(db),
    machineGitCredentialsEnabled: false,
  });
  const hub = new NotificationHubImpl();
  const watchInterests = new WatchInterestCoordinator({ db, hub });
  notifyThreadsOfWorkEnvironmentChanges({ db, hub });
  const sharedPorts = new HostSharedPortCoordinator({ db, hub });
  const providerRegistry = createProviderRegistryService({
    deferRegistrationsSettled: deferProviderRegistrations,
    readUserProviderPreferences: () => {
      const settings = getAppSettings(db);
      return {
        providerOrder: settings.providerOrder,
        disabledProviderIds: getDisabledProviderIds(db),
        defaultProviderId: settings.defaultProviderId,
      };
    },
  });
  const pluginHostArtifacts = new PluginHostArtifactRegistry();
  const projectSkillIndexes = createProjectSkillIndexCache(
    skillIndexClock === undefined ? {} : { now: skillIndexClock },
  );
  for (const extra of overrides.extraProviders ?? []) {
    providerRegistry.register({
      reportBridgeFailure: () => undefined,
      ...buildPluginProviderRegistration({
        available: true,
        pluginId: extra.pluginId,
        declaration: validatePluginProviderDeclaration(extra.declaration),
        iconHash: null,
        readSettings: () => ({}),
      }),
      pluginId: extra.pluginId,
      iconNames: new Set<string>(),
    });
  }
  if (seedFirstPartyProviders) {
    await registerFirstPartyProviders(providerRegistry, {
      artifacts: pluginHostArtifacts,
    });
  }
  const lifecycleDedupers = createLifecycleDedupers();
  const machineAuth = await createMachineAuthService({
    dataDir,
    db,
    logger,
  });
  await machineAuth.ensureReady();
  const threadTokens = await createThreadTokens({ dataDir, db });
  const testMachineAuth = {
    ...machineAuth,
    async verifyDaemonHostKey(token: string) {
      const testKey = decodeTestDaemonKey(token);
      if (testKey) {
        return {
          keyId: `test:${testKey.hostId}`,
          metadata: testKey,
        };
      }
      return machineAuth.verifyDaemonHostKey(token);
    },
  };
  const config: ServerRuntimeConfig = {
    appVersion: "0.0.0-test",
    builtinSkillsRootPath: join(dataDir, "builtin-skills"),
    customModels: [],
    dataDir,
    featureFlags: defaultFeatureFlags,
    performanceDiagnosticsAvailable: false,
    hostDaemonPort: 3001,
    marketplaceUrl: "https://marketplace.invalid/marketplace.json",
    inheritedSkillsRootPaths: [],
    isDevelopment: true,
    serverPort: 3334,
    sharedSkillRoots: { user: [], project: [] },
    appUrl: "https://bb.example.test",
    ...configOverrides,
  };
  const terminalShells = new TerminalShells({
    attachTimeoutMs: terminalAttachTimeoutMs,
    config,
    db,
    hub,
    openTimeoutMs: terminalOpenTimeoutMs,
  });
  const terminalSessions = createTestTerminalSessions({
    ...(terminalCloseTimeoutMs === undefined
      ? {}
      : { closeTimeoutMs: terminalCloseTimeoutMs }),
    db,
    hub,
    logger,
    shells: terminalShells,
  });
  const bbAppManagedConfig = await createBbAppManagedConfigReloader({
    config,
    hub,
    logger,
  });
  const telemetry = createNoopTelemetryService();
  const agentSkills = createTestAgentSkills(logger);
  const skillTreeRegistry = new SkillTreeRegistry();
  const aiServices = createTestAiServices(() =>
    hub.notifySystem(["config-changed"]),
  );
  const threadTitles = threadsPlugin
    ? createTestThreadTitles(aiServices)
    : createThreadTitles();
  const messageQueue = threadsPlugin
    ? createTestMessageQueue(db)
    : createMessageQueue(db);
  const pendingInteractions = new PendingInteractionLifecycle({
    config,
    db,
    hub,
    lifecycleDedupers,
    logger,
    machineAuth: testMachineAuth,
    threadTokens,
    providerRegistry,
    pluginHostArtifacts,
    aiServices,
    agentSkills,
    threadTitles,
    skillTreeRegistry,
    telemetry,
    terminalSessions,
  });
  pendingInteractions.start();
  setPluginToolCallRegistry(new PluginToolCallRegistry({ logger }));
  const appVersion = createAppVersionService({
    sourceCommit: null,
    installKind: null,
    config,
    logger,
  });
  const countRunningThreads = (): number => listRunningThreads(db).length;
  const notifyAppUpdateChanged = (): void =>
    hub.notifySystem(["app-update-changed"]);
  const appUpdate = createScheduledAppUpdateService({
    autoCheckMs: null,
    countRunningThreads,
    inner:
      appUpdateService ??
      createAppUpdateService({
        currentCommit: null,
        appSurface: "web",
        appVersion,
        config,
        countRunningThreads,
        launcher: null,
        logger,
        mode: null,
        notifyChanged: notifyAppUpdateChanged,
        threadsResumeAfterRestart: () =>
          getAppSettings(db).resumeThreadsAfterRestart,
        sendHold: createAppUpdateSendHold({
          aiServices,
          config,
          db,
          hub,
          lifecycleDedupers,
          logger,
          machineAuth: testMachineAuth,
          threadTokens,
          pendingInteractions,
          pluginHostArtifacts,
          providerRegistry,
          agentSkills,
          threadTitles,
          skillTreeRegistry,
          telemetry,
          terminalSessions,
        }),
      }),
    logger,
    notifyChanged: notifyAppUpdateChanged,
    onChangedMessage: (listener) => hub.onChangedMessage(listener),
    autoUpdate: {
      get: () => getAutoAppUpdate(db),
      set: (enabled) => setAutoAppUpdate(db, enabled),
    },
    skippedUpdate: {
      get: () => getSkippedAppUpdate(db),
      set: (key) => setSkippedAppUpdate(db, key),
    },
  });
  const walCheckpointer = startWalCheckpointer({ logger });
  const deps: ServerAppDeps = {
    access: createAccessService({
      db,
      localToken: await readOrCreateLocalAccessToken(dataDir),
      signingKey: await readOrCreateAccessSigningKey(dataDir),
    }),
    appUpdate,
    appVersion,
    bbAppManagedConfig,
    cliCommand:
      cliCommandService ??
      createCliCommandService({
        env: {},
        homeDir: dataDir,
        launcherPath: null,
        platform: process.platform,
        windowsUserPath: {
          read: () => Promise.reject(new Error("no Windows PATH in tests")),
          write: () => Promise.reject(new Error("no Windows PATH in tests")),
        },
      }),
    config,
    db,
    hub,
    lifecycleDedupers,
    logger,
    machineAuth: testMachineAuth,
    threadTokens,
    pendingInteractions,
    providerRegistry,
    pluginHostArtifacts,
    projectSkillIndexes,
    providerLiveCommands: createProviderLiveCommandsCache(
      liveCommandsClock === undefined ? {} : { now: liveCommandsClock },
    ),
    aiServices,
    agentSkills,
    threadTitles,
    messageQueue,
    skillTreeRegistry,
    telemetry,
    skillRegistry: createTestSkillRegistry(),
    promptHistory: rememberPrompts
      ? createTestPromptHistory(db)
      : createPromptHistory(),
    storedTimelines: createStoredTimelines({
      config,
      db,
      hub,
      logger,
      providerRegistry,
    }),
    terminalSessions,
    terminalShells,
    watchInterests,
    sharedPorts,
    walCheckpointer,
  };
  const { app, pluginCatalogService, pluginService, serverMove } =
    createApp(deps);
  installDefaultEnvironmentProviders();
  const shutdown = async (): Promise<void> => {
    clearAllThreadProvisionSchedules();
    setPluginEnvironmentProviderBridge(undefined);
    await pluginService.stop();
    await walCheckpointer.stop();
  };

  return {
    app,
    config,
    db,
    deps,
    hub,
    pluginService,
    pluginCatalogService,
    serverMove,
    shutdown,
    async cleanup(): Promise<void> {
      await shutdown();
      await rm(dataDir, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 50,
      });
    },
  };
}

export async function withTestHarness<T>(
  run: (harness: TestAppHarness) => Promise<T>,
): Promise<T>;
export async function withTestHarness<T>(
  overrides: TestAppHarnessConfigOverrides,
  run: (harness: TestAppHarness) => Promise<T>,
): Promise<T>;
export async function withTestHarness<T>(
  overridesOrRun:
    | TestAppHarnessConfigOverrides
    | ((harness: TestAppHarness) => Promise<T>),
  maybeRun?: (harness: TestAppHarness) => Promise<T>,
): Promise<T> {
  const overrides: TestAppHarnessConfigOverrides =
    typeof overridesOrRun === "function" ? {} : overridesOrRun;
  const run = typeof overridesOrRun === "function" ? overridesOrRun : maybeRun;
  if (!run) {
    throw new Error("withTestHarness requires a run callback");
  }
  const harness = await createTestAppHarness(overrides);
  try {
    return await run(harness);
  } finally {
    await harness.cleanup();
  }
}

registerTestHarnessWarmup(() => withTestHarness(async () => undefined));

export async function startTestServer(
  overrides: TestAppHarnessConfigOverrides & { listenPort?: number } = {},
): Promise<RunningTestServer> {
  const { listenPort = 0, ...harnessOverrides } = overrides;
  const harness = await createTestAppHarness(harnessOverrides);
  let addressInfo: AddressInfo | null = null;
  const { app, closeWebSockets, injectWebSocket, pluginService, serverMove } =
    createApp(harness.deps);
  const server = serve(
    {
      hostname: TEST_SERVER_HOST,
      port: listenPort,
      fetch: app.fetch,
    },
    (info) => {
      addressInfo = info;
    },
  );
  injectWebSocket(server);

  while (!addressInfo) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  const resolvedAddress: AddressInfo = addressInfo;
  harness.config.serverPort = resolvedAddress.port;
  async function stopListening(dropConnections: boolean): Promise<void> {
    const closeServer = new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
    if (dropConnections && "closeAllConnections" in server) {
      server.closeAllConnections();
    }
    await closeWebSockets();
    await closeServer;
    await pluginService.stop();
  }

  return {
    ...harness,
    app,
    pluginService,
    serverMove,
    baseUrl: `http://${TEST_SERVER_HOST}:${resolvedAddress.port}`,
    localAuthorization: await localAuthorization(harness.config.dataDir),
    async stop(): Promise<void> {
      await stopListening(true);
      await harness.shutdown();
    },
    async close(): Promise<void> {
      await stopListening(false);
      await harness.cleanup();
    },
  };
}

export async function localAuthorization(dataDir: string): Promise<string> {
  return `Bearer ${await readOrCreateLocalAccessToken(dataDir)}`;
}
