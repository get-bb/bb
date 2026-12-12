import {
  getProject,
  getProjectExecutionDefaults,
  getThread,
  upsertProjectExecutionDefaults,
} from "@bb/db";
import type {
  ProjectDefaultModel,
  ReasoningLevel,
  ResolvedThreadExecutionOptions,
  Thread,
} from "@bb/domain";
import type { NewThreadExecution } from "@bb/server-contract";
import { ApiError } from "../../errors.js";
import type { AppDeps, LoggedWorkSessionDeps } from "../../types.js";
import { requireEnvironment } from "../lib/entity-lookup.js";
import { projectCheckoutPathOnHost } from "../projects/project-workspace.js";
import {
  loadServerPlacedProviderModels,
  resolveSystemProviderModels,
} from "../system/execution-options.js";
import { resolveSystemLookupHostId } from "../system/host-lookup.js";
import { isProjectDefaultModelOffered } from "../projects/project-default-model.js";
import { isServerPlacedProvider } from "./server-placed-thread.js";
import type {
  ThreadCreateServiceRequest,
  ThreadCreateServiceRequestInput,
} from "./thread-create-request.js";
import {
  resolveCreateThreadExecutionDefaults,
  resolveThreadExecutionDefaults,
  type ThreadExecutionDefaults,
  type ThreadParentExecution,
} from "./thread-default-policy.js";
import { getLastExecutionOptions } from "./thread-events.js";
import { isLiveParentThread } from "./thread-parent.js";

interface RememberProjectExecutionDefaultsForCreateArgs {
  execution: ResolvedThreadExecutionOptions;
  request: ThreadCreateServiceRequest;
}

interface ResolveProjectExecutionDefaultsForCreateArgs {
  configuredDefault: ProjectDefaultModel | null;
  executionInputSources?: ThreadCreateServiceRequestInput["executionInputSources"];
  model?: ThreadCreateServiceRequestInput["model"];
  parentThread: Thread | null;
  projectId: string;
  providerId?: ThreadCreateServiceRequestInput["providerId"];
}

interface ResolvedProjectExecutionDefaultsForCreate {
  configuredDefaultApplied: boolean;
  defaultModel: string | null;
  defaultReasoningLevel: ReasoningLevel;
  providerId: string;
  providerFallbackCandidates: readonly string[];
  requestedModel: string | null;
}

type CreateExecutionInputSources =
  ThreadCreateServiceRequestInput["executionInputSources"];
type CreateExecutionInputField = keyof NonNullable<CreateExecutionInputSources>;

interface ResolveRequestedCreateExecutionValueArgs<TValue> {
  field: CreateExecutionInputField;
  sources: CreateExecutionInputSources;
  value: TValue | undefined;
}

function shouldRememberProjectExecutionDefaults(args: {
  environment: ThreadCreateServiceRequest["environment"];
  origin: ThreadCreateServiceRequest["origin"];
  originKind?: ThreadCreateServiceRequest["originKind"];
}): boolean {
  // Reusing an existing worktree is a one-off in a specific environment, not
  // a fresh default-shaping event. Don't overwrite the project's stored
  // execution defaults with the picker selections made for that single thread.
  if (args.environment?.type === "reuse") return false;
  if (args.originKind !== null) return false;
  return args.origin === "app";
}

function loadThreadParentExecution(
  deps: Pick<AppDeps, "db">,
  parentThread: Thread | null,
): ThreadParentExecution | null {
  if (parentThread === null || !isLiveParentThread({ parentThread })) {
    return null;
  }
  const execution = getLastExecutionOptions(deps, parentThread.id);
  return execution === null
    ? null
    : { execution, providerId: parentThread.providerId };
}

export function loadProjectConfiguredDefault(
  deps: Pick<AppDeps, "db" | "providerRegistry">,
  projectId: string,
): ProjectDefaultModel | null {
  const configured = getProject(deps.db, projectId)?.defaultModel ?? null;
  return configured !== null &&
    isSelectableProvider(deps.providerRegistry, configured.providerId)
    ? configured
    : null;
}

export function loadThreadExecutionDefaults(
  deps: Pick<AppDeps, "db" | "providerRegistry">,
  thread: Pick<Thread, "parentThreadId" | "projectId" | "providerId">,
): ThreadExecutionDefaults {
  return resolveThreadExecutionDefaults(deps.providerRegistry, {
    configuredDefault: loadProjectConfiguredDefault(deps, thread.projectId),
    configuredPermissionMode:
      getProject(deps.db, thread.projectId)?.defaultPermissionMode ?? null,
    parent: loadThreadParentExecution(
      deps,
      thread.parentThreadId === null
        ? null
        : getThread(deps.db, thread.parentThreadId),
    ),
    projectDefaults: getProjectExecutionDefaults(deps.db, {
      projectId: thread.projectId,
    }),
    providerId: thread.providerId,
  });
}

function isSelectableProvider(
  registry: AppDeps["providerRegistry"],
  providerId: string,
): boolean {
  return (
    !registry.disabledProviderIds().has(providerId) &&
    registry.get(providerId)?.info.available === true
  );
}

