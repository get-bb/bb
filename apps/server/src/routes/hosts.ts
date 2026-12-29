import { joinHostPathSegments } from "../services/lib/host-path.js";
import { serverAccess } from "../services/machines/server-access.js";
import {
  getLatestSessionForHost,
  getNonDestroyedHost,
  getPublicProjectByLocalPathSource,
  updateHost,
} from "@bb/db";
import {
  publicApiRoutes,
  typedRoutes,
  type PublicApiSchema,
} from "@bb/server-contract";
import type { ExperimentalPluginRpcUser } from "@get-bb/plugin-sdk";
import type { Hono } from "hono";
import {
  HOST_DAEMON_PROTOCOL_VERSION,
  type ProviderCliInstallActionKind,
} from "@bb/host-daemon-contract";
import type { HostProviderCliInstallJob } from "@bb/server-contract";
import type { AppDeps } from "../types.js";
import {
  forbiddenError,
  getCaller,
  viewDeps,
  type Caller,
} from "../services/access/access-check.js";
import {
  getProviderInstallations,
  invalidateProviderInstallationStatus,
  settleUnneededProviderInstallation,
} from "../services/system/provider-installations.js";
import { createJobRegistry } from "../services/lib/job-registry.js";
import { resolveBridgeLaunchForProviderId } from "../services/system/provider-bridge-launch.js";
import type { PluginService } from "../services/plugins/plugin-service.js";
import { COMMAND_TIMEOUT_MS } from "../constants.js";
import { ApiError } from "../errors.js";
import { getRequestUser } from "../request-context.js";
import { errorMessage } from "../services/lib/error-log-fields.js";
import {
  operationComplete,
  operationInProgress,
} from "../services/lib/operation-response.js";
import {
  isMachineRequest,
  type RequestAccessReader,
} from "../request-access.js";
import {
  listPublicHostsWithStatus,
  getRemovedHost,
  requireNonDestroyedHostWithStatus,
  requirePublicStandardProject,
} from "../services/lib/entity-lookup.js";
import {
  assertUsableHostId,
  isServerMachineHost,
  resolvePrimaryHostId,
} from "../services/hosts/primary-host.js";
import { issueHostEnrollKey } from "../services/hosts/host-enrollment.js";
import {
  callHostOnlineRpcForWork,
  callHostRetryableOnlineRpc,
} from "../services/hosts/online-rpc.js";
import {
  handleHostRemoved,
  settleRemovedHostWork,
} from "../internal/session-owner-side-effects.js";
import {
  submitMachine,
  requestMachineRemoval,
  startMachineResume,
  startMachineSuspension,
  startMachineReconciliation,
  forceMachineRemoval,
  retryMachineCleanup,
  readMachineRemovalOutcome,
  sweepProviderMachine,
} from "../services/machines/provider-orchestration.js";
import { getMachineEnrollmentService } from "../services/machines/machine-services.js";
import {
  MANUAL_PROVIDER_ID,
  manualHostCommand,
} from "../services/machines/manual-provider.js";
import { prepareReconnect } from "../services/machines/reconnect.js";
import { emitPluginHostDeleted } from "../services/plugins/plugin-thread-events.js";
import { resolveHostProviderEnv } from "../services/plugins/plugin-agent-contributions.js";

const DISCOVERED_REPOS_MAX_DEPTH = 5;
const DISCOVERED_REPOS_SINCE_DAYS = 30;
const DISCOVERED_REPOS_LIMIT = 10;
const DISCOVERED_REPOS_TIMEOUT_MS = 24 * 60 * 60 * 1000;

const PROVIDER_CLI_INSTALL_TIMEOUT_MS = 15 * 60 * 1000;
const FOLDER_PICKER_TIMEOUT_MS = 10 * 60 * 1000;

function providerCliInstallEventsToNdjson(events: readonly unknown[]): string {
  return events.map((event) => `${JSON.stringify(event)}\n`).join("");
}

function requireMutableHost(deps: AppDeps, hostId: string) {
  const host = getNonDestroyedHost(deps.db, hostId);
  if (!host) {
    throw new ApiError(404, "host_not_found", "Host not found");
  }
  return host;
}

