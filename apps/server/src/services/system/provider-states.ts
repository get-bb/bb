import type {
  SystemProviderState,
  SystemProviderStatesResponse,
  SystemProviderStatesQuery,
} from "@bb/server-contract";
import type { ProviderInfo } from "@bb/domain";
import type { HostDaemonBridgeLaunch } from "@bb/host-daemon-contract";
import { getAppSettings } from "@bb/db";
import { z } from "zod";
import type { LoggedWorkSessionDeps } from "../../types.js";
import type { ProviderRegistryService } from "../providers/provider-registry.js";
import { COMMAND_TIMEOUT_MS } from "../../constants.js";
import { isHostUnavailableApiError } from "../hosts/online-rpc.js";
import {
  requireConnectedHostSession,
  requireEnvironment,
} from "../lib/entity-lookup.js";
import {
  isInstalledProviderHealth,
  listConfiguredSystemProviderInfos,
  listInstalledOnlyProviderRegistrations,
  listSystemProviderInfos,
  omitInstalledProviderAfterError,
  probeInstalledProvider,
} from "./execution-options.js";
import { createProviderListingBudget } from "../providers/native-roots.js";
import {
  findProviderHealthRequest,
  requestProviderHealth,
  type ProviderHealthResult,
} from "./provider-health-requests.js";
import { resolveSystemLookupHostId } from "./host-lookup.js";
import { resolveBridgeLaunchForProviderId } from "./provider-bridge-launch.js";
import { mapProviderMaintenanceRequests } from "./provider-maintenance-concurrency.js";
import { resolvePluginProviderEnvHealth } from "../plugins/plugin-agent-contributions.js";
import { isSuspendedHostUnavailableError } from "../lib/lifecycle-api-errors.js";
import { runtimeErrorLogFields } from "../lib/error-log-fields.js";

function guidedSignIn(
  deps: LoggedWorkSessionDeps,
  providerId: string,
): boolean {
  return deps.providerRegistry.get(providerId)?.guidedSignIn ?? false;
}

function setupFields(signIn: boolean, planLabel: string | null) {
  return {
    guidedSignIn: signIn,
    setupPlanLabel: planLabel,
    internal_DO_NOT_USE_guidedSignIn: signIn,
    internal_DO_NOT_USE_setupGuidePlanLabel: planLabel,
  };
}

const previousHealth = z.object({
  internal_DO_NOT_USE_setupGuidePlanLabel: z
    .string()
    .min(1)
    .nullable()
    .catch(null)
    .describe("setupPlanLabel's name before. Copied providers still send it."),
});
function previousPlanLabel(health: object): string | null {
  return previousHealth.parse(health).internal_DO_NOT_USE_setupGuidePlanLabel;
}

function unknownProviderState(
  deps: LoggedWorkSessionDeps,
  provider: ProviderInfo,
  statusMessage: string,
): SystemProviderState {
  return {
    providerId: provider.id,
    displayName: provider.displayName,
    status: "unknown",
    statusMessage,
    accountEmail: null,
    planLabel: null,
    installedVersion: null,
    minimumSupportedVersion: null,
    canInstall: false,
    canUpdate: false,
    loginCommand: null,
    localLoginCommand: null,
    ...setupFields(guidedSignIn(deps, provider.id), null),
  };
}

function readinessCheckFailedMessage(error: unknown): string {
  const reason = (error instanceof Error ? error.message : String(error)).split(
    "\n",
    1,
  )[0];
  return reason === undefined || reason.length === 0
    ? "Provider readiness could not be checked."
    : `Provider readiness could not be checked: ${reason}`;
}

