import { useThreads } from "@/hooks/queries/thread-queries";
import { createCoreComposerActions } from "@/lib/plugin-composer-handle";
import {
  addUploadedAttachment,
  readPendingAttachmentUploads,
  usePendingAttachmentUploads,
} from "./usePendingAttachmentUploads";
import {
  useInitialPromptDraft,
  type InitialPromptSeed,
} from "./mentions/initial-prompt-draft";
import { ProviderRequirementBanner } from "./banner/ProviderRequirementBanner";
import {
  findServerPlacedProvider,
  resolveServerPlacedSignInPrompt,
  SERVER_PLACED_NO_PROJECT_ICON,
  SERVER_PLACED_NO_PROJECT_LABEL,
  SERVER_PLACED_THREAD_ENVIRONMENT,
} from "./server-placed-provider";
import { Button } from "@bb/shared-ui/button";
import { recordTelemetryEvent } from "@/components/onboarding/onboarding-telemetry";
import { operationFailureReason } from "@/components/onboarding/operation-failure-reason";
import { getSettingsTargetPath } from "@/components/settings/settings-sections";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { useNavigate } from "react-router-dom";
import { useImmediateRouteNavigate } from "@/components/ui/app-route-anchor";
import {
  findLocalPathProjectSourceForHost,
  PERSONAL_PROJECT_ID,
  type EnvironmentMachineSelection,
  type Host,
  type JsonValue,
  type PermissionMode,
  type ProjectExecutionDefaults,
  type ReasoningLevel,
  type ServiceTier,
} from "@bb/domain";
import type {
  ExperimentalComposerSelection,
  NewThreadRequest,
  PluginEnvironmentProviderInputsChange,
} from "@get-bb/plugin-sdk";
import type {
  CreateThreadEnvironmentArgs,
  CreateExecutionInputSources,
  SidebarBootstrapResponse,
  SystemEnvironmentProvider,
  SystemExecutionOptionsModelLoadError,
  RecordTelemetryEventRequest,
} from "@bb/server-contract";
import type { ProjectSelectorCreateProjectConfig } from "@/components/pickers/ProjectSelector";
import {
  encodeReuseValue,
  encodeProviderValue,
  parseEnvironmentValue,
  REUSE_VALUE_WITHOUT_ENVIRONMENT,
} from "@/components/pickers/environment-picker-value";
import { providerInputsControlRequired } from "@/components/pickers/environment-provider-inputs";
import { useMachineProviderInputs } from "@/components/pickers/machine-provider-inputs";
import { formatModelLoadErrorText } from "@/components/pickers/model-load-error-message";
import {
  buildSessionOptionMenuSections,
  declaredSessionOptionViews,
  SessionOptionsMenu,
  splitSessionOptionsByPlacement,
  type SessionOptionChoices,
} from "@/components/pickers/SessionOptionsMenu";
import {
  NewThreadPromptBox,
  type NewThreadPromptBoxProps,
} from "@/components/promptbox/NewThreadPromptBox";
import { buildProviderPromptActionProps } from "@bb/client-core";
import type { PromptMentionLinkResolver } from "@bb/client-core";
import {
  type ComposerDraftStore,
  type PluginComposerHost,
  useComposerDraftSelector,
  useComposerHostSelection,
} from "@/components/plugin/plugin-composer-host";
import type { ComposerSubmitExtras } from "@get-bb/plugin-sdk/internal/composer-handle";
import {
  readExecutionSelection,
  resolveComposerSelectionDeadline,
  useCommittedComposerState,
  waitForSettledComposerState,
  waitUntilComposerStateSettled,
  type CommittedComposerState,
  type CommittedComposerStateController,
} from "@/components/promptbox/composer-selection-settle";
import { newThreadEnvironmentArgsToSeed } from "@/components/plugin/new-thread-environment-seed";
import { PluginSlotMount } from "@/components/plugin/PluginSlotMount";
import { usePluginSlotKind } from "@/lib/plugin-slots";
import { useUploadPromptAttachment } from "@/hooks/mutations/project-mutations";
import { useSystemEnvironmentProviders } from "@/hooks/queries/environment-provider-queries";
import { useSystemMachineProviders } from "@/hooks/queries/machine-provider-queries";
import { usePluginShellSummary } from "@/hooks/queries/plugin-shell-summary-queries";
import {
  selectHosts,
  selectPrimaryHost,
  useHosts,
} from "@/hooks/queries/host-queries";
import { useProjectDefaultExecutionOptions } from "@/hooks/queries/project-default-execution-options-query";
import {
  stripProjectThreads,
  useProjectPromptHistory,
  type SidebarProject,
} from "@/hooks/queries/project-queries";
import { useSidebarNavigation } from "@/hooks/queries/sidebar-navigation-query";
import { useSystemConfig } from "@/hooks/queries/system-queries";
import type { CommandSuggestionSource } from "@/hooks/useCommandSuggestions";
import {
  sendPromptDraft,
  usePromptDraftController,
  usePromptDraftInputEmpty,
  type PromptDraftController,
  type PromptDraftScope,
} from "@/hooks/usePromptDraftStorage";
import {
  usePromptMentionTriggers,
  type PromptMentionSource,
} from "@/hooks/usePromptMentions";
import {
  useApplyPromptBoxProjectDefaults,
  usePromptBoxMachinePreference,
} from "@/hooks/thread-creation-options/persisted-selection-fields";
import type { ProviderRouting } from "@/hooks/thread-creation-options/selection-state";
import { useThreadCreationOptions } from "@/hooks/useThreadCreationOptions";
import { useComposerTextEffects } from "@/lib/composer-text-effects";
import { getMutationErrorMessage } from "@/lib/mutation-errors";
import { promptHistoryEntriesToDrafts } from "@/lib/prompt-history";
import { usePromptHistoryEnabled } from "@/hooks/usePromptHistoryEnabled";
import {
  arePromptDraftStatesEqual,
  getProjectStoredPromptAttachmentPaths,
  isPromptDraftEmpty,
  promptDraftToInput,
  type PromptDraftAttachment,
  type PromptDraftState,
} from "@bb/client-core";
import {
  getProjectComposeRoutePath,
  isProjectlessProjectId,
} from "@/lib/route-paths";
import { sdk } from "@/lib/sdk";
import {
  buildReuseThreadOptions,
  resolveHostEnvironmentProvider,
  resolveNewThreadHostEnvironmentProvider,
  resolveRootComposeEffectiveEnvironmentValue,
  type SelectedReuseEnvironment,
} from "@/views/root-compose-environment-selection";
import { useEnvironment } from "@/hooks/queries/environment-queries";
import { resolveRootComposeThreadEnvironment } from "@/views/root-compose-thread-environment";
import {
  MACHINE_SERVER_ACCESS_TITLE,
  machineServerAccessBlockedReason,
} from "@/components/machines/machine-server-access";
import { openThread } from "@/lib/split-layout/openThread";

type NewThreadComposerSelectionScope = "new-thread" | "component-local";

export interface NewThreadComposerSeed {
  providerId?: string;
  model?: string;
  reasoningLevel?: ReasoningLevel;
  serviceTier?: ServiceTier;
  permissionMode?: PermissionMode;
  environment?: NewThreadRequest["environment"];
  initialPrompt?: InitialPromptSeed;
}

interface NewThreadComposerLocks {
  project?: boolean;
  provider?: boolean;
  environment?: boolean;
}

type ProjectChangeOutcome = "changed" | "unchanged" | "refused";

interface NewThreadComposerSelectionState extends CommittedComposerState {
  requestedProjectId: string;
  projectId: string;
  selectedProviderId: string;
  selectedThreadModel: string;
  reasoningLevel: ReasoningLevel;
  serviceTier: ServiceTier | undefined;
  supportsServiceTier: boolean;
  permissionMode: PermissionMode;
  submissionEnvironment: NewThreadRequest["environment"] | null;
  providerIds: readonly string[];
  changeProject: (nextProjectId: string) => Promise<ProjectChangeOutcome>;
  changeEnvironment: (
    value: string,
    providerMachine: EnvironmentMachineSelection | null,
  ) => void;
  changeProvider: (providerId: string) => void;
  changeModel: (model: string) => void;
  changeReasoning: (level: ReasoningLevel) => void;
  changeServiceTier: (tier: ServiceTier | undefined) => void;
  changePermissionMode: (mode: PermissionMode) => void;
}

const NO_SESSION_OPTION_CHOICES: SessionOptionChoices = {};

function readNewThreadComposerSelection(
  state: NewThreadComposerSelectionState,
): ExperimentalComposerSelection {
  return {
    projectId: state.projectId,
    ...(state.submissionEnvironment === null
      ? {}
      : { environment: state.submissionEnvironment }),
    ...readExecutionSelection(state),
  };
}

interface NewThreadComposerPromptOptions {
  id?: string;
  placeholder?: string;
  autoFocus?: boolean;
  banner?: ReactNode;
  blocker?: NewThreadBlocker;
  resolveMentionLink?: PromptMentionLinkResolver;
  pluginComposerHost?: PluginComposerHost;
  textEffects?: NewThreadPromptBoxProps["textEffects"];
  allowNoProject?: boolean;
  createProject?: ProjectSelectorCreateProjectConfig;
  onRequestMachineSetup?: (host: Host) => void;
  locks?: NewThreadComposerLocks;
  mentionMenuPlacement: NewThreadPromptBoxProps["mentionMenuPlacement"];
}

type ParsedEnvironment = ReturnType<typeof parseEnvironmentValue>;

export interface NewThreadComposerState {
  projectId: string;
  isProjectless: boolean;
  projects: readonly SidebarProject[] | undefined;
  sidebarNavigation: SidebarBootstrapResponse | undefined;
  sidebarNavigationError: boolean;
  currentProject: SidebarProject | undefined;
  projectSources: SidebarProject["sources"];
  connectedHostIds: ReadonlySet<string>;
  primaryHostId: string | null;
  parsedEnvironment: ParsedEnvironment;
  projectHostId: string | null;
  panelThreadId: string | null;
  selectedProviderId: string;
  promptDraft: PromptDraftController;
  focusPromptBox: () => void;
  pluginComposerHost: PluginComposerHost;
  textEffects: NewThreadPromptBoxProps["textEffects"];
  isSubmitting: boolean;
  seedEnvironmentSelectionValue: (value: string) => void;
  hostSelectionReady: boolean;
  selectHostForNewEnvironment: (hostId: string) => void;
  setEnvironmentSelectionValue: (
    value: string,
    providerHostId?: string | null,
  ) => void;
  setProviderModelReasoning: (selection: {
    providerId: string;
    model: string;
    reasoningLevel: ReasoningLevel;
  }) => void;
  setPermissionMode: (value: PermissionMode) => void;
  setServiceTier: (value: ServiceTier | undefined) => void;
  renderPromptBox: (options: NewThreadComposerPromptOptions) => ReactNode;
}

