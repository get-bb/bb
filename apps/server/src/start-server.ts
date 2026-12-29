import { holdMessagesUntil } from "./services/plugins/plugin-thread-writes.js";
import { createMessageQueue } from "./services/threads/message-queue.js";
import { createThreadTitles } from "./services/threads/thread-titles.js";
import { createPromptHistory } from "./services/prompt-history.js";
import { createStoredTimelines } from "./services/threads/stored-timelines.js";
import { createDesktopAppUpdateService } from "./services/system/desktop-app-update.js";
import { isSignInRequired } from "./services/access/require-sign-in.js";
import {
  AUTO_UPDATE_CHECK_MS,
  createScheduledAppUpdateService,
} from "./services/system/app-update-schedule.js";
import {
  createAppUpdateSendHold,
  releaseSendsHeldAcrossRestart,
} from "./services/system/app-update-send-hold.js";
import { createDesktopUpdateChannel } from "./services/system/desktop-update-channel.js";
import { serve } from "@hono/node-server";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ServerConfig } from "@bb/config/server";
import { isLoopbackHostname } from "@bb/config/loopback";
import { toOptionalString } from "@bb/config/strings";
import { createLogger } from "@bb/logger";
import { isUndiciPausedParserFinishAssertion } from "@bb/process-utils";
import {
  getAppSettings,
  getDisabledProviderIds,
  getAutoAppUpdate,
  getSkippedAppUpdate,
  setAutoAppUpdate,
  setSkippedAppUpdate,
  listRunningThreads,
  setAppSettings,
  startWalCheckpointer,
} from "@bb/db";
import { initDb } from "./db.js";
import { createApp } from "./server.js";
import { PendingInteractionLifecycle } from "./services/interactions/pending-interactions.js";
import { createMachineAuthService } from "./services/machine-auth.js";
import { createThreadTokens } from "./services/threads/thread-tokens.js";
import { resolveBuiltinSkillsRootPath } from "./services/skills/builtin-skills-copy.js";
import { SkillTreeRegistry } from "./services/skills/injected-skills.js";
import { PluginHostArtifactRegistry } from "./services/plugins/plugin-host-artifact-registry.js";
import { createProjectSkillIndexCache } from "./services/skills/skill-listing.js";
import { createProviderLiveCommandsCache } from "./services/providers/provider-live-commands.js";
import { createAiServices } from "./services/ai/ai-services.js";
import { createAppUpdateService } from "./services/system/app-update.js";
import {
  createCliCommandService,
  createWindowsUserPath,
} from "./services/system/cli-command.js";
import { createAppVersionService } from "./services/system/app-version.js";
import { createLauncherChannel } from "./services/system/launcher-channel.js";
import { createBbAppManagedConfigReloader } from "./services/system/bb-app-managed-config.js";
import { startGatedPerformanceDiagnostics } from "./services/system/performance-diagnostics.js";
import { createGatedQueryPlanObserver } from "./services/system/query-plan-audit.js";
import { startEventLoopStallMonitor } from "./services/system/event-loop-stall-monitor.js";
import {
  runPeriodicSweeps,
  runStartupRecoverySweep,
} from "./services/system/periodic-sweeps.js";
import { installProviderModelCatalogPrewarm } from "./services/providers/provider-model-catalog-prewarm.js";
import { installProviderCliStatusPrewarm } from "./services/system/provider-cli-status-prewarm.js";
import { installHostDerivedStateBaseline } from "./services/hosts/host-derived-state.js";
import {
  createProviderRegistryService,
  type ProviderRegistryService,
} from "./services/providers/provider-registry.js";
import type { PluginService } from "./services/plugins/plugin-service.js";
import {
  appInstallFromServerConfig,
  createTelemetryService,
} from "./services/system/telemetry.js";
import { createAgentSkills } from "./services/skills/agent-skills.js";
import { createSkillRegistry } from "./services/skills/skill-registry.js";
import { TerminalSessions } from "./services/terminals/terminal-sessions.js";
import { TerminalShells } from "./services/terminals/terminal-shells.js";
import { createLifecycleDedupers } from "./lifecycle-dedupers.js";
import type { ServerLogger, ServerRuntimeConfig } from "./types.js";
import { NotificationHub } from "./ws/hub.js";
import { startDaemonLivenessChecks } from "./ws/daemon-protocol.js";
import { WatchInterestCoordinator } from "./ws/watch-interests.js";
import { notifyThreadsOfWorkEnvironmentChanges } from "./services/threads/thread-work-environment-changes.js";
import { HostSharedPortCoordinator } from "./ws/host-shared-ports.js";
import { disconnectImportedDaemonSessions } from "./internal/session-owner-side-effects.js";
import {
  applyServerImportAtBoot,
  refuseInterruptedServerImport,
  repairLastServerMoveHostName,
} from "./services/server-move/pending-boot.js";
import { Server as HttpServer } from "node:http";
import {
  LocalNetworkListeners,
  setLocalNetworkListeners,
} from "./services/server-routes/local-network.js";
import {
  localNetworkPermission,
  refreshServerAccessOrigins,
} from "./services/machines/server-access.js";
import { createConnectHold } from "./services/server-move/connect-hold.js";
import { isServerMoveFrozen } from "./services/server-move/freeze-state.js";
import { reconcileServerMoveRunAtBoot } from "./services/server-move/reconcile.js";
import {
  createAccessService,
  readOrCreateAccessSigningKey,
  readOrCreateLocalAccessToken,
} from "./services/access/access-service.js";
import {
  retireServerProcess as retireProcessWithDeadline,
  SERVER_RETIRE_FORCE_EXIT_MS,
} from "./services/server-move/retire.js";
import {
  PluginToolCallRegistry,
  setPluginToolCallRegistry,
} from "./services/plugins/plugin-tool-calls.js";