async function toProviderState(
  deps: LoggedWorkSessionDeps,
  args: {
    hostId: string;
    provider: ProviderInfo;
    result: ProviderHealthResult;
  },
): Promise<SystemProviderState> {
  const { provider, result } = args;
  if (!provider.maintenance.health) {
    return unknownProviderState(
      deps,
      provider,
      "This provider does not report readiness.",
    );
  }
  if (!result.supported) {
    return unknownProviderState(
      deps,
      provider,
      "Provider readiness was not reported.",
    );
  }
  const health = {
    providerId: provider.id,
    displayName: provider.displayName,
    ...result.health,
    localLoginCommand: result.health.localLoginCommand ?? null,
    ...setupFields(
      guidedSignIn(deps, provider.id),
      result.health.setupPlanLabel ?? previousPlanLabel(result.health),
    ),
  };
  if (health.status !== "unauthenticated" && health.status !== "expired") {
    return health;
  }
  const contributed = await resolvePluginProviderEnvHealth({
    providerId: provider.id,
    hostId: args.hostId,
  });
  if (contributed === null) return health;
  return {
    ...health,
    status: "ready",
    statusMessage: contributed.statusMessage,
    accountEmail: null,
    planLabel: contributed.label,
    loginCommand: null,
    localLoginCommand: null,
    ...setupFields(health.guidedSignIn, null),
  };
}

async function getProviderState(
  deps: LoggedWorkSessionDeps,
  args: { cwd?: string; hostId: string; provider: ProviderInfo },
): Promise<SystemProviderState> {
  if (!args.provider.maintenance.health) {
    return unknownProviderState(
      deps,
      args.provider,
      "This provider does not report readiness.",
    );
  }
  const bridgeLaunch = resolveBridgeLaunchForProviderId(deps, args.provider.id);
  if (bridgeLaunch === null) {
    return unknownProviderState(
      deps,
      args.provider,
      "The provider bridge is unavailable.",
    );
  }
  try {
    const result = await requestProviderHealth(deps, {
      ...args,
      providerId: args.provider.id,
      bridgeLaunch,
      timeoutMs: COMMAND_TIMEOUT_MS,
    });
    return await toProviderState(deps, { ...args, result });
  } catch (error) {
    return unknownProviderState(
      deps,
      args.provider,
      readinessCheckFailedMessage(error),
    );
  }
}

async function getInstalledOnlyProviderState(
  deps: LoggedWorkSessionDeps,
  args: {
    cwd?: string;
    hostId: string;
    provider: ProviderInfo;
    bridgeLaunch: HostDaemonBridgeLaunch;
  },
): Promise<SystemProviderState | null> {
  const { provider } = args;
  const key = { hostId: args.hostId, providerId: provider.id };
  const healthArgs = { ...args, providerId: provider.id };
  const cached = deps.providerRegistry.lookupInstalled(key);
  let request = findProviderHealthRequest(deps, healthArgs);
  if (request === undefined) {
    try {
      if (cached !== undefined && !(await cached)) {
        void deps.providerRegistry.revalidateInstalled(key, () =>
          probeInstalledProvider(deps, {
            ...healthArgs,
            budget: createProviderListingBudget(),
          }),
        );
        return null;
      }
    } catch (error) {
      omitInstalledProviderAfterError(deps, key, error);
      return null;
    }
    request = requestProviderHealth(deps, {
      ...healthArgs,
      timeoutMs: COMMAND_TIMEOUT_MS,
    });
    if (cached === undefined) {
      const installed = request.then(isInstalledProviderHealth);
      installed.catch(() => undefined);
      deps.providerRegistry.rememberInstalled(key, installed);
    }
  }
  let result: ProviderHealthResult;
  try {
    result = await request;
  } catch (error) {
    const knownInstalled =
      cached === undefined ? false : await cached.catch(() => false);
    if (knownInstalled) {
      return unknownProviderState(
        deps,
        provider,
        readinessCheckFailedMessage(error),
      );
    }
    omitInstalledProviderAfterError(deps, key, error);
    return null;
  }
  if (!isInstalledProviderHealth(result)) return null;
  return await toProviderState(deps, { ...args, result }).catch(
    (error: unknown) =>
      unknownProviderState(deps, provider, readinessCheckFailedMessage(error)),
  );
}

async function getConnectedProviderStates(
  deps: LoggedWorkSessionDeps,
  args: { cwd?: string; hostId: string },
): Promise<SystemProviderState[]> {
  await deps.providerRegistry.whenRegistrationsSettled();
  return await checkProviderStates(deps, args, listCheckedProviders(deps));
}

interface CheckedProvider {
  provider: ProviderInfo;
  installedOnlyBridgeLaunch: HostDaemonBridgeLaunch | null;
}