export function resolveSubmittedExecutionSources(
  environment: NewThreadRequest["environment"],
  sources: CreateExecutionInputSources,
): CreateExecutionInputSources {
  return environment.type === "provider" &&
    environment.machine?.type !== "existing"
    ? { ...sources, model: "explicit" }
    : sources;
}

export interface NewThreadComposerProps {
  projectId: string | null;
  onProjectChange: (projectId: string) => void | Promise<void>;
  draftStorage: PromptDraftScope;
  selectionScope: NewThreadComposerSelectionScope;
  seed?: NewThreadComposerSeed;
  resetKey?: string | number | null;
  preferReadyProviderWhenUnset?: boolean;
  onSubmit: (request: NewThreadRequest) => void | Promise<void>;
  focusRequest?: number;
  children: (state: NewThreadComposerState) => ReactNode;
}

function NewThreadComposerStateRenderer({
  render,
  state,
}: {
  render: NewThreadComposerProps["children"];
  state: NewThreadComposerState;
}) {
  return render(state);
}

type LiveDraftNewThreadPromptBoxProps = Omit<
  NewThreadPromptBoxProps,
  "draft"
> & {
  promptDraft: PromptDraftController;
  blockerReason: NewThreadBlockerReason | null;
};

const selectHasDraft = (draft: PromptDraftState) => !isPromptDraftEmpty(draft);

function LiveDraftNewThreadPromptBox({
  promptDraft,
  blockerReason,
  ...promptBoxProps
}: LiveDraftNewThreadPromptBoxProps) {
  const draft = useMemo<ComposerDraftStore>(
    () => ({
      getCurrent: promptDraft.getCurrent,
      subscribeDraft: promptDraft.subscribe,
      setDraft: promptDraft.setDraft,
    }),
    [promptDraft],
  );
  const hasDraft = useComposerDraftSelector(draft, selectHasDraft);
  const reportedBlockers = useRef(new Set<NewThreadBlockerReason>());
  useEffect(() => {
    if (!hasDraft || blockerReason === null) return;
    if (reportedBlockers.current.has(blockerReason)) return;
    reportedBlockers.current.add(blockerReason);
    recordTelemetryEvent({
      name: "new_thread_blocker",
      properties: { reason: blockerReason },
    });
  }, [blockerReason, hasDraft]);
  return <NewThreadPromptBox {...promptBoxProps} draft={draft} />;
}

type ProjectDefaultsState =
  | { status: "pending" }
  | { status: "error" }
  | { status: "resolved"; defaults: ProjectExecutionDefaults | null };

export interface ResolveNewThreadSubmitDisabledReasonArgs {
  environmentProviderInputsBlocker: string | null;
  environmentSetupRequiredReason: string | null;
  isCopyingAttachments: boolean;
  isLoadingModels: boolean;
  isSubmitting: boolean;
  isUploading: boolean;
  modelLoadError: SystemExecutionOptionsModelLoadError | null;
  signInRequiredMessage?: string | null;
  projectDefaultsStatus: ProjectDefaultsState["status"];
  projectDefaultsUnavailable: boolean;
  promptInputEmpty: boolean;
  providerDisplayName: string;
  selectedProviderId: string;
  selectedThreadModel: string;
  submissionEnvironmentUnavailable: boolean;
}

export type NewThreadBlockerReason = Extract<
  RecordTelemetryEventRequest,
  { name: "new_thread_blocker" }
>["properties"]["reason"];

export interface NewThreadBlocker {
  message: string;
  reason: NewThreadBlockerReason | null;
}

export function resolveNewThreadSubmitDisabledReason(
  args: ResolveNewThreadSubmitDisabledReasonArgs,
): string | null {
  return resolveNewThreadBlocker(args)?.message ?? null;
}

export function resolveNewThreadBlocker({
  environmentProviderInputsBlocker,
  environmentSetupRequiredReason,
  isCopyingAttachments,
  isLoadingModels,
  isSubmitting,
  isUploading,
  modelLoadError,
  signInRequiredMessage = null,
  projectDefaultsStatus,
  projectDefaultsUnavailable,
  promptInputEmpty,
  providerDisplayName,
  selectedProviderId,
  selectedThreadModel,
  submissionEnvironmentUnavailable,
}: ResolveNewThreadSubmitDisabledReasonArgs): NewThreadBlocker | null {
  const pending = (message: string) => ({ message, reason: null });
  if (isSubmitting) return pending("Starting thread...");
  if (isCopyingAttachments) {
    return pending("Moving attachments to the selected project...");
  }
  if (isUploading) return pending("Uploading attachments...");
  if (projectDefaultsUnavailable) {
    return projectDefaultsStatus === "error"
      ? {
          message: "Could not load the project's execution defaults.",
          reason: "project_setup",
        }
      : pending("Loading the project's execution defaults...");
  }
  if (!selectedProviderId) {
    return { message: "Select a provider.", reason: "provider_selection" };
  }
  if (isLoadingModels) {
    return pending("Loading models from the selected machine...");
  }

  const fatalModelLoadError =
    modelLoadError?.code === "provider_unavailable" ||
    modelLoadError?.code === "missing_executable" ||
    modelLoadError?.code === "auth_required";
  if (modelLoadError && (fatalModelLoadError || !selectedThreadModel)) {
    return {
      message: formatModelLoadErrorText({
        error: modelLoadError,
        providerLabel: providerDisplayName || selectedProviderId,
      }),
      reason:
        modelLoadError.code === "missing_executable"
          ? "agent_missing"
          : modelLoadError.code === "auth_required"
            ? "sign_in"
            : "model_unavailable",
    };
  }
  if (signInRequiredMessage !== null) {
    return { message: signInRequiredMessage, reason: "sign_in" };
  }
  if (!selectedThreadModel) {
    return { message: "Select a model.", reason: "model_selection" };
  }
  const setupMessage =
    environmentSetupRequiredReason ||
    environmentProviderInputsBlocker ||
    (submissionEnvironmentUnavailable ? "Select an environment." : null);
  if (setupMessage) return { message: setupMessage, reason: "project_setup" };
  if (promptInputEmpty) return pending("Enter a prompt or attach a file.");
  return null;
}

export function resolveNewThreadProjectDefaultsState({
  cachedDefaults,
  projectFound,
  queryData,
  queryIsError,
  queryIsPlaceholderData,
  queryIsSuccess,
}: {
  cachedDefaults: ProjectExecutionDefaults | null | undefined;
  projectFound: boolean;
  queryData: ProjectExecutionDefaults | null | undefined;
  queryIsError: boolean;
  queryIsPlaceholderData: boolean;
  queryIsSuccess: boolean;
}): ProjectDefaultsState {
  if (cachedDefaults !== null && cachedDefaults !== undefined) {
    return { status: "resolved", defaults: cachedDefaults };
  }
  if (!projectFound) return { status: "pending" };
  if (queryIsSuccess && !queryIsPlaceholderData) {
    return { status: "resolved", defaults: queryData ?? null };
  }
  return queryIsError ? { status: "error" } : { status: "pending" };
}

function mergeMissingPromptDraftAttachments(
  currentAttachments: readonly PromptDraftAttachment[],
  preservedAttachments: readonly PromptDraftAttachment[],
): PromptDraftAttachment[] | null {
  const existingPaths = new Set(
    currentAttachments.map((attachment) => attachment.path),
  );
  const missingAttachments = preservedAttachments.filter(
    (attachment) => !existingPaths.has(attachment.path),
  );
  return missingAttachments.length === 0
    ? null
    : [...currentAttachments, ...missingAttachments];
}

export function restorePromptDraftAfterOptionChange({
  currentDraft,
  preservedDraft,
}: {
  currentDraft: PromptDraftState;
  preservedDraft: PromptDraftState | null;
}): PromptDraftState | null {
  if (
    preservedDraft === null ||
    arePromptDraftStatesEqual(currentDraft, preservedDraft)
  ) {
    return null;
  }

  let restoredDraft = currentDraft;
  let changed = false;
  if (isPromptDraftEmpty(currentDraft) && !isPromptDraftEmpty(preservedDraft)) {
    restoredDraft = preservedDraft;
    changed = true;
  } else if (
    currentDraft.text === preservedDraft.text &&
    currentDraft.mentions !== preservedDraft.mentions &&
    JSON.stringify(currentDraft.mentions) !==
      JSON.stringify(preservedDraft.mentions)
  ) {
    restoredDraft = { ...restoredDraft, mentions: preservedDraft.mentions };
    changed = true;
  }

  const mergedAttachments = mergeMissingPromptDraftAttachments(
    restoredDraft.attachments,
    preservedDraft.attachments,
  );
  if (mergedAttachments !== null) {
    restoredDraft = { ...restoredDraft, attachments: mergedAttachments };
    changed = true;
  }
  return changed ? restoredDraft : null;
}

function useDraftPreservingOptionChange<T>(
  current: T,
  setValue: (value: T) => void,
  snapshot: () => void,
): (value: T) => void {
  return useCallback(
    (value: T) => {
      if (Object.is(current, value)) return;
      snapshot();
      setValue(value);
    },
    [current, setValue, snapshot],
  );
}

function resolvePanelThreadId(
  environmentId: string | null,
  reuseThreadOptions: ReturnType<typeof buildReuseThreadOptions>,
): string | null {
  if (environmentId === null) return null;
  return (
    reuseThreadOptions.find((option) => option.environmentId === environmentId)
      ?.threads[0]?.id ?? null
  );
}

async function applyNewThreadComposerSelection(
  selection: ExperimentalComposerSelection,
  selectionState: CommittedComposerStateController<NewThreadComposerSelectionState>,
  locks: NewThreadComposerLocks,
): Promise<ExperimentalComposerSelection> {
  const deadline = resolveComposerSelectionDeadline();
  const { observer } = selectionState;
  let state = await observer.waitUntil(() => true, deadline);
  const settle = async (requireSettled: boolean) => {
    state = await waitForSettledComposerState(
      selectionState,
      deadline,
      requireSettled,
    );
  };
  const ensureSettled = async () => {
    if (state.isSettled) return;
    state = await waitUntilComposerStateSettled(selectionState, deadline);
  };
  if (selection.projectId !== undefined && !locks.project) {
    const requestedProjectId = selection.projectId;
    const outcome = await state.changeProject(requestedProjectId);
    if (outcome === "changed") {
      state = await observer.waitUntil(
        (next) => next.requestedProjectId === requestedProjectId,
        deadline,
      );
    }
  }
  if (selection.environment !== undefined && !locks.environment) {
    const seed = newThreadEnvironmentArgsToSeed(selection.environment);
    if (seed !== null) {
      state.changeEnvironment(seed.selectionValue, seed.providerMachine);
      await settle(false);
    }
  }
  if (selection.providerId !== undefined) await ensureSettled();
  if (
    selection.providerId !== undefined &&
    !locks.provider &&
    selection.providerId !== state.selectedProviderId &&
    state.providerIds.includes(selection.providerId)
  ) {
    state.changeProvider(selection.providerId);
    await settle(true);
  }
  const providerMatches =
    selection.providerId === undefined ||
    state.selectedProviderId === selection.providerId;
  if (providerMatches && selection.model !== undefined) {
    await ensureSettled();
    state.changeModel(selection.model);
    await settle(false);
  }
  if (providerMatches && selection.reasoningLevel !== undefined) {
    await ensureSettled();
    state.changeReasoning(selection.reasoningLevel);
    await settle(false);
  }
  if (selection.serviceTier !== undefined && state.supportsServiceTier) {
    state.changeServiceTier(selection.serviceTier);
    await settle(false);
  }
  if (selection.permissionMode !== undefined) {
    state.changePermissionMode(selection.permissionMode);
    await settle(false);
  }
  await settle(true);
  return readNewThreadComposerSelection(state);
}

