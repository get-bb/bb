import {
  EMPTY_PROVIDER_NATIVE_ROOTS,
  providerNativeRootsAreEmpty,
  type ProviderNativeRoots,
} from "@bb/domain";
import type {
  HostDaemonContributedEnvEntry,
  HostDaemonOnlineRpcResult,
  HostNativeRootResolution,
  HostNativeRootScan,
} from "@bb/host-daemon-contract";
import { COMMAND_TIMEOUT_MS } from "../../constants.js";
import type { AppDeps, WorkSessionDeps } from "../../types.js";
import {
  callHostRetryableOnlineRpc,
  hostCommandTimeoutError,
} from "../hosts/online-rpc.js";
import {
  resolveProviderEnvironment,
  resolveProviderEnvironments,
  type ProviderEnvironmentScope,
} from "./provider-environment.js";
import type { ProviderRegistration } from "./provider-registry.js";

export const PROVIDER_LISTING_BUDGET_FLOOR_MS = 1_000;

export const PROVIDER_NATIVE_ROOTS_RESOLVE_TIMEOUT_MS = 10_000;

export interface ProviderListingBudget {
  remainingMs(): number;
}

export function createProviderListingBudget(
  options: { now?: () => number } = {},
): ProviderListingBudget {
  const now = options.now ?? Date.now;
  const deadline = now() + COMMAND_TIMEOUT_MS;
  return {
    remainingMs() {
      const remaining = deadline - now();
      if (remaining < PROVIDER_LISTING_BUDGET_FLOOR_MS) {
        throw hostCommandTimeoutError();
      }
      return remaining;
    },
  };
}

export type ProviderNativeRootsDeps = WorkSessionDeps & Pick<AppDeps, "logger">;

export function providerHasNativeRootSurface(
  registration: ProviderRegistration,
): boolean {
  return (
    registration.resolvesNativeRoots ||
    !providerNativeRootsAreEmpty(registration.nativeSkillRoots) ||
    !providerNativeRootsAreEmpty(registration.nativeCommandRoots)
  );
}

function nativeRootsResolver(
  deps: ProviderNativeRootsDeps,
  registration: ProviderRegistration,
): HostNativeRootScan["resolver"] {
  if (!registration.resolvesNativeRoots) {
    return null;
  }
  const pluginId = registration.pluginId;
  const providerId = registration.info.id;
  const artifact = deps.pluginHostArtifacts.get(pluginId);
  if (artifact === undefined) {
    deps.logger.warn(
      { pluginId, providerId },
      `Plugin "${pluginId}" resolves native roots for provider "${providerId}" but has no live bb.host artifact; listing its declared roots only`,
    );
    return null;
  }
  return {
    pluginId,
    generation: artifact.generation,
    artifact: { digest: artifact.digest, byteLength: artifact.byteLength },
  };
}

function providerNativeRootScan(
  deps: ProviderNativeRootsDeps,
  registration: ProviderRegistration,
): HostNativeRootScan {
  return {
    providerId: registration.info.id,
    declaredRoots: {
      skills: {
        user: [...registration.nativeSkillRoots.user],
        project: [...registration.nativeSkillRoots.project],
      },
      commands: {
        user: [...registration.nativeCommandRoots.user],
        project: [...registration.nativeCommandRoots.project],
      },
    },
    resolver: nativeRootsResolver(deps, registration),
  };
}

function nativeRootResolution(
  contributedEnv: HostDaemonContributedEnvEntry[],
  budget: ProviderListingBudget,
): HostNativeRootResolution {
  return {
    contributedEnv,
    timeoutMs: Math.max(
      1,
      Math.min(
        PROVIDER_NATIVE_ROOTS_RESOLVE_TIMEOUT_MS,
        budget.remainingMs() - PROVIDER_LISTING_BUDGET_FLOOR_MS,
      ),
    ),
  };
}

export async function listProviderNativeCommands(
  deps: ProviderNativeRootsDeps,
  args: {
    registration: ProviderRegistration;
    scope: ProviderEnvironmentScope;
    cwd: string | null;
  },
): Promise<HostDaemonOnlineRpcResult<"host.list_commands">> {
  const { registration, scope } = args;
  const budget = createProviderListingBudget();
  const provider = providerNativeRootScan(deps, registration);
  const contributedEnv =
    provider.resolver === null
      ? []
      : await resolveProviderEnvironment(deps, {
          providerId: provider.providerId,
          scope,
        });
  const resolution = nativeRootResolution(contributedEnv, budget);
  return callHostRetryableOnlineRpc(deps, {
    hostId: scope.hostId,
    timeoutMs: budget.remainingMs(),
    command: {
      type: "host.list_commands",
      cwd: args.cwd,
      provider,
      resolution,
    },
  });
}

