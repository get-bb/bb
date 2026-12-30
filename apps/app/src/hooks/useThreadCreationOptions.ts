import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
  AvailableModel,
  PermissionMode,
  ProviderComposerAction,
  ProviderInfo,
  ProviderModelCatalogScope,
  ProviderOptionDescriptor,
  ReasoningLevel,
  ServiceTier,
  SessionOptionSelections,
  SessionOptionValue,
  ThreadSessionOption,
} from "@bb/domain";
import type {
  CreateExecutionInputSources,
  ExecutionInputFieldSource,
  ExistingThreadExecutionInputSources,
  SystemExecutionOptionsModelLoadError,
  SystemProvidersQuery,
} from "@bb/server-contract";
import {
  PROJECT_CHECKOUT_ENVIRONMENT_PROVIDER_ID,
  GIT_WORKTREE_ENVIRONMENT_PROVIDER_ID,
} from "@bb/client-core";
import type { PickerOption } from "@bb/shared-ui/option-picker";
import type { ModelPickerOption } from "@/components/pickers/model-picker-option";
import type { ProviderPickerOption } from "@/components/pickers/model-brand-prefix";
import {
  encodeProviderValue,
  parseEnvironmentValue,
} from "@/components/pickers/environment-picker-value";
import {
  cachedProviderVariants,
  pickerProviders,
  rememberProviderVariants,
} from "./provider-variants";
import { PERMISSION_MODE_OPTIONS } from "@/lib/permission-mode-options";
import { useRootComposeReuseEnvironment } from "@/lib/root-compose-selection";
import { getProviderIconInfo } from "@/lib/provider-icon";
import {
  DEFAULT_SERVICE_TIER,
  permissionModeRank,
  providerModelCatalogDependsOnWorkspace,
  reconcileServiceTier,
  resolveServiceTierOptions,
} from "@bb/domain";
import { selectPrimaryHost, useHosts } from "./queries/host-queries";
import {
  useKnownProviderModelCatalogScope,
  useSystemProviderStates,
  useSystemConfig,
  useSystemExecutionOptions,
} from "./queries/system-queries";
import {
  usePromptBoxEnvironmentPreference,
  usePromptBoxModelPreference,
  usePromptBoxPermissionModePreference,
  usePromptBoxProviderPreference,
  usePromptBoxReasoningLevelPreference,
  usePromptBoxSessionOptionsPreference,
  usePromptBoxServiceTierPreference,
  useSetPromptBoxProviderModelReasoningPreference,
} from "./thread-creation-options/persisted-selection-fields";
import {
  buildExecutionInputSources,
  formatModelLabel,
  getInitialThreadPromptSelections,
  resolvePermissionModeSelection,
  syncUntouchedThreadPromptSelections,
  type ScopedExecutionInputSources,
  type ThreadPromptField,
  type ThreadPromptSelections,
  type UseComponentLocalCreationOptions,
  type UseNewThreadCreationOptions,
  type UsePromptModelReasoningOptions,
  type ExecutionOptionsRouting,
  updateThreadPromptSelections,
} from "./thread-creation-options/selection-state";
import {
  resolveModelCatalogSelection,
  resolveModelReasoningLevel,
} from "./thread-creation-options/model-catalog-selection";

export { formatModelLabel };

const EMPTY_PROVIDERS: ProviderInfo[] = [];
const NO_SESSION_OPTION_SELECTIONS: SessionOptionSelections = {};
const EMPTY_COMPOSER_ACTIONS: ProviderComposerAction[] = [];
const EMPTY_SERVICE_TIER_OPTIONS: readonly ProviderOptionDescriptor[] = [];

const DEFAULT_SUPPORTED_PERMISSION_MODES: readonly PermissionMode[] = ["full"];

const PERMISSION_CEILING_REASON =
  "Above the selected machine's permission limit. Change it in Settings → Machines.";

type StringSelectionSetter = (value: string) => void;
type ServiceTierSelectionSetter = (value: ServiceTier | undefined) => void;
type ReasoningLevelSelectionSetter = (value: ReasoningLevel) => void;
type PermissionModeSelectionSetter = (value: PermissionMode) => void;
type ClearSelectionHandler = () => void;

interface ModelReasoningSelection {
  model: string;
  reasoningLevel: ReasoningLevel;
}

interface ProviderModelReasoningSelection extends ModelReasoningSelection {
  providerId: string;
}

type ProviderModelReasoningSelectionSetter = (
  selection: ProviderModelReasoningSelection,
) => void;

interface UseThreadCreationOptionsResult<TExecutionInputSources> {
  executionOptionsRouting: ExecutionOptionsRouting;
  selectedProviderId: string;
  setSelectedProviderId: StringSelectionSetter;
  resetProviderVariant: ClearSelectionHandler;
  setProviderModelReasoning: ProviderModelReasoningSelectionSetter;
  providers: readonly ProviderInfo[];
  providerOptions: ProviderPickerOption[];
  hasMultipleProviders: boolean;
  selectedProviderDisplayName: string;
  selectedProviderComposerActions: readonly ProviderComposerAction[];
  selectedModel: string;
  setSelectedModel: StringSelectionSetter;
  serviceTier: ServiceTier | undefined;
  setServiceTier: ServiceTierSelectionSetter;
  reasoningLevel: ReasoningLevel;
  setReasoningLevel: ReasoningLevelSelectionSetter;
  permissionMode: PermissionMode;
  setPermissionMode: PermissionModeSelectionSetter;
  environmentSelectionValue: string;
  setEnvironmentSelectionValue: StringSelectionSetter;
  clearReuseEnvironment: ClearSelectionHandler;
  activeModel: AvailableModel | undefined;
  modelOptions: ModelPickerOption[];
  moreModelOptions: ModelPickerOption[];
  isLoadingModels: boolean;
  modelLoadFailed: boolean;
  modelLoadError: SystemExecutionOptionsModelLoadError | null;
  modelCatalogIsVerified: boolean;
  modelCatalogIsSettled: boolean;
  reasoningOptions: PickerOption<ReasoningLevel>[];
  isLoadingReasoning: boolean;
  resolveReasoningForModel: (
    model: string,
    preferredReasoningLevel: ReasoningLevel,
  ) => ModelReasoningOptions;
  declaredSessionOptions: ThreadSessionOption[];
  sessionOptionSelections: SessionOptionSelections;
  setSessionOption: (optionId: string, value: SessionOptionValue) => void;
  permissionModeOptions: PickerOption<PermissionMode>[];
  supportsPermissionModeSelection: boolean;
  permissionModeIsVerified: boolean;
  supportsServiceTier: boolean;
  serviceTierSupportByProvider: Record<string, boolean>;
  serviceTierOptions: readonly ProviderOptionDescriptor[];
  executionInputSources: TExecutionInputSources;
}