async function uploadNewThreadAttachments({
  files,
  projectId,
  promptDraft,
  uploadPromptAttachment,
  startUploads,
  finishUploads,
  currentUploadTargetRef,
  setAttachmentError,
}: {
  files: File[];
  projectId: string;
  promptDraft: PromptDraftController;
  uploadPromptAttachment: Pick<
    ReturnType<typeof useUploadPromptAttachment>,
    "mutateAsync"
  >;
  startUploads: ReturnType<typeof usePendingAttachmentUploads>["startUploads"];
  finishUploads: ReturnType<
    typeof usePendingAttachmentUploads
  >["finishUploads"];
  currentUploadTargetRef: RefObject<string>;
  setAttachmentError: (error: string | null) => void;
}): Promise<PromptDraftAttachment[]> {
  const added: PromptDraftAttachment[] = [];
  if (!projectId || files.length === 0) return added;
  const capturedTarget = `${projectId}\0${promptDraft.storageKey}`;
  setAttachmentError(null);
  const uploads = startUploads(files);
  try {
    for (const upload of uploads) {
      try {
        const uploaded = await uploadPromptAttachment.mutateAsync({
          projectId,
          file: upload.file,
        });
        addUploadedAttachment(upload, uploaded, promptDraft.addAttachment);
        if (currentUploadTargetRef.current === capturedTarget) {
          added.push(uploaded);
        }
      } catch (error) {
        if (currentUploadTargetRef.current === capturedTarget) {
          setAttachmentError(
            getMutationErrorMessage({
              error,
              fallbackMessage: "Attachment upload failed",
            }),
          );
        }
        break;
      } finally {
        finishUploads([upload]);
      }
    }
  } finally {
    finishUploads(uploads);
  }
  return added;
}

async function moveDraftToProject({
  nextProjectId,
  projectId,
  attachmentPaths,
  isCopyingAttachmentsRef,
  setIsCopyingAttachments,
  setAttachmentError,
  snapshotDraftBeforeOptionChange,
  applyProjectDefaults,
  onProjectChange,
}: {
  nextProjectId: string;
  projectId: string;
  attachmentPaths: string[];
  isCopyingAttachmentsRef: RefObject<boolean>;
  setIsCopyingAttachments: (isCopying: boolean) => void;
  setAttachmentError: (error: string | null) => void;
  snapshotDraftBeforeOptionChange: () => void;
  applyProjectDefaults: (projectId: string) => void;
  onProjectChange: (projectId: string) => void | Promise<void>;
}): Promise<ProjectChangeOutcome> {
  isCopyingAttachmentsRef.current = true;
  setIsCopyingAttachments(true);
  try {
    if (attachmentPaths.length > 0) {
      setAttachmentError(null);
      try {
        await sdk.projects.attachments.copy({
          projectId: nextProjectId,
          sourceProjectId: projectId,
          paths: attachmentPaths,
        });
      } catch (error) {
        setAttachmentError(
          getMutationErrorMessage({
            error,
            fallbackMessage:
              "Attachments could not be moved to the selected project",
          }),
        );
        return "refused";
      }
    }
    snapshotDraftBeforeOptionChange();
    applyProjectDefaults(nextProjectId);
    await onProjectChange(nextProjectId);
    return "changed";
  } finally {
    isCopyingAttachmentsRef.current = false;
    setIsCopyingAttachments(false);
  }
}

async function submitNewThreadRequest({
  request,
  submittedDraft,
  promptDraft,
  onSubmit,
  clearReuseEnvironment,
  isSubmittingRef,
  setIsSubmitting,
  setAttachmentError,
}: {
  request: NewThreadRequest;
  submittedDraft: PromptDraftState;
  promptDraft: PromptDraftController;
  onSubmit: (request: NewThreadRequest) => void | Promise<void>;
  clearReuseEnvironment: () => void;
  isSubmittingRef: RefObject<boolean>;
  setIsSubmitting: (isSubmitting: boolean) => void;
  setAttachmentError: (error: string | null) => void;
}): Promise<void> {
  isSubmittingRef.current = true;
  setIsSubmitting(true);
  setAttachmentError(null);
  try {
    await sendPromptDraft(promptDraft, submittedDraft, async () => {
      await onSubmit(request);
    });
    clearReuseEnvironment();
  } catch (submitError) {
    recordTelemetryEvent({
      name: "new_thread_submit",
      properties: {
        outcome: "failed",
        failure_reason: operationFailureReason(submitError),
      },
    });
    throw submitError;
  } finally {
    isSubmittingRef.current = false;
    setIsSubmitting(false);
  }
}