function resolveRequestedCreateExecutionValue<TValue>({
  field,
  sources,
  value,
}: ResolveRequestedCreateExecutionValueArgs<TValue>): TValue | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (sources === undefined) {
    return value;
  }
  return sources[field] === undefined ? undefined : value;
}

/**
 * Resolves the create's provider through the defaults ladder. This is the only
 * place a thread's provider is chosen: it is immutable afterwards, because a
 * provider session IS the conversation and no other provider can continue one
 * it never started.
 */
export function resolveProjectExecutionDefaultsForCreate(
  deps: Pick<AppDeps, "db" | "providerRegistry">,
  args: ResolveProjectExecutionDefaultsForCreateArgs,
): ResolvedProjectExecutionDefaultsForCreate {
  const storedDefaults = getProjectExecutionDefaults(deps.db, {
    projectId: args.projectId,
  });
  const requestedProviderId = resolveRequestedCreateExecutionValue({
    field: "providerId",
    sources: args.executionInputSources,
    value: args.providerId,
  });
  const requestedModel = resolveRequestedCreateExecutionValue({
    field: "model",
    sources: args.executionInputSources,
    value: args.model,
  });
  const parent = loadThreadParentExecution(deps, args.parentThread);
  const { providerId, providerFallbackCandidates } =
    resolveCreateThreadExecutionDefaults(deps.providerRegistry, {
      requestedProviderId:
        requestedProviderId ??
        (parent !== null &&
        isSelectableProvider(deps.providerRegistry, parent.providerId)
          ? parent.providerId
          : undefined),
      configuredDefault: args.configuredDefault,
      storedDefaults,
    });
  const defaults = resolveThreadExecutionDefaults(deps.providerRegistry, {
    configuredDefault: args.configuredDefault,
    configuredPermissionMode:
      getProject(deps.db, args.projectId)?.defaultPermissionMode ?? null,
    parent,
    projectDefaults: storedDefaults,
    providerId,
  });

  return {
    configuredDefaultApplied:
      requestedModel === undefined &&
      args.configuredDefault?.providerId === providerId &&
      defaults.model === args.configuredDefault.model,
    defaultModel: defaults.model,
    defaultReasoningLevel: defaults.reasoningLevel,
    providerId,
    providerFallbackCandidates,
    requestedModel: requestedModel ?? null,
  };
}

export function rememberProjectExecutionDefaultsForCreate(
  deps: Pick<AppDeps, "db">,
  args: RememberProjectExecutionDefaultsForCreateArgs,
): void {
  if (!shouldRememberProjectExecutionDefaults(args.request)) {
    return;
  }

  upsertProjectExecutionDefaults(deps.db, {
    projectId: args.request.projectId,
    providerId: args.request.providerId,
    model: args.execution.model,
    reasoningLevel: args.execution.reasoningLevel,
    permissionMode: args.execution.permissionMode,
    serviceTier: args.execution.serviceTier,
  });
}

interface ResolveServerPlacedDefaultModelArgs {
  defaultModel: string | null;
  providerId: string;
  requestedModel: string | null;
}

/**
 * The model a thread on a provider that runs in the bb server starts with when
 * the request names none: the inherited default, else the provider's own
 * default, else its first listed model.
 */
export async function resolveServerPlacedDefaultModel(
  deps: Pick<AppDeps, "providerRegistry">,
  args: ResolveServerPlacedDefaultModelArgs,
): Promise<string | null> {
  const chosenModel = args.defaultModel ?? args.requestedModel;
  if (chosenModel !== null) {
    return chosenModel;
  }
  const offered =
    (await loadServerPlacedProviderModels(deps, args.providerId))?.models ?? [];
  return (
    (offered.find((model) => model.isDefault) ?? offered[0])?.model ?? null
  );
}

export function serverPlacedModelRequiredError(providerId: string): ApiError {
  return new ApiError(
    400,
    "model_required",
    `Pick a model: provider "${providerId}" offers none by default`,
  );
}

interface CatalogDefaultModel {
  model: string;
  providerId: string;
}

interface LoadCatalogDefaultModelArgs {
  cwd?: string;
  hostId: string;
  providerId: string;
  providerFallbackCandidates: readonly string[];
}

interface ResolveCatalogDefaultModelArgs {
  cwd?: string;
  defaultModel: string | null;
  hostId: string | null;
  providerId: string;
  providerFallbackCandidates: readonly string[];
  requestedModel: string | null;
}

async function loadCatalogDefaultForProvider(
  deps: LoggedWorkSessionDeps,
  args: { cwd?: string; hostId: string; providerId: string },
): Promise<CatalogDefaultModel | ApiError> {
  const catalog = await resolveSystemProviderModels(deps, {
    ...(args.cwd !== undefined ? { cwd: args.cwd } : {}),
    hostId: args.hostId,
    providerId: args.providerId,
  });
  if (catalog.modelLoadError !== null) {
    return new ApiError(
      503,
      "model_catalog_unavailable",
      `Unable to load ${args.providerId} models to resolve the default. Try again once the host is connected and the provider is ready.`,
      {
        details: catalog.modelLoadError,
        retryable: true,
      },
    );
  }
  const defaultModel =
    catalog.models.find((model) => model.isDefault) ?? catalog.models[0];
  if (defaultModel === undefined) {
    return new ApiError(
      503,
      "model_catalog_unavailable",
      `The ${args.providerId} model catalog is empty, so no default model can be resolved.`,
      true,
    );
  }
  return { model: defaultModel.model, providerId: args.providerId };
}

