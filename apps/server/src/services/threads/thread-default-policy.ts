import { getEnvironmentProvider } from "../plugins/plugin-environment-provider-registry.js";
import type {
  PermissionMode,
  ProjectDefaultModel,
  ProjectExecutionDefaults,
  RecordedPermissionMode,
  RecordedThreadExecutionOptions,
  ReasoningLevel,
  ServiceTier,
} from "@bb/domain";
import {
  getEnvironment,
  getProject,
  getProjectSourceOnPersistentHost,
} from "@bb/db";
import { DEFAULT_ENVIRONMENT_PROVIDER_ID } from "../environments/environment-provider-ids.js";
import { DEFAULT_SERVICE_TIER, PERSONAL_PROJECT_ID } from "@bb/domain";
import type {
  EnvironmentArgs,
  ProviderEnvironmentArgs,
} from "@bb/server-contract";
import { COMMAND_TIMEOUT_MS } from "../../constants.js";
import type { WorkSessionDeps } from "../../types.js";
import type { ProviderRegistryService } from "../providers/provider-registry.js";
import { ApiError } from "../../errors.js";
import { callHostRetryableOnlineRpc } from "../hosts/online-rpc.js";
import {
  requireConnectedPrimaryHostId,
  resolvePrimaryHostId,
} from "../hosts/primary-host.js";
import { ensureHostSessionReadyForWork } from "../hosts/host-lifecycle.js";
import type { GitCheckoutInspector } from "../environments/provider-availability.js";
import {
  projectCheckoutPathOnHost,
  resolveProjectWorkspaceTarget,
} from "../projects/project-workspace.js";
import {
  checkoutProviderInputs,
  worktreeProviderInputs,
} from "./thread-environment-placement.js";
import { isLiveParentThread, type ParentThread } from "./thread-parent.js";

export const DEFAULT_REASONING_LEVEL: ReasoningLevel = "medium";

const DEFAULT_PERMISSION_MODE: PermissionMode = "auto";

function listDefaultProviderIdCandidates(
  registry: ProviderRegistryService,
): string[] {
  const disabled = registry.disabledProviderIds();
  const available = registry
    .list()
    .filter(
      (registration) =>
        registration.info.available && !disabled.has(registration.info.id),
    )
    .map((registration) => registration.info.id);
  const preferred = registry.getUserDefaultProviderId();
  if (preferred !== null && available.includes(preferred)) {
    return [preferred, ...available.filter((id) => id !== preferred)];
  }
  return available;
}

function requireDefaultProviderId(registry: ProviderRegistryService): string {
  const providerId = listDefaultProviderIdCandidates(registry)[0];
  if (providerId === undefined) {
    throw new ApiError(
      409,
      "no_provider_available",
      "No agent provider is enabled. Enable an agent provider in Settings → Providers to start a thread.",
    );
  }
  return providerId;
}

interface ResolveCreateThreadExecutionDefaultsArgs {
  configuredDefault: ProjectDefaultModel | null;
  requestedProviderId?: string;
  storedDefaults: ProjectExecutionDefaults | null;
}

interface CreateThreadExecutionDefaultsResolved {
  providerId: string;
  providerFallbackCandidates: readonly string[];
}

export interface ThreadParentExecution {
  execution: RecordedThreadExecutionOptions;
  providerId: string;
}

export interface ThreadExecutionDefaults {
  model: string | null;
  permissionMode: PermissionMode;
  reasoningLevel: ReasoningLevel;
  serviceTier: ServiceTier;
}

interface ResolveThreadExecutionDefaultsArgs {
  configuredDefault: ProjectDefaultModel | null;
  configuredPermissionMode: PermissionMode | null;
  parent: ThreadParentExecution | null;
  projectDefaults: ProjectExecutionDefaults | null;
  providerId: string;
}

interface ResolveCreateThreadEnvironmentArgs {
  parentThread: ParentThread | null;
  projectId: string;
  requestedEnvironment: CreateThreadEnvironment;
  inspectGitCheckout: GitCheckoutInspector;
}

interface ResolveSupportedPermissionModeArgs {
  preferredPermissionMode: PermissionMode;
  providerId: string;
}

type CreateThreadEnvironment =
  | EnvironmentArgs
  | ProviderEnvironmentArgs
  | { type: "project-default" };
export type ResolvedCreateThreadEnvironment = Exclude<
  CreateThreadEnvironment,
  { type: "project-default" }
>;

type ImplicitHostDefaultEnvironment = Extract<
  EnvironmentArgs,
  { type: "host" }
> & {
  workspace: { path: null; type: "unmanaged" };
};