const ADVERTISED_ROUTES_REFRESH_INTERVAL_MS = 60_000;

interface StartHttpListenerArgs {
  fetch: Parameters<typeof serve>[0]["fetch"];
  serverConfig: Pick<ServerConfig, "BB_SERVER_BIND_HOST" | "BB_SERVER_PORT">;
}

export function startHttpListener(args: StartHttpListenerArgs) {
  return serve({
    hostname: args.serverConfig.BB_SERVER_BIND_HOST,
    port: args.serverConfig.BB_SERVER_PORT,
    fetch: args.fetch,
  });
}

export interface StartServerPluginsArgs {
  dataDir: string;
  logger: Pick<ServerLogger, "error" | "warn">;
  pluginService: Pick<PluginService, "start" | "startPeriodicUpdateChecks">;
  providerRegistry: Pick<ProviderRegistryService, "markRegistrationsSettled">;
}

export function startServerPlugins(
  args: StartServerPluginsArgs,
): Promise<void> {
  return args.pluginService
    .start({
      hold: createConnectHold({ dataDir: args.dataDir, logger: args.logger }),
    })
    .catch((error: unknown) => {
      args.logger.error({ err: error }, "Plugin startup failed");
    })
    .finally(() => {
      args.providerRegistry.markRegistrationsSettled();
      args.pluginService.startPeriodicUpdateChecks();
    });
}