function assertHostManagementAllowed(context: RequestAccessReader): void {
  if (isMachineRequest(context)) {
    throw new ApiError(
      403,
      "machine_host_management_forbidden",
      "Machine credentials cannot manage hosts",
    );
  }
}

/** People bring machines they have. New ones cost the owner money. */
function requireOwnMachine(
  caller: Caller,
  request: { machineProviderId: string; ownerThreadId?: string },
): void {
  if (caller.principal.kind !== "person")
    throw forbiddenError(caller, "a person, not an agent");
  if (!caller.reach.works())
    throw forbiddenError(caller, "the Editor role on this bb or a project");
  if (
    request.machineProviderId !== MANUAL_PROVIDER_ID ||
    request.ownerThreadId !== undefined
  )
    throw forbiddenError(caller, "the owner of this bb");
}

function assertNotServerMachine(deps: AppDeps, hostId: string): void {
  if (isServerMachineHost(deps, hostId)) {
    throw new ApiError(
      400,
      "server_host_lifecycle_refused",
      "The server machine can't be suspended or resumed. Move the server to another machine first.",
    );
  }
}

async function revokeConnectMachineCredential(
  deps: AppDeps,
  plugins: PluginService,
  user: ExperimentalPluginRpcUser,
  machineId: string,
): Promise<string | null> {
  try {
    const connectPlugin = plugins
      .list()
      .find((plugin) => plugin.source === "builtin:connect");
    if (!connectPlugin) throw new Error("connect plugin is not installed");
    const handler = plugins.getRpcHandler(connectPlugin.id, "revokeMachine");
    if (handler.outcome !== "found") {
      throw new Error(`connect plugin revoke handler is ${handler.outcome}`);
    }
    const result = await plugins.invokeRpcHandler(
      handler.owner,
      "revokeMachine",
      handler.value,
      { machineId },
      { kind: "client" },
      user,
      null,
    );
    if (!result.ok) throw new Error(result.error.message);
    return null;
  } catch (error) {
    deps.logger.error(
      { err: error, machineId },
      "Host was removed locally, but its bb connect machine credential could not be revoked. Revoke this machine manually from the getbb.app dashboard.",
    );
    return `The machine was removed from this server, but its bb connect credential could not be revoked: ${errorMessage(error)}. Revoke it from the getbb.app dashboard.`;
  }
}