/**
 * Lists the host's catalog for the chosen provider and takes its default
 * model. When the provider was the product default rather than one the
 * request, parent, or project named, an unloadable or empty catalog moves on
 * to the next available provider.
 */
async function loadCatalogDefaultModel(
  deps: LoggedWorkSessionDeps,
  args: LoadCatalogDefaultModelArgs,
): Promise<CatalogDefaultModel> {
  const candidates = [args.providerId, ...args.providerFallbackCandidates];
  let lastError: ApiError | null = null;
  for (const providerId of candidates) {
    const result = await loadCatalogDefaultForProvider(deps, {
      ...(args.cwd !== undefined ? { cwd: args.cwd } : {}),
      hostId: args.hostId,
      providerId,
    });
    if (!(result instanceof ApiError)) {
      return result;
    }
    lastError = result;
  }
  throw lastError;
}

export async function resolveCatalogDefaultModel(
  deps: LoggedWorkSessionDeps,
  args: ResolveCatalogDefaultModelArgs,
): Promise<CatalogDefaultModel | null> {
  if (args.defaultModel !== null || args.requestedModel !== null) {
    return null;
  }

  if (args.hostId === null) {
    throw new ApiError(
      400,
      "model_required",
      "Pick a model: this environment provider has no machine yet to list a default from, and the project has no remembered one.",
    );
  }

  return loadCatalogDefaultModel(deps, {
    ...(args.cwd !== undefined ? { cwd: args.cwd } : {}),
    hostId: args.hostId,
    providerId: args.providerId,
    providerFallbackCandidates: args.providerFallbackCandidates,
  });
}

interface ResolveNewThreadExecutionArgs {
  environmentId?: string;
  hostId?: string;
  model?: string;
  parentThread: Thread | null;
  projectId: string;
  providerId?: string;
}

/**
 * The provider and model a new thread in the project would start with, chosen
 * by the ladder thread creation uses: the requested values, then the parent
 * thread's, then the project's saved default (unless that model is no longer
 * offered on the host), then its last-used options, then the user's default
 * provider and its catalog default model on the host the thread would run on.
 */
export async function resolveNewThreadExecution(
  deps: LoggedWorkSessionDeps,
  args: ResolveNewThreadExecutionArgs,
): Promise<NewThreadExecution> {
  await deps.providerRegistry.whenRegistrationsSettled();
  const configuredDefault = loadProjectConfiguredDefault(deps, args.projectId);
  const executionDefaultsArgs = {
    model: args.model,
    parentThread: args.parentThread,
    projectId: args.projectId,
    providerId: args.providerId,
  };
  let executionDefaults = resolveProjectExecutionDefaultsForCreate(deps, {
    ...executionDefaultsArgs,
    configuredDefault,
  });
  const { defaultModel, providerId, requestedModel } = executionDefaults;
  if (isServerPlacedProvider(deps, providerId)) {
    const model =
      requestedModel ??
      (await resolveServerPlacedDefaultModel(deps, {
        defaultModel,
        providerId,
        requestedModel,
      }));
    if (model === null) {
      throw serverPlacedModelRequiredError(providerId);
    }
    return { model, providerId };
  }
  if (requestedModel !== null) {
    return { model: requestedModel, providerId };
  }
  // A saved project default still has to be checked against the host's
  // catalog below, as thread creation does.
  if (defaultModel !== null && !executionDefaults.configuredDefaultApplied) {
    return { model: defaultModel, providerId };
  }
  const hostId = resolveSystemLookupHostId(deps, {
    environmentId: args.environmentId,
    hostId: args.hostId,
    projectId: args.projectId,
  });
  const cwd =
    args.environmentId !== undefined
      ? (requireEnvironment(deps.db, args.environmentId).path ?? undefined)
      : projectCheckoutPathOnHost(deps, args.projectId, hostId);
  if (
    executionDefaults.configuredDefaultApplied &&
    configuredDefault !== null &&
    !(await isProjectDefaultModelOffered(deps, {
      ...(cwd !== undefined ? { cwd } : {}),
      defaultModel: configuredDefault,
      hostId,
    }))
  ) {
    executionDefaults = resolveProjectExecutionDefaultsForCreate(deps, {
      ...executionDefaultsArgs,
      configuredDefault: null,
    });
  }
  if (executionDefaults.defaultModel !== null) {
    return {
      model: executionDefaults.defaultModel,
      providerId: executionDefaults.providerId,
    };
  }
  return loadCatalogDefaultModel(deps, {
    ...(cwd !== undefined ? { cwd } : {}),
    hostId,
    providerId: executionDefaults.providerId,
    providerFallbackCandidates: executionDefaults.providerFallbackCandidates,
  });
}