interface ResolveThreadCreationProviderRoutingArgs {
  environmentId?: string;
  environmentHostId?: string;
  environmentSelectionValue: string;
  modelCatalogScope?: ProviderModelCatalogScope;
  scope: "component-local" | "new-thread";
}

function resolveThreadCreationProviderRouting({
  environmentId,
  environmentHostId,
  environmentSelectionValue,
  modelCatalogScope,
  scope,
}: ResolveThreadCreationProviderRoutingArgs): SystemProvidersQuery {
  if (scope === "component-local") {
    if (environmentId === undefined) {
      return {};
    }
    if (
      environmentHostId !== undefined &&
      !providerModelCatalogDependsOnWorkspace(modelCatalogScope)
    ) {
      return { hostId: environmentHostId };
    }
    return { environmentId };
  }
  const parsed = parseEnvironmentValue(environmentSelectionValue);
  if (parsed?.type === "reuse" && parsed.environmentId !== null) {
    return { environmentId: parsed.environmentId };
  }
  return {};
}

const NO_MODEL_LOAD_ERROR: SystemExecutionOptionsModelLoadError | null = null;

interface ModelReasoningOptions {
  reasoningLevel: ReasoningLevel;
  reasoningOptions: PickerOption<ReasoningLevel>[];
}

type InitialReadyProviderResolution =
  | { status: "unresolved" }
  | { status: "resolved"; providerId: string | null };

const NO_PROMPT_MODEL_REASONING_OPTIONS: UsePromptModelReasoningOptions = {};

function addTouchedThreadFields(
  current: ReadonlySet<ThreadPromptField>,
  fields: readonly ThreadPromptField[],
): ReadonlySet<ThreadPromptField> {
  if (fields.every((field) => current.has(field))) return current;
  return new Set([...current, ...fields]);
}

const LEGACY_MANAGED_WORKTREE_VALUE = /^host:[^:]+:worktree$/;
const LEGACY_HOST_LOCAL_VALUE = /^host:[^:]+:local$/;

function migrateLegacyStoredEnvironmentValue(stored: string): string {
  if (LEGACY_MANAGED_WORKTREE_VALUE.test(stored)) {
    return encodeProviderValue(GIT_WORKTREE_ENVIRONMENT_PROVIDER_ID);
  }
  if (LEGACY_HOST_LOCAL_VALUE.test(stored)) {
    return encodeProviderValue(PROJECT_CHECKOUT_ENVIRONMENT_PROVIDER_ID);
  }
  return stored;
}

export function sanitizeStoredEnvironmentValue(stored: string): string {
  if (!stored) return "";
  const migrated = migrateLegacyStoredEnvironmentValue(stored);
  const parsed = parseEnvironmentValue(migrated);
  if (parsed?.type === "reuse") return "";
  return migrated;
}

interface ProviderDraftOptions {
  providerDraftKey?: string;
}