export function NewThreadComposer({
  projectId: requestedProjectId,
  onProjectChange,
  draftStorage,
  selectionScope,
  seed,
  resetKey,
  preferReadyProviderWhenUnset = false,
  onSubmit,
  focusRequest,
  children,
}: NewThreadComposerProps) {
  const navigate = useNavigate();
  const navigateRoute = useImmediateRouteNavigate();
  const [localPromptBoxFocusRequest, setLocalPromptBoxFocusRequest] = useState<
    number | null
  >(null);
  const promptBoxFocusRequest =
    focusRequest === undefined && localPromptBoxFocusRequest === null
      ? undefined
      : `${focusRequest ?? ""}:${localPromptBoxFocusRequest ?? ""}`;

  const sidebarNavigationQuery = useSidebarNavigation();
  const projects = useMemo(
    () => sidebarNavigationQuery.data?.projects.map(stripProjectThreads),
    [sidebarNavigationQuery.data],
  );
  const requestedCandidate = requestedProjectId ?? PERSONAL_PROJECT_ID;
  const candidateKnown =
    isProjectlessProjectId(requestedCandidate) ||
    (projects?.some((project) => project.id === requestedCandidate) ?? false);
  const replayKnowsCandidate =
    !sidebarNavigationQuery.isPlaceholderData || candidateKnown;
  const sidebarNavigationSettled =
    sidebarNavigationQuery.isError ||
    (sidebarNavigationQuery.isSuccess && replayKnowsCandidate);
  const projectId = useMemo(() => {
    if (isProjectlessProjectId(requestedCandidate)) return PERSONAL_PROJECT_ID;
    if (!projects || !replayKnowsCandidate) return requestedCandidate;
    return candidateKnown ? requestedCandidate : PERSONAL_PROJECT_ID;
  }, [candidateKnown, projects, replayKnowsCandidate, requestedCandidate]);
  const isProjectless = isProjectlessProjectId(projectId);
  const currentProject = useMemo(() => {
    if (isProjectless) {
      const personalProject = sidebarNavigationQuery.data?.personalProject;
      return personalProject ? stripProjectThreads(personalProject) : undefined;
    }
    return projects?.find((project) => project.id === projectId);
  }, [isProjectless, projectId, projects, sidebarNavigationQuery.data]);
  const projectSources = useMemo(
    () => currentProject?.sources ?? [],
    [currentProject?.sources],
  );
  const projectOptions = useMemo(
    () => projects?.map(({ id, name }) => ({ id, name })) ?? [],
    [projects],
  );

  const hostsQuery = useHosts();
  const availableHosts = useMemo(
    () => selectHosts(hostsQuery.data, "persistent"),
    [hostsQuery.data],
  );
  const systemConfigQuery = useSystemConfig();
  const primaryHostId =
    selectPrimaryHost(
      availableHosts,
      systemConfigQuery.data?.primaryHostId ?? null,
    )?.id ?? null;
  const knownHostIds = useMemo(
    () => new Set(availableHosts.map((host) => host.id)),
    [availableHosts],
  );
  const connectedHostIds = useMemo(
    () =>
      new Set(
        availableHosts
          .filter((host) => host.status === "connected")
          .map((host) => host.id),
      ),
    [availableHosts],
  );
  const worktreeHostNameById = useMemo(() => {
    const hosts = availableHosts;
    return hosts.length <= 1
      ? null
      : new Map(hosts.map((host) => [host.id, host.name]));
  }, [availableHosts]);
  const machineByHostId = useMemo(
    () => new Map(availableHosts.map((host) => [host.id, host])),
    [availableHosts],
  );
  const [requestedReuseOptions, setRequestedReuseOptions] = useState(false);
  const hasPartialNavigation = sidebarNavigationQuery.data?.page !== undefined;
  const projectThreadQuery = useThreads(
    { projectId, archived: false },
    {
      enabled:
        hasPartialNavigation &&
        requestedReuseOptions &&
        sidebarNavigationSettled,
    },
  );
  const projectThreads = useMemo(() => {
    const navigation = sidebarNavigationQuery.data;
    if (!navigation) return undefined;
    if (hasPartialNavigation && projectThreadQuery.data !== undefined) {
      return projectThreadQuery.data;
    }
    if (isProjectless) return navigation.personalProject.threads;
    return navigation.projects.find((project) => project.id === projectId)
      ?.threads;
  }, [
    hasPartialNavigation,
    isProjectless,
    projectId,
    projectThreadQuery.data,
    sidebarNavigationQuery.data,
  ]);
  const reuseThreadOptionsLoading =
    !sidebarNavigationSettled || projectThreadQuery.isLoading;
  const threadDerivedReuseOptions = useMemo(
    () =>
      buildReuseThreadOptions(
        projectThreads ?? [],
        worktreeHostNameById,
        machineByHostId,
      ),
    [projectThreads, worktreeHostNameById, machineByHostId],
  );

  const { providers: registeredEnvironmentProviders } =
    useSystemEnvironmentProviders();
  const environmentProviders = useMemo(
    () =>
      registeredEnvironmentProviders?.filter((provider) =>
        isProjectless
          ? !provider.requires.projectCheckout && !provider.requires.gitRemote
          : !provider.requires.projectless,
      ),
    [isProjectless, registeredEnvironmentProviders],
  );
  const { providers: projectEnvironmentProviders } =
    useSystemEnvironmentProviders({ projectId });
  const projectGitRemoteUrl = currentProject?.gitRemoteUrl;
  const environmentProvidersByHostId = useMemo(
    () =>
      new Map(
        availableHosts.map((host) => [
          host.id,
          (environmentProviders ?? [])
            .filter(
              (provider) =>
                !provider.machineProviderId &&
                (!(
                  provider.requires.projectCheckout ||
                  provider.requires.gitCheckout
                ) ||
                  findLocalPathProjectSourceForHost(projectSources, host.id) !==
                    undefined) &&
                (!provider.requires.gitRemote || projectGitRemoteUrl != null),
            )
            .map((provider) => ({
              ...provider,
              availability:
                projectEnvironmentProviders?.find(
                  (candidate) => candidate.id === provider.id,
                )?.machineAvailability[host.id] ?? null,
            })),
        ]),
      ),
    [
      availableHosts,
      environmentProviders,
      projectEnvironmentProviders,
      projectGitRemoteUrl,
      projectSources,
    ],
  );
  const { providers: machineProviders } = useSystemMachineProviders();
  const pluginList = usePluginShellSummary();

  const projectDefaultEnvironment = isProjectless
    ? null
    : (currentProject?.defaultEnvironment ?? null);
  const projectDefaultEnvironmentProviderId =
    projectDefaultEnvironment?.environmentProviderId ?? null;
  const projectDefaultEnvironmentInputs =
    projectDefaultEnvironment?.inputs ?? null;
  const seedEnvironment = useMemo(
    (): CreateThreadEnvironmentArgs | undefined =>
      seed?.environment ??
      (projectDefaultEnvironmentProviderId === null
        ? undefined
        : {
            type: "provider",
            environmentProviderId: projectDefaultEnvironmentProviderId,
            inputs: projectDefaultEnvironmentInputs,
          }),
    [
      projectDefaultEnvironmentInputs,
      projectDefaultEnvironmentProviderId,
      seed?.environment,
    ],
  );
  const seedSignature = JSON.stringify([
    projectId,
    resetKey ?? null,
    seed?.providerId ?? null,
    seed?.model ?? null,
    seed?.reasoningLevel ?? null,
    seed?.serviceTier ?? null,
    seed?.permissionMode ?? null,
    seedEnvironment ?? null,
  ]);
  const environmentSeed = useMemo(
    () =>
      seedEnvironment === undefined
        ? null
        : newThreadEnvironmentArgsToSeed(seedEnvironment),
    [seedEnvironment],
  );
  const [selectedReuseEnvironmentId, setSelectedReuseEnvironmentId] = useState<
    string | null
  >(null);
  const selectedReuseIsThreadDerived =
    selectedReuseEnvironmentId !== null &&
    threadDerivedReuseOptions.some(
      (option) => option.environmentId === selectedReuseEnvironmentId,
    );
  const selectedReuseLookupId =
    selectedReuseEnvironmentId !== null && !selectedReuseIsThreadDerived
      ? selectedReuseEnvironmentId
      : null;
  const selectedReuseEnvironmentQuery = useEnvironment(selectedReuseLookupId);
  const selectedReuseEnvironmentRow =
    selectedReuseLookupId !== null &&
    selectedReuseEnvironmentQuery.data?.id === selectedReuseLookupId &&
    selectedReuseEnvironmentQuery.data.projectId === projectId &&
    selectedReuseEnvironmentQuery.data.status !== "destroyed"
      ? selectedReuseEnvironmentQuery.data
      : null;
  const selectedReuseEnvironment =
    useMemo<SelectedReuseEnvironment | null>(() => {
      if (selectedReuseEnvironmentId === null) return null;
      if (selectedReuseIsThreadDerived) {
        return {
          environmentId: selectedReuseEnvironmentId,
          status: "available",
        };
      }
      if (selectedReuseEnvironmentQuery.isPending) {
        return { environmentId: selectedReuseEnvironmentId, status: "pending" };
      }
      return {
        environmentId: selectedReuseEnvironmentId,
        status: selectedReuseEnvironmentRow === null ? "missing" : "available",
      };
    }, [
      selectedReuseEnvironmentId,
      selectedReuseEnvironmentQuery.isPending,
      selectedReuseEnvironmentRow,
      selectedReuseIsThreadDerived,
    ]);
  const reuseThreadOptions = useMemo(() => {
    if (selectedReuseEnvironmentRow === null) return threadDerivedReuseOptions;
    return [
      ...threadDerivedReuseOptions,
      {
        environmentId: selectedReuseEnvironmentRow.id,
        branchName: selectedReuseEnvironmentRow.branchName,
        name: selectedReuseEnvironmentRow.name,
        path: selectedReuseEnvironmentRow.path,
        environmentProviderId:
          selectedReuseEnvironmentRow.environmentProviderId ?? null,
        hostName:
          worktreeHostNameById?.get(selectedReuseEnvironmentRow.hostId) ?? null,
        host: machineByHostId.get(selectedReuseEnvironmentRow.hostId) ?? null,
        threads: [],
      },
    ];
  }, [
    selectedReuseEnvironmentRow,
    threadDerivedReuseOptions,
    worktreeHostNameById,
    machineByHostId,
  ]);
  const { value: storedMachineId, setValue: setStoredMachineId } =
    usePromptBoxMachinePreference(projectId);
  const [activeSeedSignature, setActiveSeedSignature] = useState(seedSignature);
  const [seedOverridden, setBranchSeedOverridden] = useState(false);
  const [pickedProviderMachine, setPickedProviderMachine] = useState<{
    selectionValue: string;
    machine: EnvironmentMachineSelection;
  } | null>(null);
  if (activeSeedSignature !== seedSignature) {
    setActiveSeedSignature(seedSignature);
    setBranchSeedOverridden(false);
    setPickedProviderMachine(null);
  }

  const resolveProviderSelection = useCallback(
    (
      effectiveValue: string,
    ): {
      provider: SystemEnvironmentProvider;
      machine: EnvironmentMachineSelection | null;
    } | null => {
      const parsedValue = parseEnvironmentValue(effectiveValue);
      if (parsedValue?.type !== "provider") return null;
      const provider = environmentProviders?.find(
        (candidate) => candidate.id === parsedValue.environmentProviderId,
      );
      if (provider === undefined) return null;
      if (provider.machineProviderId) return { provider, machine: null };
      const usable = (hostId: string | null): boolean =>
        hostId !== null &&
        knownHostIds.has(hostId) &&
        (environmentProvidersByHostId
          .get(hostId)
          ?.some(
            (candidate) =>
              candidate.id === provider.id &&
              candidate.availability?.status !== "unavailable",
          ) ??
          false);
      const picked =
        pickedProviderMachine?.selectionValue === effectiveValue
          ? pickedProviderMachine.machine
          : null;
      if (picked !== null) return { provider, machine: picked };
      const seeded =
        !seedOverridden &&
        environmentSeed !== null &&
        environmentSeed.selectionValue === effectiveValue
          ? environmentSeed.providerMachine
          : null;
      const remembered: EnvironmentMachineSelection | null =
        selectionScope === "new-thread" && storedMachineId !== ""
          ? { type: "existing", hostId: storedMachineId }
          : null;
      const candidate = seeded ?? remembered;
      if (candidate?.type === "new") return { provider, machine: candidate };
      if (usable(candidate?.hostId ?? null)) {
        return { provider, machine: candidate };
      }
      return {
        provider,
        machine:
          primaryHostId !== null && usable(primaryHostId)
            ? { type: "existing", hostId: primaryHostId }
            : null,
      };
    },
    [
      seedOverridden,
      environmentSeed,
      environmentProviders,
      environmentProvidersByHostId,
      knownHostIds,
      pickedProviderMachine,
      selectionScope,
      storedMachineId,
      primaryHostId,
    ],
  );

  const resolveProviderRouting = useCallback(
    (environmentSelectionValue: string): ProviderRouting => {
      const effectiveValue = resolveRootComposeEffectiveEnvironmentValue({
        environmentSelectionValue,
        environmentProviders,
        isProjectless,
        knownHostIds,
        primaryHostId,
        projectDefaultEnvironmentProviderId,
        projectSources,
        reuseThreadOptions,
        reuseThreadOptionsLoading,
        selectedReuseEnvironment,
      });
      const providerSelection = resolveProviderSelection(effectiveValue);
      if (providerSelection !== null) {
        const { machine, provider } = providerSelection;
        if (machine?.type === "existing") {
          return { query: { hostId: machine.hostId }, newMachine: false };
        }
        return {
          query: {},
          newMachine:
            provider.machineProviderId !== null || machine?.type === "new",
        };
      }
      const parsed = parseEnvironmentValue(effectiveValue);
      return {
        query:
          parsed?.type === "reuse" && parsed.environmentId !== null
            ? { environmentId: parsed.environmentId }
            : {},
        newMachine: false,
      };
    },
    [
      environmentProviders,
      isProjectless,
      knownHostIds,
      primaryHostId,
      projectDefaultEnvironmentProviderId,
      projectSources,
      resolveProviderSelection,
      reuseThreadOptions,
      reuseThreadOptionsLoading,
      selectedReuseEnvironment,
    ],
  );
  const projectDefaultsQuery = useProjectDefaultExecutionOptions(
    { projectId },
    {
      enabled:
        currentProject !== undefined &&
        currentProject.defaultExecutionOptions === null,
    },
  );
  const projectDefaultsState = resolveNewThreadProjectDefaultsState({
    cachedDefaults: currentProject?.defaultExecutionOptions,
    projectFound: currentProject !== undefined,
    queryData: projectDefaultsQuery.data,
    queryIsError: projectDefaultsQuery.isError,
    queryIsPlaceholderData: projectDefaultsQuery.isPlaceholderData,
    queryIsSuccess: projectDefaultsQuery.isSuccess,
  });
  const projectDefaults =
    projectDefaultsState.status === "resolved"
      ? projectDefaultsState.defaults
      : undefined;
  const projectDefaultsUnavailable =
    projectDefaultsState.status !== "resolved" &&
    (seed?.providerId === undefined ||
      seed?.model === undefined ||
      seed?.reasoningLevel === undefined ||
      seed?.permissionMode === undefined);
  const configuredDefault =
    currentProject?.defaultModel !== undefined &&
    currentProject.defaultModel !== null &&
    (seed?.providerId === undefined ||
      seed.providerId === currentProject.defaultModel.providerId)
      ? currentProject.defaultModel
      : null;
  const creationOptions = useThreadCreationOptions({
    scope: selectionScope,
    preferenceProjectId: projectId,
    catalogProjectId: isProjectless ? undefined : projectId,
    resetKey: `${projectId}\0${seedSignature}`,
    resolveProviderRouting,
    initialProviderId:
      seed?.providerId ??
      configuredDefault?.providerId ??
      projectDefaults?.providerId,
    preferReadyProviderWhenUnset:
      preferReadyProviderWhenUnset &&
      projectDefaults === null &&
      configuredDefault === null,
    initialModel:
      seed?.model ?? configuredDefault?.model ?? projectDefaults?.model,
    initialServiceTier: seed?.serviceTier ?? projectDefaults?.serviceTier,
    initialReasoningLevel:
      seed?.reasoningLevel ??
      configuredDefault?.reasoningLevel ??
      projectDefaults?.reasoningLevel,
    initialPermissionMode:
      seed?.permissionMode ??
      currentProject?.defaultPermissionMode ??
      projectDefaults?.permissionMode,
    initialEnvironmentSelectionValue: environmentSeed?.selectionValue,
  });
  const {
    activeModel,
    executionInputSources,
    executionOptionsRouting,
    environmentSelectionValue,
    hasMultipleProviders,
    isLoadingModels,
    isLoadingReasoning,
    modelCatalogIsSettled,
    modelLoadError,
    modelLoadFailed,
    modelOptions,
    moreModelOptions,
    permissionMode,
    permissionModeOptions,
    providerOptions,
    reasoningLevel,
    reasoningOptions,
    selectedModel,
    selectedProviderComposerActions,
    selectedProviderDisplayName,
    selectedProviderId,
    serviceTier,
    serviceTierSupportByProvider,
    serviceTierOptions,
    setEnvironmentSelectionValue: setCreationEnvironmentSelectionValue,
    setPermissionMode,
    setProviderModelReasoning,
    setReasoningLevel,
    setSelectedModel,
    setSelectedProviderId,
    setServiceTier,
    supportsPermissionModeSelection,
    supportsServiceTier,
    clearReuseEnvironment,
    declaredSessionOptions,
    sessionOptionSelections,
    setSessionOption,
  } = creationOptions;
  const serverPlacedProvider = useMemo(
    () =>
      findServerPlacedProvider(creationOptions.providers, selectedProviderId),
    [creationOptions.providers, selectedProviderId],
  );
  const offeredModelCount = modelOptions.length + moreModelOptions.length;
  const serverPlacedSignInPrompt = useMemo(
    () =>
      resolveServerPlacedSignInPrompt({
        provider: serverPlacedProvider,
        isLoadingModels,
        modelLoadFailed,
        modelCount: offeredModelCount,
      }),
    [isLoadingModels, modelLoadFailed, offeredModelCount, serverPlacedProvider],
  );
  const parsedEnvironmentSelection = parseEnvironmentValue(
    environmentSelectionValue,
  );
  const currentReuseEnvironmentId =
    parsedEnvironmentSelection?.type === "reuse"
      ? parsedEnvironmentSelection.environmentId
      : null;
  if (currentReuseEnvironmentId !== selectedReuseEnvironmentId) {
    setSelectedReuseEnvironmentId(currentReuseEnvironmentId);
  }
  const selectedThreadModel = activeModel?.model ?? selectedModel;
  const placedSessionOptions = useMemo(
    () =>
      splitSessionOptionsByPlacement(
        declaredSessionOptionViews(
          declaredSessionOptions,
          sessionOptionSelections,
          activeModel?.sessionOptions ?? [],
        ),
      ),
    [
      activeModel?.sessionOptions,
      declaredSessionOptions,
      sessionOptionSelections,
    ],
  );
  const pickerSessionOptionSections = useMemo(
    () =>
      buildSessionOptionMenuSections(
        placedSessionOptions.picker,
        NO_SESSION_OPTION_CHOICES,
      ),
    [placedSessionOptions.picker],
  );
  const providerIds = useMemo(
    () => providerOptions.map((option) => option.value),
    [providerOptions],
  );

  const promptDraft = usePromptDraftController(draftStorage);
  const textEffects = useComposerTextEffects(promptDraft.storageKey);
  const promptOptionDraftSnapshotRef = useRef<PromptDraftState | null>(null);
  const snapshotDraftBeforeOptionChange = useCallback(() => {
    const currentDraft = promptDraft.getCurrent();
    promptOptionDraftSnapshotRef.current = isPromptDraftEmpty(currentDraft)
      ? null
      : currentDraft;
  }, [promptDraft]);
  useEffect(() => {
    const preservedDraft = promptOptionDraftSnapshotRef.current;
    if (preservedDraft === null) return;
    promptOptionDraftSnapshotRef.current = null;
    const restoredDraft = restorePromptDraftAfterOptionChange({
      currentDraft: promptDraft.getCurrent(),
      preservedDraft,
    });
    if (restoredDraft !== null) promptDraft.setDraft(restoredDraft);
  });

  const changeEnvironment = useCallback(
    (
      value: string,
      providerTarget: string | EnvironmentMachineSelection | null = null,
    ) => {
      const providerMachine =
        typeof providerTarget === "string"
          ? { type: "existing" as const, hostId: providerTarget }
          : providerTarget;
      const currentProviderMachine =
        pickedProviderMachine?.selectionValue === value
          ? pickedProviderMachine.machine
          : null;
      if (
        Object.is(environmentSelectionValue, value) &&
        JSON.stringify(providerMachine) ===
          JSON.stringify(currentProviderMachine)
      ) {
        return;
      }
      snapshotDraftBeforeOptionChange();
      setBranchSeedOverridden(true);
      setPickedProviderMachine(
        providerMachine === null
          ? null
          : { selectionValue: value, machine: providerMachine },
      );
      if (
        selectionScope === "new-thread" &&
        parseEnvironmentValue(value)?.type === "provider"
      ) {
        setStoredMachineId(
          providerMachine?.type === "existing" ? providerMachine.hostId : "",
        );
      }
      setCreationEnvironmentSelectionValue(value);
    },
    [
      environmentSelectionValue,
      pickedProviderMachine,
      setCreationEnvironmentSelectionValue,
      selectionScope,
      setStoredMachineId,
      snapshotDraftBeforeOptionChange,
    ],
  );
  const effectiveEnvironmentValue = useMemo(
    () =>
      resolveRootComposeEffectiveEnvironmentValue({
        environmentSelectionValue,
        environmentProviders,
        isProjectless,
        knownHostIds,
        primaryHostId,
        projectDefaultEnvironmentProviderId,
        projectSources,
        reuseThreadOptions,
        reuseThreadOptionsLoading,
        selectedReuseEnvironment,
      }),
    [
      environmentSelectionValue,
      environmentProviders,
      isProjectless,
      knownHostIds,
      primaryHostId,
      projectDefaultEnvironmentProviderId,
      projectSources,
      reuseThreadOptions,
      reuseThreadOptionsLoading,
      selectedReuseEnvironment,
    ],
  );
  const parsedEnvironment = useMemo(
    () => parseEnvironmentValue(effectiveEnvironmentValue),
    [effectiveEnvironmentValue],
  );
  const providerSelection = useMemo(
    () => resolveProviderSelection(effectiveEnvironmentValue),
    [effectiveEnvironmentValue, resolveProviderSelection],
  );
  const selectedEnvironmentProvider = providerSelection?.provider;
  const inputEnvironmentProvider =
    selectedEnvironmentProvider?.environmentProviderId
      ? environmentProviders?.find(
          (provider) =>
            provider.id === selectedEnvironmentProvider.environmentProviderId,
        )
      : selectedEnvironmentProvider;
  const providerMachine = providerSelection?.machine ?? null;
  const providerHostId =
    providerMachine?.type === "existing" ? providerMachine.hostId : null;
  const selectedProviderMachineUnavailable =
    providerHostId !== null &&
    !(
      environmentProvidersByHostId
        .get(providerHostId)
        ?.some(
          (provider) =>
            provider.id === selectedEnvironmentProvider?.id &&
            provider.availability?.status !== "unavailable",
        ) ?? false
    );
  const handleSelectProvider = useCallback(
    (provider: SystemEnvironmentProvider, hostId: string | null) => {
      changeEnvironment(
        encodeProviderValue(provider.id),
        hostId === null ? null : { type: "existing", hostId },
      );
    },
    [changeEnvironment],
  );
  const handleSelectHost = useCallback(
    (hostId: string) => {
      const provider = resolveHostEnvironmentProvider({
        currentProvider: selectedEnvironmentProvider ?? null,
        providers: environmentProvidersByHostId.get(hostId) ?? [],
      });
      if (provider === null) return;
      changeEnvironment(encodeProviderValue(provider.id), {
        type: "existing",
        hostId,
      });
    },
    [
      changeEnvironment,
      environmentProvidersByHostId,
      selectedEnvironmentProvider,
    ],
  );
  const selectHostForNewEnvironment = useCallback(
    (hostId: string) => {
      if (!knownHostIds.has(hostId)) return;
      const currentProviderId =
        parsedEnvironment?.type === "provider"
          ? parsedEnvironment.environmentProviderId
          : null;
      const provider = resolveNewThreadHostEnvironmentProvider({
        currentProviderId,
        providers: environmentProvidersByHostId.get(hostId) ?? [],
      });
      if (provider === null) return;
      changeEnvironment(encodeProviderValue(provider.id), hostId);
    },
    [
      changeEnvironment,
      environmentProvidersByHostId,
      knownHostIds,
      parsedEnvironment,
    ],
  );
  const selectedMachineProvider =
    providerMachine?.type === "new"
      ? machineProviders?.find(
          (provider) => provider.id === providerMachine.machineProviderId,
        )
      : undefined;
  const configurationMachineProvider =
    selectedMachineProvider ??
    (selectedEnvironmentProvider?.machineProviderId === null ||
    selectedEnvironmentProvider?.machineProviderId === undefined
      ? undefined
      : machineProviders?.find(
          (provider) =>
            provider.id === selectedEnvironmentProvider.machineProviderId,
        ));
  const configurationPlugin =
    configurationMachineProvider === undefined
      ? undefined
      : pluginList.data?.find(
          (plugin) => plugin.id === configurationMachineProvider.pluginId,
        );
  const setupRequiredProvider =
    configurationPlugin?.status === "needs-configuration" &&
    configurationMachineProvider !== undefined
      ? configurationMachineProvider
      : null;
  const environmentSetupRequiredReason =
    setupRequiredProvider === null
      ? null
      : (configurationPlugin?.statusDetail ??
        `${setupRequiredProvider.displayName} needs setting up.`);
  const serverAccess = systemConfigQuery.data?.serverAccess;
  const machineServerAccessReason =
    selectedEnvironmentProvider?.machineProviderId == null
      ? null
      : machineServerAccessBlockedReason(serverAccess);
  const [environmentProviderInputsOverride, setProviderInputsOverride] =
    useState<{ scopeKey: string; value: JsonValue | null } | null>(null);
  const [environmentProviderInputsBlocked, setProviderInputsBlocked] =
    useState<{ scopeKey: string; reason: string } | null>(null);
  const environmentProviderInputsScopeKey = `${projectId}\0${effectiveEnvironmentValue}\0${providerHostId ?? ""}`;
  const handleProviderInputsChange = useCallback(
    (next: PluginEnvironmentProviderInputsChange) => {
      if (next.status === "blocked") {
        setProviderInputsBlocked((current) => {
          if (
            current?.scopeKey === environmentProviderInputsScopeKey &&
            current.reason === next.reason
          ) {
            return current;
          }
          return {
            scopeKey: environmentProviderInputsScopeKey,
            reason: next.reason,
          };
        });
        return;
      }
      setProviderInputsBlocked(null);
      setProviderInputsOverride((current) => {
        if (
          current?.scopeKey === environmentProviderInputsScopeKey &&
          JSON.stringify(current.value) === JSON.stringify(next.value)
        ) {
          return current;
        }
        return {
          scopeKey: environmentProviderInputsScopeKey,
          value: next.value,
        };
      });
    },
    [environmentProviderInputsScopeKey],
  );
  const activeProviderInputsOverride =
    environmentProviderInputsOverride !== null &&
    environmentProviderInputsOverride.scopeKey ===
      environmentProviderInputsScopeKey
      ? environmentProviderInputsOverride
      : null;
  const activeProviderInputsBlocked =
    environmentProviderInputsBlocked?.scopeKey ===
    environmentProviderInputsScopeKey
      ? environmentProviderInputsBlocked
      : null;
  const providerTakesInputs =
    inputEnvironmentProvider !== undefined &&
    inputEnvironmentProvider.inputs !== null;
  const environmentProviderInputsSlots = usePluginSlotKind(
    "environmentProviderInputs",
  );
  const inputsControlProviderIds = useMemo(() => {
    const pluginIdByProviderId = new Map(
      (environmentProviders ?? []).map((provider) => [
        provider.id,
        provider.pluginId,
      ]),
    );
    const ids = new Set(
      environmentProviderInputsSlots
        .filter(
          (slot) =>
            pluginIdByProviderId.get(slot.environmentProviderId) ===
            slot.pluginId,
        )
        .map((slot) => slot.environmentProviderId),
    );
    for (const provider of environmentProviders ?? []) {
      if (
        provider.environmentProviderId &&
        ids.has(provider.environmentProviderId)
      )
        ids.add(provider.id);
    }
    return ids;
  }, [environmentProviderInputsSlots, environmentProviders]);
  const environmentProviderInputsRegistration = useMemo(() => {
    if (
      inputEnvironmentProvider === undefined ||
      inputEnvironmentProvider.inputs === null
    ) {
      return undefined;
    }
    return environmentProviderInputsSlots.find(
      (slot) =>
        slot.environmentProviderId === inputEnvironmentProvider.id &&
        slot.pluginId === inputEnvironmentProvider.pluginId,
    );
  }, [environmentProviderInputsSlots, inputEnvironmentProvider]);
  const controlRequiredForSelectedProvider =
    inputEnvironmentProvider !== undefined &&
    providerInputsControlRequired(inputEnvironmentProvider);
  const submissionProviderInputs = useMemo((): JsonValue | null => {
    if (!providerTakesInputs) return null;
    if (activeProviderInputsOverride !== null) {
      return activeProviderInputsOverride.value;
    }
    const seededInputs =
      !seedOverridden &&
      environmentSeed !== null &&
      effectiveEnvironmentValue === environmentSeed.selectionValue
        ? environmentSeed.providerInputs
        : null;
    if (seededInputs !== null) return seededInputs;
    return environmentProviderInputsRegistration === undefined &&
      !controlRequiredForSelectedProvider
      ? {}
      : null;
  }, [
    activeProviderInputsOverride,
    controlRequiredForSelectedProvider,
    seedOverridden,
    effectiveEnvironmentValue,
    environmentSeed,
    environmentProviderInputsRegistration,
    providerTakesInputs,
  ]);
  const environmentInputsPending =
    providerTakesInputs &&
    environmentProviderInputsRegistration !== undefined &&
    activeProviderInputsBlocked === null &&
    submissionProviderInputs === null;
  const environmentProviderInputsBlocker =
    inputEnvironmentProvider === undefined || !providerTakesInputs
      ? null
      : activeProviderInputsBlocked !== null
        ? activeProviderInputsBlocked.reason
        : environmentProviderInputsRegistration === undefined &&
            controlRequiredForSelectedProvider
          ? `${inputEnvironmentProvider.displayName} needs its plugin's control`
          : submissionProviderInputs === null
            ? `Configure ${inputEnvironmentProvider.displayName}`
            : null;
  const environmentProviderInputsSlot = useMemo(() => {
    if (environmentProviderInputsRegistration === undefined) return null;
    const InputsComponent = environmentProviderInputsRegistration.component;
    return (
      <PluginSlotMount
        pluginId={environmentProviderInputsRegistration.pluginId}
        slotKind="environmentProviderInputs"
        slotId={environmentProviderInputsRegistration.environmentProviderId}
      >
        <InputsComponent
          projectId={isProjectless ? null : projectId}
          target={
            providerHostId === null
              ? { kind: "new-host" }
              : { kind: "existing-host", hostId: providerHostId }
          }
          value={submissionProviderInputs}
          onChange={handleProviderInputsChange}
        />
      </PluginSlotMount>
    );
  }, [
    handleProviderInputsChange,
    isProjectless,
    projectId,
    providerHostId,
    submissionProviderInputs,
    environmentProviderInputsRegistration,
  ]);

  const compositionMachineProvider =
    selectedEnvironmentProvider?.machineProviderId === undefined ||
    selectedEnvironmentProvider.machineProviderId === null ||
    selectedEnvironmentProvider.machineInputs === undefined ||
    selectedEnvironmentProvider.machineAcceptsEmptyInputs === undefined ||
    selectedEnvironmentProvider.machineProviderPluginId === undefined
      ? null
      : {
          id: selectedEnvironmentProvider.machineProviderId,
          displayName: selectedEnvironmentProvider.displayName,
          pluginId: selectedEnvironmentProvider.machineProviderPluginId,
          inputs: selectedEnvironmentProvider.machineInputs,
          acceptsEmptyInputs:
            selectedEnvironmentProvider.machineAcceptsEmptyInputs,
        };
  const seededMachineInputs =
    !seedOverridden &&
    environmentSeed?.selectionValue === effectiveEnvironmentValue &&
    environmentSeed.providerMachine?.type === "new" &&
    environmentSeed.providerMachine.machineProviderId ===
      compositionMachineProvider?.id
      ? environmentSeed.providerMachine.inputs
      : undefined;
  const machineProviderInputs = useMachineProviderInputs({
    provider: compositionMachineProvider,
    initialValue: seededMachineInputs,
    instanceId: `new-thread-${projectId}`,
  });
  const compositionMachineProviderId = compositionMachineProvider?.id ?? null;
  const compositionMachineInputsSchema =
    compositionMachineProvider?.inputs ?? null;

  const selectedEnvironment = useMemo(
    () =>
      resolveRootComposeThreadEnvironment({
        environmentValue: effectiveEnvironmentValue,
        projectId,
        environmentProviders,
        providerMachine:
          compositionMachineProviderId !== null &&
          compositionMachineInputsSchema !== null
            ? {
                type: "new",
                machineProviderId: compositionMachineProviderId,
                inputs: machineProviderInputs.value,
              }
            : providerMachine,
        providerInputs: submissionProviderInputs,
      }),
    [
      effectiveEnvironmentValue,
      environmentProviders,
      projectId,
      submissionProviderInputs,
      compositionMachineInputsSchema,
      compositionMachineProviderId,
      machineProviderInputs.value,
      providerMachine,
    ],
  );

  const initialPromptDraft = useInitialPromptDraft(seed?.initialPrompt ?? null);
  const seedInitialPrompt = promptDraft.seedIfEmpty;
  const focusPromptBox = useCallback(() => {
    setLocalPromptBoxFocusRequest((current) => (current ?? 0) + 1);
  }, []);
  useEffect(() => {
    if (!initialPromptDraft?.text) return;
    seedInitialPrompt(initialPromptDraft);
  }, [initialPromptDraft, seedInitialPrompt]);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [isCopyingAttachments, setIsCopyingAttachments] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const isCopyingAttachmentsRef = useRef(false);
  const isSubmittingRef = useRef(false);
  const uploadPromptAttachment = useUploadPromptAttachment();
  const uploadTargetKey = `${projectId}\0${promptDraft.storageKey}`;
  const { pendingUploads, startUploads, finishUploads } =
    usePendingAttachmentUploads(uploadTargetKey);
  const isUploading = pendingUploads.length > 0;
  const currentUploadTargetRef = useRef(uploadTargetKey);
  useEffect(() => {
    currentUploadTargetRef.current = uploadTargetKey;
  }, [uploadTargetKey]);
  const handleAttachFiles = useCallback(
    (files: File[]) =>
      uploadNewThreadAttachments({
        files,
        projectId,
        promptDraft,
        uploadPromptAttachment,
        startUploads,
        finishUploads,
        currentUploadTargetRef,
        setAttachmentError,
      }),
    [
      projectId,
      promptDraft,
      uploadPromptAttachment,
      startUploads,
      finishUploads,
      setAttachmentError,
    ],
  );
  const applyPromptBoxProjectDefaults = useApplyPromptBoxProjectDefaults();
  const projectDefaultsAppliedForRef = useRef(projectId);
  const applyProjectDefaults = useCallback(
    (targetProjectId: string) => {
      projectDefaultsAppliedForRef.current = targetProjectId;
      if (selectionScope !== "new-thread") return;
      const target = projects?.find(
        (project) => project.id === targetProjectId,
      );
      if (target === undefined) return;
      applyPromptBoxProjectDefaults({
        projectId: targetProjectId,
        model: target.defaultModel,
        permissionMode: target.defaultPermissionMode,
        environmentSelectionValue:
          target.defaultEnvironment === null
            ? null
            : encodeProviderValue(
                target.defaultEnvironment.environmentProviderId,
              ),
      });
    },
    [applyPromptBoxProjectDefaults, projects, selectionScope],
  );
  useEffect(() => {
    if (projectDefaultsAppliedForRef.current === projectId) return;
    if (!isProjectless && currentProject === undefined) return;
    applyProjectDefaults(projectId);
  }, [applyProjectDefaults, currentProject, isProjectless, projectId]);
  const changeProject = useCallback(
    async (nextProjectId: string | null): Promise<ProjectChangeOutcome> => {
      const nextValue = nextProjectId ?? PERSONAL_PROJECT_ID;
      if (nextValue === projectId) {
        await onProjectChange(nextValue);
        return "unchanged";
      }
      if (
        isCopyingAttachmentsRef.current ||
        readPendingAttachmentUploads(currentUploadTargetRef.current).length >
          0 ||
        isSubmittingRef.current
      ) {
        return "refused";
      }
      return moveDraftToProject({
        nextProjectId: nextValue,
        projectId,
        attachmentPaths: getProjectStoredPromptAttachmentPaths(
          promptDraft.getCurrent().attachments,
        ),
        isCopyingAttachmentsRef,
        setIsCopyingAttachments,
        setAttachmentError,
        snapshotDraftBeforeOptionChange,
        applyProjectDefaults,
        onProjectChange,
      });
    },
    [
      applyProjectDefaults,
      onProjectChange,
      projectId,
      promptDraft,
      snapshotDraftBeforeOptionChange,
      setAttachmentError,
    ],
  );
  const handleProjectChange = useCallback(
    (nextProjectId: string | null) => {
      void changeProject(nextProjectId);
    },
    [changeProject],
  );

  const reuseEnvironmentId =
    parsedEnvironment?.type === "reuse"
      ? parsedEnvironment.environmentId
      : null;
  const projectHostId =
    reuseEnvironmentId !== null ? null : (providerHostId ?? primaryHostId);
  const panelThreadId = resolvePanelThreadId(
    reuseEnvironmentId,
    reuseThreadOptions,
  );
  const mentionTriggers = usePromptMentionTriggers();
  const mentionSourceProjectId = isProjectless ? undefined : projectId;
  const mentionSource = useMemo<PromptMentionSource>(
    () => ({
      projectId: mentionSourceProjectId,
      environmentId: reuseEnvironmentId,
      hostId: projectHostId,
      threadStorageThreadId: panelThreadId ?? undefined,
    }),
    [mentionSourceProjectId, panelThreadId, projectHostId, reuseEnvironmentId],
  );
  const defaultMentionLinkResolver = useCallback<PromptMentionLinkResolver>(
    (resource) => {
      if (resource.kind === "thread") {
        const targetProjectId = resource.projectId ?? projectId;
        return () =>
          openThread({
            navigate: navigateRoute,
            projectId: targetProjectId,
            threadId: resource.threadId,
          });
      }
      if (resource.kind === "project") {
        return () =>
          void navigate(getProjectComposeRoutePath(resource.projectId));
      }
      return null;
    },
    [navigate, navigateRoute, projectId],
  );
  const providerPromptActions = useMemo(
    () => buildProviderPromptActionProps(selectedProviderComposerActions),
    [selectedProviderComposerActions],
  );
  const { promptActions, skillsTriggers } = providerPromptActions;
  const commandSource = useMemo<CommandSuggestionSource>(
    () => ({
      projectId,
      providerId: selectedProviderId,
      commandScope: "new-thread",
      skillsTriggers,
      promptActions,
      environmentId: reuseEnvironmentId,
      hostId: projectHostId,
    }),
    [
      projectHostId,
      projectId,
      promptActions,
      reuseEnvironmentId,
      selectedProviderId,
      skillsTriggers,
    ],
  );
  const promptHistoryEnabled = usePromptHistoryEnabled();
  const { data: projectPromptHistory = [] } = useProjectPromptHistory(
    projectId,
    { enabled: promptHistoryEnabled && sidebarNavigationSettled },
  );
  const promptHistoryDrafts = useMemo(
    () => promptHistoryEntriesToDrafts(projectPromptHistory),
    [projectPromptHistory],
  );
  const promptInputEmpty = usePromptDraftInputEmpty(promptDraft);
  const seededExecutionInputSources = useMemo(
    (): CreateExecutionInputSources => ({
      ...(seed?.providerId !== undefined
        ? { providerId: "explicit" as const }
        : {}),
      ...(seed?.model !== undefined ? { model: "explicit" as const } : {}),
      ...(seed?.reasoningLevel !== undefined
        ? { reasoningLevel: "explicit" as const }
        : {}),
      ...(seed?.serviceTier !== undefined && supportsServiceTier && serviceTier
        ? { serviceTier: "explicit" as const }
        : {}),
      ...(seed?.permissionMode !== undefined
        ? { permissionMode: "explicit" as const }
        : {}),
    }),
    [
      seed?.model,
      seed?.permissionMode,
      seed?.providerId,
      seed?.reasoningLevel,
      seed?.serviceTier,
      serviceTier,
      supportsServiceTier,
    ],
  );
  const pickedEnvironment = selectedProviderMachineUnavailable
    ? null
    : (selectedEnvironment ??
      (selectionScope === "new-thread" ? seed?.environment : undefined) ??
      null);
  const environmentIsHint = serverPlacedProvider !== null;
  const hintHidden = environmentIsHint && isProjectless;
  const submissionEnvironment = !environmentIsHint
    ? pickedEnvironment
    : hintHidden
      ? SERVER_PLACED_THREAD_ENVIRONMENT
      : (pickedEnvironment ?? SERVER_PLACED_THREAD_ENVIRONMENT);
  const submissionBlocker = resolveNewThreadBlocker({
    environmentProviderInputsBlocker:
      serverPlacedProvider !== null
        ? null
        : (machineProviderInputs.blockedReason ??
          environmentProviderInputsBlocker),
    environmentSetupRequiredReason:
      serverPlacedProvider !== null
        ? null
        : (environmentSetupRequiredReason ?? machineServerAccessReason),
    signInRequiredMessage: serverPlacedSignInPrompt?.description ?? null,
    isCopyingAttachments,
    isLoadingModels,
    isSubmitting,
    isUploading,
    modelLoadError,
    projectDefaultsStatus: projectDefaultsState.status,
    projectDefaultsUnavailable,
    promptInputEmpty: false,
    providerDisplayName: selectedProviderDisplayName,
    selectedProviderId,
    selectedThreadModel,
    submissionEnvironmentUnavailable: submissionEnvironment === null,
  });
  const submissionReadinessReason = submissionBlocker?.message ?? null;
  const submissionBlockerReason = submissionBlocker?.reason ?? null;
  const submitDisabledReason =
    submissionReadinessReason ??
    (promptInputEmpty ? "Enter a prompt or attach a file." : null);
  const submitDraft = useCallback(
    async (
      blockedReason: string | null,
      { sendAt, pluginSubmission }: ComposerSubmitExtras,
    ) => {
      const submittedDraft = promptDraft.getCurrent();
      const input = promptDraftToInput(submittedDraft);
      if (
        blockedReason !== null ||
        submissionReadinessReason !== null ||
        input.length === 0 ||
        isSubmittingRef.current ||
        projectDefaultsUnavailable ||
        submissionEnvironment === null ||
        !selectedProviderId ||
        !selectedThreadModel
      ) {
        throw new Error(
          blockedReason ??
            submissionReadinessReason ??
            (input.length === 0
              ? "Type a message first."
              : "This composer is not ready to submit yet."),
        );
      }
      const sources: CreateExecutionInputSources = {
        ...executionInputSources,
        ...seededExecutionInputSources,
      };
      const request: NewThreadRequest = {
        projectId,
        providerId: selectedProviderId,
        model: selectedThreadModel,
        reasoningLevel,
        permissionMode,
        ...(supportsServiceTier && serviceTier ? { serviceTier } : {}),
        ...(Object.keys(sessionOptionSelections).length > 0
          ? { sessionOptions: sessionOptionSelections }
          : {}),
        executionInputSources: resolveSubmittedExecutionSources(
          submissionEnvironment,
          sources,
        ),
        environment: submissionEnvironment,
        input,
        ...(sendAt === undefined ? {} : { sendAt }),
        ...(pluginSubmission === undefined ? {} : { pluginSubmission }),
      };
      await submitNewThreadRequest({
        request,
        submittedDraft,
        promptDraft,
        onSubmit,
        clearReuseEnvironment,
        isSubmittingRef,
        setIsSubmitting,
        setAttachmentError,
      });
    },
    [
      clearReuseEnvironment,
      executionInputSources,
      onSubmit,
      permissionMode,
      projectDefaultsUnavailable,
      projectId,
      promptDraft,
      reasoningLevel,
      seededExecutionInputSources,
      submissionReadinessReason,
      submissionEnvironment,
      selectedProviderId,
      selectedThreadModel,
      serviceTier,
      sessionOptionSelections,
      supportsServiceTier,
      setIsSubmitting,
      setAttachmentError,
    ],
  );

  const handleSubmit = useCallback(
    (blockedReason: string | null, extras: ComposerSubmitExtras = {}) =>
      submitDraft(blockedReason, extras),
    [submitDraft],
  );

  const handleProviderChange = useDraftPreservingOptionChange(
    selectedProviderId,
    setSelectedProviderId,
    snapshotDraftBeforeOptionChange,
  );
  const handleModelChange = useDraftPreservingOptionChange(
    selectedModel,
    setSelectedModel,
    snapshotDraftBeforeOptionChange,
  );
  const handleReasoningChange = useDraftPreservingOptionChange(
    reasoningLevel,
    setReasoningLevel,
    snapshotDraftBeforeOptionChange,
  );
  const handlePermissionChange = useDraftPreservingOptionChange(
    permissionMode,
    setPermissionMode,
    snapshotDraftBeforeOptionChange,
  );
  const handleServiceTierChange = useDraftPreservingOptionChange(
    serviceTier,
    setServiceTier,
    snapshotDraftBeforeOptionChange,
  );
  const handleWorktreeChange = useCallback(
    (environmentId: string) => {
      changeEnvironment(encodeReuseValue(environmentId));
    },
    [changeEnvironment],
  );
  const handleSelectReuse = useCallback(() => {
    setRequestedReuseOptions(true);
    changeEnvironment(REUSE_VALUE_WITHOUT_ENVIRONMENT);
  }, [changeEnvironment]);

  const pickerLocksRef = useRef<NewThreadComposerLocks>({});
  const selectionState =
    useCommittedComposerState<NewThreadComposerSelectionState>((version) => ({
      version,
      isSettled:
        modelCatalogIsSettled &&
        !environmentInputsPending &&
        selectedReuseEnvironment?.status !== "pending",
      requestedProjectId: requestedCandidate,
      projectId,
      selectedProviderId,
      selectedThreadModel,
      reasoningLevel,
      serviceTier,
      supportsServiceTier,
      permissionMode,
      submissionEnvironment,
      providerIds,
      changeProject,
      changeEnvironment,
      changeProvider: handleProviderChange,
      changeModel: handleModelChange,
      changeReasoning: handleReasoningChange,
      changeServiceTier: handleServiceTierChange,
      changePermissionMode: handlePermissionChange,
    }));
  const composerSelection = useMemo(
    () => ({
      projectId,
      ...(submissionEnvironment === null
        ? {}
        : { environment: submissionEnvironment }),
      ...readExecutionSelection({
        selectedProviderId,
        selectedThreadModel,
        reasoningLevel,
        serviceTier,
        supportsServiceTier,
        permissionMode,
      }),
    }),
    [
      permissionMode,
      projectId,
      reasoningLevel,
      selectedProviderId,
      selectedThreadModel,
      serviceTier,
      submissionEnvironment,
      supportsServiceTier,
    ],
  );
  const { getSelection, subscribeSelection } = useComposerHostSelection(
    promptDraft.storageKey,
    composerSelection,
  );
  const pendingSelectionRef = useRef<Promise<unknown>>(Promise.resolve());
  const applySelection = useCallback(
    (
      selection: ExperimentalComposerSelection,
    ): Promise<ExperimentalComposerSelection> =>
      applyNewThreadComposerSelection(
        selection,
        selectionState,
        pickerLocksRef.current,
      ),
    [selectionState],
  );
  const setSelection = useCallback(
    (selection: ExperimentalComposerSelection) => {
      const run = pendingSelectionRef.current.then(
        () => applySelection(selection),
        () => applySelection(selection),
      );
      pendingSelectionRef.current = run;
      return run;
    },
    [applySelection],
  );

  const pluginComposerHost = useMemo<PluginComposerHost>(
    () => ({
      scope: { kind: "new-thread", projectId },
      textEffectKey: promptDraft.storageKey,
      getCurrent: promptDraft.getCurrent,
      subscribeDraft: promptDraft.subscribe,
      getSelection,
      subscribeSelection,
      setDraft: promptDraft.setDraft,
      focus: focusPromptBox,
      sendsOnEnter: true,
      setSelection,
    }),
    [
      focusPromptBox,
      getSelection,
      projectId,
      promptDraft.getCurrent,
      promptDraft.setDraft,
      promptDraft.storageKey,
      promptDraft.subscribe,
      setSelection,
      subscribeSelection,
    ],
  );

  const restoreHistoryDraft = useCallback(
    (draft: PromptDraftState) =>
      createCoreComposerActions(pluginComposerHost).restoreDraft(draft),
    [pluginComposerHost],
  );

  const renderPromptBox = useCallback(
    (options: NewThreadComposerPromptOptions) => {
      const locks = options.locks ?? {};
      pickerLocksRef.current = locks;
      const disabledReason = options.blocker?.message ?? submitDisabledReason;
      return (
        <LiveDraftNewThreadPromptBox
          blockerReason={
            options.blocker ? options.blocker.reason : submissionBlockerReason
          }
          promptDraft={promptDraft}
          id={options.id}
          focusRequest={promptBoxFocusRequest}
          onSubmit={(extras) =>
            handleSubmit(options.blocker?.message ?? null, extras)
          }
          isSubmitting={isSubmitting}
          disabled={disabledReason !== null}
          disabledReason={disabledReason ?? undefined}
          placeholder={options.placeholder}
          mentionMenuPlacement={options.mentionMenuPlacement}
          autoFocus={options.autoFocus}
          pluginComposerHost={options.pluginComposerHost ?? pluginComposerHost}
          textEffects={options.textEffects ?? textEffects}
          history={{
            entries: promptHistoryDrafts,
            onSelectEntry: restoreHistoryDraft,
            resetKey: projectId,
          }}
          typeahead={{
            mention: {
              triggers: mentionTriggers,
              source: mentionSource,
              resolveLink:
                options.resolveMentionLink ?? defaultMentionLinkResolver,
            },
            command: { source: commandSource },
          }}
          attachments={{
            pendingUploads,
            projectId,
            onAttachFiles: handleAttachFiles,
            onUpdate: promptDraft.updateAttachments,
            isAttaching: isUploading || isCopyingAttachments,
            error: attachmentError,
          }}
          promptActions={promptActions}
          modeConfig={{
            environment: {
              hidden: hintHidden,
              value: effectiveEnvironmentValue,
              sources: projectSources,
              disabled: locks.environment,
              isLoading: environmentProviders === undefined,
              providers: environmentProviders ?? [],
              providersByHostId: environmentProvidersByHostId,
              selectedProviderHostId: providerHostId,
              inputsControlProviderIds,
              onSelectProvider: handleSelectProvider,
              onSelectHost: handleSelectHost,
              onSelectReuse: handleSelectReuse,
              ...(!isProjectless && options.onRequestMachineSetup
                ? { onRequestMachineSetup: options.onRequestMachineSetup }
                : {}),
            },
            worktree: {
              options: reuseThreadOptions,
              value: reuseEnvironmentId,
              onChange: handleWorktreeChange,
              disabled: locks.environment,
            },
            permission: {
              value: permissionMode,
              options: permissionModeOptions,
              onChange: handlePermissionChange,
              supported: supportsPermissionModeSelection,
            },
            sessionOptionsControl:
              placedSessionOptions.footer.length === 0 ? null : (
                <SessionOptionsMenu
                  options={placedSessionOptions.footer}
                  choices={NO_SESSION_OPTION_CHOICES}
                  onChange={setSessionOption}
                />
              ),
            environmentProviderInputsSlot,
            machineProviderInputsSlot: machineProviderInputs.control,
            banner:
              options.banner ??
              (serverPlacedSignInPrompt !== null ? (
                <ProviderRequirementBanner
                  title={serverPlacedSignInPrompt.title}
                  description={serverPlacedSignInPrompt.description}
                  action={
                    <Button
                      type="button"
                      size="sm"
                      className="h-8 shrink-0 px-3"
                      onClick={() =>
                        void navigate(
                          getSettingsTargetPath({
                            pluginId: serverPlacedSignInPrompt.pluginId,
                          }),
                        )
                      }
                    >
                      Sign in
                    </Button>
                  }
                />
              ) : serverPlacedProvider !==
                null ? null : machineServerAccessReason !== null ? (
                <ProviderRequirementBanner
                  title={MACHINE_SERVER_ACCESS_TITLE}
                  description={machineServerAccessReason}
                  action={
                    <Button
                      type="button"
                      size="sm"
                      className="h-8 shrink-0 px-3"
                      onClick={() =>
                        void navigate(
                          getSettingsTargetPath({ section: "machines" }),
                        )
                      }
                    >
                      Set up machine access
                    </Button>
                  }
                />
              ) : setupRequiredProvider === null ? null : (
                <ProviderRequirementBanner
                  title={`${setupRequiredProvider.displayName} needs configuration`}
                  description={environmentSetupRequiredReason}
                  action={
                    <Button
                      type="button"
                      size="sm"
                      className="h-8 shrink-0 px-3"
                      onClick={() =>
                        void navigate(
                          getSettingsTargetPath({
                            pluginId: setupRequiredProvider.pluginId,
                          }),
                        )
                      }
                    >
                      Configure {setupRequiredProvider.displayName}
                    </Button>
                  }
                />
              )),
          }}
          project={{
            projects: projectOptions,
            value: options.allowNoProject && isProjectless ? null : projectId,
            onChange: handleProjectChange,
            allowNoProject: options.allowNoProject,
            ...(environmentIsHint
              ? {
                  noProjectLabel: SERVER_PLACED_NO_PROJECT_LABEL,
                  noProjectIcon: SERVER_PLACED_NO_PROJECT_ICON,
                }
              : {}),
            createProject: options.createProject,
            isLoading: !sidebarNavigationSettled,
            disabled:
              locks.project ||
              isUploading ||
              isCopyingAttachments ||
              isSubmitting,
            showChevronWhenDisabled: !locks.project,
          }}
          execution={{
            providerRouting: executionOptionsRouting,
            provider: {
              options: providerOptions,
              selectedId: selectedProviderId,
              onChange: locks.provider ? undefined : handleProviderChange,
              hasMultiple: hasMultipleProviders,
            },
            model: {
              active: activeModel,
              selected: selectedModel,
              options: modelOptions,
              moreOptions: moreModelOptions,
              isLoading: isLoadingModels,
              loadFailed: modelLoadFailed,
              loadError: modelLoadError,
              onChange: handleModelChange,
            },
            serviceTier: {
              value: serviceTier,
              onChange: handleServiceTierChange,
              supported: supportsServiceTier,
              supportByProvider: serviceTierSupportByProvider,
              options: serviceTierOptions,
            },
            reasoning: {
              value: reasoningLevel,
              options: reasoningOptions,
              isLoading: isLoadingReasoning,
              onChange: handleReasoningChange,
            },
            ...(pickerSessionOptionSections.length === 0
              ? {}
              : {
                  agentOptions: {
                    sections: pickerSessionOptionSections,
                    onChange: setSessionOption,
                  },
                }),
          }}
        />
      );
    },
    [
      activeModel,
      attachmentError,
      commandSource,
      defaultMentionLinkResolver,
      effectiveEnvironmentValue,
      environmentProviders,
      environmentProvidersByHostId,
      executionOptionsRouting,
      handleAttachFiles,
      handleModelChange,
      handlePermissionChange,
      handleProjectChange,
      handleProviderChange,
      handleReasoningChange,
      handleSelectProvider,
      handleSelectHost,
      handleSelectReuse,
      handleServiceTierChange,
      handleSubmit,
      handleWorktreeChange,
      hasMultipleProviders,
      isCopyingAttachments,
      isLoadingModels,
      isProjectless,
      isSubmitting,
      isUploading,
      pendingUploads,
      modelLoadError,
      modelLoadFailed,
      modelOptions,
      moreModelOptions,
      permissionMode,
      permissionModeOptions,
      projectId,
      projectOptions,
      projectSources,
      promptActions,
      promptBoxFocusRequest,
      promptDraft,
      promptHistoryDrafts,
      restoreHistoryDraft,
      mentionSource,
      mentionTriggers,
      pluginComposerHost,
      providerOptions,
      reasoningLevel,
      reasoningOptions,
      isLoadingReasoning,
      reuseEnvironmentId,
      reuseThreadOptions,
      selectedModel,
      selectedProviderId,
      serviceTier,
      serviceTierSupportByProvider,
      sidebarNavigationSettled,
      supportsPermissionModeSelection,
      supportsServiceTier,
      submitDisabledReason,
      submissionBlockerReason,
      machineServerAccessReason,
      serverPlacedProvider,
      environmentIsHint,
      hintHidden,
      serverPlacedSignInPrompt,
      setupRequiredProvider,
      environmentSetupRequiredReason,
      navigate,
      environmentProviderInputsSlot,
      machineProviderInputs.control,
      inputsControlProviderIds,
      providerHostId,
      textEffects,
      serviceTierOptions,
      pickerSessionOptionSections,
      placedSessionOptions.footer,
      setSessionOption,
    ],
  );

  return (
    <NewThreadComposerStateRenderer
      render={children}
      state={{
        projectId,
        isProjectless,
        projects,
        sidebarNavigation: sidebarNavigationQuery.data,
        sidebarNavigationError: sidebarNavigationQuery.isError,
        currentProject,
        projectSources,
        connectedHostIds,
        primaryHostId,
        parsedEnvironment,
        projectHostId,
        panelThreadId,
        selectedProviderId,
        promptDraft,
        focusPromptBox,
        pluginComposerHost,
        textEffects,
        isSubmitting,
        seedEnvironmentSelectionValue: setCreationEnvironmentSelectionValue,
        hostSelectionReady:
          sidebarNavigationSettled &&
          !hostsQuery.isPending &&
          registeredEnvironmentProviders !== undefined &&
          projectEnvironmentProviders !== undefined,
        selectHostForNewEnvironment,
        setEnvironmentSelectionValue: changeEnvironment,
        setProviderModelReasoning,
        setPermissionMode,
        setServiceTier,
        renderPromptBox,
      }}
    />
  );
}