function isImplicitHostDefaultEnvironment(
  environment: ResolvedCreateThreadEnvironment,
): environment is ImplicitHostDefaultEnvironment {
  return (
    environment.type === "host" &&
    environment.workspace.type === "unmanaged" &&
    environment.workspace.path === null
  );
}

function isPersonalWorkspaceEnvironment(
  environment: CreateThreadEnvironment,
): boolean {
  return (
    environment.type === "project-default" ||
    (environment.type === "host" &&
      environment.workspace.type === "personal") ||
    (environment.type === "provider" &&
      environment.environmentProviderId ===
        DEFAULT_ENVIRONMENT_PROVIDER_ID.personalWorkspace)
  );
}

function requireHostEnvironmentId(
  environment: Extract<EnvironmentArgs, { type: "host" }>,
): string {
  if (environment.hostId !== undefined) {
    return environment.hostId;
  }
  throw new Error("Host environment is missing hostId");
}

function resolveSupportedPermissionMode(
  registry: ProviderRegistryService,
  args: ResolveSupportedPermissionModeArgs,
): PermissionMode {
  const permissionModes = registry.getSupportedPermissionModes(args.providerId);
  if (!permissionModes) {
    return args.preferredPermissionMode;
  }

  if (permissionModes.includes(args.preferredPermissionMode)) {
    return args.preferredPermissionMode;
  }
  if (permissionModes.includes(DEFAULT_PERMISSION_MODE)) {
    return DEFAULT_PERMISSION_MODE;
  }
  if (permissionModes.includes("full")) {
    return "full";
  }
  return permissionModes[0] ?? DEFAULT_PERMISSION_MODE;
}

export function resolveCreateThreadExecutionDefaults(
  registry: ProviderRegistryService,
  args: ResolveCreateThreadExecutionDefaultsArgs,
): CreateThreadExecutionDefaultsResolved {
  const disabled = registry.disabledProviderIds();
  const storedProviderId =
    args.storedDefaults !== null &&
    !disabled.has(args.storedDefaults.providerId) &&
    registry.get(args.storedDefaults.providerId) !== null
      ? args.storedDefaults.providerId
      : undefined;
  const configuredProviderId = args.configuredDefault?.providerId;
  const isProductDefault =
    args.requestedProviderId === undefined &&
    configuredProviderId === undefined &&
    storedProviderId === undefined;
  const defaultCandidates = isProductDefault
    ? listDefaultProviderIdCandidates(registry)
    : [];
  const providerId =
    args.requestedProviderId ??
    configuredProviderId ??
    storedProviderId ??
    requireDefaultProviderId(registry);
  if (disabled.has(providerId)) {
    throw new ApiError(
      409,
      "provider_disabled",
      `Provider "${providerId}" is disabled. Enable it in Settings → Providers.`,
    );
  }
  const registration = registry.get(providerId);
  if (registration === null) {
    const registeredProviderIds = registry
      .list()
      .map((provider) => provider.info.id)
      .join(", ");
    throw new ApiError(
      400,
      "invalid_request",
      `Unknown provider "${providerId}". Registered provider ids: ${registeredProviderIds || "(none)"}.`,
    );
  }
  if (!registration.info.available) {
    throw new ApiError(
      409,
      "provider_unavailable",
      `${registration.info.displayName} is unavailable because its provider plugin failed to load.`,
    );
  }

  return {
    providerId,
    providerFallbackCandidates: defaultCandidates.filter(
      (id) => id !== providerId,
    ),
  };
}

export function resolveThreadExecutionDefaults(
  registry: ProviderRegistryService,
  args: ResolveThreadExecutionDefaultsArgs,
): ThreadExecutionDefaults {
  const project =
    args.projectDefaults?.providerId === args.providerId
      ? args.projectDefaults
      : null;
  const configured =
    args.configuredDefault?.providerId === args.providerId
      ? args.configuredDefault
      : null;
  const parent =
    args.parent?.providerId === args.providerId ? args.parent.execution : null;
  return {
    model: parent?.model ?? configured?.model ?? project?.model ?? null,
    permissionMode:
      args.parent !== null
        ? resolveSupportedPermissionMode(registry, {
            providerId: args.providerId,
            preferredPermissionMode: normalizeRecordedPermissionMode(
              args.parent.execution.permissionMode,
            ),
          })
        : args.configuredPermissionMode !== null
          ? resolveSupportedPermissionMode(registry, {
              providerId: args.providerId,
              preferredPermissionMode: args.configuredPermissionMode,
            })
          : (project?.permissionMode ??
            resolveSupportedPermissionMode(registry, {
              providerId: args.providerId,
              preferredPermissionMode: DEFAULT_PERMISSION_MODE,
            })),
    reasoningLevel:
      parent?.reasoningLevel ??
      configured?.reasoningLevel ??
      project?.reasoningLevel ??
      DEFAULT_REASONING_LEVEL,
    serviceTier:
      parent?.serviceTier ?? project?.serviceTier ?? DEFAULT_SERVICE_TIER,
  };
}