function listCheckedProviders(deps: LoggedWorkSessionDeps): CheckedProvider[] {
  const configuredIds = new Set(
    listConfiguredSystemProviderInfos(deps).map((provider) => provider.id),
  );
  const installedOnly = new Map<string, HostDaemonBridgeLaunch>();
  for (const registration of listInstalledOnlyProviderRegistrations(deps)) {
    const bridgeLaunch = resolveBridgeLaunchForProviderId(
      deps,
      registration.info.id,
    );
    if (bridgeLaunch !== null) {
      installedOnly.set(registration.info.id, bridgeLaunch);
    }
  }
  const providers = deps.providerRegistry
    .list()
    .map((registration) => registration.info)
    .filter(
      (provider) =>
        configuredIds.has(provider.id) || installedOnly.has(provider.id),
    );
  return providers.map((provider) => ({
    provider,
    installedOnlyBridgeLaunch: installedOnly.get(provider.id) ?? null,
  }));
}

async function checkProviderStates(
  deps: LoggedWorkSessionDeps,
  args: { cwd?: string; hostId: string },
  providers: readonly CheckedProvider[],
  onChecked?: (providerId: string, state: SystemProviderState | null) => void,
): Promise<SystemProviderState[]> {
  const states = await mapProviderMaintenanceRequests(
    providers,
    async ({ provider, installedOnlyBridgeLaunch }) => {
      const state =
        installedOnlyBridgeLaunch === null
          ? await getProviderState(deps, { ...args, provider })
          : await getInstalledOnlyProviderState(deps, {
              ...args,
              provider,
              bridgeLaunch: installedOnlyBridgeLaunch,
            });
      onChecked?.(provider.id, state);
      return state;
    },
  );
  return states.filter((state): state is SystemProviderState => state !== null);
}

export const SETUP_GUIDE_AGENT_CHECKS_HOLD_MS = 30_000;

interface SetupGuideAgentChecks {
  sessionId: string;
  expiresAt: number;
  taken: boolean;
  settled: Promise<void>;
  checks: Promise<{
    states: Promise<SystemProviderState[]>;
    byProviderId: ReadonlyMap<string, Promise<SystemProviderState | null>>;
  }>;
}

const setupGuideChecksByRegistry = new WeakMap<
  ProviderRegistryService,
  Map<string, SetupGuideAgentChecks>
>();

function setupGuideChecks(
  deps: Pick<LoggedWorkSessionDeps, "providerRegistry">,
): Map<string, SetupGuideAgentChecks> {
  let checks = setupGuideChecksByRegistry.get(deps.providerRegistry);
  if (checks === undefined) {
    checks = new Map();
    setupGuideChecksByRegistry.set(deps.providerRegistry, checks);
  }
  return checks;
}

async function startProviderStateChecks(
  deps: LoggedWorkSessionDeps,
  hostId: string,
): Promise<{
  states: Promise<SystemProviderState[]>;
  byProviderId: Map<string, Promise<SystemProviderState | null>>;
}> {
  await deps.providerRegistry.whenRegistrationsSettled();
  const providers = listCheckedProviders(deps);
  const settle = new Map<
    string,
    {
      resolve: (state: SystemProviderState | null) => void;
      reject: (error: unknown) => void;
    }
  >();
  const byProviderId = new Map(
    providers.map(({ provider }) => [
      provider.id,
      new Promise<SystemProviderState | null>((resolve, reject) => {
        settle.set(provider.id, { resolve, reject });
      }),
    ]),
  );
  for (const state of byProviderId.values()) state.catch(() => undefined);
  const onChecked = (providerId: string, state: SystemProviderState | null) =>
    settle.get(providerId)?.resolve(state);
  const queues = [
    providers.filter((entry) => entry.installedOnlyBridgeLaunch === null),
    providers.filter((entry) => entry.installedOnlyBridgeLaunch !== null),
  ];
  const order = new Map(
    providers.map(({ provider }, index) => [provider.id, index]),
  );
  const states = Promise.all(
    queues.map((queue) =>
      checkProviderStates(deps, { hostId }, queue, onChecked),
    ),
  ).then((checked) =>
    checked
      .flat()
      .sort(
        (left, right) =>
          (order.get(left.providerId) ?? 0) -
          (order.get(right.providerId) ?? 0),
      ),
  );
  states.catch((error: unknown) => {
    for (const { reject } of settle.values()) reject(error);
  });
  return { states, byProviderId };
}