export function useThreadCreationOptions(
  options: UseComponentLocalCreationOptions & ProviderDraftOptions,
): UseThreadCreationOptionsResult<ExistingThreadExecutionInputSources>;
export function useThreadCreationOptions(
  options?: UseNewThreadCreationOptions & ProviderDraftOptions,
): UseThreadCreationOptionsResult<CreateExecutionInputSources>;
export function useThreadCreationOptions(
  options: UsePromptModelReasoningOptions & ProviderDraftOptions,
): UseThreadCreationOptionsResult<ScopedExecutionInputSources>;
export function useThreadCreationOptions(
  options?: UsePromptModelReasoningOptions & ProviderDraftOptions,
): UseThreadCreationOptionsResult<ScopedExecutionInputSources> {
  const {
    enabled = true,
    environmentId,
    environmentHostId,
    initialEnvironmentSelectionValue,
    initialModel,
    initialProviderId,
    initialPermissionMode,
    initialReasoningLevel,
    initialServiceTier,
    preferReadyProviderWhenUnset = false,
    preferenceProjectId,
    catalogProjectId,
    resolveProviderRouting,
    resetKey,
    scope = "new-thread",
    sessionOptionSelections: sessionOptionSelectionsOverride,
  } = options ?? NO_PROMPT_MODEL_REASONING_OPTIONS;
  const { setValue: setStoredProviderId, value: storedProviderId } =
    usePromptBoxProviderPreference();
  const setStoredProviderModelReasoning =
    useSetPromptBoxProviderModelReasoningPreference();
  const { setValue: setStoredPermissionMode, value: storedPermissionMode } =
    usePromptBoxPermissionModePreference();
  const {
    setValue: setStoredEnvironmentSelectionValue,
    value: storedEnvironmentSelectionValue,
  } = usePromptBoxEnvironmentPreference(preferenceProjectId);
  const [rootComposeReuseValue, setRootComposeReuseValue] =
    useRootComposeReuseEnvironment();
  const [threadSelections, setThreadSelections] =
    useState<ThreadPromptSelections>(() =>
      getInitialThreadPromptSelections({
        initialEnvironmentSelectionValue,
        initialModel,
        initialProviderId,
        initialPermissionMode,
        initialReasoningLevel,
        initialServiceTier,
      }),
    );
  const [initialReadyProvider, setInitialReadyProvider] =
    useState<InitialReadyProviderResolution>({ status: "unresolved" });
  const localProviderSelectionsRef = useRef<
    Map<string, ModelReasoningSelection>
  >(new Map());
  const localProviderServiceTiersRef = useRef<
    Map<string, ServiceTier | undefined>
  >(new Map());
  const [localProvidersUsingDefaults, setLocalProvidersUsingDefaults] =
    useState<ReadonlySet<string>>(() => new Set());
  const [touchedThreadFields, setTouchedThreadFields] = useState<
    ReadonlySet<ThreadPromptField>
  >(() => new Set());
  const [threadResetKey, setThreadResetKey] = useState(resetKey);
  const usesLocalThreadSelections = scope !== "new-thread";
  const usesStoredCreateSelections = scope === "new-thread";
  const nextThreadSelections = useMemo(
    () =>
      getInitialThreadPromptSelections({
        initialEnvironmentSelectionValue,
        initialModel,
        initialProviderId,
        initialPermissionMode,
        initialReasoningLevel,
        initialServiceTier,
      }),
    [
      initialEnvironmentSelectionValue,
      initialModel,
      initialProviderId,
      initialPermissionMode,
      initialReasoningLevel,
      initialServiceTier,
    ],
  );
  const [syncedNextThreadSelections, setSyncedNextThreadSelections] =
    useState(nextThreadSelections);
  if (usesLocalThreadSelections) {
    if (threadResetKey !== resetKey) {
      setThreadResetKey(resetKey);
      setTouchedThreadFields(new Set());
      setLocalProvidersUsingDefaults(new Set());
      setThreadSelections(nextThreadSelections);
      setSyncedNextThreadSelections(nextThreadSelections);
    } else if (syncedNextThreadSelections !== nextThreadSelections) {
      setSyncedNextThreadSelections(nextThreadSelections);
      setThreadSelections((currentSelections) =>
        syncUntouchedThreadPromptSelections({
          currentSelections,
          nextSelections: nextThreadSelections,
          touchedFields: touchedThreadFields,
        }),
      );
    }
  }
  const renderedThreadSelections = useMemo(() => {
    if (!usesLocalThreadSelections) {
      return nextThreadSelections;
    }
    if (threadResetKey !== resetKey) {
      return nextThreadSelections;
    }
    return syncUntouchedThreadPromptSelections({
      currentSelections: threadSelections,
      nextSelections: nextThreadSelections,
      touchedFields: touchedThreadFields,
    });
  }, [
    nextThreadSelections,
    resetKey,
    threadResetKey,
    threadSelections,
    touchedThreadFields,
    usesLocalThreadSelections,
  ]);

  const draftKey =
    options?.providerDraftKey ??
    (usesLocalThreadSelections ? resetKey : undefined);
  const [draftVariant, setDraftVariant] = useState<{
    key: typeof draftKey;
    id: string;
  } | null>(null);
  if (draftVariant && draftVariant.key !== draftKey) setDraftVariant(null);
  const draftProviderId =
    draftVariant?.key === draftKey ? draftVariant?.id : undefined;
  const [knownVariants, setKnownVariants] = useState(cachedProviderVariants);
  const defaultProviderId =
    storedProviderId || renderedThreadSelections.selectedProviderId;
  const normalizedDefaultProviderId =
    knownVariants.find((provider) => provider.id === defaultProviderId)
      ?.pickerParentId ?? defaultProviderId;
  const selectedProviderIdBeforeReadyFallback =
    draftProviderId ??
    (usesStoredCreateSelections
      ? normalizedDefaultProviderId
      : renderedThreadSelections.selectedProviderId);
  const selectedVariant = knownVariants.find(
    (p) => p.id === selectedProviderIdBeforeReadyFallback,
  );
  const rawPermissionMode = usesStoredCreateSelections
    ? storedPermissionMode || renderedThreadSelections.permissionMode
    : renderedThreadSelections.permissionMode;
  const rawEnvironmentSelectionValue =
    scope === "new-thread"
      ? (rootComposeReuseValue ??
        sanitizeStoredEnvironmentValue(storedEnvironmentSelectionValue))
      : renderedThreadSelections.environmentSelectionValue;

  const knownModelCatalogScope = useKnownProviderModelCatalogScope(
    selectedProviderIdBeforeReadyFallback,
  );
  const executionOptionsQueryEnabled = enabled;
  const routingSelectionKey = JSON.stringify([
    scope,
    resetKey,
    environmentId,
    rawEnvironmentSelectionValue,
    selectedProviderIdBeforeReadyFallback,
  ]);
  const [catalogRouting, setCatalogRouting] = useState(() => ({
    selectionKey: routingSelectionKey,
    routing: resolveThreadCreationProviderRouting({
      environmentId,
      environmentHostId,
      environmentSelectionValue: rawEnvironmentSelectionValue,
      modelCatalogScope: knownModelCatalogScope,
      scope,
    }),
  }));
  let defaultCatalogRouting = catalogRouting.routing;
  if (catalogRouting.selectionKey !== routingSelectionKey) {
    defaultCatalogRouting = resolveThreadCreationProviderRouting({
      environmentId,
      environmentHostId,
      environmentSelectionValue: rawEnvironmentSelectionValue,
      modelCatalogScope: knownModelCatalogScope,
      scope,
    });
    setCatalogRouting({
      selectionKey: routingSelectionKey,
      routing: defaultCatalogRouting,
    });
  }
  const serverVariant = selectedVariant?.placement === "server";
  const providerRouting = serverVariant
    ? undefined
    : resolveProviderRouting?.(rawEnvironmentSelectionValue);
  const executionOptionsRouting: ExecutionOptionsRouting = serverVariant
    ? {}
    : (providerRouting?.query ?? defaultCatalogRouting);
  const canResolveReadyProvider =
    executionOptionsQueryEnabled &&
    scope === "new-thread" &&
    preferReadyProviderWhenUnset &&
    selectedProviderIdBeforeReadyFallback.length === 0;
  const shouldResolveReadyProvider =
    canResolveReadyProvider && initialReadyProvider.status === "unresolved";
  const providerStatesQuery = useSystemProviderStates({
    enabled: shouldResolveReadyProvider,
    environmentId: executionOptionsRouting.environmentId,
    hostId: executionOptionsRouting.hostId,
    poll: false,
  });
  const queriedReadyProviderId = shouldResolveReadyProvider
    ? providerStatesQuery.data?.providers.find(
        (provider) => provider.status === "ready",
      )?.providerId
    : undefined;
  const readyProviderId =
    initialReadyProvider.status === "resolved"
      ? (initialReadyProvider.providerId ?? undefined)
      : queriedReadyProviderId;
  if (shouldResolveReadyProvider && !providerStatesQuery.isPending) {
    setInitialReadyProvider({
      status: "resolved",
      providerId: queriedReadyProviderId ?? null,
    });
  }
  const rawSelectedProviderId =
    selectedProviderIdBeforeReadyFallback ||
    knownVariants.find((p) => p.id === readyProviderId)?.pickerParentId ||
    readyProviderId ||
    "";
  const executionOptionsProviderId = executionOptionsQueryEnabled
    ? rawSelectedProviderId || undefined
    : undefined;
  const selectedProviderCatalogScope = useKnownProviderModelCatalogScope(
    rawSelectedProviderId,
  );
  const executionOptionsProjectId =
    executionOptionsRouting.projectId ??
    (catalogProjectId !== undefined &&
    executionOptionsRouting.environmentId === undefined &&
    selectedProviderCatalogScope === "workspace"
      ? catalogProjectId
      : undefined);
  const executionOptionsQuery = useSystemExecutionOptions({
    enabled: executionOptionsQueryEnabled,
    ...executionOptionsRouting,
    providerId: executionOptionsProviderId,
    projectId: executionOptionsProjectId,
  });
  const hostsQuery = useHosts();
  const systemConfig = useSystemConfig();
  const listedProviders =
    executionOptionsQuery.data?.providers ?? EMPTY_PROVIDERS;
  const nextVariants = rememberProviderVariants(knownVariants, listedProviders);
  if (nextVariants !== knownVariants) setKnownVariants(nextVariants);
  const missingVariant =
    selectedVariant && !listedProviders.some((p) => p.id === selectedVariant.id)
      ? selectedVariant
      : undefined;
  const providers = useMemo(
    () =>
      missingVariant ? [...listedProviders, missingVariant] : listedProviders,
    [listedProviders, missingVariant],
  );
  const variantUnavailable =
    selectedVariant !== undefined &&
    (executionOptionsQuery.isError ||
      (missingVariant !== undefined &&
        executionOptionsQuery.data !== undefined &&
        !executionOptionsQuery.isPlaceholderData));
  const catalog = variantUnavailable ? undefined : executionOptionsQuery.data;
  const isLoadingModels =
    executionOptionsQueryEnabled &&
    (executionOptionsQuery.isLoading ||
      (executionOptionsQuery.isPlaceholderData &&
        (executionOptionsQuery.data?.models.length ?? 0) === 0));
  const modelLoadError: SystemExecutionOptionsModelLoadError | null =
    variantUnavailable
      ? {
          providerId: selectedVariant.id,
          code: "provider_unavailable",
          detail: null,
        }
      : (executionOptionsQuery.data?.modelLoadError ?? NO_MODEL_LOAD_ERROR);
  const modelLoadFailed =
    executionOptionsQuery.isError || modelLoadError !== null;
  const modelCatalogIsVerified =
    executionOptionsQuery.data !== undefined &&
    !executionOptionsQuery.isPlaceholderData &&
    !executionOptionsQuery.isError &&
    modelLoadError === null;
  const modelCatalogIsSettled =
    !executionOptionsQueryEnabled ||
    executionOptionsQuery.isError ||
    (executionOptionsQuery.data !== undefined &&
      !executionOptionsQuery.isPlaceholderData);
  const permissionModeIsVerified =
    executionOptionsQuery.data !== undefined &&
    !executionOptionsQuery.isPlaceholderData &&
    !executionOptionsQuery.isError;

  const effectiveProviderId = useMemo(() => {
    if (
      rawSelectedProviderId &&
      providers.some((provider) => provider.id === rawSelectedProviderId)
    ) {
      return rawSelectedProviderId;
    }
    return providers.find((provider) => !provider.pickerParentId)?.id ?? "";
  }, [providers, rawSelectedProviderId]);

  const { setValue: setStoredSelectedModel, value: storedSelectedModel } =
    usePromptBoxModelPreference(effectiveProviderId);
  const { setValue: setStoredServiceTier, value: storedServiceTier } =
    usePromptBoxServiceTierPreference(effectiveProviderId);
  const { setValue: setStoredReasoningLevel, value: storedReasoningLevel } =
    usePromptBoxReasoningLevelPreference(effectiveProviderId);
  const {
    setValue: setStoredSessionOptions,
    value: storedSessionOptionSelections,
  } = usePromptBoxSessionOptionsPreference(effectiveProviderId);
  const [localSessionOptions, setLocalSessionOptions] = useState<{
    key: string;
    selections: SessionOptionSelections;
  }>({ key: "", selections: NO_SESSION_OPTION_SELECTIONS });
  const localSessionOptionsKey = `${String(resetKey ?? "")}:${effectiveProviderId}`;
  const localSessionOptionSelections =
    localSessionOptions.key === localSessionOptionsKey
      ? localSessionOptions.selections
      : NO_SESSION_OPTION_SELECTIONS;
  const requestedSessionOptionSelections =
    sessionOptionSelectionsOverride ??
    (usesStoredCreateSelections
      ? storedSessionOptionSelections
      : localSessionOptionSelections);
  const effectiveProviderMatchesInitialProvider =
    effectiveProviderId.length > 0 &&
    effectiveProviderId === renderedThreadSelections.selectedProviderId;
  const rawSelectedModel = usesStoredCreateSelections
    ? storedSelectedModel ||
      (effectiveProviderMatchesInitialProvider
        ? renderedThreadSelections.selectedModel
        : "")
    : renderedThreadSelections.selectedModel;
  const rawServiceTier = usesStoredCreateSelections
    ? storedServiceTier ||
      (effectiveProviderMatchesInitialProvider
        ? renderedThreadSelections.serviceTier
        : undefined)
    : renderedThreadSelections.serviceTier;
  const preferredReasoningLevel: ReasoningLevel | undefined =
    usesStoredCreateSelections
      ? storedReasoningLevel ||
        (effectiveProviderMatchesInitialProvider
          ? initialReasoningLevel
          : undefined)
      : localProvidersUsingDefaults.has(effectiveProviderId)
        ? undefined
        : renderedThreadSelections.reasoningLevel;

  const selectedProviderInfo = useMemo(
    () => providers.find((p) => p.id === effectiveProviderId),
    [effectiveProviderId, providers],
  );

  const providerOptions = useMemo(
    (): ProviderPickerOption[] =>
      pickerProviders(providers, effectiveProviderId).map((p) => ({
        value: p.id,
        label: p.displayName,
        icon: getProviderIconInfo("agent", p.id, p)?.icon,
        ...(p.reasoningLevels ? { reasoningLevels: p.reasoningLevels } : {}),
        ...(p.strings?.brandPrefix === undefined
          ? {}
          : { brandPrefix: p.strings.brandPrefix }),
        ...(p.strings?.planModeCopy === undefined
          ? {}
          : { planModeCopy: p.strings.planModeCopy }),
        ...(p.strings?.installUrl === undefined
          ? {}
          : { installUrl: p.strings.installUrl }),
      })),
    [providers, effectiveProviderId],
  );

  const hasMultipleProviders = providerOptions.length >= 2;

  const baseCatalogSelection = useMemo(
    () =>
      resolveModelCatalogSelection({
        models: catalog?.models ?? [],
        selectedOnlyModels: catalog?.selectedOnlyModels ?? [],
        selectedModel: rawSelectedModel,
        preferredReasoningLevel,
        sessionOptionSelections: requestedSessionOptionSelections,
        provider: selectedProviderInfo,
        catalogIsVerified: modelCatalogIsVerified,
        formatModelLabel,
      }),
    [
      catalog?.models,
      catalog?.selectedOnlyModels,
      modelCatalogIsVerified,
      preferredReasoningLevel,
      rawSelectedModel,
      requestedSessionOptionSelections,
      selectedProviderInfo,
    ],
  );

  const resolveReasoningForModel = useCallback(
    (model: string, preferred: ReasoningLevel): ModelReasoningOptions => {
      const selection = resolveModelCatalogSelection({
        models: catalog?.models ?? [],
        selectedOnlyModels: catalog?.selectedOnlyModels ?? [],
        selectedModel: model,
        preferredReasoningLevel: preferred,
        sessionOptionSelections: requestedSessionOptionSelections,
        provider: selectedProviderInfo,
        catalogIsVerified: modelCatalogIsVerified,
        formatModelLabel,
      });
      return {
        reasoningLevel: selection.reasoningLevel,
        reasoningOptions: selection.reasoningOptions,
      };
    },
    [
      catalog?.models,
      catalog?.selectedOnlyModels,
      modelCatalogIsVerified,
      requestedSessionOptionSelections,
      selectedProviderInfo,
    ],
  );

  const needsSelectedModelDiscovery =
    modelCatalogIsVerified &&
    baseCatalogSelection.activeModel?.reasoningDiscovery === "unknown";
  const selectedModelQuery = useSystemExecutionOptions({
    enabled: executionOptionsQueryEnabled && needsSelectedModelDiscovery,
    ...executionOptionsRouting,
    providerId: effectiveProviderId,
    projectId: executionOptionsProjectId,
    selectedModel: baseCatalogSelection.selectedModel || undefined,
  });
  const isLoadingReasoning =
    executionOptionsQueryEnabled &&
    needsSelectedModelDiscovery &&
    !selectedModelQuery.isError &&
    (selectedModelQuery.isPending || selectedModelQuery.isPlaceholderData);
  const selectedCatalog =
    needsSelectedModelDiscovery &&
    !selectedModelQuery.isPlaceholderData &&
    selectedModelQuery.data?.modelLoadError === null
      ? selectedModelQuery.data
      : catalog;

  const activeProviderCapabilities = selectedProviderInfo?.capabilities;
  const selectedProviderComposerActions =
    selectedProviderInfo?.composerActions ?? EMPTY_COMPOSER_ACTIONS;

  const allowFastServiceTier =
    systemConfig.data?.generalSettings?.allowFastServiceTier ?? true;
  const supportsServiceTier =
    allowFastServiceTier &&
    (activeProviderCapabilities?.supportsServiceTier ?? false);
  const permissionModes: readonly PermissionMode[] =
    activeProviderCapabilities?.permissionModes ??
    DEFAULT_SUPPORTED_PERMISSION_MODES;
  const supportsPermissionModeSelection = permissionModes.length > 1;
  const routedHostCeiling = useMemo(() => {
    const hosts = hostsQuery.data;
    if (!hosts) return null;
    if (
      executionOptionsRouting.hostId === undefined &&
      executionOptionsRouting.projectId !== undefined
    ) {
      return null;
    }
    const routedHostId =
      executionOptionsRouting.hostId ??
      selectPrimaryHost(hosts, systemConfig.data?.primaryHostId ?? null)?.id ??
      null;
    if (routedHostId === null) return null;
    return (
      hosts.find((host) => host.id === routedHostId)?.maxPermissionMode ?? null
    );
  }, [
    executionOptionsRouting.hostId,
    executionOptionsRouting.projectId,
    hostsQuery.data,
    systemConfig.data?.primaryHostId,
  ]);
  const routedCeiling = executionOptionsQuery.isPlaceholderData
    ? undefined
    : catalog?.permissionCeiling;
  const permissionCeiling: PermissionMode = serverVariant
    ? (routedCeiling ?? "full")
    : providerRouting?.newMachine
      ? "full"
      : (routedCeiling ?? routedHostCeiling ?? "full");
  const allowedPermissionModes = useMemo(
    () =>
      permissionModes.filter(
        (mode) =>
          permissionModeRank(mode) <= permissionModeRank(permissionCeiling),
      ),
    [permissionCeiling, permissionModes],
  );
  const permissionModeOptions = useMemo(
    () =>
      PERMISSION_MODE_OPTIONS.filter((option) =>
        permissionModes.includes(option.value),
      ).map((option) =>
        permissionModeRank(option.value) > permissionModeRank(permissionCeiling)
          ? {
              ...option,
              disabled: true,
              disabledReason: PERMISSION_CEILING_REASON,
            }
          : option,
      ),
    [permissionCeiling, permissionModes],
  );

  const serviceTierSupportByProvider = useMemo(() => {
    const supportByProvider: Record<string, boolean> = {};
    for (const provider of providers) {
      supportByProvider[provider.id] =
        allowFastServiceTier && provider.capabilities.supportsServiceTier;
    }
    return supportByProvider;
  }, [allowFastServiceTier, providers]);

  const {
    selectedModel,
    activeModel,
    modelOptions,
    moreModelOptions,
    reasoningLevel,
    reasoningOptions,
    declaredSessionOptions,
    sessionOptionSelections,
    isUnavailableModelRecovery,
    isSessionOptionModelSwitch,
  } = useMemo(
    () =>
      selectedCatalog === catalog
        ? baseCatalogSelection
        : resolveModelCatalogSelection({
            models: selectedCatalog?.models ?? [],
            selectedOnlyModels: selectedCatalog?.selectedOnlyModels ?? [],
            selectedModel: rawSelectedModel,
            preferredReasoningLevel,
            sessionOptionSelections: requestedSessionOptionSelections,
            provider: selectedProviderInfo,
            catalogIsVerified: modelCatalogIsVerified,
            formatModelLabel,
          }),
    [
      baseCatalogSelection,
      catalog,
      selectedCatalog,
      modelCatalogIsVerified,
      preferredReasoningLevel,
      rawSelectedModel,
      requestedSessionOptionSelections,
      selectedProviderInfo,
    ],
  );
  const setSessionOption = useCallback(
    (optionId: string, value: SessionOptionValue) => {
      if (usesStoredCreateSelections) {
        setStoredSessionOptions({
          ...storedSessionOptionSelections,
          [optionId]: value,
        });
        return;
      }
      setLocalSessionOptions({
        key: localSessionOptionsKey,
        selections: { ...localSessionOptionSelections, [optionId]: value },
      });
    },
    [
      localSessionOptionSelections,
      localSessionOptionsKey,
      setStoredSessionOptions,
      storedSessionOptionSelections,
      usesStoredCreateSelections,
    ],
  );
  const serviceTierOptions = useMemo(
    () =>
      allowFastServiceTier
        ? resolveServiceTierOptions({
            provider: selectedProviderInfo,
            model: activeModel,
          })
        : EMPTY_SERVICE_TIER_OPTIONS,
    [activeModel, allowFastServiceTier, selectedProviderInfo],
  );
  const serviceTier = useMemo(() => {
    if (!activeProviderCapabilities?.supportsServiceTier) {
      return undefined;
    }
    if (serviceTierOptions.length === 0) {
      return DEFAULT_SERVICE_TIER;
    }
    return rawServiceTier === undefined
      ? undefined
      : reconcileServiceTier(rawServiceTier, serviceTierOptions);
  }, [
    activeProviderCapabilities?.supportsServiceTier,
    rawServiceTier,
    serviceTierOptions,
  ]);

  const permissionMode = resolvePermissionModeSelection({
    rawPermissionMode,
    permissionModes:
      allowedPermissionModes.length > 0
        ? allowedPermissionModes
        : permissionModes,
  });
  const environmentSelectionValue = rawEnvironmentSelectionValue;
  const touchedFieldsPendingReset =
    usesLocalThreadSelections && threadResetKey !== resetKey;
  const fellBackFromUnofferedProvider =
    rawSelectedProviderId.length > 0 &&
    effectiveProviderId.length > 0 &&
    effectiveProviderId !== rawSelectedProviderId;
  const effectiveInitialProviderSource: ExecutionInputFieldSource | undefined =
    fellBackFromUnofferedProvider ||
    (canResolveReadyProvider &&
      readyProviderId !== undefined &&
      effectiveProviderId === readyProviderId)
      ? "client-preference"
      : undefined;
  const executionInputSources = useMemo(
    () =>
      buildExecutionInputSources({
        effectiveValues: {
          selectedProviderId: effectiveProviderId,
          selectedModel,
          serviceTier,
          reasoningLevel,
          permissionMode,
        },
        forceExplicitModel:
          isUnavailableModelRecovery || isSessionOptionModelSwitch,
        initialProviderSource: effectiveInitialProviderSource,
        scope,
        storedValues: {
          selectedProviderId: storedProviderId,
          selectedModel: storedSelectedModel,
          serviceTier: storedServiceTier,
          reasoningLevel: storedReasoningLevel,
          permissionMode: storedPermissionMode,
        },
        touchedFields: touchedFieldsPendingReset
          ? new Set<ThreadPromptField>()
          : touchedThreadFields,
      }),
    [
      effectiveProviderId,
      effectiveInitialProviderSource,
      isSessionOptionModelSwitch,
      isUnavailableModelRecovery,
      permissionMode,
      reasoningLevel,
      scope,
      selectedModel,
      serviceTier,
      storedPermissionMode,
      storedProviderId,
      storedReasoningLevel,
      storedSelectedModel,
      storedServiceTier,
      touchedFieldsPendingReset,
      touchedThreadFields,
    ],
  );

  const localProviderMemoryResetKeyRef = useRef(resetKey);
  useLayoutEffect(() => {
    if (!usesLocalThreadSelections) return;
    if (localProviderMemoryResetKeyRef.current === resetKey) return;
    localProviderMemoryResetKeyRef.current = resetKey;
    localProviderSelectionsRef.current = new Map();
    localProviderServiceTiersRef.current = new Map();
  }, [resetKey, usesLocalThreadSelections]);

  const selectVariant = useCallback(
    (id: string) => {
      const isVariant = knownVariants.some((provider) => provider.id === id);
      const returningToParent =
        usesStoredCreateSelections && selectedVariant?.pickerParentId === id;
      setDraftVariant(
        isVariant || (returningToParent && normalizedDefaultProviderId !== id)
          ? { key: draftKey, id }
          : null,
      );
      return isVariant || returningToParent;
    },
    [
      knownVariants,
      draftKey,
      usesStoredCreateSelections,
      selectedVariant,
      normalizedDefaultProviderId,
    ],
  );
  const setSelectedProviderId = useCallback(
    (value: string) => {
      setTouchedThreadFields((current) =>
        addTouchedThreadFields(current, ["selectedProviderId"]),
      );
      const draftOnly = selectVariant(value);
      if (usesStoredCreateSelections) {
        if (effectiveProviderId.length > 0) {
          setStoredSelectedModel(selectedModel);
          setStoredReasoningLevel(reasoningLevel);
        }
        if (!draftOnly) setStoredProviderId(value);
        return;
      }
      setTouchedThreadFields((current) =>
        addTouchedThreadFields(current, [
          "selectedModel",
          "reasoningLevel",
          "serviceTier",
        ]),
      );
      if (effectiveProviderId.length > 0) {
        localProviderSelectionsRef.current.set(effectiveProviderId, {
          model: selectedModel,
          reasoningLevel,
        });
        localProviderServiceTiersRef.current.set(
          effectiveProviderId,
          rawServiceTier,
        );
      }
      const rememberedSelection = localProviderSelectionsRef.current.get(value);
      const rememberedServiceTier =
        localProviderServiceTiersRef.current.get(value);
      setLocalProvidersUsingDefaults((current) => {
        const next = new Set(current);
        if (rememberedSelection) {
          next.delete(value);
        } else {
          next.add(value);
        }
        return next;
      });
      setThreadSelections((currentSelections) => ({
        ...currentSelections,
        selectedProviderId: value,
        selectedModel: rememberedSelection?.model ?? "",
        serviceTier: rememberedServiceTier,
        reasoningLevel:
          rememberedSelection?.reasoningLevel ??
          currentSelections.reasoningLevel,
      }));
    },
    [
      effectiveProviderId,
      rawServiceTier,
      reasoningLevel,
      selectedModel,
      setStoredReasoningLevel,
      setStoredSelectedModel,
      setStoredProviderId,
      selectVariant,
      usesStoredCreateSelections,
    ],
  );

  const resetProviderVariant = useCallback(() => {
    if (!selectedVariant?.pickerParentId) return;
    if (usesStoredCreateSelections) {
      setDraftVariant((current) => (current === draftVariant ? null : current));
    } else {
      setSelectedProviderId(selectedVariant.pickerParentId);
    }
  }, [
    draftVariant,
    selectedVariant,
    setSelectedProviderId,
    usesStoredCreateSelections,
  ]);

  const setProviderModelReasoning = useCallback(
    ({
      providerId,
      model,
      reasoningLevel: nextReasoningLevel,
    }: ProviderModelReasoningSelection) => {
      setTouchedThreadFields((current) =>
        addTouchedThreadFields(current, [
          "selectedProviderId",
          "selectedModel",
          "reasoningLevel",
        ]),
      );
      const draftOnly = selectVariant(providerId);
      if (usesStoredCreateSelections) {
        if (
          effectiveProviderId.length > 0 &&
          effectiveProviderId !== providerId
        ) {
          setStoredSelectedModel(selectedModel);
          setStoredReasoningLevel(reasoningLevel);
        }
        setStoredProviderModelReasoning({
          providerId,
          model,
          reasoningLevel: nextReasoningLevel,
        });
        if (!draftOnly) setStoredProviderId(providerId);
        return;
      }
      const switchesProvider =
        effectiveProviderId.length > 0 && effectiveProviderId !== providerId;
      if (switchesProvider) {
        setTouchedThreadFields((current) =>
          addTouchedThreadFields(current, ["serviceTier"]),
        );
        localProviderSelectionsRef.current.set(effectiveProviderId, {
          model: selectedModel,
          reasoningLevel,
        });
        localProviderServiceTiersRef.current.set(
          effectiveProviderId,
          rawServiceTier,
        );
      }
      const serviceTierSelection = switchesProvider
        ? { serviceTier: localProviderServiceTiersRef.current.get(providerId) }
        : {};
      localProviderSelectionsRef.current.set(providerId, {
        model,
        reasoningLevel: nextReasoningLevel,
      });
      setLocalProvidersUsingDefaults((current) => {
        if (!current.has(providerId)) return current;
        const next = new Set(current);
        next.delete(providerId);
        return next;
      });
      setThreadSelections((currentSelections) => ({
        ...currentSelections,
        selectedProviderId: providerId,
        selectedModel: model,
        ...serviceTierSelection,
        reasoningLevel: nextReasoningLevel,
      }));
    },
    [
      effectiveProviderId,
      rawServiceTier,
      reasoningLevel,
      selectedModel,
      setStoredProviderId,
      selectVariant,
      setStoredProviderModelReasoning,
      setStoredReasoningLevel,
      setStoredSelectedModel,
      usesStoredCreateSelections,
    ],
  );

  const catalogModels = catalog?.models;
  const catalogSelectedOnlyModels = catalog?.selectedOnlyModels;
  const setSelectedModel = useCallback(
    (value: string) => {
      setTouchedThreadFields((current) =>
        addTouchedThreadFields(current, ["selectedModel"]),
      );
      const nextModel =
        catalogModels?.find((model) => model.model === value) ??
        catalogSelectedOnlyModels?.find((model) => model.model === value);
      const nextReasoningLevel = resolveModelReasoningLevel(
        nextModel,
        reasoningLevel,
      );
      if (usesStoredCreateSelections) {
        setStoredProviderModelReasoning({
          providerId: effectiveProviderId,
          model: value,
          reasoningLevel: nextReasoningLevel,
        });
        return;
      }
      setLocalProvidersUsingDefaults((current) => {
        if (!current.has(effectiveProviderId)) return current;
        const next = new Set(current);
        next.delete(effectiveProviderId);
        return next;
      });
      localProviderSelectionsRef.current.set(effectiveProviderId, {
        model: value,
        reasoningLevel: nextReasoningLevel,
      });
      setThreadSelections((currentSelections) => ({
        ...currentSelections,
        selectedModel: value,
        reasoningLevel: nextReasoningLevel,
      }));
    },
    [
      catalogModels,
      catalogSelectedOnlyModels,
      effectiveProviderId,
      reasoningLevel,
      setStoredProviderModelReasoning,
      usesStoredCreateSelections,
    ],
  );
  const setServiceTier = useCallback(
    (value: ServiceTier | undefined) => {
      setTouchedThreadFields((current) =>
        addTouchedThreadFields(current, ["serviceTier"]),
      );
      if (usesStoredCreateSelections) {
        setStoredServiceTier(value ?? "");
        return;
      }
      setThreadSelections((currentSelections) =>
        updateThreadPromptSelections({
          currentSelections,
          field: "serviceTier",
          value,
        }),
      );
    },
    [setStoredServiceTier, usesStoredCreateSelections],
  );
  const setReasoningLevel = useCallback(
    (value: ReasoningLevel) => {
      setTouchedThreadFields((current) =>
        addTouchedThreadFields(current, ["reasoningLevel"]),
      );
      if (usesStoredCreateSelections) {
        setStoredReasoningLevel(value);
        return;
      }
      setLocalProvidersUsingDefaults((current) => {
        if (!current.has(effectiveProviderId)) return current;
        const next = new Set(current);
        next.delete(effectiveProviderId);
        return next;
      });
      localProviderSelectionsRef.current.set(effectiveProviderId, {
        model: selectedModel,
        reasoningLevel: value,
      });
      setThreadSelections((currentSelections) =>
        updateThreadPromptSelections({
          currentSelections,
          field: "reasoningLevel",
          value,
        }),
      );
    },
    [
      effectiveProviderId,
      selectedModel,
      setStoredReasoningLevel,
      usesStoredCreateSelections,
    ],
  );
  const setPermissionMode = useCallback(
    (value: PermissionMode) => {
      setTouchedThreadFields((current) =>
        addTouchedThreadFields(current, ["permissionMode"]),
      );
      if (usesStoredCreateSelections) {
        setStoredPermissionMode(value);
        return;
      }
      setThreadSelections((currentSelections) =>
        updateThreadPromptSelections({
          currentSelections,
          field: "permissionMode",
          value,
        }),
      );
    },
    [setStoredPermissionMode, usesStoredCreateSelections],
  );
  const setEnvironmentSelectionValue = useCallback(
    (value: string) => {
      if (scope === "new-thread") {
        const parsed = parseEnvironmentValue(value);
        if (parsed?.type === "reuse") {
          setRootComposeReuseValue(value);
          return;
        }
        setRootComposeReuseValue(null);
        setStoredEnvironmentSelectionValue(value);
        return;
      }
      setTouchedThreadFields((current) =>
        addTouchedThreadFields(current, ["environmentSelectionValue"]),
      );
      setThreadSelections((currentSelections) =>
        updateThreadPromptSelections({
          currentSelections,
          field: "environmentSelectionValue",
          value,
        }),
      );
    },
    [scope, setRootComposeReuseValue, setStoredEnvironmentSelectionValue],
  );
  const clearReuseEnvironment = useCallback(() => {
    if (scope !== "new-thread") return;
    setRootComposeReuseValue(null);
  }, [scope, setRootComposeReuseValue]);

  return {
    executionOptionsRouting,
    selectedProviderId: effectiveProviderId,
    setSelectedProviderId,
    resetProviderVariant,
    setProviderModelReasoning,
    providers,
    providerOptions,
    hasMultipleProviders,
    selectedProviderDisplayName:
      selectedProviderInfo?.displayName ?? effectiveProviderId,
    selectedProviderComposerActions,
    selectedModel,
    setSelectedModel,
    serviceTier,
    setServiceTier,
    reasoningLevel,
    setReasoningLevel,
    permissionMode,
    setPermissionMode,
    environmentSelectionValue,
    setEnvironmentSelectionValue,
    clearReuseEnvironment,
    activeModel,
    modelOptions,
    moreModelOptions,
    isLoadingModels,
    modelLoadFailed,
    modelLoadError,
    modelCatalogIsVerified,
    modelCatalogIsSettled,
    reasoningOptions,
    isLoadingReasoning,
    resolveReasoningForModel,
    declaredSessionOptions,
    sessionOptionSelections,
    setSessionOption,
    permissionModeOptions,
    supportsPermissionModeSelection,
    permissionModeIsVerified,
    supportsServiceTier,
    serviceTierSupportByProvider,
    serviceTierOptions,
    executionInputSources,
  };
}