function requireDefaultEnvironmentProvider(id: string): string {
  if (getEnvironmentProvider(id) === undefined) {
    throw new ApiError(
      409,
      "environment_provider_rejected",
      `The default environment provider "${id}" is unavailable. Enable its plugin or explicitly choose another environment.`,
    );
  }
  return id;
}

async function resolveProjectDefaultHostId(
  deps: WorkSessionDeps,
  projectId: string,
): Promise<string> {
  const primaryHostId = resolvePrimaryHostId(deps);
  if (
    primaryHostId === null ||
    projectCheckoutPathOnHost(deps, projectId, primaryHostId) === undefined
  ) {
    const source = getProjectSourceOnPersistentHost(deps.db, projectId);
    if (source !== null) {
      await ensureHostSessionReadyForWork(deps, { hostId: source.hostId });
      return source.hostId;
    }
  }
  return requireConnectedPrimaryHostId(deps);
}

async function projectSourceHasWorktreeBase(
  deps: WorkSessionDeps,
  inspectGitCheckout: GitCheckoutInspector,
  hostId: string,
  path: string,
): Promise<boolean> {
  const { checkout } = await inspectGitCheckout({ hostId, path });
  if (checkout.kind === "branch") return true;
  const inspection = await callHostRetryableOnlineRpc(deps, {
    hostId,
    timeoutMs: COMMAND_TIMEOUT_MS,
    command: {
      type: "host.inspect_git_source",
      path,
      remoteRefresh: "background",
    },
  });
  return inspection.defaultWorktreeBaseBranch !== null;
}

function configuredProjectDefaultEnvironment(
  deps: WorkSessionDeps,
  args: { hostId: string; projectId: string },
): ResolvedCreateThreadEnvironment | null {
  const configured =
    getProject(deps.db, args.projectId)?.defaultEnvironment ?? null;
  if (configured === null) {
    return null;
  }
  return {
    type: "provider",
    environmentProviderId: requireDefaultEnvironmentProvider(
      configured.environmentProviderId,
    ),
    machine: { type: "existing", hostId: args.hostId },
    inputs: configured.inputs,
  };
}

export async function resolveProjectDefaultThreadEnvironment(
  deps: WorkSessionDeps,
  args: { projectId: string; inspectGitCheckout: GitCheckoutInspector },
): Promise<ResolvedCreateThreadEnvironment> {
  if (args.projectId === PERSONAL_PROJECT_ID) {
    return {
      type: "provider",
      environmentProviderId: requireDefaultEnvironmentProvider(
        DEFAULT_ENVIRONMENT_PROVIDER_ID.personalWorkspace,
      ),
      machine: {
        type: "existing",
        hostId: requireConnectedPrimaryHostId(deps),
      },
      inputs: null,
    };
  }

  const hostId = await resolveProjectDefaultHostId(deps, args.projectId);
  const configured = configuredProjectDefaultEnvironment(deps, {
    hostId,
    projectId: args.projectId,
  });
  if (configured !== null) {
    return configured;
  }
  const source = resolveProjectWorkspaceTarget(deps, {
    hostId,
    projectId: args.projectId,
  });
  if (
    !(await projectSourceHasWorktreeBase(
      deps,
      args.inspectGitCheckout,
      hostId,
      source.path,
    ))
  ) {
    return {
      type: "provider",
      environmentProviderId: requireDefaultEnvironmentProvider(
        DEFAULT_ENVIRONMENT_PROVIDER_ID.projectCheckout,
      ),
      machine: { type: "existing", hostId },
      inputs: checkoutProviderInputs(source.path, undefined),
    };
  }

  return {
    type: "provider",
    environmentProviderId: requireDefaultEnvironmentProvider(
      DEFAULT_ENVIRONMENT_PROVIDER_ID.gitWorktree,
    ),
    machine: { type: "existing", hostId },
    inputs: worktreeProviderInputs({ kind: "default" }),
  };
}