export async function runServer(serverConfig: ServerConfig): Promise<void> {
  const logger = createLogger({
    component: "server",
    dataDir: serverConfig.BB_DATA_DIR,
  });
  await refuseInterruptedServerImport({
    dataDir: serverConfig.BB_DATA_DIR,
    logger,
  });
  let diagnosticsEnabled = () => false;
  const db = initDb(serverConfig.databasePath, {
    slowQueryThresholdMs: () => (diagnosticsEnabled() ? 25 : 100),
    slowQueryDiagnosticsEnabled: () => diagnosticsEnabled(),
    queryPlanObserver: createGatedQueryPlanObserver({
      databasePath: serverConfig.databasePath,
      enabled: () => serverConfig.BB_QUERY_PLAN_AUDIT || diagnosticsEnabled(),
      logger,
    }),
    dataDir: serverConfig.BB_DATA_DIR,
    logger,
  });
  const serverImport = await applyServerImportAtBoot({
    dataDir: serverConfig.BB_DATA_DIR,
    db,
    logger,
    now: Date.now(),
  });
  const pendingServerMove = serverImport.pendingMove;
  if (pendingServerMove === null) {
    await repairLastServerMoveHostName({
      dataDir: serverConfig.BB_DATA_DIR,
      db,
      logger,
    });
  }
  if (serverConfig.BB_SKIP_ONBOARDING) {
    const settings = getAppSettings(db);
    if (settings.onboardingCompletedAt === null) {
      setAppSettings(db, {
        ...settings,
        onboardingCompletedAt: new Date().toISOString(),
      });
    }
  }
  const serverMoveRun =
    pendingServerMove === null
      ? await reconcileServerMoveRunAtBoot({
          dataDir: serverConfig.BB_DATA_DIR,
          logger,
          now: Date.now(),
        })
      : null;
  const hub = new NotificationHub();
  const walCheckpointer = startWalCheckpointer({ logger });
  walCheckpointer.attach(db.$client);
  const watchInterests = new WatchInterestCoordinator({ db, hub });
  notifyThreadsOfWorkEnvironmentChanges({ db, hub });
  const sharedPorts = new HostSharedPortCoordinator({ db, hub });
  const lifecycleDedupers = createLifecycleDedupers();
  const appUrl = toOptionalString(serverConfig.BB_APP_URL);

  const selfDir = dirname(fileURLToPath(import.meta.url));
  const appDir = resolve(selfDir, "../../app");
  const appDistDir = join(appDir, "dist");
  const isProduction = process.env.NODE_ENV === "production";
  const staticDir =
    isProduction && existsSync(appDistDir) ? appDistDir : undefined;
  const runtimeConfig: ServerRuntimeConfig = {
    appVersion: serverConfig.BB_APP_VERSION,
    builtinSkillsRootPath: resolveBuiltinSkillsRootPath(),
    marketplaceUrl: serverConfig.BB_MARKETPLACE_URL,
    customModels: [],
    dataDir: serverConfig.BB_DATA_DIR,
    featureFlags: serverConfig.featureFlags,
    hostDaemonPort: serverConfig.BB_HOST_DAEMON_PORT,
    inheritedSkillsRootPaths: serverConfig.BB_INHERITED_SKILLS_ROOTS,
    isDevelopment: !isProduction,
    performanceDiagnosticsAvailable: serverConfig.BB_PERF_DIAGNOSTICS,
    serverPort: serverConfig.BB_SERVER_PORT,
    sharedSkillRoots: { user: [], project: [] },
  };

  const providerRegistry = createProviderRegistryService({
    deferRegistrationsSettled: true,
    readUserProviderPreferences: () => {
      const settings = getAppSettings(db);
      return {
        providerOrder: settings.providerOrder,
        disabledProviderIds: getDisabledProviderIds(db),
        defaultProviderId: settings.defaultProviderId,
      };
    },
  });

  if (appUrl !== undefined) {
    runtimeConfig.appUrl = appUrl;
  }
  if (serverConfig.BB_DEV_APP_PORT !== undefined) {
    runtimeConfig.devAppPort = serverConfig.BB_DEV_APP_PORT;
  }
  if (serverConfig.BB_SERVER_LAUNCH_ID !== undefined) {
    runtimeConfig.launchId = serverConfig.BB_SERVER_LAUNCH_ID;
  }
  const terminalShells = new TerminalShells({
    config: runtimeConfig,
    db,
    hub,
  });
  const terminalSessions = new TerminalSessions({
    db,
    hub,
    logger,
    shells: terminalShells,
  });
  const bbAppManagedConfig = await createBbAppManagedConfigReloader({
    config: runtimeConfig,
    hub,
    logger,
  });

  const telemetry = await createTelemetryService({
    url: serverConfig.BB_TELEMETRY_URL,
    appInstall: appInstallFromServerConfig(serverConfig),
    appSurface: serverConfig.BB_APP_SURFACE,
    appVersion: serverConfig.BB_APP_VERSION,
    dataDir: serverConfig.BB_DATA_DIR,
    enabled:
      serverConfig.BB_TELEMETRY && isProduction && pendingServerMove === null,
    telemetryEnabled: getAppSettings(db).telemetryEnabled,
    logger,
  });

  const machineAuth = await createMachineAuthService({
    dataDir: serverConfig.BB_DATA_DIR,
    db,
    logger,
  });
  await machineAuth.ensureReady();
  const threadTokens = await createThreadTokens({
    dataDir: serverConfig.BB_DATA_DIR,
    db,
  });
  const skillTreeRegistry = new SkillTreeRegistry();
  const agentSkills = createAgentSkills(logger);
  const threadTitles = createThreadTitles();
  const skillRegistry = createSkillRegistry();
  const promptHistory = createPromptHistory();
  const messageQueue = createMessageQueue(db);
  holdMessagesUntil(db, promptHistory.ready());
  const storedTimelines = createStoredTimelines({
    config: runtimeConfig,
    db,
    hub,
    logger,
    providerRegistry,
  });
  const pluginHostArtifacts = new PluginHostArtifactRegistry();
  const projectSkillIndexes = createProjectSkillIndexCache();
  const providerLiveCommands = createProviderLiveCommandsCache();
  const aiServices = createAiServices({
    changed: () => hub.notifySystem(["config-changed"]),
  });
  const pendingInteractions = new PendingInteractionLifecycle({
    config: runtimeConfig,
    db,
    hub,
    lifecycleDedupers,
    logger,
    machineAuth,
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
  const pluginToolCalls = new PluginToolCallRegistry({ logger });
  setPluginToolCallRegistry(pluginToolCalls);

  const appVersion = createAppVersionService({
    installKind: serverConfig.BB_APP_INSTALL_KIND ?? null,
    sourceCommit: serverConfig.BB_APP_SOURCE_COMMIT ?? null,
    config: runtimeConfig,
    logger,
  });
  const appUpdateMode = serverConfig.BB_APP_UPDATE_MODE ?? null;
  const desktopUpdateChannel =
    serverConfig.BB_APP_SURFACE === "desktop"
      ? createDesktopUpdateChannel(process)
      : null;
  const countRunningThreads = (): number => listRunningThreads(db).length;
  const threadsResumeAfterRestart = (): boolean =>
    getAppSettings(db).resumeThreadsAfterRestart;
  const sendHoldDeps = {
    aiServices,
    config: runtimeConfig,
    db,
    hub,
    lifecycleDedupers,
    logger,
    machineAuth,
    threadTokens,
    pendingInteractions,
    pluginHostArtifacts,
    providerRegistry,
    agentSkills,
    threadTitles,
    skillTreeRegistry,
    telemetry,
    terminalSessions,
  };
  const sendHold = createAppUpdateSendHold(sendHoldDeps);
  const notifyAppUpdateChanged = (): void =>
    hub.notifySystem(["app-update-changed"]);
  const appUpdateService =
    desktopUpdateChannel === null
      ? createAppUpdateService({
          currentCommit:
            serverConfig.BB_APP_INSTALL_KIND === "source"
              ? (serverConfig.BB_APP_SOURCE_COMMIT ?? null)
              : null,
          appSurface: serverConfig.BB_APP_SURFACE,
          appVersion,
          config: runtimeConfig,
          countRunningThreads,
          launcher:
            appUpdateMode === null ? null : createLauncherChannel(process),
          logger,
          mode: appUpdateMode,
          notifyChanged: notifyAppUpdateChanged,
          threadsResumeAfterRestart,
          sendHold,
        })
      : createDesktopAppUpdateService({
          channel: desktopUpdateChannel,
          currentVersion: runtimeConfig.appVersion,
          dataDir: serverConfig.BB_DATA_DIR,
          countRunningThreads,
          notifyChanged: notifyAppUpdateChanged,
          logger,
          threadsResumeAfterRestart,
          sendHold,
        });
  const appUpdate = createScheduledAppUpdateService({
    autoCheckMs: AUTO_UPDATE_CHECK_MS,
    countRunningThreads,
    inner: appUpdateService,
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
  const cliCommand = createCliCommandService({
    env: process.env,
    homeDir: homedir(),
    launcherPath: serverConfig.BB_CLI_LAUNCHER ?? null,
    platform: process.platform,
    windowsUserPath: createWindowsUserPath(process.env),
  });
  const access = createAccessService({
    db,
    localToken: await readOrCreateLocalAccessToken(runtimeConfig.dataDir),
    signingKey: await readOrCreateAccessSigningKey(runtimeConfig.dataDir),
  });
  const {
    app,
    closeWebSockets,
    injectWebSocket,
    pluginCatalogService,
    pluginService,
    serverMove,
  } = createApp(
    {
      access,
      appUpdate,
      appVersion,
      bbAppManagedConfig,
      cliCommand,
      config: runtimeConfig,
      db,
      hub,
      lifecycleDedupers,
      logger,
      machineAuth,
      threadTokens,
      pendingInteractions,
      providerRegistry,
      pluginHostArtifacts,
      projectSkillIndexes,
      providerLiveCommands,
      aiServices,
      skillRegistry,
      promptHistory,
      storedTimelines,
      agentSkills,
      threadTitles,
      messageQueue,
      skillTreeRegistry,
      telemetry,
      terminalSessions,
      terminalShells,
      watchInterests,
      sharedPorts,
      walCheckpointer,
    },
    {
      serverMove: {
        appSurface: serverConfig.BB_APP_SURFACE,
        bindHost: serverConfig.BB_SERVER_BIND_HOST,
        manualImportPending: serverImport.manualImportPending,
        pending: pendingServerMove,
        restoredRun: serverMoveRun,
        retireProcess: retireServerProcess,
      },
      staticDir,
      performanceDiagnosticsEnabled: () => diagnosticsEnabled(),
    },
  );
  disconnectImportedDaemonSessions(
    {
      config: runtimeConfig,
      db,
      hub,
      lifecycleDedupers,
      logger,
      machineAuth,
      threadTokens,
      pendingInteractions,
      providerRegistry,
      pluginHostArtifacts,
      aiServices,
      agentSkills,
      threadTitles,
      skillTreeRegistry,
      telemetry,
      terminalSessions,
    },
    { sessions: serverImport.importedDaemonSessions },
  );
  const performanceDiagnostics = await startGatedPerformanceDiagnostics({
    allowed: serverConfig.BB_PERF_DIAGNOSTICS,
    codeOwners: () => pluginService.listCodeOwners(),
    dataDir: serverConfig.BB_DATA_DIR,
    db,
    hub,
    logger,
  });
  diagnosticsEnabled = performanceDiagnostics.isEnabled;
  const eventLoopStallMonitor = startEventLoopStallMonitor({
    logger,
    thresholdMs: () => (diagnosticsEnabled() ? 100 : 500),
  });
  const stopDaemonLivenessChecks = startDaemonLivenessChecks({
    config: runtimeConfig,
    db,
    hub,
    lifecycleDedupers,
    logger,
    machineAuth,
    threadTokens,
    pendingInteractions,
    providerRegistry,
    pluginHostArtifacts,
    aiServices,
    sharedPorts,
    agentSkills,
    threadTitles,
    skillTreeRegistry,
    telemetry,
    terminalSessions,
  });

  const sweepDeps = {
    config: runtimeConfig,
    db,
    hub,
    lifecycleDedupers,
    logger,
    machineAuth,
    threadTokens,
    pendingInteractions,
    providerRegistry,
    pluginHostArtifacts,
    aiServices,
    agentSkills,
    threadTitles,
    skillTreeRegistry,
    pluginSchedules: pluginService,
    plugins: pluginService,
    telemetry,
    storedTimelines,
    terminalSessions,
    terminalShells,
    walCheckpointer,
  };
  const providerModelCatalogPrewarm =
    pendingServerMove === null
      ? installProviderModelCatalogPrewarm(sweepDeps)
      : null;
  const providerCliStatusPrewarm =
    pendingServerMove === null
      ? installProviderCliStatusPrewarm(sweepDeps)
      : null;
  const hostDerivedStateBaseline =
    pendingServerMove === null
      ? installHostDerivedStateBaseline(sweepDeps)
      : null;
  if (pendingServerMove === null) {
    releaseSendsHeldAcrossRestart(sweepDeps);
    await runStartupRecoverySweep(sweepDeps).catch((error) => {
      logger.error({ err: error }, "Startup recovery sweep failed");
    });
  }

  if (
    !isLoopbackHostname(serverConfig.BB_SERVER_BIND_HOST) &&
    !isSignInRequired(db)
  ) {
    logger.warn(
      { bindHost: serverConfig.BB_SERVER_BIND_HOST },
      "SECURITY WARNING: Require sign-in is off, so anyone who can reach this address gets full access, including command execution and file reads. Turn it on with `bb access require-sign-in on`, or bind only behind a trusted network boundary.",
    );
  }

  const server = startHttpListener({
    fetch: app.fetch,
    serverConfig,
  });
  if (!(server instanceof HttpServer)) {
    throw new Error("The bb server listener must be an HTTP/1.1 server");
  }
  injectWebSocket(server);
  const localNetwork = new LocalNetworkListeners({
    bindHost: serverConfig.BB_SERVER_BIND_HOST,
    port: serverConfig.BB_SERVER_PORT,
    logger,
    permission: () => localNetworkPermission({ db }),
  });
  setLocalNetworkListeners(localNetwork);
  if (pendingServerMove === null) localNetwork.attach(server);
  const refreshAdvertisedRoutes = () =>
    refreshServerAccessOrigins({ db, hub, logger });
  const stopRouteRefresh = hub.onChangedMessage((message) => {
    if (
      message.entity === "system" &&
      message.changes.includes("config-changed")
    ) {
      localNetwork.reconcile();
      refreshAdvertisedRoutes();
    }
  });
  const routeRefreshInterval = setInterval(
    refreshAdvertisedRoutes,
    ADVERTISED_ROUTES_REFRESH_INTERVAL_MS,
  );
  routeRefreshInterval.unref();

  logger.info(
    {
      bindHost: serverConfig.BB_SERVER_BIND_HOST,
      port: serverConfig.BB_SERVER_PORT,
      dataDir: serverConfig.BB_DATA_DIR,
    },
    "Server listening",
  );
  pluginService.bindSdk({
    baseUrl: `http://127.0.0.1:${serverConfig.BB_SERVER_PORT}`,
  });
  let sweepInterval: ReturnType<typeof setInterval> | null = null;
  if (pendingServerMove === null) {
    telemetry.capture({ name: "app_started" });
    if (serverMoveRun?.kind === "completed") {
      logger.info(
        { moveId: serverMoveRun.run.status.moveId },
        "This server already moved before it restarted; retiring without starting plugins",
      );
      providerRegistry.markRegistrationsSettled();
      terminalSessions.pluginsStarted();
      agentSkills.pluginsStarted();
      skillRegistry.pluginsStarted();
      promptHistory.pluginsStarted();
      threadTitles.pluginsStarted();
      messageQueue.pluginsStarted();
    } else {
      void startServerPlugins({
        dataDir: serverConfig.BB_DATA_DIR,
        logger,
        pluginService,
        providerRegistry,
      }).finally(() => {
        terminalSessions.pluginsStarted();
        agentSkills.pluginsStarted();
        skillRegistry.pluginsStarted();
        promptHistory.pluginsStarted();
        threadTitles.pluginsStarted();
        messageQueue.pluginsStarted();
        refreshAdvertisedRoutes();
        void serverMove.handlePluginsStarted();
      });
    }
    pluginCatalogService.startPeriodicRefresh();
    sweepInterval = setInterval(() => {
      access.sweepExpired();
      if (!isServerMoveFrozen(db)) {
        void runPeriodicSweeps(sweepDeps);
      }
    }, 10_000);
    sweepInterval.unref();
  } else {
    logger.info(
      { moveId: pendingServerMove.moveId },
      "Server started in pending move mode; waiting for the target machine to activate it",
    );
    terminalSessions.pluginsStarted();
    agentSkills.pluginsStarted();
    skillRegistry.pluginsStarted();
    promptHistory.pluginsStarted();
    threadTitles.pluginsStarted();
    messageQueue.pluginsStarted();
  }

  let shutdownPromise: Promise<void> | null = null;
  const runShutdown = (): Promise<void> => {
    if (shutdownPromise) {
      return shutdownPromise;
    }
    shutdownPromise = (async () => {
      hub.stopClientChangeNotifications();
      serverMove.dispose();
      appUpdate.dispose();
      providerModelCatalogPrewarm?.stop();
      providerCliStatusPrewarm?.stop();
      hostDerivedStateBaseline?.stop();
      eventLoopStallMonitor.stop();
      await performanceDiagnostics.stop();
      stopDaemonLivenessChecks();
      stopRouteRefresh();
      clearInterval(routeRefreshInterval);
      localNetwork.stop();
      setLocalNetworkListeners(null);
      if (sweepInterval !== null) {
        clearInterval(sweepInterval);
      }
      pluginCatalogService.stopPeriodicRefresh();
      await pluginService.stopPeriodicUpdateChecks();
      if (pendingServerMove === null) {
        pluginToolCalls.deferDeliveriesToRestart();
        await pluginService.stop().catch((error: unknown) => {
          logger.warn({ err: error }, "Plugin shutdown failed");
        });
        await pluginToolCalls.settleDeliveries();
      }
      const closeServer = new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      });
      await closeWebSockets();
      await closeServer;
      await telemetry.stop();
      await walCheckpointer.stop();
    })();
    return shutdownPromise;
  };

  function retireServerProcess(): void {
    logger.info({}, "Server moved to another machine; shutting down");
    retireProcessWithDeadline({
      exit: (code) => process.exit(code),
      forceExitAfterMs: SERVER_RETIRE_FORCE_EXIT_MS,
      shutdown: runShutdown,
    });
  }

  process.on("uncaughtException", (error: unknown) => {
    if (isUndiciPausedParserFinishAssertion(error)) {
      logger.warn(
        { err: error },
        "Contained undici assert(!this.paused) from a fetch response socket ending under backpressure (nodejs/undici#5360)",
      );
      return;
    }
    if (pluginService.handleUncaughtException(error)) return;
    const message =
      error instanceof Error ? (error.stack ?? error.message) : String(error);
    process.stderr.write(`${message}\n`);
    process.exit(1);
  });

  process.once("SIGINT", () => {
    void runShutdown().finally(() => process.exit(0));
  });
  process.once("SIGTERM", () => {
    void runShutdown().finally(() => process.exit(0));
  });
}