export function registerHostRoutes(
  app: Hono,
  deps: AppDeps,
  plugins: PluginService,
): void {
  const { del, get, patch, post } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (message) =>
      new ApiError(400, "invalid_request", message),
  });
  const routes = publicApiRoutes.hosts;

  post(routes.create, async (context, payload) => {
    assertHostManagementAllowed(context);
    const caller = getCaller(context);
    if (caller.limited) requireOwnMachine(caller, payload);
    return context.json(
      await submitMachine(
        deps,
        payload,
        caller.limited ? caller.principal.userId : null,
      ),
      201,
    );
  });

  post(routes.createJoinCode, async (context) => {
    assertHostManagementAllowed(context);
    const issued = await issueHostEnrollKey(deps, {
      enrollSource: "public-multi-machine",
    });
    return context.json(
      {
        joinCode: issued.enrollKey.key,
        hostId: issued.hostId,
        expiresAt: issued.enrollKey.expiresAt,
      },
      201,
    );
  });

  get(routes.list, (context, query) =>
    context.json(
      listPublicHostsWithStatus(viewDeps(context, deps), {
        includeCreating: query.includeCreating === "true",
        ownerThreadId: query.ownerThreadId,
        type: query.type,
      }),
    ),
  );

  get(routes.get, (context, query) => {
    const hostId = context.req.param("id");
    const removedHost =
      query.includeRemoved === "true" ? getRemovedHost(deps, hostId) : null;
    if (removedHost !== null) {
      return context.json({
        ...removedHost,
        connectMachineId: null,
        threadStorageRootPath: null,
      });
    }
    const host = requireNonDestroyedHostWithStatus(deps, hostId);
    const session = getLatestSessionForHost(deps.db, { hostId });
    return context.json({
      ...host,
      connectMachineId: requireMutableHost(deps, hostId).connectMachineId,
      threadStorageRootPath:
        session === null
          ? null
          : joinHostPathSegments(session.dataDir, "thread-storage"),
    });
  });

  get(routes.enrollmentCommand, async (context) => {
    assertHostManagementAllowed(context);
    requireMutableHost(deps, context.req.param("id"));
    return context.json(
      await manualHostCommand(
        getMachineEnrollmentService(deps),
        context.req.param("id"),
      ),
    );
  });

  post(routes.reconnect, async (context) => {
    assertHostManagementAllowed(context);
    const hostId = context.req.param("id");
    const host = requireMutableHost(deps, hostId);
    if (resolvePrimaryHostId(deps) === hostId || host.phase !== "active")
      throw new ApiError(
        409,
        "machine_reconnect_unavailable",
        "Only active machines other than the server's own can be reconnected",
      );
    if (deps.hub.hasDaemonForHost(hostId))
      throw new ApiError(
        409,
        "machine_reconnect_not_needed",
        "Machine is connected and doesn't need reconnecting",
      );
    return context.json(await prepareReconnect(deps, hostId), 201);
  });

  patch(routes.update, (context, payload) => {
    assertHostManagementAllowed(context);
    const hostId = context.req.param("id");
    requireMutableHost(deps, hostId);
    const updated = updateHost(deps.db, deps.hub, hostId, {
      name: payload.name,
      machineKindOverride: payload.kindOverride,
      notifyWhenOffline: payload.notifyWhenOffline,
    });
    if (!updated) {
      throw new ApiError(404, "host_not_found", "Host not found");
    }
    deps.hub.notifyHost(hostId, ["host-connected"]);
    return context.json(requireNonDestroyedHostWithStatus(deps, updated.id));
  });

  patch(routes.updatePermissionCeiling, (context, payload) => {
    assertHostManagementAllowed(context);
    const hostId = context.req.param("id");
    requireMutableHost(deps, hostId);
    const updated = updateHost(deps.db, deps.hub, hostId, {
      maxPermissionMode: payload.maxPermissionMode,
    });
    if (!updated) {
      throw new ApiError(404, "host_not_found", "Host not found");
    }
    deps.hub.notifyHost(hostId, ["host-connected"]);
    return context.json(requireNonDestroyedHostWithStatus(deps, updated.id));
  });

  post(routes.retryUpdate, (context) => {
    assertHostManagementAllowed(context);
    const hostId = context.req.param("id");
    const host = requireMutableHost(deps, hostId);
    if (host.lastRejectedProtocolVersion === null) {
      throw new ApiError(
        409,
        "host_update_not_needed",
        "The machine is not waiting for a protocol update",
      );
    }
    if (host.lastRejectedProtocolVersion >= HOST_DAEMON_PROTOCOL_VERSION) {
      throw new ApiError(
        409,
        "host_cannot_self_update",
        "The machine daemon is not older than this server",
      );
    }
    deps.hub.requestHostProtocolUpdateRetry(hostId);
    return context.json(operationInProgress());
  });

  post(routes.reconcile, (context) => {
    assertHostManagementAllowed(context);
    const hostId = context.req.param("id");
    startMachineReconciliation(deps, hostId);
    return context.json(requireNonDestroyedHostWithStatus(deps, hostId), 202);
  });

  post(routes.suspend, (context) => {
    assertHostManagementAllowed(context);
    const hostId = context.req.param("id");
    assertNotServerMachine(deps, hostId);
    startMachineSuspension(deps, hostId);
    return context.json(requireNonDestroyedHostWithStatus(deps, hostId), 202);
  });

  post(routes.resume, (context) => {
    assertHostManagementAllowed(context);
    const hostId = context.req.param("id");
    assertNotServerMachine(deps, hostId);
    startMachineResume(deps, hostId);
    return context.json(requireNonDestroyedHostWithStatus(deps, hostId), 202);
  });

  post(routes.retryCleanup, async (context) => {
    assertHostManagementAllowed(context);
    return context.json(
      await retryMachineCleanup(deps, context.req.param("id")),
    );
  });

  del(routes.delete, async (context, query) => {
    assertHostManagementAllowed(context);
    const hostId = context.req.param("id");
    if (query.force === "true") {
      return context.json(await forceMachineRemoval(deps, hostId));
    }
    const host = requireMutableHost(deps, hostId);
    if (resolvePrimaryHostId(deps) === hostId) {
      throw new ApiError(
        400,
        "primary_host_removal_refused",
        "The primary host cannot be removed",
      );
    }

    if (host.machineProviderId !== null) {
      requestMachineRemoval(deps, hostId);
      settleRemovedHostWork(deps, { hostId });
      await sweepProviderMachine(deps, hostId);
      return context.json(readMachineRemovalOutcome(deps, hostId));
    }

    await serverAccess.release(deps, { key: hostId, hostId });
    await deps.machineAuth.revokeHostAuthKeys({
      hostId,
    });
    const sessionId = deps.hub.getDaemonSessionIdForHost(hostId);
    if (sessionId) {
      handleHostRemoved(deps, { hostId, sessionId });
    }
    settleRemovedHostWork(deps, { hostId });
    const destroyed = updateHost(deps.db, deps.hub, hostId, {
      destroyedAt: Date.now(),
    });
    deps.lifecycleDedupers.providerModelCatalogs.forgetHost(deps, hostId);
    if (destroyed !== null) emitPluginHostDeleted(destroyed);
    const revokeWarning =
      host.connectMachineId === null
        ? null
        : await revokeConnectMachineCredential(
            deps,
            plugins,
            { id: getRequestUser(context) },
            host.connectMachineId,
          );
    return context.json({
      ...operationComplete(),
      warnings: revokeWarning === null ? [] : [revokeWarning],
    });
  });

  get(routes.discoveredRepos, async (context) => {
    const hostId = context.req.param("id");
    assertUsableHostId(deps, { hostId });
    const result = await callHostRetryableOnlineRpc(deps, {
      hostId,
      signal: context.req.raw.signal,
      timeoutMs: DISCOVERED_REPOS_TIMEOUT_MS,
      command: {
        type: "host.discover_repos",
        maxDepth: DISCOVERED_REPOS_MAX_DEPTH,
        sinceDays: DISCOVERED_REPOS_SINCE_DAYS,
        limit: DISCOVERED_REPOS_LIMIT,
      },
    });
    return context.json({
      repos: result.repos.map((repo) => ({
        ...repo,
        projectId:
          getPublicProjectByLocalPathSource(deps.db, {
            type: "local_path",
            hostId,
            path: repo.path,
          })?.id ?? null,
      })),
      truncated: result.truncated,
      unreadableCount: result.unreadableCount,
    });
  });

  get(routes.directory, async (context, query) => {
    const hostId = context.req.param("id");
    assertUsableHostId(deps, { hostId });
    const result = await callHostRetryableOnlineRpc(deps, {
      hostId,
      timeoutMs: COMMAND_TIMEOUT_MS,
      command: {
        type: "host.browse_directory",
        ...(query.path ? { path: query.path } : {}),
      },
    });
    return context.json(result);
  });

  get(routes.cloneDefaultPath, async (context, query) => {
    const hostId = context.req.param("id");
    assertUsableHostId(deps, { hostId });
    const project = requirePublicStandardProject(deps.db, query.projectId);
    const result = await callHostRetryableOnlineRpc(deps, {
      hostId,
      timeoutMs: COMMAND_TIMEOUT_MS,
      command: {
        type: "project.clone_default_path",
        projectSlug: project.name,
      },
    });
    return context.json(result);
  });

  post(routes.pathsExist, async (context, payload) => {
    const hostId = context.req.param("id");
    assertUsableHostId(deps, { hostId });
    const result = await callHostRetryableOnlineRpc(deps, {
      hostId,
      timeoutMs: COMMAND_TIMEOUT_MS,
      command: {
        type: "host.paths_exist",
        paths: payload.paths,
      },
    });
    return context.json(result);
  });

  post(routes.pickFolder, async (context, payload) => {
    const hostId = context.req.param("id");
    assertUsableHostId(deps, { hostId });
    if (payload.clientHostId !== hostId) {
      throw new ApiError(
        409,
        "native_picker_unavailable",
        "Native folder picker is only available when the browser helper and work host are on the same machine",
      );
    }
    const result = await callHostOnlineRpcForWork(deps, {
      hostId,
      timeoutMs: FOLDER_PICKER_TIMEOUT_MS,
      command: {
        type: "host.pick_folder",
      },
    });
    return context.json(result);
  });

  get(routes.providerCliStatus, async (context, query) => {
    const hostId = context.req.param("id");
    assertUsableHostId(deps, { hostId });
    const result = await getProviderInstallations(deps, {
      hostId,
      mode: query.refresh === "true" ? "refresh" : "read",
    });
    return context.json(result);
  });

  const installJobs = createJobRegistry<HostProviderCliInstallJob>({
    isActive: (job) => job.state === "running",
    fail: ({ id, hostId, provider, actionKind, startedAt }, error) => ({
      id,
      hostId,
      provider,
      actionKind,
      startedAt,
      state: "failed",
      finishedAt: Date.now(),
      error: error instanceof Error ? error.message : String(error),
    }),
    notifyChanged: (job) =>
      deps.hub.notifyHost(job.hostId, ["provider-cli-install-jobs-changed"]),
  });

  const startInstallJob = async (
    hostId: string,
    payload: { provider: string; actionKind: ProviderCliInstallActionKind },
  ) => {
    assertUsableHostId(deps, { hostId });
    await deps.providerRegistry.whenProviderRegistered(payload.provider);
    const registration = deps.providerRegistry.get(payload.provider);
    if (registration === null || !registration.info.maintenance.installation) {
      throw new ApiError(
        404,
        "provider_installation_unavailable",
        `Provider installation is unavailable for ${payload.provider}`,
      );
    }
    const bridgeLaunch = resolveBridgeLaunchForProviderId(
      deps,
      payload.provider,
    );
    if (bridgeLaunch === null) {
      throw new ApiError(
        409,
        "provider_bridge_unavailable",
        `Provider bridge is unavailable for ${payload.provider}`,
      );
    }
    return installJobs.start({
      key: `${hostId} ${payload.provider}`,
      lane: hostId,
      create: (id) => ({
        id,
        hostId,
        provider: payload.provider,
        actionKind: payload.actionKind,
        startedAt: Date.now(),
        state: "running",
      }),
      run: async ({ job }) => {
        invalidateProviderInstallationStatus(deps, hostId);
        const result = await callHostOnlineRpcForWork(deps, {
          hostId,
          timeoutMs: PROVIDER_CLI_INSTALL_TIMEOUT_MS,
          command: {
            type: "provider.installation.run",
            providerId: payload.provider,
            action: payload.actionKind,
            bridgeLaunch,
            contributedEnv: await resolveHostProviderEnv(
              hostId,
              payload.provider,
            ),
          },
        });
        const events = await settleUnneededProviderInstallation(deps, {
          hostId,
          providerId: payload.provider,
          action: payload.actionKind,
          bridgeLaunch,
          events: result.events,
        });
        if (
          events.some((event) => event.type === "completed" && event.success)
        ) {
          deps.providerRegistry.forgetInstalledKey({
            hostId,
            providerId: payload.provider,
          });
          deps.lifecycleDedupers.providerModelCatalogs.clearFailure(
            hostId,
            payload.provider,
          );
        }
        invalidateProviderInstallationStatus(deps, hostId);
        return {
          ...job,
          state: "completed",
          finishedAt: Date.now(),
          events,
        };
      },
    });
  };

  post(routes.providerCliInstall, async (context, payload) => {
    const job = await startInstallJob(context.req.param("id"), payload);
    const outcome = await installJobs.settled(job.id);
    if (outcome?.job.state !== "completed") throw outcome?.error;
    return new Response(providerCliInstallEventsToNdjson(outcome.job.events), {
      headers: {
        "content-type": "application/x-ndjson; charset=utf-8",
        "cache-control": "no-store",
      },
    });
  });

  post(routes.providerCliInstallJobStart, async (context, payload) => {
    const job = await startInstallJob(context.req.param("id"), payload);
    return context.json({ job }, 202);
  });

  get(routes.providerCliInstallJobList, (context) => {
    const hostId = context.req.param("id");
    assertUsableHostId(deps, { hostId });
    return context.json({
      jobs: installJobs.list().filter((job) => job.hostId === hostId),
    });
  });

  get(routes.providerCliInstallJobGet, (context) => {
    const job = installJobs.get(context.req.param("jobId"));
    if (job?.hostId !== context.req.param("id")) {
      throw new ApiError(
        404,
        "provider_cli_install_job_not_found",
        "Unknown provider install job; the server may have restarted",
      );
    }
    return context.json({ job });
  });
}