export async function resolveCreateThreadEnvironment(
  deps: WorkSessionDeps,
  args: ResolveCreateThreadEnvironmentArgs,
): Promise<ResolvedCreateThreadEnvironment> {
  const parentThread = args.parentThread;
  const hasLiveParent = isLiveParentThread({ parentThread });
  if (
    hasLiveParent &&
    parentThread?.projectId === args.projectId &&
    parentThread.environmentId &&
    args.projectId !== PERSONAL_PROJECT_ID &&
    (args.requestedEnvironment.type === "project-default" ||
      isImplicitHostDefaultEnvironment(args.requestedEnvironment))
  ) {
    const parentEnvironment = getEnvironment(
      deps.db,
      parentThread.environmentId,
    );
    if (
      parentEnvironment?.status === "ready" &&
      parentEnvironment.projectId === args.projectId &&
      parentEnvironment.path !== null &&
      !parentEnvironment.isGitRepo &&
      !parentEnvironment.providerOwnsPath &&
      (args.requestedEnvironment.type === "project-default" ||
        args.requestedEnvironment.hostId === undefined ||
        args.requestedEnvironment.hostId === parentEnvironment.hostId)
    )
      return { type: "reuse", environmentId: parentEnvironment.id };
  }
  if (
    hasLiveParent &&
    parentThread?.projectId === PERSONAL_PROJECT_ID &&
    parentThread.environmentId !== null &&
    args.projectId === PERSONAL_PROJECT_ID &&
    isPersonalWorkspaceEnvironment(args.requestedEnvironment)
  ) {
    const requestedEnvironment = args.requestedEnvironment;
    const requestedMachine: ProviderEnvironmentArgs["machine"] =
      requestedEnvironment.type === "provider"
        ? requestedEnvironment.machine
        : requestedEnvironment.type === "host" &&
            requestedEnvironment.hostId !== undefined
          ? { type: "existing", hostId: requestedEnvironment.hostId }
          : undefined;
    if (
      requestedMachine === undefined ||
      (requestedMachine.type === "existing" &&
        getEnvironment(deps.db, parentThread.environmentId)?.hostId ===
          requestedMachine.hostId)
    ) {
      return { type: "reuse", environmentId: parentThread.environmentId };
    }
  }
  if (
    hasLiveParent &&
    parentThread?.projectId === args.projectId &&
    parentThread.environmentId !== null &&
    args.projectId !== PERSONAL_PROJECT_ID &&
    args.requestedEnvironment.type === "project-default"
  ) {
    const parentEnvironment = getEnvironment(
      deps.db,
      parentThread.environmentId,
    );
    if (parentEnvironment === null) {
      throw new Error("Parent thread environment is missing");
    }
    return {
      type: "provider",
      environmentProviderId: requireDefaultEnvironmentProvider(
        DEFAULT_ENVIRONMENT_PROVIDER_ID.gitWorktree,
      ),
      machine: { type: "existing", hostId: parentEnvironment.hostId },
      inputs: worktreeProviderInputs({ kind: "default" }),
    };
  }
  const environment =
    args.requestedEnvironment.type === "project-default"
      ? await resolveProjectDefaultThreadEnvironment(deps, {
          projectId: args.projectId,
          inspectGitCheckout: args.inspectGitCheckout,
        })
      : args.requestedEnvironment;

  if (
    args.projectId === PERSONAL_PROJECT_ID &&
    isImplicitHostDefaultEnvironment(environment)
  ) {
    return {
      type: "provider",
      environmentProviderId: requireDefaultEnvironmentProvider(
        DEFAULT_ENVIRONMENT_PROVIDER_ID.personalWorkspace,
      ),
      machine: {
        type: "existing",
        hostId: requireHostEnvironmentId(environment),
      },
      inputs: null,
    };
  }

  if (hasLiveParent && isImplicitHostDefaultEnvironment(environment)) {
    return {
      type: "provider",
      environmentProviderId: requireDefaultEnvironmentProvider(
        DEFAULT_ENVIRONMENT_PROVIDER_ID.gitWorktree,
      ),
      machine: {
        type: "existing",
        hostId: requireHostEnvironmentId(environment),
      },
      inputs: worktreeProviderInputs({ kind: "default" }),
    };
  }
  if (isImplicitHostDefaultEnvironment(environment)) {
    const configured = configuredProjectDefaultEnvironment(deps, {
      hostId: requireHostEnvironmentId(environment),
      projectId: args.projectId,
    });
    if (configured !== null) {
      return configured;
    }
  }
  if (
    hasLiveParent &&
    environment.type === "provider" &&
    environment.environmentProviderId ===
      DEFAULT_ENVIRONMENT_PROVIDER_ID.projectCheckout &&
    args.requestedEnvironment.type === "project-default"
  ) {
    return {
      type: "provider",
      environmentProviderId: requireDefaultEnvironmentProvider(
        DEFAULT_ENVIRONMENT_PROVIDER_ID.gitWorktree,
      ),
      machine: environment.machine,
      inputs: worktreeProviderInputs({ kind: "default" }),
    };
  }

  return environment;
}

export function normalizeRecordedPermissionMode(
  permissionMode: RecordedPermissionMode,
): PermissionMode {
  switch (permissionMode) {
    case "accept-edits":
    case "auto":
    case "full":
      return permissionMode;
    case "workspace-write":
    case "readonly":
      return "accept-edits";
  }
}