interface NativeRootScanGroup {
  contributedEnv: HostDaemonContributedEnvEntry[];
  providers: HostNativeRootScan[];
}

async function groupScansByEnvironment(
  deps: ProviderNativeRootsDeps,
  providers: readonly HostNativeRootScan[],
  scope: ProviderEnvironmentScope,
): Promise<NativeRootScanGroup[]> {
  const resolving = providers.filter((provider) => provider.resolver !== null);
  const declaredOnly = providers.filter(
    (provider) => provider.resolver === null,
  );
  if (resolving.length === 0) {
    return [{ contributedEnv: [], providers: declaredOnly }];
  }
  const environments = await resolveProviderEnvironments(deps, {
    providerIds: resolving.map((provider) => provider.providerId),
    scope,
  });
  const groups = new Map<string, NativeRootScanGroup>();
  for (const [index, provider] of resolving.entries()) {
    const contributedEnv = environments[index] ?? [];
    const key = JSON.stringify(
      contributedEnv.map((entry) => [entry.name, entry.value]),
    );
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, { contributedEnv, providers: [provider] });
    } else {
      group.providers.push(provider);
    }
  }
  const [first, ...rest] = groups.values();
  return first === undefined
    ? []
    : [{ ...first, providers: [...first.providers, ...declaredOnly] }, ...rest];
}

async function scanSkills(
  deps: ProviderNativeRootsDeps,
  args: {
    group: NativeRootScanGroup;
    sharedRoots: ProviderNativeRoots;
    hostId: string;
    cwd: string | null;
    budget: ProviderListingBudget;
  },
): Promise<HostDaemonOnlineRpcResult<"host.list_skills">> {
  const resolution = nativeRootResolution(
    args.group.contributedEnv,
    args.budget,
  );
  return callHostRetryableOnlineRpc(deps, {
    hostId: args.hostId,
    timeoutMs: args.budget.remainingMs(),
    command: {
      type: "host.list_skills",
      cwd: args.cwd,
      providers: args.group.providers,
      sharedRoots: args.sharedRoots,
      resolution,
    },
  });
}

export async function listNativeRootSkills(
  deps: ProviderNativeRootsDeps,
  args: {
    registrations: readonly ProviderRegistration[];
    sharedRoots: ProviderNativeRoots;
    scope: ProviderEnvironmentScope;
    cwd: string | null;
  },
): Promise<HostDaemonOnlineRpcResult<"host.list_skills">> {
  const budget = createProviderListingBudget();
  const providers = args.registrations.map((registration) =>
    providerNativeRootScan(deps, registration),
  );
  const groups = await groupScansByEnvironment(deps, providers, args.scope);
  const results = await Promise.all(
    groups.map((group, index) =>
      scanSkills(deps, {
        group,
        sharedRoots:
          index === 0 ? args.sharedRoots : EMPTY_PROVIDER_NATIVE_ROOTS,
        hostId: args.scope.hostId,
        cwd: args.cwd,
        budget,
      }),
    ),
  );
  const order = new Map(
    providers.map((provider, index) => [provider.providerId, index]),
  );
  return {
    workspaceSkills: results[0]?.workspaceSkills ?? [],
    sharedSkills: results[0]?.sharedSkills ?? [],
    providers: results
      .flatMap((result) => result.providers)
      .sort(
        (left, right) =>
          (order.get(left.providerId) ?? 0) -
          (order.get(right.providerId) ?? 0),
      ),
  };
}

export async function listSharedRootSkills(
  deps: ProviderNativeRootsDeps,
  args: {
    sharedRoots: ProviderNativeRoots;
    hostId: string;
    cwd: string | null;
  },
): Promise<HostDaemonOnlineRpcResult<"host.list_skills">> {
  return scanSkills(deps, {
    ...args,
    group: { contributedEnv: [], providers: [] },
    budget: createProviderListingBudget(),
  });
}