export function runSetupGuideAgentChecks(
  deps: LoggedWorkSessionDeps,
  hostId: string,
): Promise<void> {
  if (getAppSettings(deps.db).onboardingCompletedAt !== null) {
    return Promise.resolve();
  }
  const sessionId = deps.hub.getDaemonSessionIdForHost(hostId);
  if (sessionId === null) return Promise.resolve();
  const existing = setupGuideChecks(deps).get(hostId);
  if (existing?.sessionId === sessionId) return existing.settled;
  const startedAt = Date.now();
  const checks = startProviderStateChecks(deps, hostId);
  const settled = checks
    .then(({ states }) => states)
    .then(
      (states) => {
        deps.logger.info(
          {
            hostId,
            providerCount: states.length,
            durationMs: Date.now() - startedAt,
          },
          "Setup guide agent checks finished",
        );
      },
      (error: unknown) => {
        deps.logger.warn(
          { hostId, ...runtimeErrorLogFields(deps.config, error) },
          "Setup guide agent checks failed",
        );
      },
    );
  setupGuideChecks(deps).set(hostId, {
    sessionId,
    expiresAt: Date.now() + SETUP_GUIDE_AGENT_CHECKS_HOLD_MS,
    taken: false,
    settled,
    checks,
  });
  return settled;
}

function findSetupGuideChecks(
  deps: LoggedWorkSessionDeps,
  hostId: string,
): SetupGuideAgentChecks | null {
  const entry = setupGuideChecks(deps).get(hostId);
  return entry !== undefined &&
    entry.expiresAt > Date.now() &&
    deps.hub.getDaemonSessionIdForHost(hostId) === entry.sessionId
    ? entry
    : null;
}

async function getOneProviderState(
  deps: LoggedWorkSessionDeps,
  args: { cwd?: string; hostId: string; providerId: string },
): Promise<SystemProviderState[]> {
  const entry =
    args.cwd === undefined ? findSetupGuideChecks(deps, args.hostId) : null;
  const held = (await entry?.checks)?.byProviderId.get(args.providerId);
  if (held !== undefined) {
    const state = await held;
    if (state === null) return [];
    if (state.status !== "unknown") return [state];
  }
  await deps.providerRegistry.whenRegistrationsSettled();
  return await checkProviderStates(
    deps,
    args,
    listCheckedProviders(deps).filter(
      ({ provider }) => provider.id === args.providerId,
    ),
  );
}

export async function getProviderStates(
  deps: LoggedWorkSessionDeps,
  query: SystemProviderStatesQuery,
): Promise<SystemProviderStatesResponse> {
  const hostId = resolveSystemLookupHostId(deps, query);
  const cwd =
    query.environmentId === undefined
      ? undefined
      : (requireEnvironment(deps.db, query.environmentId).path ?? undefined);
  try {
    requireConnectedHostSession(deps, hostId);
  } catch (error) {
    if (!isHostUnavailableApiError(error)) {
      throw error;
    }
    const providers = await listSystemProviderInfos(deps, { hostId });
    const statusMessage = isSuspendedHostUnavailableError(error)
      ? "Machine is paused."
      : "Provider readiness could not be checked.";
    return {
      providers: providers
        .filter(
          (provider) =>
            query.providerId === undefined || provider.id === query.providerId,
        )
        .map((provider) => unknownProviderState(deps, provider, statusMessage)),
    };
  }
  const args = { hostId, ...(cwd === undefined ? {} : { cwd }) };
  if (query.providerId !== undefined) {
    return {
      providers: await getOneProviderState(deps, {
        ...args,
        providerId: query.providerId,
      }),
    };
  }
  const entry = cwd === undefined ? findSetupGuideChecks(deps, hostId) : null;
  if (entry !== null && !entry.taken) {
    entry.taken = true;
    return { providers: await (await entry.checks).states };
  }
  return { providers: await getConnectedProviderStates(deps, args) };
}
