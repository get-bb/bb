// @vitest-environment jsdom

import { unavailablePluginActionContext } from "@/lib/plugin-action-context-provider";
import { createPluginPanelController } from "@/lib/plugin-panel-controller";
import {
  useEffect,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { createStore, Provider } from "jotai";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  defaultAppSettings,
  type Environment,
  type Host,
  PERSONAL_PROJECT_ID,
  type ProjectExecutionDefaults,
  type ThreadListEntry,
  type ThreadSessionOption,
} from "@bb/domain";
import {
  act,
  cleanup,
  fireEvent,
  render as renderWithoutQueryClient,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  createMemoryRouter,
  MemoryRouter,
  RouterProvider,
} from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BbHttpError } from "@bb/sdk/browser";
import { sdk } from "@/lib/sdk";
import type {
  ExperimentalComposerSelection,
  NewThreadRequest,
  PluginEnvironmentProviderInputsProps,
} from "@get-bb/plugin-sdk";
import type {
  SystemEnvironmentProvider,
  SystemMachineProvider,
} from "@bb/server-contract";
import {
  NewThreadComposer,
  type NewThreadComposerState,
} from "@/components/promptbox/NewThreadComposer";
import { setComposerSelectionSettleTimeoutForTest } from "@/components/promptbox/composer-selection-settle";
import type {
  ComposerDraftStore,
  PluginComposerHost,
} from "@/components/plugin/plugin-composer-host";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { encodeReuseValue } from "@/components/pickers/environment-picker-value";
import {
  useRootComposeReuseEnvironment,
  useSetRootComposeProjectId,
} from "@/lib/root-compose-selection";
import { openNewThread } from "@/lib/split-layout/openNewThread";
import { getPromptDraftAccessor } from "@/hooks/usePromptDraftStorage";
import {
  makeEnvironment,
  makeThreadListEntry,
} from "@bb/test-helpers/domain-fixtures";
import { createDeferredPromise } from "@bb/test-helpers";
import type { PromptDraftAttachment } from "@bb/client-core";
import { makeProjectWithThreadsResponse } from "@/test/fixtures/projects";
import { makeThreadResponse } from "@/test/fixtures/thread-responses";
import { RootComposeView } from "@/views/RootComposeView";
import { DefaultPaneContextProvider } from "@/views/thread-detail/PaneContext";
import { ROOT_COMPOSE_FIXED_PANEL_STATE_ID } from "@/views/RootComposePanelTabContent";
import { resetFixedPanelTabsStateForTest } from "@/lib/fixed-panel-tabs";
import {
  createEmptyFixedPanelTabsState,
  createTerminalFixedPanelTab,
  getFixedPanelTabsStateStorageKey,
  parseFixedPanelTabsState,
  serializeFixedPanelTabsState,
} from "@/lib/fixed-panel-tabs-state";
import { buildPluginPaletteActions } from "@/lib/command-palette/palette-plugin-actions";
import { getFocusedAppPanelController } from "@/lib/app-navigation-host";
import { useFixedPanelTabsState } from "@/lib/fixed-panel-tabs";
import { openPluginDetailsInWorkspace } from "./plugin-detail-opener";
import { PluginNewThreadComposer } from "./PluginNewThreadComposer";
import { PluginContext } from "./plugin-context";
import { initialPromptSeedFromComposer } from "@/lib/initial-prompt-seed";
import { buildPluginEditThreadPrompt } from "@/lib/resource-edit-prompt";

function PanedRootComposeView() {
  return (
    <DefaultPaneContextProvider
      paneId="main"
      onRequestClose={null}
      navigateInPane={() => {}}
    >
      <RootComposeView />
    </DefaultPaneContextProvider>
  );
}

function render(element: ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return renderWithoutQueryClient(element, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  });
}

const mocks = vi.hoisted(() => ({
  unknownReasoning: false,
  promptBoxProps: [] as Array<Record<string, any>>,
  copyAttachments: vi.fn(),
  uploadAttachment: vi.fn(),
  projectThreads: [] as ThreadListEntry[],
  sidebarNavigationSettled: true,
  sidebarNavigationReplayed: false,
  extraProjects: [] as Array<Record<string, unknown>>,
  promptHistoryQueryOptions: [] as Array<{ enabled?: boolean } | undefined>,
  environmentProviders: [] as unknown[],
  closeTerminal: vi.fn(() => Promise.resolve()),
  plugins: [] as unknown[],
  serverAccessReady: true,
  machineProviders: [] as SystemMachineProvider[],
  modelsLoading: false,
  modelsLoadingListeners: new Set<() => void>(),
  projectDefaults: undefined as ProjectExecutionDefaults | null | undefined,
  projectDefaultsListeners: new Set<() => void>(),
  permissionCeiling: undefined as "accept-edits" | "auto" | "full" | undefined,
  modelSessionOptions: undefined as ThreadSessionOption[] | undefined,
  openCreateDialogThen: vi.fn(),
  serverPlacedProviderOffered: false,
}));

beforeEach(() => {
  vi.mocked(sdk.environments.get).mockReset();
  mocks.projectDefaults = undefined;
});

function subscribeToProjectDefaults(onChange: () => void) {
  mocks.projectDefaultsListeners.add(onChange);
  return () => {
    mocks.projectDefaultsListeners.delete(onChange);
  };
}

function resolveProjectDefaults(defaults: ProjectExecutionDefaults | null) {
  act(() => {
    mocks.projectDefaults = defaults;
    for (const listener of mocks.projectDefaultsListeners) listener();
  });
}

function subscribeToModelsLoading(onChange: () => void) {
  mocks.modelsLoadingListeners.add(onChange);
  return () => {
    mocks.modelsLoadingListeners.delete(onChange);
  };
}

function setModelsLoading(loading: boolean) {
  act(() => {
    mocks.modelsLoading = loading;
    for (const listener of mocks.modelsLoadingListeners) listener();
  });
}

vi.mock("@/views/RootComposePanelCommandHandlers", () => ({
  RootComposePanelCommandHandlers: ({
    onClose,
  }: {
    onClose: () => boolean;
  }) => {
    const { secondary } = useFixedPanelTabsState("root-compose", null);
    const active = secondary.tabs.find(
      (tab) => tab.id === secondary.activeTabId,
    );
    return (
      <button
        data-active-detail={
          active?.kind === "plugin-detail" ? active.detailKey : ""
        }
        onClick={onClose}
      >
        Close panel command
      </button>
    );
  },
}));

vi.mock("@/components/secondary-panel/SecondaryPanelLayout", () => ({
  SecondaryPanelLayout: ({ main }: { main: ReactNode }) => main,
}));

vi.mock("@/hooks/queries/thread-terminal-queries", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/queries/thread-terminal-queries")
    >();
  return {
    ...actual,
    useTerminals: () => ({ data: undefined }),
    useEnvironmentTerminals: () => ({ data: undefined }),
    useCloseTerminal: () => ({ mutateAsync: mocks.closeTerminal }),
  };
});

vi.mock("@/components/promptbox/NewThreadPromptBox", () => ({
  NewThreadPromptBox: (props: Record<string, any>) => {
    mocks.promptBoxProps.push(props);
    return (
      <div data-testid="new-thread-prompt-box">
        {props.modeConfig?.banner ?? null}
        {props.modeConfig?.environmentProviderInputsSlot ?? null}
      </div>
    );
  },
}));

vi.mock("@/hooks/queries/environment-provider-queries", () => ({
  useSystemEnvironmentProviders: () => ({
    providers: mocks.environmentProviders,
  }),
}));

vi.mock("@/hooks/queries/machine-provider-queries", () => ({
  useSystemMachineProviders: () => ({ providers: mocks.machineProviders }),
}));

vi.mock("@/hooks/queries/plugin-settings-queries", () => ({
  usePluginList: () => ({ data: { plugins: mocks.plugins } }),
  useCachedPluginList: () => undefined,
}));

vi.mock("@/lib/sdk", () => ({
  sdk: {
    environments: { get: vi.fn() },
    threads: { spawn: vi.fn() },
    projects: { attachments: { copy: mocks.copyAttachments } },
    system: {
      experimental_recordTelemetryEvent: vi
        .fn()
        .mockRejectedValue(new Error("Telemetry unavailable")),
    },
  },
}));

const PROJECT = makeProjectWithThreadsResponse({
  id: "proj_1",
  name: "Project One",
  defaultExecutionOptions: {
    providerId: "codex",
    model: "gpt-5.6",
    serviceTier: "default",
    reasoningLevel: "medium",
    permissionMode: "auto",
  },
  sources: [
    {
      id: "src_1",
      projectId: "proj_1",
      type: "local_path",
      hostId: "host_1",
      path: "/repo",
      isDefault: true,
      createdAt: 0,
      updatedAt: 0,
    },
    {
      id: "src_remote",
      projectId: "proj_1",
      type: "local_path",
      hostId: "host_2",
      path: "/remote-repo",
      isDefault: false,
      createdAt: 0,
      updatedAt: 0,
    },
  ],
});

const OTHER_PROJECT = makeProjectWithThreadsResponse({
  ...PROJECT,
  id: "proj_2",
  name: "Project Two",
  sources: [{ ...PROJECT.sources[0], id: "src_2", projectId: "proj_2" }],
});

const UNCACHED_DEFAULTS_PROJECT = makeProjectWithThreadsResponse({
  ...PROJECT,
  id: "proj_3",
  name: "Project Three",
  defaultExecutionOptions: null,
  sources: [{ ...PROJECT.sources[0], id: "src_3", projectId: "proj_3" }],
});

const UNCACHED_PROJECT_DEFAULTS: ProjectExecutionDefaults = {
  providerId: "codex",
  model: "gpt-5.6-sol",
  serviceTier: "default",
  reasoningLevel: "high",
  permissionMode: "full",
};

vi.mock("@/hooks/queries/sidebar-navigation-query", () => ({
  useSidebarNavigation: () =>
    mocks.sidebarNavigationSettled
      ? {
          data: {
            sections: [],
            projects: [
              { ...PROJECT, threads: mocks.projectThreads },
              OTHER_PROJECT,
              ...mocks.extraProjects,
            ],
            personalProject: makeProjectWithThreadsResponse({
              id: "personal",
              kind: "personal",
              name: "Personal",
              sources: [],
              threads: [],
            }),
          },
          isError: false,
          isLoading: false,
          isPending: false,
          isSuccess: true,
          isPlaceholderData: mocks.sidebarNavigationReplayed,
        }
      : {
          data: undefined,
          isError: false,
          isLoading: true,
          isPending: true,
          isSuccess: false,
          isPlaceholderData: false,
        },
}));

vi.mock("@/hooks/queries/host-queries", () => ({
  useHosts: () => ({
    data: [
      { id: "host_1", name: "Machine" },
      { id: "host_2", name: "Other machine", status: "connected" },
    ],
  }),
  selectHosts: <T,>(hosts: T[] | undefined) => hosts ?? [],
  selectPrimaryHost: (
    hosts: Array<{ id: string }> | undefined,
    primaryHostId: string | null,
  ) => hosts?.find((host) => host.id === primaryHostId) ?? hosts?.[0] ?? null,
}));

vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemProviders: () => ({ data: undefined }),
  useProviderDirectory: () => ({ data: undefined }),
  useSystemProviderStates: () => ({ data: undefined, isPending: false }),
  useKnownProviderModelCatalogScope: () => undefined,
  useHostProviderCliStatus: () => ({ data: undefined }),
  useSystemConfig: () => ({
    data: {
      primaryHostId: "host_1",
      generalSettings: defaultAppSettings,
      experiments: { serverRoutes: false },
      serverAccess: {
        providers: [
          {
            id: "connect",
            displayName: "bb connect",
            description: "Use a private getbb.app address.",
            pluginId: "connect",
            routeKind: "relay",
            enabled: true,
            availability: mocks.serverAccessReady
              ? { status: "available", serverUrl: "https://sawyer.getbb.app" }
              : { status: "setup-required", message: "Pair with bb connect" },
            urls: mocks.serverAccessReady ? ["https://sawyer.getbb.app"] : [],
          },
        ],
        effectiveUrl: null,
        urlSource: null,
        localNetwork: {
          bindHost: "127.0.0.1",
          addresses: [],
          listenerError: null,
        },
      },
    },
  }),
  useSystemExecutionOptions: () =>
    useSyncExternalStore(subscribeToModelsLoading, () => mocks.modelsLoading)
      ? {
          data: undefined,
          isLoading: true,
          isError: false,
          isPlaceholderData: false,
        }
      : {
          data: {
            permissionCeiling: mocks.permissionCeiling,
            providers: [
              {
                id: "codex",
                displayName: "Codex",
                logoUrl: null,
                capabilities: {
                  supportsServiceTier: false,
                  permissionModes: ["auto", "accept-edits", "full"],
                },
                composerActions: [],
              },
              {
                id: "claude-code",
                displayName: "Claude Code",
                logoUrl: null,
                capabilities: {
                  supportsServiceTier: false,
                  permissionModes: ["auto", "accept-edits", "full"],
                },
                composerActions: [],
              },
              ...(mocks.serverPlacedProviderOffered
                ? [
                    {
                      id: "bb-harness",
                      pluginId: "bb--harness",
                      displayName: "bb harness",
                      placement: "server" as const,
                      logoUrl: null,
                      capabilities: {
                        supportsServiceTier: false,
                        permissionModes: ["full"],
                      },
                      composerActions: [],
                    },
                  ]
                : []),
            ],
            models: [
              {
                model: "gpt-5.6",
                displayName: "GPT-5.6",
                isDefault: true,
                sessionOptions: mocks.modelSessionOptions,
                reasoningDiscovery: "known" as const,
                supportedReasoningEfforts: mocks.unknownReasoning
                  ? []
                  : [
                      { reasoningEffort: "low" },
                      { reasoningEffort: "medium" },
                      { reasoningEffort: "high" },
                    ],
              },
              {
                model: "gpt-5.6-sol",
                displayName: "GPT-5.6 Sol",
                isDefault: false,
                sessionOptions: mocks.modelSessionOptions,
                reasoningDiscovery: "known" as const,
                supportedReasoningEfforts: mocks.unknownReasoning
                  ? []
                  : [
                      { reasoningEffort: "medium" },
                      { reasoningEffort: "high" },
                    ],
              },
            ],
            selectedOnlyModels: [],
            modelLoadError: null,
          },
          isLoading: false,
          isError: false,
          isPlaceholderData: false,
        },
}));

vi.mock("@/hooks/queries/thread-panel-queries", () => ({
  useThreadStorageFiles: () => ({
    data: undefined,
    error: null,
    isLoading: false,
    refetch: vi.fn(),
  }),
}));
vi.mock("@/hooks/queries/file-preview-queries", () => ({
  useThreadStorageFilePreview: () => ({
    data: undefined,
    error: null,
    isLoading: false,
  }),
}));

vi.mock("@/hooks/queries/project-queries", () => ({
  stripProjectThreads: (project: unknown) => project,
  useProjectPromptHistory: (
    _projectId: unknown,
    options?: { enabled?: boolean },
  ) => {
    mocks.promptHistoryQueryOptions.push(options);
    return { data: [] };
  },
  useProjectSourceBranches: () => ({
    data: {
      branches: ["main", "release"],
      branchesTruncated: false,
      checkout: { kind: "branch", branchName: "main" },
      defaultBranch: "main",
      defaultBranchRelation: null,
      hasUncommittedChanges: false,
      operation: { kind: "none" },
      originDefaultBranch: null,
      remoteBranches: [],
      remoteBranchesTruncated: false,
      selectedBranch: null,
      defaultWorktreeBaseBranch: null,
    },
    isLoading: false,
    isFetching: false,
    refetch: vi.fn(),
  }),
}));

vi.mock("@/hooks/queries/project-default-execution-options-query", () => ({
  useProjectDefaultExecutionOptions: () => {
    const data = useSyncExternalStore(
      subscribeToProjectDefaults,
      () => mocks.projectDefaults,
    );
    return data === undefined
      ? { data }
      : { data, isSuccess: true, isError: false, isPlaceholderData: false };
  },
}));

vi.mock("@/hooks/mutations/project-mutations", () => ({
  useUploadPromptAttachment: () => ({
    mutateAsync: mocks.uploadAttachment,
    isPending: false,
  }),
}));

vi.mock("@/hooks/usePromptMentions", async () =>
  (await import("@/test/fixtures/composer-search")).fakePromptMentionsModule(),
);

vi.mock("@/hooks/useCommandSuggestions", async () =>
  (
    await import("@/test/fixtures/composer-search")
  ).fakeCommandSuggestionsModule(),
);

vi.mock("@/hooks/useQuickCreateProject", () => ({
  useQuickCreateProjectController: () => ({
    hostId: null,
    hostName: null,
    hosts: [],
    isAvailable: false,
    isCreating: false,
    openCreateDialog: vi.fn(),
    openCreateDialogThen: mocks.openCreateDialogThen,
    platform: null,
    projectPathDialog: {
      isOpen: false,
      onOpenChange: vi.fn(),
      target: null,
    },
    submitProjectPath: vi.fn(),
  }),
}));

vi.mock("@/components/dialogs/ProjectMachineSetupDialog", () => ({
  ProjectMachineSetupDialog: () => null,
}));

vi.mock("@/views/RootComposeSecondaryContent", () => ({
  useRootComposePinnedPanelToggleBoxClassName: () => "",
  RootComposeSecondaryContent: ({ children }: { children: ReactNode }) =>
    children,
}));

function latestPromptBoxProps(): Record<string, any> {
  const props = mocks.promptBoxProps.at(-1);
  expect(props).toBeDefined();
  return props as Record<string, any>;
}

function promptBoxDraft(): ComposerDraftStore {
  return latestPromptBoxProps().draft;
}

function promptBoxText(): string {
  return promptBoxDraft().getCurrent().text;
}

function typeInPromptBox(text: string): void {
  const draft = promptBoxDraft();
  draft.setDraft({ ...draft.getCurrent(), text, mentions: [] });
}

function RootReuseProbe() {
  const [reuseEnvironment, setReuseEnvironment] =
    useRootComposeReuseEnvironment();
  return (
    <button
      type="button"
      data-testid="root-reuse-probe"
      data-value={reuseEnvironment}
      onClick={() => setReuseEnvironment("reuse:env-root")}
    />
  );
}

function ForkSeedSurface({ composer }: { composer: NewThreadComposerState }) {
  const { seedEnvironmentSelectionValue } = composer;
  useEffect(() => {
    seedEnvironmentSelectionValue(encodeReuseValue("env-source"));
  }, [seedEnvironmentSelectionValue]);
  return composer.renderPromptBox({ mentionMenuPlacement: "bottom" });
}

function composerElement(
  seed: NewThreadRequest,
  onSubmit: (request: NewThreadRequest) => void | Promise<void>,
  draftKey: string,
) {
  return (
    <MemoryRouter>
      <PluginNewThreadComposer
        draftKey={draftKey}
        defaultProjectId={seed.projectId}
        defaultProviderId={seed.providerId}
        defaultModel={seed.model}
        defaultReasoningLevel={seed.reasoningLevel}
        defaultServiceTier={seed.serviceTier}
        defaultPermissionMode={seed.permissionMode}
        defaultEnvironment={seed.environment}
        initialPrompt="review every PR for slop"
        onSubmit={onSubmit}
      />
    </MemoryRouter>
  );
}

function renderComposer(
  seed: NewThreadRequest,
  onSubmit: (request: NewThreadRequest) => void | Promise<void>,
  draftKey: string,
) {
  return render(composerElement(seed, onSubmit, draftKey));
}

const BRANCH_INPUTS_SCHEMA = {
  type: "object",
  properties: { branch: { type: "object" } },
  required: ["branch"],
};

const CHECKOUT_PROVIDER: SystemEnvironmentProvider = {
  machineProviderId: null,
  id: "project-checkout",
  displayName: "Project checkout",
  description: "Prepare a workspace for this thread.",
  icon: "Laptop",
  logoUrl: null,
  pluginId: "environment-project-checkout",
  acceptsEmptyInputs: true,
  machineAvailability: {},
  availability: null,
  requires: {
    projectCheckout: true,
    gitCheckout: false,
    gitRemote: false,
    projectless: false,
  },
  inputs: {
    type: "object",
    properties: { branch: { type: "object" }, path: { type: "string" } },
  },
};

const PERSONAL_WORKSPACE_PROVIDER: SystemEnvironmentProvider = {
  machineProviderId: null,
  id: "personal-workspace",
  displayName: "Personal folder",
  description: "Prepare a workspace for this thread.",
  icon: "Folder",
  logoUrl: null,
  pluginId: "environment-personal-workspace",
  acceptsEmptyInputs: true,
  machineAvailability: {},
  availability: null,
  requires: {
    projectCheckout: false,
    gitCheckout: false,
    gitRemote: false,
    projectless: true,
  },
  inputs: null,
};

const MANAGED_WORKTREE_SUGAR_PROVIDER: SystemEnvironmentProvider = {
  machineProviderId: null,
  id: "git-worktree",
  displayName: "Worktree",
  description: "Prepare a workspace for this thread.",
  icon: "GitBranch",
  logoUrl: null,
  pluginId: "environment-git-worktree",
  acceptsEmptyInputs: false,
  machineAvailability: {},
  availability: null,
  requires: {
    projectCheckout: true,
    gitCheckout: true,
    gitRemote: false,
    projectless: false,
  },
  inputs: BRANCH_INPUTS_SCHEMA,
};

const EMPTY_SLOT_REGISTRATIONS = {
  homepageSections: [],
  settingsSections: [],
  navPanels: [],
  threadPanelActions: [],
  sidebarFooterActions: [],
  fileOpeners: [],
  messageDirectives: [],
};

const DEFAULT_BRANCH_INPUTS = { branch: { kind: "default" } };

function WorktreeInputsControl({
  value,
  onChange,
}: PluginEnvironmentProviderInputsProps) {
  useEffect(() => {
    if (value === null) {
      onChange({ status: "ready", value: DEFAULT_BRANCH_INPUTS });
    }
  }, [onChange, value]);
  return (
    <button
      type="button"
      data-testid="worktree-default-branch"
      onClick={() =>
        onChange({ status: "ready", value: DEFAULT_BRANCH_INPUTS })
      }
    >
      default branch
    </button>
  );
}

function registerWorktreeInputsControl(): void {
  setPluginSlotRegistrations("environment-git-worktree", {
    ...EMPTY_SLOT_REGISTRATIONS,
    environmentProviderInputs: [
      {
        environmentProviderId: "git-worktree",
        component: WorktreeInputsControl,
      },
    ],
  });
}

function CheckoutInputsControl({
  value,
  onChange,
}: PluginEnvironmentProviderInputsProps) {
  useEffect(() => {
    if (value === null) onChange({ status: "ready", value: {} });
  }, [onChange, value]);
  return null;
}

function registerCheckoutInputsControl(): void {
  setPluginSlotRegistrations("environment-project-checkout", {
    ...EMPTY_SLOT_REGISTRATIONS,
    environmentProviderInputs: [
      {
        environmentProviderId: "project-checkout",
        component: CheckoutInputsControl,
      },
    ],
  });
}

const STORED_REQUEST: NewThreadRequest = {
  projectId: "proj_1",
  providerId: "claude-code",
  model: "gpt-5.6-sol",
  reasoningLevel: "high",
  permissionMode: "full",
  executionInputSources: {
    providerId: "explicit",
    model: "explicit",
    reasoningLevel: "explicit",
    permissionMode: "explicit",
  },
  environment: {
    type: "provider",
    environmentProviderId: "git-worktree",
    machine: { type: "existing", hostId: "host_1" },
    inputs: { branch: { kind: "named", name: "release" } },
  },
  input: [{ type: "text", text: "review every PR for slop", mentions: [] }],
};

const ignoreReportedSubmitError = () => {};

function pressSubmit(): void {
  void Promise.resolve(latestPromptBoxProps().onSubmit()).catch(
    ignoreReportedSubmitError,
  );
}

async function submit(): Promise<void> {
  await act(async () => {
    pressSubmit();
  });
}

describe("PluginNewThreadComposer seeding", () => {
  beforeEach(() => {
    resetFixedPanelTabsStateForTest();
    mocks.closeTerminal.mockClear();
    mocks.modelSessionOptions = undefined;
    mocks.unknownReasoning = false;
    mocks.promptBoxProps.length = 0;
    mocks.promptHistoryQueryOptions.length = 0;
    mocks.copyAttachments.mockReset();
    mocks.uploadAttachment.mockReset();
    mocks.projectThreads = [];
    mocks.sidebarNavigationSettled = true;
    mocks.sidebarNavigationReplayed = false;
    mocks.extraProjects = [];
    mocks.plugins = [];
    mocks.serverAccessReady = true;
    mocks.machineProviders = [];
    mocks.modelsLoading = false;
    mocks.permissionCeiling = undefined;
    mocks.openCreateDialogThen.mockReset();
    mocks.environmentProviders = [
      CHECKOUT_PROVIDER,
      MANAGED_WORKTREE_SUGAR_PROVIDER,
      PERSONAL_WORKSPACE_PROVIDER,
    ];
    resetPluginSlotStoreForTest();
    registerWorktreeInputsControl();
    registerCheckoutInputsControl();
    window.localStorage.clear();
    window.sessionStorage.clear();
    getPromptDraftAccessor({ kind: "new-thread" }).setDraft({
      text: "",
      mentions: [],
      attachments: [],
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  function newThreadElement(
    projectId: string,
    onRequestMachineSetup?: (host: Host) => void,
  ) {
    return (
      <Provider>
        <MemoryRouter>
          <NewThreadComposer
            projectId={projectId}
            onProjectChange={() => undefined}
            draftStorage={{ kind: "new-thread" }}
            selectionScope="new-thread"
            onSubmit={() => undefined}
          >
            {(composer) =>
              composer.renderPromptBox({
                mentionMenuPlacement: "bottom",
                onRequestMachineSetup,
              })
            }
          </NewThreadComposer>
        </MemoryRouter>
      </Provider>
    );
  }

  it("re-renders neither the composer surface nor the prompt box while typing", () => {
    const surfaceStates: NewThreadComposerState[] = [];
    render(
      <Provider>
        <MemoryRouter>
          <NewThreadComposer
            projectId="proj_1"
            onProjectChange={() => undefined}
            draftStorage={{ kind: "new-thread" }}
            selectionScope="new-thread"
            onSubmit={() => undefined}
          >
            {(composer) => {
              surfaceStates.push(composer);
              return composer.renderPromptBox({
                mentionMenuPlacement: "bottom",
              });
            }}
          </NewThreadComposer>
        </MemoryRouter>
      </Provider>,
    );
    act(() => {
      typeInPromptBox("h");
    });
    const surfaceRendersAfterFirstKey = surfaceStates.length;
    const promptBoxRendersAfterFirstKey = mocks.promptBoxProps.length;

    const text = "hello world";
    for (let length = 2; length <= text.length; length += 1) {
      act(() => {
        typeInPromptBox(text.slice(0, length));
      });
    }

    expect(surfaceStates.length).toBe(surfaceRendersAfterFirstKey);
    expect(mocks.promptBoxProps.length).toBe(promptBoxRendersAfterFirstKey);
    expect(promptBoxText()).toBe("hello world");
    expect(new Set(surfaceStates.map((state) => state.promptDraft)).size).toBe(
      1,
    );
  });

  it("forwards a requested mention menu placement to the prompt box", () => {
    render(
      <Provider>
        <MemoryRouter>
          <NewThreadComposer
            projectId="proj_1"
            onProjectChange={() => undefined}
            draftStorage={{ kind: "new-thread" }}
            selectionScope="new-thread"
            onSubmit={() => undefined}
          >
            {(composer) =>
              composer.renderPromptBox({ mentionMenuPlacement: "top" })
            }
          </NewThreadComposer>
        </MemoryRouter>
      </Provider>,
    );

    expect(latestPromptBoxProps().mentionMenuPlacement).toBe("top");
  });

  it("restores the environment type and machine after reload and project switching", async () => {
    const first = render(newThreadElement("proj_1"));
    await act(async () => {
      latestPromptBoxProps().modeConfig.environment.onSelectProvider(
        MANAGED_WORKTREE_SUGAR_PROVIDER,
        "host_2",
      );
    });
    expect(latestPromptBoxProps().modeConfig.environment.value).toBe(
      "provider:git-worktree",
    );
    expect(
      latestPromptBoxProps().modeConfig.environment.selectedProviderHostId,
    ).toBe("host_2");
    first.rerender(newThreadElement("proj_2"));
    expect(
      latestPromptBoxProps().modeConfig.environment.selectedProviderHostId,
    ).toBe("host_1");
    first.rerender(newThreadElement("proj_1"));
    expect(latestPromptBoxProps().modeConfig.environment.value).toBe(
      "provider:git-worktree",
    );
    expect(
      latestPromptBoxProps().modeConfig.environment.selectedProviderHostId,
    ).toBe("host_2");
    first.unmount();
    render(newThreadElement("proj_1"));
    await waitFor(() => {
      expect(latestPromptBoxProps().modeConfig.environment.value).toBe(
        "provider:git-worktree",
      );
      expect(
        latestPromptBoxProps().modeConfig.environment.selectedProviderHostId,
      ).toBe("host_2");
    });
  });

  it("selects a host immediately with the tab's current environment option", async () => {
    const first = render(newThreadElement("proj_1"));
    await act(async () => {
      latestPromptBoxProps().modeConfig.environment.onSelectProvider(
        MANAGED_WORKTREE_SUGAR_PROVIDER,
        "host_1",
      );
    });
    await act(async () => {
      latestPromptBoxProps().modeConfig.environment.onSelectHost("host_2");
    });
    expect(latestPromptBoxProps().modeConfig.environment.value).toBe(
      "provider:git-worktree",
    );
    expect(
      latestPromptBoxProps().modeConfig.environment.selectedProviderHostId,
    ).toBe("host_2");

    first.unmount();
    render(newThreadElement("proj_1"));
    await waitFor(() => {
      expect(latestPromptBoxProps().modeConfig.environment.value).toBe(
        "provider:git-worktree",
      );
      expect(
        latestPromptBoxProps().modeConfig.environment.selectedProviderHostId,
      ).toBe("host_2");
    });
  });

  it("selects an unconfigured host immediately and blocks submission", async () => {
    const onRequestMachineSetup = vi.fn();
    render(newThreadElement("proj_2", onRequestMachineSetup));
    await act(async () => {
      latestPromptBoxProps().modeConfig.environment.onSelectHost("host_2");
    });
    expect(latestPromptBoxProps().modeConfig.environment.value).toBe(
      "provider:project-checkout",
    );
    expect(
      latestPromptBoxProps().modeConfig.environment.selectedProviderHostId,
    ).toBe("host_2");
    expect(latestPromptBoxProps().disabled).toBe(true);
    fireEvent.click(
      screen.getByRole("button", { name: /No checkout.*Set up/u }),
    );
    expect(onRequestMachineSetup).toHaveBeenCalledWith(
      expect.objectContaining({ id: "host_2" }),
    );

    await act(async () => {
      latestPromptBoxProps().modeConfig.environment.onSelectHost("host_1");
    });
    expect(screen.queryByRole("button", { name: /No checkout/u })).toBeNull();
  });

  it.each(["host_deleted", "host_2"])(
    "falls back when remembered machine %s cannot run the project",
    async (hostId) => {
      window.localStorage.setItem(
        "bb.promptbox.environment-proj_2-1",
        "provider:git-worktree",
      );
      window.localStorage.setItem("bb.promptbox.machine-proj_2-1", hostId);
      render(newThreadElement("proj_2"));
      await waitFor(() => {
        expect(latestPromptBoxProps().modeConfig.environment.value).toBe(
          "provider:git-worktree",
        );
        expect(
          latestPromptBoxProps().modeConfig.environment.selectedProviderHostId,
        ).toBe("host_1");
      });
      expect(window.localStorage.getItem("bb.promptbox.machine-proj_2-1")).toBe(
        hostId,
      );
    },
  );

  it("keeps a plugin composer's machine separate from the new-thread preference", async () => {
    window.localStorage.setItem("bb.promptbox.machine-proj_1-1", "host_2");
    renderComposer(STORED_REQUEST, () => undefined, "local-machine");
    expect(
      latestPromptBoxProps().modeConfig.environment.selectedProviderHostId,
    ).toBe("host_1");
    await act(async () => {
      latestPromptBoxProps().modeConfig.environment.onSelectProvider(
        CHECKOUT_PROVIDER,
        "host_1",
      );
    });
    expect(window.localStorage.getItem("bb.promptbox.machine-proj_1-1")).toBe(
      "host_2",
    );
  });

  it("preserves the seeded reasoning preference when the model's levels are unknown", async () => {
    mocks.unknownReasoning = true;
    const submitted: NewThreadRequest[] = [];
    renderComposer(
      STORED_REQUEST,
      (request) => {
        submitted.push(request);
      },
      "unknown-reasoning",
    );
    await waitFor(() => {
      expect(latestPromptBoxProps().disabled).toBe(false);
    });
    await submit();
    expect(submitted).toHaveLength(1);
    expect(submitted[0]?.reasoningLevel).toBe(STORED_REQUEST.reasoningLevel);
    expect(submitted[0]?.executionInputSources?.reasoningLevel).toBe(
      STORED_REQUEST.executionInputSources?.reasoningLevel,
    );
  });

  it("round-trips a stored request submitted untouched", async () => {
    const submitted: NewThreadRequest[] = [];
    renderComposer(
      STORED_REQUEST,
      (request) => {
        submitted.push(request);
      },
      "round-trip",
    );

    await waitFor(() => {
      expect(latestPromptBoxProps().disabled).toBe(false);
    });
    await submit();

    expect(submitted).toHaveLength(1);
    expect(submitted[0]).toEqual(STORED_REQUEST);
    await waitFor(() => {
      expect(promptBoxText()).toBe("");
    });
  });

  it("reports a failed first send with a fixed failure reason", async () => {
    const recordEvent = vi.mocked(sdk.system.experimental_recordTelemetryEvent);
    recordEvent.mockClear();
    renderComposer(
      STORED_REQUEST,
      () => {
        throw new BbHttpError({
          body: null,
          code: "host_unavailable",
          message: "Host /Users/me is not connected",
          status: 502,
        });
      },
      "failed-submit",
    );
    await waitFor(() => {
      expect(latestPromptBoxProps().disabled).toBe(false);
    });
    await submit();

    expect(recordEvent.mock.calls.map(([event]) => event)).toEqual([
      {
        name: "new_thread_submit",
        properties: { outcome: "failed", failure_reason: "host_unavailable" },
      },
    ]);
  });

  it("submits an initial thread token with its resolved mention range", async () => {
    const threadId = "thr_abcdefghij";
    mocks.projectThreads = [
      makeThreadListEntry({
        id: threadId,
        projectId: "proj_1",
        title: "Hand-off source",
      }),
    ];
    const onSubmit = vi.fn<(request: NewThreadRequest) => void>();
    const text = `Continue @thread:${threadId}`;
    render(
      <MemoryRouter>
        <PluginNewThreadComposer
          draftKey="initial-thread-mention"
          defaultProjectId="proj_1"
          initialPrompt={text}
          onSubmit={onSubmit}
        />
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(promptBoxText()).toBe(text);
      expect(latestPromptBoxProps().disabled).toBe(false);
    });
    await submit();
    expect(onSubmit).toHaveBeenCalledOnce();
    expect(onSubmit.mock.calls[0]?.[0].input).toEqual([
      {
        type: "text",
        text,
        mentions: [
          {
            start: 9,
            end: text.length,
            resource: {
              kind: "thread",
              threadId,
              projectId: "proj_1",
              label: "Hand-off source",
            },
          },
        ],
      },
    ]);
  });

  it("marks a provider picked in an unseeded plugin composer as explicit", async () => {
    const submitted: NewThreadRequest[] = [];
    render(
      <MemoryRouter>
        <PluginNewThreadComposer
          draftKey="picked-provider"
          defaultProjectId="proj_1"
          initialPrompt="hello"
          onSubmit={(request) => {
            submitted.push(request);
          }}
        />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(latestPromptBoxProps().disabled).toBe(false);
    });
    await act(async () => {
      latestPromptBoxProps().execution.provider.onChange("claude-code");
    });
    await waitFor(() => {
      expect(latestPromptBoxProps().execution.provider.selectedId).toBe(
        "claude-code",
      );
      expect(latestPromptBoxProps().disabled).toBe(false);
    });
    await submit();

    expect(submitted).toHaveLength(1);
    expect(submitted[0]?.providerId).toBe("claude-code");
    expect(submitted[0]?.executionInputSources.providerId).toBe("explicit");
  });

  it("puts declared agent options in the picker, keeps the mode in the footer and submits what the user chose", async () => {
    mocks.modelSessionOptions = [
      { type: "boolean", id: "daybreak", label: "Daybreak", value: false },
      {
        type: "select",
        id: "mode",
        label: "Mode",
        category: "mode",
        value: "agent",
        values: [
          { id: "agent", label: "Agent" },
          { id: "plan", label: "Plan" },
        ],
      },
    ];
    const submitted: NewThreadRequest[] = [];
    render(
      <MemoryRouter>
        <PluginNewThreadComposer
          draftKey="agent-options"
          defaultProjectId="proj_1"
          initialPrompt="hello"
          onSubmit={(request) => {
            submitted.push(request);
          }}
        />
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(latestPromptBoxProps().disabled).toBe(false);
    });
    const pickerSections = () =>
      latestPromptBoxProps().execution.agentOptions.sections.map(
        (section: { id: string; selectedLabel: string }) => [
          section.id,
          section.selectedLabel,
        ],
      );
    const footerMenu = () =>
      latestPromptBoxProps().modeConfig.sessionOptionsControl.props;
    expect(pickerSections()).toEqual([["daybreak", "Off"]]);
    expect(
      footerMenu().options.map((option: { id: string }) => option.id),
    ).toEqual(["mode"]);

    await act(async () => {
      latestPromptBoxProps().execution.agentOptions.onChange("daybreak", true);
    });
    await act(async () => {
      footerMenu().onChange("mode", "plan");
    });
    expect(pickerSections()).toEqual([["daybreak", "On"]]);
    expect(footerMenu().options[0].value).toBe("plan");
    await submit();

    expect(submitted[0]?.sessionOptions).toEqual({
      daybreak: true,
      mode: "plan",
    });
  });

  it("submits a draft populated after an empty composer unmounts", async () => {
    const submitted: NewThreadRequest[] = [];
    const view = renderComposer(
      STORED_REQUEST,
      (request) => {
        submitted.push(request);
      },
      "background-transcript",
    );
    await waitFor(() => {
      expect(latestPromptBoxProps().disabled).toBe(false);
    });
    act(() => {
      const host = latestPromptBoxProps().pluginComposerHost;
      host.setDraft({ ...host.getCurrent(), text: "" });
    });
    await waitFor(() => {
      expect(latestPromptBoxProps().disabledReason).toBe(
        "Enter a prompt or attach a file.",
      );
    });
    const host = latestPromptBoxProps().pluginComposerHost;
    const submitAsEnter = latestPromptBoxProps().onSubmit;
    view.unmount();
    host.setDraft({ ...host.getCurrent(), text: "Background transcript" });
    await act(async () => {
      await submitAsEnter();
    });
    expect(submitted).toEqual([
      {
        ...STORED_REQUEST,
        input: [{ type: "text", text: "Background transcript", mentions: [] }],
      },
    ]);
  });

  it("binds plugin draft actions to the hosted composer instance", async () => {
    renderComposer(STORED_REQUEST, () => undefined, "host-binding");

    await waitFor(() => {
      expect(latestPromptBoxProps().disabled).toBe(false);
    });
    const host = latestPromptBoxProps().pluginComposerHost;
    expect(host.scope).toEqual({ kind: "new-thread", projectId: "proj_1" });
    expect(host.getCurrent().text).toBe("review every PR for slop");

    act(() => {
      host.setDraft({
        ...host.getCurrent(),
        text: "updated through the Composer API",
      });
    });

    await waitFor(() => {
      expect(promptBoxText()).toBe("updated through the Composer API");
    });
  });

  it("preserves plugin submission data through a new-thread composer", async () => {
    const submitted: NewThreadRequest[] = [];
    renderComposer(
      STORED_REQUEST,
      (request) => {
        submitted.push(request);
      },
      "plugin-submission",
    );

    await waitFor(() => {
      expect(latestPromptBoxProps().disabled).toBe(false);
    });
    const pluginSubmission = {
      pluginId: "drafts",
      data: { kind: "draft" } as const,
    };
    await act(async () => {
      await latestPromptBoxProps().onSubmit({ pluginSubmission });
    });

    expect(submitted).toHaveLength(1);
    expect(submitted[0]?.pluginSubmission).toEqual(pluginSubmission);
  });

  it("does not demote a project the replayed bootstrap does not know yet", async () => {
    mocks.sidebarNavigationReplayed = true;
    const submitted: NewThreadRequest[] = [];
    const onSubmit = (request: NewThreadRequest) => {
      submitted.push(request);
    };
    const seed = { ...STORED_REQUEST, projectId: "proj_new" };
    const { rerender } = render(
      composerElement(seed, onSubmit, "replay-unknown-project"),
    );

    await waitFor(() => {
      expect(latestPromptBoxProps().project.value).toBe("proj_new");
    });
    expect(latestPromptBoxProps().project.isLoading).toBe(true);
    expect(latestPromptBoxProps().disabled).toBe(true);

    mocks.sidebarNavigationReplayed = false;
    mocks.extraProjects = [
      {
        ...PROJECT,
        id: "proj_new",
        name: "Project New",
        sources: [
          { ...PROJECT.sources[0], id: "src_new", projectId: "proj_new" },
        ],
      },
    ];
    rerender(composerElement(seed, onSubmit, "replay-unknown-project"));

    await waitFor(() => {
      expect(latestPromptBoxProps().project.isLoading).toBe(false);
      expect(latestPromptBoxProps().disabled).toBe(false);
    });
    await submit();

    expect(submitted).toHaveLength(1);
    expect(submitted[0]?.projectId).toBe("proj_new");
  });

  it("treats a replayed bootstrap that knows the project as settled", async () => {
    mocks.sidebarNavigationReplayed = true;
    renderComposer(STORED_REQUEST, () => {}, "replay-known-project");

    await waitFor(() => {
      expect(latestPromptBoxProps().disabled).toBe(false);
    });
    expect(latestPromptBoxProps().project.isLoading).toBe(false);
    expect(latestPromptBoxProps().project.value).toBe("proj_1");
  });

  it("allows submitting a projectless thread", async () => {
    const submitted: NewThreadRequest[] = [];
    renderComposer(
      STORED_REQUEST,
      (request) => {
        submitted.push(request);
      },
      "projectless",
    );

    await waitFor(() => {
      expect(latestPromptBoxProps().disabled).toBe(false);
      expect(latestPromptBoxProps().project.allowNoProject).toBe(true);
    });
    await act(async () => {
      await latestPromptBoxProps().project.onChange(null);
    });
    await waitFor(() => {
      expect(latestPromptBoxProps().project.value).toBeNull();
      expect(latestPromptBoxProps().disabled).toBe(false);
    });
    await submit();

    expect(submitted).toHaveLength(1);
    expect(submitted[0]).toMatchObject({
      projectId: PERSONAL_PROJECT_ID,
      environment: {
        type: "provider",
        environmentProviderId: "personal-workspace",
        inputs: null,
      },
    });
  });

  it("offers New project in the picker and selects the created project in this composer", async () => {
    const submitted: NewThreadRequest[] = [];
    renderComposer(
      STORED_REQUEST,
      (request) => {
        submitted.push(request);
      },
      "create-project",
    );

    await waitFor(() => {
      expect(latestPromptBoxProps().disabled).toBe(false);
    });
    const createProject = latestPromptBoxProps().project.createProject;
    expect(createProject).toMatchObject({ disabled: true, isCreating: false });

    act(() => {
      createProject.onCreate();
    });
    expect(mocks.openCreateDialogThen).toHaveBeenCalledOnce();

    mocks.extraProjects = [
      {
        ...PROJECT,
        id: "proj_created",
        name: "Created",
        sources: [
          {
            ...PROJECT.sources[0],
            id: "src_created",
            projectId: "proj_created",
          },
        ],
      },
    ];
    const selectCreatedProject = mocks.openCreateDialogThen.mock.calls[0]?.[0];
    act(() => {
      selectCreatedProject("proj_created");
    });
    await waitFor(() => {
      expect(latestPromptBoxProps().project.value).toBe("proj_created");
      expect(latestPromptBoxProps().disabled).toBe(false);
    });
    await submit();

    expect(submitted).toHaveLength(1);
    expect(submitted[0]?.projectId).toBe("proj_created");
  });

  it("re-seeds every selection when the seed props change, even after a user pick", async () => {
    const submitted: NewThreadRequest[] = [];
    const view = renderComposer(
      STORED_REQUEST,
      (request) => {
        submitted.push(request);
      },
      "re-seed",
    );
    await waitFor(() => {
      expect(latestPromptBoxProps().disabled).toBe(false);
    });

    await act(async () => {
      latestPromptBoxProps().execution.model.onChange("gpt-5.6");
    });
    const otherRecord: NewThreadRequest = {
      ...STORED_REQUEST,
      model: "gpt-5.6-sol",
      reasoningLevel: "medium",
      permissionMode: "accept-edits",
      environment: {
        type: "host",
        hostId: "host_1",
        workspace: {
          type: "unmanaged",
          path: null,
          branch: { kind: "existing", name: "release" },
        },
      },
    };
    view.rerender(
      composerElement(
        otherRecord,
        (request) => {
          submitted.push(request);
        },
        "re-seed",
      ),
    );

    await waitFor(() => {
      expect(latestPromptBoxProps().disabled).toBe(false);
    });
    await submit();

    expect(submitted).toHaveLength(1);
    expect(submitted[0]).toEqual({
      ...otherRecord,
      environment: {
        type: "provider",
        environmentProviderId: "project-checkout",
        machine: { type: "existing", hostId: "host_1" },
        inputs: { branch: { kind: "existing", name: "release" } },
      },
    });
  });

  it("re-seeds the provider inputs when the next record differs only by project", async () => {
    const submitted: NewThreadRequest[] = [];
    const onSubmit = (request: NewThreadRequest) => {
      submitted.push(request);
    };
    const view = renderComposer(STORED_REQUEST, onSubmit, "project-switch");
    await waitFor(() => {
      expect(latestPromptBoxProps().disabled).toBe(false);
    });

    fireEvent.click(screen.getByTestId("worktree-default-branch"));

    const otherProjectRecord: NewThreadRequest = {
      ...STORED_REQUEST,
      projectId: "proj_2",
    };
    view.rerender(
      composerElement(otherProjectRecord, onSubmit, "project-switch"),
    );
    await waitFor(() => {
      expect(latestPromptBoxProps().disabled).toBe(false);
    });
    await submit();

    expect(submitted).toHaveLength(1);
    expect(submitted[0]).toEqual(otherProjectRecord);
  });

  it("does not resurrect the seeded inputs after the user leaves and returns to the environment", async () => {
    const submitted: NewThreadRequest[] = [];
    renderComposer(
      STORED_REQUEST,
      (request) => {
        submitted.push(request);
      },
      "env-return",
    );
    await waitFor(() => {
      expect(latestPromptBoxProps().disabled).toBe(false);
    });

    await act(async () => {
      latestPromptBoxProps().modeConfig.environment.onSelectProvider(
        CHECKOUT_PROVIDER,
        "host_1",
      );
    });
    await act(async () => {
      latestPromptBoxProps().modeConfig.environment.onSelectProvider(
        MANAGED_WORKTREE_SUGAR_PROVIDER,
        "host_1",
      );
    });
    await waitFor(() => {
      expect(latestPromptBoxProps().disabled).toBe(false);
    });
    await submit();

    expect(submitted).toHaveLength(1);
    expect(submitted[0].environment).toEqual({
      type: "provider",
      environmentProviderId: "git-worktree",
      machine: { type: "existing", hostId: "host_1" },
      inputs: DEFAULT_BRANCH_INPUTS,
    });
  });

  it("starts an unseeded composer on the remembered New thread project, as bb's New thread does", async () => {
    function PickInNewThread() {
      const setRootComposeProjectId = useSetRootComposeProjectId();
      useLayoutEffect(() => setRootComposeProjectId("proj_1"));
      return null;
    }
    const submitted: NewThreadRequest[] = [];
    const composer = (
      <PluginNewThreadComposer
        draftKey="unseeded-project"
        initialPrompt="hello"
        onSubmit={(request) => {
          submitted.push(request);
        }}
      />
    );
    const view = render(
      <Provider>
        <MemoryRouter>
          <PickInNewThread />
        </MemoryRouter>
      </Provider>,
    );
    view.rerender(
      <Provider>
        <MemoryRouter>
          <PickInNewThread />
          {composer}
        </MemoryRouter>
      </Provider>,
    );

    await waitFor(() => {
      expect(latestPromptBoxProps().project.value).toBe("proj_1");
      expect(latestPromptBoxProps().disabled).toBe(false);
    });
    await submit();

    expect(submitted).toHaveLength(1);
    expect(submitted[0]?.projectId).toBe("proj_1");
  });

  it("keeps project defaults when no seed props are passed", async () => {
    const submitted: NewThreadRequest[] = [];
    render(
      <MemoryRouter>
        <PluginNewThreadComposer
          draftKey="unseeded"
          defaultProjectId="proj_1"
          initialPrompt="hello"
          onSubmit={(request) => {
            submitted.push(request);
          }}
        />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(latestPromptBoxProps().disabled).toBe(false);
    });
    await submit();

    expect(submitted).toHaveLength(1);
    expect(submitted[0]).toMatchObject({
      projectId: "proj_1",
      providerId: "codex",
      model: "gpt-5.6",
      reasoningLevel: "medium",
      permissionMode: "auto",
      environment: {
        type: "provider",
        environmentProviderId: "project-checkout",
        inputs: {},
      },
    });
  });

  it("does not clear the root reuse selection after a plugin submission", async () => {
    render(
      <Provider>
        <MemoryRouter>
          <RootReuseProbe />
          <PluginNewThreadComposer
            draftKey="root-reuse-isolation"
            defaultProjectId={STORED_REQUEST.projectId}
            defaultProviderId={STORED_REQUEST.providerId}
            defaultModel={STORED_REQUEST.model}
            defaultReasoningLevel={STORED_REQUEST.reasoningLevel}
            defaultPermissionMode={STORED_REQUEST.permissionMode}
            defaultEnvironment={STORED_REQUEST.environment}
            initialPrompt="plugin prompt"
            onSubmit={() => undefined}
          />
        </MemoryRouter>
      </Provider>,
    );
    fireEvent.click(screen.getByTestId("root-reuse-probe"));
    expect(screen.getByTestId("root-reuse-probe").dataset.value).toBe(
      "reuse:env-root",
    );
    await waitFor(() => {
      expect(latestPromptBoxProps().disabled).toBe(false);
    });

    await submit();

    expect(screen.getByTestId("root-reuse-probe").dataset.value).toBe(
      "reuse:env-root",
    );
  });

  it("derives reuse options from the sidebar bootstrap so a fork keeps its seeded worktree", async () => {
    mocks.projectThreads = [
      makeThreadListEntry({
        id: "thr_source",
        projectId: "proj_1",
        environmentId: "env-source",
        environmentHostId: "host_1",
        environmentName: "source",
        environmentBranchName: "feature/source",
        queuedWork: "none",
        environmentProviderId: "git-worktree",
      }),
    ];
    const submitted: NewThreadRequest[] = [];
    render(
      <Provider>
        <MemoryRouter>
          <NewThreadComposer
            projectId="proj_1"
            onProjectChange={() => undefined}
            draftStorage={{ kind: "new-thread" }}
            selectionScope="new-thread"
            seed={{
              initialPrompt: "fork prompt",
              environment: {
                type: "reuse",
                environmentId: "env-source",
              },
            }}
            resetKey="thr_source"
            onSubmit={(request) => {
              submitted.push(request);
            }}
          >
            {(composer) => <ForkSeedSurface composer={composer} />}
          </NewThreadComposer>
        </MemoryRouter>
      </Provider>,
    );

    await waitFor(() => {
      expect(latestPromptBoxProps().disabled).toBe(false);
    });
    await submit();

    expect(submitted).toHaveLength(1);
    expect(submitted[0].environment).toEqual({
      type: "reuse",
      environmentId: "env-source",
    });
  });

  it("opens a new-thread plugin panel from a command and reuses its tab", async () => {
    setPluginSlotRegistrations("panel-probe", {
      ...EMPTY_SLOT_REGISTRATIONS,
      newThreadPanelActions: [
        {
          id: "inspect-project",
          title: "Project inspector",
          component: () => null,
        },
      ],
    });
    window.localStorage.setItem("bb.root-compose.project-id", "proj_1");
    const router = createMemoryRouter(
      [{ path: "/", element: <PanedRootComposeView /> }],
      { initialEntries: ["/"] },
    );
    const view = render(
      <Provider>
        <RouterProvider router={router} />
      </Provider>,
    );
    await waitFor(() => {
      expect(latestPromptBoxProps().project.value).toBe("proj_1");
    });
    const accepted: boolean[] = [];
    const [command] = buildPluginPaletteActions({
      slots: [
        {
          pluginId: "panel-probe",
          target: "app",
          generation: 1,
          defaultShortcut: null,
          id: "inspect",
          title: "Inspect project",
          run: ({ panel }) => {
            accepted.push(
              panel.openTab({
                tab: {
                  id: "inspect-project",
                  context: { kind: "thread" },
                  availability: "action",
                },
                title: "Inspect current project",
                params: { section: "changes" },
              }),
            );
          },
        },
      ],
      threadId: null,
      projectId: null,
      actionContext: (pluginId) => ({
        ...unavailablePluginActionContext(pluginId),
        panel: createPluginPanelController(
          pluginId,
          getFocusedAppPanelController,
        ),
      }),
    });
    await act(async () => {
      command.run();
      command.run();
    });
    expect(accepted).toEqual([true, true]);
    const panel = parseFixedPanelTabsState({
      initialValue: createEmptyFixedPanelTabsState(),
      now: Date.now(),
      storedValue: window.localStorage.getItem(
        getFixedPanelTabsStateStorageKey({
          threadId: ROOT_COMPOSE_FIXED_PANEL_STATE_ID,
        }),
      ),
    });
    expect(panel.secondary.isOpen).toBe(true);
    expect(panel.secondary.tabs).toEqual([
      expect.objectContaining({
        kind: "plugin-panel",
        pluginId: "panel-probe",
        actionId: "inspect-project",
        title: "Inspect current project",
        paramsJson: '{"section":"changes"}',
      }),
    ]);
    expect(panel.secondary.activeTabId).toBe(panel.secondary.tabs[0].id);
    view.unmount();
    expect(getFocusedAppPanelController()).toBeNull();
  });

  it("renders the root composer with a loading project picker before the sidebar bootstrap settles", () => {
    mocks.sidebarNavigationSettled = false;
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    window.localStorage.setItem("bb.root-compose.project-id", "proj_1");
    const router = createMemoryRouter(
      [{ path: "/", element: <PanedRootComposeView /> }],
      { initialEntries: ["/"] },
    );
    render(
      <Provider>
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </Provider>,
    );

    expect(screen.getByTestId("new-thread-prompt-box")).toBeTruthy();
    expect(latestPromptBoxProps().project.isLoading).toBe(true);
    expect(mocks.promptHistoryQueryOptions.length).toBeGreaterThan(0);
    expect(
      mocks.promptHistoryQueryOptions.every(
        (options) => options?.enabled === false,
      ),
    ).toBe(true);
  });

  it("applies a plugin machine target after the root composer loads", async () => {
    mocks.sidebarNavigationSettled = false;
    window.localStorage.setItem("bb.root-compose.project-id", "proj_1");
    const router = createMemoryRouter(
      [{ path: "/", element: <PanedRootComposeView /> }],
      {
        initialEntries: [
          {
            pathname: "/",
            state: { newEnvironmentHostId: "host_2", focusPrompt: true },
          },
        ],
      },
    );
    const element = () => (
      <Provider>
        <RouterProvider router={router} />
      </Provider>
    );
    const view = render(element());

    expect(router.state.location.state).toEqual({
      newEnvironmentHostId: "host_2",
      focusPrompt: true,
    });
    mocks.sidebarNavigationSettled = true;
    view.rerender(element());

    await waitFor(() => {
      expect(
        latestPromptBoxProps().modeConfig.environment.selectedProviderHostId,
      ).toBe("host_2");
      expect(router.state.location.state).toBeNull();
    });
    expect(latestPromptBoxProps().modeConfig.environment.value).toBe(
      "provider:project-checkout",
    );
    const selectedIndex = mocks.promptBoxProps.findIndex(
      (props) =>
        props.modeConfig.environment.selectedProviderHostId === "host_2",
    );
    expect(selectedIndex).toBeGreaterThan(0);
    const focusRequestAtSelection =
      mocks.promptBoxProps[selectedIndex].focusRequest;
    await waitFor(() => {
      expect(latestPromptBoxProps().focusRequest).not.toBe(
        focusRequestAtSelection,
      );
    });
  });

  it("reuses an environment when the plugin supplies both targets", async () => {
    mocks.projectThreads = [
      makeThreadListEntry({
        id: "thr_existing",
        projectId: "proj_1",
        environmentId: "env_existing",
        environmentHostId: "host_1",
        environmentProviderId: "git-worktree",
      }),
    ];
    window.localStorage.setItem("bb.root-compose.project-id", "proj_1");
    const router = createMemoryRouter(
      [{ path: "/", element: <PanedRootComposeView /> }],
      {
        initialEntries: [
          {
            pathname: "/",
            state: {
              newEnvironmentHostId: "host_2",
              reuseEnvironmentId: "env_existing",
            },
          },
        ],
      },
    );
    render(
      <Provider>
        <RouterProvider router={router} />
      </Provider>,
    );

    await waitFor(() => {
      expect(latestPromptBoxProps().modeConfig.environment.value).toBe(
        encodeReuseValue("env_existing"),
      );
      expect(router.state.location.state).toBeNull();
    });
  });

  it.each([false, true])(
    "opens the project's worktree while another project's reuse lookup is pending (via thread: %s)",
    async (viaThread) => {
      const lookup = createDeferredPromise<Environment>();
      vi.mocked(sdk.environments.get).mockReturnValue(lookup.promise);
      const store = createStore();
      const router = createMemoryRouter([
        { path: "/", element: <PanedRootComposeView /> },
        { path: "/threads/:id", element: null },
      ]);
      const open = (projectId: string, environmentId?: string) =>
        openNewThread({
          store,
          navigate: router.navigate,
          isCompact: false,
          projectId,
          environmentId,
        });
      open("proj_2");
      render(
        <Provider store={store}>
          <RouterProvider router={router} />
        </Provider>,
      );
      act(() => {
        latestPromptBoxProps().modeConfig.environment.onSelectProvider(
          MANAGED_WORKTREE_SUGAR_PROVIDER,
          "host_1",
        );
      });
      await act(async () => open("proj_1", "env_existing"));
      expect(latestPromptBoxProps().modeConfig.environment.value).toBe(
        encodeReuseValue("env_existing"),
      );
      expect(sdk.environments.get).toHaveBeenCalled();
      if (viaThread) {
        await act(async () => router.navigate("/threads/other"));
      }
      vi.mocked(sdk.environments.get).mockClear();
      mocks.promptBoxProps.length = 0;

      await act(async () => open("proj_2"));
      expect(
        latestPromptBoxProps().pluginComposerHost.getSelection(),
      ).toMatchObject({
        projectId: "proj_2",
        environment: {
          type: "provider",
          environmentProviderId: "git-worktree",
        },
      });
      await act(async () =>
        lookup.resolve(
          makeEnvironment({
            id: "env_existing",
            projectId: "proj_1",
            hostId: "host_1",
          }),
        ),
      );
      expect(sdk.environments.get).not.toHaveBeenCalled();
      for (const props of mocks.promptBoxProps) {
        expect(props.modeConfig.environment.value).toBe(
          "provider:git-worktree",
        );
      }
    },
  );

  it("reuses an explicitly targeted environment without sidebar threads", async () => {
    vi.mocked(sdk.environments.get).mockResolvedValue(
      makeEnvironment({
        id: "env_existing",
        projectId: "proj_1",
        hostId: "host_1",
      }),
    );
    window.localStorage.setItem("bb.root-compose.project-id", "proj_1");
    const router = createMemoryRouter(
      [{ path: "/", element: <PanedRootComposeView /> }],
      {
        initialEntries: [
          { pathname: "/", state: { reuseEnvironmentId: "env_existing" } },
        ],
      },
    );
    render(
      <Provider>
        <RouterProvider router={router} />
      </Provider>,
    );

    await waitFor(() => {
      expect(router.state.location.state).toBeNull();
      expect(latestPromptBoxProps().modeConfig.environment.value).toBe(
        encodeReuseValue("env_existing"),
      );
    });
    expect(latestPromptBoxProps().modeConfig.worktree.options).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ environmentId: "env_existing" }),
      ]),
    );
  });

  it.each([
    { status: "ready" as const, expected: encodeReuseValue("env_existing") },
    {
      status: "destroyed" as const,
      expected: "provider:project-checkout",
    },
  ])(
    "restores a tab-stored reuse without sidebar threads ($status)",
    async ({ status, expected }) => {
      vi.mocked(sdk.environments.get).mockResolvedValue(
        makeEnvironment({
          id: "env_existing",
          projectId: "proj_1",
          hostId: "host_1",
          status,
        }),
      );
      window.localStorage.setItem("bb.root-compose.project-id", "proj_1");
      window.sessionStorage.setItem(
        "bb.root-compose.reuse-environment",
        encodeReuseValue("env_existing"),
      );
      const router = createMemoryRouter(
        [{ path: "/", element: <PanedRootComposeView /> }],
        { initialEntries: ["/"] },
      );
      render(
        <Provider>
          <RouterProvider router={router} />
        </Provider>,
      );

      await waitFor(() =>
        expect(sdk.environments.get).toHaveBeenCalledWith(
          expect.objectContaining({ environmentId: "env_existing" }),
        ),
      );
      await waitFor(() =>
        expect(latestPromptBoxProps().modeConfig.environment.value).toBe(
          expected,
        ),
      );
    },
  );

  it("closes visible plugin details before an underlying terminal", async () => {
    const terminal = createTerminalFixedPanelTab({
      terminalId: "terminal-under-details",
    });
    const state = createEmptyFixedPanelTabsState({ lastUsedAt: Date.now() });
    window.localStorage.setItem(
      getFixedPanelTabsStateStorageKey({
        threadId: ROOT_COMPOSE_FIXED_PANEL_STATE_ID,
      }),
      serializeFixedPanelTabsState({
        state: {
          ...state,
          secondary: {
            ...state.secondary,
            tabs: [terminal],
            activeTabId: terminal.id,
            isOpen: true,
          },
        },
      }),
    );
    window.localStorage.setItem("bb.root-compose.project-id", "proj_1");
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const router = createMemoryRouter([
      { path: "/", element: <PanedRootComposeView /> },
    ]);
    render(
      <Provider>
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </Provider>,
    );
    act(() => {
      openPluginDetailsInWorkspace({ pluginId: "docs", title: "Docs" });
    });
    const command = screen.getByRole("button", { name: "Close panel command" });
    expect(command.dataset.activeDetail).toBe("docs");
    fireEvent.click(command);
    expect(mocks.closeTerminal).not.toHaveBeenCalled();
    expect(command.dataset.activeDetail).toBe("");
    fireEvent.click(command);
    expect(mocks.closeTerminal).toHaveBeenCalledWith({
      mode: "force",
      terminalId: "terminal-under-details",
    });
  });

  it("keeps a seeded fork's exact reuse selection while the sidebar bootstrap settles", async () => {
    mocks.sidebarNavigationSettled = false;
    const submitted: NewThreadRequest[] = [];
    const seed = {
      initialPrompt: "fork prompt",
      environment: { type: "reuse" as const, environmentId: "env-source" },
    };
    const onSubmit = (request: NewThreadRequest) => {
      submitted.push(request);
    };
    const element = () => (
      <Provider>
        <MemoryRouter>
          <NewThreadComposer
            projectId="proj_1"
            onProjectChange={() => undefined}
            draftStorage={{ kind: "new-thread" }}
            selectionScope="new-thread"
            seed={seed}
            resetKey="thr_source"
            onSubmit={onSubmit}
          >
            {(composer) => <ForkSeedSurface composer={composer} />}
          </NewThreadComposer>
        </MemoryRouter>
      </Provider>
    );
    const { rerender } = render(element());

    await waitFor(() => {
      expect(latestPromptBoxProps().modeConfig.environment.value).toBe(
        encodeReuseValue("env-source"),
      );
    });
    expect(latestPromptBoxProps().modeConfig.worktree.options).toEqual([]);

    mocks.sidebarNavigationSettled = true;
    mocks.projectThreads = [
      makeThreadListEntry({
        id: "thr_source",
        projectId: "proj_1",
        environmentId: "env-source",
        environmentHostId: "host_1",
        environmentName: "source",
        environmentBranchName: "feature/source",
        queuedWork: "none",
        environmentProviderId: "git-worktree",
      }),
    ];
    rerender(element());

    await waitFor(() => {
      expect(latestPromptBoxProps().modeConfig.environment.value).toBe(
        encodeReuseValue("env-source"),
      );
      expect(latestPromptBoxProps().disabled).toBe(false);
    });
    await submit();

    expect(submitted).toHaveLength(1);
    expect(submitted[0].environment).toEqual({
      type: "reuse",
      environmentId: "env-source",
    });
  });

  it("enables the project picker and prompt-history query once the sidebar bootstrap settles", () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    window.localStorage.setItem("bb.root-compose.project-id", "proj_1");
    const router = createMemoryRouter(
      [{ path: "/", element: <PanedRootComposeView /> }],
      { initialEntries: ["/"] },
    );
    render(
      <Provider>
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </Provider>,
    );

    expect(latestPromptBoxProps().project.isLoading).toBe(false);
    expect(mocks.promptHistoryQueryOptions.at(-1)?.enabled).toBe(true);
  });

  it.each(["proj_other_tab", PERSONAL_PROJECT_ID])(
    "ignores another tab selecting %s",
    async (remoteProjectId) => {
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      window.localStorage.setItem("bb.root-compose.project-id", "proj_1");
      const router = createMemoryRouter(
        [{ path: "/", element: <PanedRootComposeView /> }],
        { initialEntries: ["/"] },
      );
      render(
        <Provider>
          <QueryClientProvider client={queryClient}>
            <RouterProvider router={router} />
          </QueryClientProvider>
        </Provider>,
      );
      await waitFor(() => {
        expect(latestPromptBoxProps().project.value).toBe("proj_1");
      });
      const setItem = vi.spyOn(Storage.prototype, "setItem");

      act(() => {
        window.dispatchEvent(
          new StorageEvent("storage", {
            key: "bb.root-compose.project-id",
            oldValue: "proj_1",
            newValue: remoteProjectId,
            storageArea: window.localStorage,
          }),
        );
      });

      await waitFor(() => {
        expect(setItem).not.toHaveBeenCalledWith(
          "bb.root-compose.project-id",
          PERSONAL_PROJECT_ID,
        );
      });
      expect(latestPromptBoxProps().project.value).toBe("proj_1");
      setItem.mockRestore();
    },
  );

  it.each(["proj_1", PERSONAL_PROJECT_ID])(
    "retains inherited project %s when remounted after another tab changes the seed",
    async (inheritedProjectId) => {
      const mountRoot = () => {
        const queryClient = new QueryClient({
          defaultOptions: { queries: { retry: false } },
        });
        const router = createMemoryRouter(
          [{ path: "/", element: <PanedRootComposeView /> }],
          { initialEntries: ["/"] },
        );
        return render(
          <Provider>
            <QueryClientProvider client={queryClient}>
              <RouterProvider router={router} />
            </QueryClientProvider>
          </Provider>,
        );
      };
      window.localStorage.setItem(
        "bb.root-compose.project-id",
        inheritedProjectId,
      );
      const first = mountRoot();
      await waitFor(() => {
        expect(latestPromptBoxProps().project.value).toBe(
          inheritedProjectId === PERSONAL_PROJECT_ID
            ? null
            : inheritedProjectId,
        );
      });
      first.unmount();
      const remoteProjectId =
        inheritedProjectId === "proj_1" ? PERSONAL_PROJECT_ID : "proj_1";
      window.localStorage.setItem(
        "bb.root-compose.project-id",
        remoteProjectId,
      );
      window.localStorage.setItem(
        "bb.root-compose.reuse-environment",
        encodeReuseValue("env_other_tab"),
      );
      mountRoot();
      await waitFor(() => {
        expect(latestPromptBoxProps().project.value).toBe(
          inheritedProjectId === PERSONAL_PROJECT_ID
            ? null
            : inheritedProjectId,
        );
      });
      expect(sdk.environments.get).not.toHaveBeenCalled();
      expect(window.sessionStorage.getItem("bb.root-compose.project-id")).toBe(
        inheritedProjectId,
      );
      expect(window.localStorage.getItem("bb.root-compose.project-id")).toBe(
        remoteProjectId,
      );
    },
  );

  it("applies a replacing initial prompt from location state exactly once", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    window.localStorage.setItem("bb.root-compose.project-id", "proj_1");
    const rootDraft = getPromptDraftAccessor({ kind: "new-thread" });
    rootDraft.setDraft({
      text: "leftover draft",
      mentions: [],
      attachments: [],
    });
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    const router = createMemoryRouter(
      [{ path: "/", element: <PanedRootComposeView /> }],
      {
        initialEntries: [
          {
            pathname: "/",
            state: {
              focusPrompt: true,
              initialPrompt: "Create a kanban plugin",
              replaceInitialPrompt: true,
            },
          },
        ],
      },
    );
    render(
      <Provider>
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </Provider>,
    );

    await waitFor(() => {
      expect(promptBoxText()).toBe("Create a kanban plugin");
    });
    await waitFor(() => {
      expect(router.state.location.state).toBeNull();
    });
    expect(rootDraft.getCurrent().text).toBe("Create a kanban plugin");
    const updateDepthErrors = consoleError.mock.calls.filter((call) =>
      call.some(
        (argument) =>
          typeof argument === "string" &&
          argument.includes("Maximum update depth exceeded"),
      ),
    );
    consoleError.mockRestore();
    expect(updateDepthErrors).toEqual([]);
  });

  it("seeds core's plugin-edit hand-off with a path mention pill", async () => {
    window.localStorage.setItem("bb.root-compose.project-id", "proj_1");
    const rootDraft = getPromptDraftAccessor({ kind: "new-thread" });
    const router = createMemoryRouter(
      [{ path: "/", element: <PanedRootComposeView /> }],
      {
        initialEntries: [
          {
            pathname: "/",
            state: {
              focusPrompt: true,
              initialPrompt: initialPromptSeedFromComposer(
                buildPluginEditThreadPrompt({
                  name: "Pattern Atlas",
                  path: "/Users/me/plugins/pattern-atlas",
                }),
                null,
              ),
              replaceInitialPrompt: true,
            },
          },
        ],
      },
    );
    render(
      <Provider>
        <RouterProvider router={router} />
      </Provider>,
    );

    const text =
      'Edit the bb plugin "Pattern Atlas" at @/Users/me/plugins/pattern-atlas/. I want to ';
    await waitFor(() => {
      expect(rootDraft.getCurrent().text).toBe(text);
    });
    expect(rootDraft.getCurrent().mentions).toEqual([
      {
        start: 38,
        end: 71,
        resource: {
          kind: "path",
          source: "workspace",
          entryKind: "directory",
          path: "/Users/me/plugins/pattern-atlas",
          label: "pattern-atlas",
        },
      },
    ]);
  });

  it("submits a plugin's structured seed with its own mention resolved to the plugin", async () => {
    const onSubmit = vi.fn<(request: NewThreadRequest) => void>();
    render(
      <MemoryRouter>
        <PluginContext.Provider value="obsidian">
          <PluginNewThreadComposer
            draftKey="structured-seed"
            defaultProjectId="proj_1"
            initialPrompt={[
              "Ask about ",
              { provider: "notes", id: "daily/2026-11-22", label: "Daily" },
            ]}
            onSubmit={onSubmit}
          />
        </PluginContext.Provider>
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(promptBoxText()).toBe("Ask about @Daily");
      expect(latestPromptBoxProps().disabled).toBe(false);
    });
    await submit();
    expect(onSubmit.mock.calls[0]?.[0].input).toEqual([
      {
        type: "text",
        text: "Ask about @Daily",
        mentions: [
          {
            start: 10,
            end: 16,
            resource: {
              kind: "plugin",
              pluginId: "obsidian",
              itemId: "notes:daily/2026-11-22",
              label: "Daily",
              icon: null,
            },
          },
        ],
      },
    ]);
  });

  it("opens empty and warns instead of crashing the slot for a seed insert() would reject", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      render(
        <MemoryRouter>
          <PluginContext.Provider value="obsidian">
            <p>Plugin panel content</p>
            <PluginNewThreadComposer
              draftKey="invalid-structured-seed"
              defaultProjectId="proj_1"
              initialPrompt={[
                "Ask about ",
                { provider: "notes:daily", id: "x", label: "Daily" },
              ]}
              onSubmit={vi.fn()}
            />
          </PluginContext.Provider>
        </MemoryRouter>,
      );
      await waitFor(() => {
        expect(screen.getByTestId("new-thread-prompt-box")).toBeTruthy();
      });
      expect(screen.getByText("Plugin panel content")).toBeTruthy();
      expect(promptBoxText()).toBe("");
      expect(warn).toHaveBeenCalledWith(
        '[plugin:obsidian] NewThreadComposer ignored its initialPrompt: Invalid mention provider id "notes:daily".',
      );
    } finally {
      warn.mockRestore();
    }
  });

  it("ignores a repeated submit while the first submission is pending", async () => {
    let finishSubmit: (() => void) | null = null;
    const onSubmit = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishSubmit = resolve;
        }),
    );
    renderComposer(STORED_REQUEST, onSubmit, "repeated-submit");
    await waitFor(() => {
      expect(latestPromptBoxProps().disabled).toBe(false);
    });

    act(() => {
      pressSubmit();
      pressSubmit();
    });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(promptBoxText()).toBe("");

    await act(async () => {
      finishSubmit?.();
    });
  });

  it("restores the optimistically cleared draft when submission fails", async () => {
    let failSubmit: (() => void) | null = null;
    const onSubmit = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          failSubmit = () => reject(new Error("create failed"));
        }),
    );
    renderComposer(STORED_REQUEST, onSubmit, "failed-submit");
    await waitFor(() => {
      expect(latestPromptBoxProps().disabled).toBe(false);
    });

    act(() => {
      pressSubmit();
    });
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(promptBoxText()).toBe("");
    await act(async () => {
      failSubmit?.();
    });
    await waitFor(() => {
      expect(latestPromptBoxProps().isSubmitting).toBe(false);
    });
    expect(promptBoxText()).toBe("review every PR for slop");
  });

  it("merges a failed submission ahead of a new draft", async () => {
    let failSubmit: (() => void) | null = null;
    const onSubmit = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          failSubmit = () => reject(new Error("create failed"));
        }),
    );
    renderComposer(STORED_REQUEST, onSubmit, "failed-submit-new-draft");
    await waitFor(() => {
      expect(latestPromptBoxProps().disabled).toBe(false);
    });

    act(() => {
      pressSubmit();
    });
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(promptBoxText()).toBe("");
    act(() => {
      typeInPromptBox("next thread");
    });
    await act(async () => {
      failSubmit?.();
    });

    await waitFor(() => {
      expect(latestPromptBoxProps().isSubmitting).toBe(false);
    });
    expect(promptBoxText()).toBe("review every PR for slop\n\nnext thread");
  });

  it.each([false, true])(
    "keeps uploads with the root draft when opening another project (via thread: %s)",
    async (viaThread) => {
      const upload = createDeferredPromise<PromptDraftAttachment>();
      mocks.uploadAttachment.mockReturnValueOnce(upload.promise);
      const spawn = vi.mocked(sdk.threads.spawn).mockReset();
      spawn.mockResolvedValue(makeThreadResponse({ projectId: "proj_2" }));
      const store = createStore();
      const router = createMemoryRouter([
        { path: "/", element: <PanedRootComposeView /> },
        { path: "/threads/:id", element: null },
      ]);
      const open = (projectId: string) =>
        openNewThread({
          store,
          navigate: router.navigate,
          isCompact: false,
          projectId,
        });
      open("proj_1");
      render(
        <Provider store={store}>
          <RouterProvider router={router} />
        </Provider>,
      );
      const file = new File(["notes"], "notes.txt");
      act(() => {
        typeInPromptBox("Review this");
        void latestPromptBoxProps().attachments.onAttachFiles([file]);
      });
      expect(mocks.uploadAttachment).toHaveBeenCalledWith({
        projectId: "proj_1",
        file,
      });
      if (viaThread) await act(async () => router.navigate("/threads/other"));
      await act(async () => open("proj_2"));
      const pending = latestPromptBoxProps();
      expect(pending.project.value).toBe("proj_2");
      await submit();

      const attachment: PromptDraftAttachment = {
        type: "localFile",
        name: file.name,
        path: ".bb/attachments/notes.txt",
        sizeBytes: file.size,
        sourceProjectId: "proj_1",
      };
      await act(async () => upload.resolve(attachment));
      expect(spawn).not.toHaveBeenCalled();
      expect(pending.attachments.pendingUploads).toMatchObject([{ file }]);
      expect(pending.disabledReason).toBe("Uploading attachments...");
      expect(latestPromptBoxProps().disabled).toBe(false);
      await submit();
      expect(spawn).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          projectId: "proj_2",
          input: [
            { type: "text", text: "Review this", mentions: [] },
            attachment,
          ],
        }),
      );
      expect(promptBoxDraft().getCurrent().attachments).toEqual([]);
    },
  );

  it("blocks an immediate submit and releases unattempted files after the first failure", async () => {
    const onSubmit = vi.fn();
    renderComposer(STORED_REQUEST, onSubmit, "upload-stop");
    await waitFor(() => expect(latestPromptBoxProps().disabled).toBe(false));
    const first: PromptDraftAttachment = {
      type: "localFile",
      path: "first.txt",
      name: "first.txt",
      sizeBytes: 1,
    };
    mocks.uploadAttachment
      .mockResolvedValueOnce(first)
      .mockRejectedValueOnce(new Error("upload refused"));
    await act(async () => {
      const pending = latestPromptBoxProps().attachments.onAttachFiles(
        ["first.txt", "broken.txt", "skipped.txt"].map(
          (name) => new File(["a"], name),
        ),
      );
      pressSubmit();
      expect(await pending).toEqual([first]);
    });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(mocks.uploadAttachment).toHaveBeenCalledTimes(2);
    expect(latestPromptBoxProps().attachments.pendingUploads).toEqual([]);
    expect(latestPromptBoxProps().attachments.error).toBe("upload refused");
    expect(promptBoxDraft().getCurrent().attachments).toEqual([first]);
  });

  it("accepts overlapping uploads and stays busy until every batch settles", async () => {
    const first = createDeferredPromise<PromptDraftAttachment>();
    const second = createDeferredPromise<PromptDraftAttachment>();
    mocks.uploadAttachment
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    renderComposer(STORED_REQUEST, vi.fn(), "concurrent-uploads");
    await waitFor(() => expect(latestPromptBoxProps().disabled).toBe(false));

    let firstBatch: Promise<void>;
    let secondBatch: Promise<void>;
    act(() => {
      const attach = latestPromptBoxProps().attachments.onAttachFiles;
      firstBatch = attach([new File(["first"], "first.txt")]);
      secondBatch = attach([new File(["second"], "second.txt")]);
    });
    expect(mocks.uploadAttachment).toHaveBeenCalledTimes(2);
    expect(latestPromptBoxProps().attachments.pendingUploads).toHaveLength(2);
    expect(latestPromptBoxProps().attachments.isAttaching).toBe(true);

    await act(async () => {
      second.resolve({
        type: "localFile",
        name: "second.txt",
        path: "second.txt",
        sizeBytes: 6,
      });
      await secondBatch;
    });
    expect(promptBoxDraft().getCurrent().attachments).toHaveLength(1);
    expect(latestPromptBoxProps().attachments.pendingUploads).toHaveLength(1);
    expect(latestPromptBoxProps().attachments.isAttaching).toBe(true);
    await act(async () => {
      await latestPromptBoxProps().project.onChange("proj_2");
    });
    expect(latestPromptBoxProps().project.value).toBe("proj_1");

    await act(async () => {
      first.reject(new Error("Failed to fetch"));
      await firstBatch;
    });
    expect(latestPromptBoxProps().attachments.isAttaching).toBe(false);
    expect(latestPromptBoxProps().attachments.pendingUploads).toHaveLength(0);
    expect(promptBoxDraft().getCurrent().attachments).toHaveLength(1);
    expect(latestPromptBoxProps().attachments.error).toBe(
      "Could not reach the server. Check that it is running and try again.",
    );
  });

  it("keeps the old project when attachment copying fails", async () => {
    mocks.uploadAttachment.mockResolvedValue({
      type: "localFile",
      name: "notes.txt",
      path: ".bb/attachments/notes.txt",
      mimeType: "text/plain",
      sizeBytes: 5,
    });
    mocks.copyAttachments.mockRejectedValue(new Error("copy failed"));
    renderComposer(STORED_REQUEST, vi.fn(), "copy-failure");
    await waitFor(() => {
      expect(latestPromptBoxProps().disabled).toBe(false);
    });

    await act(async () => {
      await latestPromptBoxProps().attachments.onAttachFiles([
        new File(["notes"], "notes.txt", { type: "text/plain" }),
      ]);
    });
    await waitFor(() => {
      expect(promptBoxDraft().getCurrent().attachments).toHaveLength(1);
    });
    await act(async () => {
      await latestPromptBoxProps().project.onChange("proj_2");
    });

    expect(mocks.copyAttachments).toHaveBeenCalledWith({
      projectId: "proj_2",
      sourceProjectId: "proj_1",
      paths: [".bb/attachments/notes.txt"],
    });
    expect(latestPromptBoxProps().project.value).toBe("proj_1");
    expect(promptBoxDraft().getCurrent().attachments).toHaveLength(1);
  });
});

const SANDBOX_PROVIDER: SystemEnvironmentProvider = {
  machineProviderId: null,
  id: "container",
  displayName: "Docker container",
  description: "Prepare a workspace for this thread.",
  icon: "Container",
  logoUrl: null,
  pluginId: "docker-sandbox",
  acceptsEmptyInputs: false,
  machineAvailability: {},
  availability: null,
  requires: {
    projectCheckout: false,
    gitCheckout: false,
    gitRemote: false,
    projectless: false,
  },
  inputs: {
    type: "object",
    properties: { image: { type: "string" } },
    required: ["image"],
  },
};

const OPTIONAL_INPUTS_PROVIDER: SystemEnvironmentProvider = {
  machineProviderId: null,
  id: "optional-sandbox",
  displayName: "Optional sandbox",
  description: "Prepare a workspace for this thread.",
  icon: "Container",
  logoUrl: null,
  pluginId: "optional-sandbox",
  acceptsEmptyInputs: true,
  machineAvailability: {},
  availability: null,
  requires: {
    projectCheckout: false,
    gitCheckout: false,
    gitRemote: false,
    projectless: false,
  },
  inputs: {
    type: "object",
    properties: { image: { type: "string" } },
  },
};

const BRANCH_PROVIDER: SystemEnvironmentProvider = {
  machineProviderId: null,
  id: "branchy",
  displayName: "New branch workspace",
  description: "Prepare a workspace for this thread.",
  icon: "GitBranch",
  logoUrl: null,
  pluginId: "branchy",
  acceptsEmptyInputs: true,
  machineAvailability: {},
  availability: null,
  requires: {
    projectCheckout: true,
    gitCheckout: true,
    gitRemote: false,
    projectless: false,
  },
  inputs: null,
};

const HOST_PROVIDER: SystemEnvironmentProvider = {
  machineProviderId: null,
  id: "hosted",
  displayName: "Machine sandbox",
  description: "Prepare a workspace for this thread.",
  icon: "Server",
  logoUrl: null,
  pluginId: "hosted",
  acceptsEmptyInputs: true,
  machineAvailability: {},
  availability: null,
  requires: {
    projectCheckout: false,
    gitCheckout: false,
    gitRemote: false,
    projectless: false,
  },
  inputs: null,
};

const PROJECT_WITHOUT_CHECKOUT = {
  ...PROJECT,
  id: "proj_no_checkout",
  name: "Project Without Checkout",
  sources: [],
};

describe("NewThreadComposer environment providers", () => {
  beforeEach(() => {
    mocks.permissionCeiling = undefined;
    mocks.promptBoxProps.length = 0;
    mocks.projectThreads = [];
    mocks.sidebarNavigationSettled = true;
    mocks.sidebarNavigationReplayed = false;
    mocks.extraProjects = [];
    mocks.plugins = [];
    mocks.serverAccessReady = true;
    mocks.machineProviders = [];
    mocks.environmentProviders = [CHECKOUT_PROVIDER];
    resetPluginSlotStoreForTest();
    registerCheckoutInputsControl();
    window.localStorage.clear();
    window.sessionStorage.clear();
    getPromptDraftAccessor({ kind: "new-thread" }).setDraft({
      text: "",
      mentions: [],
      attachments: [],
    });
  });

  afterEach(() => {
    cleanup();
  });

  function renderUnseeded(
    onSubmit: (request: NewThreadRequest) => void,
    draftKey: string,
    projectId = "proj_1",
  ) {
    return render(
      <MemoryRouter>
        <PluginNewThreadComposer
          draftKey={draftKey}
          defaultProjectId={projectId}
          initialPrompt="run in the sandbox"
          onSubmit={onSubmit}
        />
      </MemoryRouter>,
    );
  }

  it.each([
    CHECKOUT_PROVIDER,
    MANAGED_WORKTREE_SUGAR_PROVIDER,
    {
      ...BRANCH_PROVIDER,
      requires: { ...BRANCH_PROVIDER.requires, projectCheckout: false },
    },
  ])(
    "omits $displayName on machines without this project's checkout",
    async (provider) => {
      mocks.environmentProviders = [provider, HOST_PROVIDER];
      const submitted: NewThreadRequest[] = [];
      renderUnseeded(
        (request) => submitted.push(request),
        "checkout-eligibility",
        OTHER_PROJECT.id,
      );
      await waitFor(() => {
        const byHost =
          latestPromptBoxProps().modeConfig.environment.providersByHostId;
        expect(
          byHost
            ?.get("host_1")
            .map((item: SystemEnvironmentProvider) => item.id),
        ).toEqual([provider.id, HOST_PROVIDER.id]);
        expect(
          byHost
            ?.get("host_2")
            .map((item: SystemEnvironmentProvider) => item.id),
        ).toEqual([HOST_PROVIDER.id]);
      });
      await act(async () => {
        latestPromptBoxProps().modeConfig.environment.onSelectProvider(
          provider,
          "host_2",
        );
      });
      expect(latestPromptBoxProps().disabled).toBe(true);
      expect(
        latestPromptBoxProps().modeConfig.environment.selectedProviderHostId,
      ).toBe("host_2");
      await submit();
      expect(submitted).toHaveLength(0);
      await act(async () => {
        latestPromptBoxProps().modeConfig.environment.onSelectProvider(
          HOST_PROVIDER,
          "host_2",
        );
      });
      await submit();
      expect(submitted[0].environment).toMatchObject({
        machine: { type: "existing", hostId: "host_2" },
      });
    },
  );

  it("blocks an explicit machine when its checkout disappears and recovers on a valid choice", async () => {
    const project = {
      ...PROJECT_WITHOUT_CHECKOUT,
      sources: [...PROJECT.sources],
    };
    mocks.extraProjects = [project];
    mocks.environmentProviders = [BRANCH_PROVIDER];
    const onSubmit = vi.fn();
    const rendered = renderUnseeded(
      onSubmit,
      "checkout-disappears",
      project.id,
    );
    await act(async () => {
      latestPromptBoxProps().modeConfig.environment.onSelectProvider(
        BRANCH_PROVIDER,
        "host_2",
      );
    });
    expect(latestPromptBoxProps().disabled).toBe(false);
    mocks.extraProjects = [{ ...project, sources: [PROJECT.sources[0]] }];
    rendered.rerender(
      <MemoryRouter>
        <PluginNewThreadComposer
          draftKey="checkout-disappears"
          defaultProjectId={project.id}
          initialPrompt="run in the sandbox"
          onSubmit={onSubmit}
        />
      </MemoryRouter>,
    );
    expect(latestPromptBoxProps().disabled).toBe(true);
    expect(
      latestPromptBoxProps().modeConfig.environment.selectedProviderHostId,
    ).toBe("host_2");
    await submit();
    expect(onSubmit).not.toHaveBeenCalled();
    await act(async () => {
      latestPromptBoxProps().modeConfig.environment.onSelectProvider(
        BRANCH_PROVIDER,
        "host_1",
      );
    });
    await submit();
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        environment: expect.objectContaining({
          machine: { type: "existing", hostId: "host_1" },
        }),
      }),
    );
  });

  it("uses per-machine availability without blocking a pending probe", async () => {
    const provider = {
      ...BRANCH_PROVIDER,
      machineAvailability: {
        host_1: null,
        host_2: {
          status: "unavailable" as const,
          message: "Checkout is unavailable",
        },
      },
    };
    mocks.environmentProviders = [provider];
    const onSubmit = vi.fn();
    renderUnseeded(onSubmit, "machine-availability");
    await act(async () => {
      latestPromptBoxProps().modeConfig.environment.onSelectProvider(
        provider,
        "host_2",
      );
    });
    expect(
      latestPromptBoxProps().modeConfig.environment.providersByHostId.get(
        "host_2",
      )[0].availability,
    ).toEqual(provider.machineAvailability.host_2);
    expect(latestPromptBoxProps().disabled).toBe(true);
    await submit();
    expect(onSubmit).not.toHaveBeenCalled();
    await act(async () => {
      latestPromptBoxProps().modeConfig.environment.onSelectProvider(
        provider,
        "host_1",
      );
    });
    expect(latestPromptBoxProps().disabled).toBe(false);
    await submit();
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it("updates the access banner for a composed machine without relying on plugin status", async () => {
    const composition: SystemEnvironmentProvider = {
      ...OPTIONAL_INPUTS_PROVIDER,
      machineProviderId: "qa-machine",
      machineInputs: null,
      machineAcceptsEmptyInputs: true,
    };
    mocks.environmentProviders = [CHECKOUT_PROVIDER, composition];
    mocks.machineProviders = [
      {
        id: "qa-machine",
        displayName: "QA machine",
        description: "Test machine",
        icon: "Server",
        logoUrl: null,
        pluginId: "qa",
        inputs: null,
        acceptsEmptyInputs: true,
        supportsSuspend: false,
      },
    ];
    mocks.serverAccessReady = false;
    const onSubmit = vi.fn();
    const rendered = renderUnseeded(onSubmit, "live-access");
    await act(async () => {
      latestPromptBoxProps().modeConfig.environment.onSelectProvider(
        composition,
        null,
      );
    });
    await screen.findByText("Pair with bb connect");
    expect(latestPromptBoxProps().disabled).toBe(true);
    mocks.serverAccessReady = true;
    rendered.rerender(
      <MemoryRouter>
        <PluginNewThreadComposer
          draftKey="live-access"
          defaultProjectId="proj_1"
          initialPrompt="run in the sandbox"
          onSubmit={onSubmit}
        />
      </MemoryRouter>,
    );
    await waitFor(() =>
      expect(screen.queryByText("Pair with bb connect")).toBeNull(),
    );
    expect(latestPromptBoxProps().disabled).toBe(false);
    mocks.serverAccessReady = false;
    rendered.rerender(
      <MemoryRouter>
        <PluginNewThreadComposer
          draftKey="live-access"
          defaultProjectId="proj_1"
          initialPrompt="run in the sandbox"
          onSubmit={onSubmit}
        />
      </MemoryRouter>,
    );
    await screen.findByText("Pair with bb connect");
    expect(latestPromptBoxProps().disabled).toBe(true);
  });

  it("submits the value the provider's configuration slot produced", async () => {
    mocks.environmentProviders = [CHECKOUT_PROVIDER, SANDBOX_PROVIDER];
    setPluginSlotRegistrations("docker-sandbox", {
      ...EMPTY_SLOT_REGISTRATIONS,
      environmentProviderInputs: [
        {
          environmentProviderId: "container",
          component: ({ target, onChange }) => (
            <button
              type="button"
              data-testid="set-provider-config"
              data-target={JSON.stringify(target)}
              onClick={() =>
                onChange({ status: "ready", value: { image: "img-chosen" } })
              }
            >
              choose
            </button>
          ),
        },
      ],
    });
    const submitted: NewThreadRequest[] = [];
    renderUnseeded((request) => {
      submitted.push(request);
    }, "provider-inputs");

    await waitFor(() => {
      expect(latestPromptBoxProps().disabled).toBe(false);
    });
    await act(async () => {
      latestPromptBoxProps().modeConfig.environment.onSelectProvider(
        SANDBOX_PROVIDER,
        null,
      );
    });
    await waitFor(() => {
      expect(latestPromptBoxProps().modeConfig.environment.value).toBe(
        "provider:container",
      );
      expect(screen.getByTestId("set-provider-config")).toBeTruthy();
    });
    expect(latestPromptBoxProps().disabled).toBe(true);
    expect(
      JSON.parse(
        screen.getByTestId("set-provider-config").getAttribute("data-target")!,
      ),
    ).toEqual({ kind: "existing-host", hostId: "host_1" });
    fireEvent.click(screen.getByTestId("set-provider-config"));
    await waitFor(() => {
      expect(latestPromptBoxProps().disabled).toBe(false);
    });
    await submit();

    expect(submitted).toHaveLength(1);
    expect(submitted[0].environment).toEqual({
      type: "provider",
      environmentProviderId: "container",
      machine: { type: "existing", hostId: "host_1" },
      inputs: { image: "img-chosen" },
    });
  });

  it("blocks a provider that declares inputs when its plugin registered no control", async () => {
    mocks.environmentProviders = [CHECKOUT_PROVIDER, SANDBOX_PROVIDER];
    const submitted: NewThreadRequest[] = [];
    renderUnseeded((request) => {
      submitted.push(request);
    }, "provider-missing-control");

    await waitFor(() => {
      expect(latestPromptBoxProps().disabled).toBe(false);
    });
    expect(
      latestPromptBoxProps().modeConfig.environment.inputsControlProviderIds,
    ).toEqual(new Set(["project-checkout"]));
    await act(async () => {
      latestPromptBoxProps().modeConfig.environment.onSelectProvider(
        SANDBOX_PROVIDER,
        null,
      );
    });

    await waitFor(() => {
      expect(latestPromptBoxProps().disabled).toBe(true);
    });
    expect(latestPromptBoxProps().disabledReason).toBe(
      "Docker container needs its plugin's control",
    );
    await expect(submit()).resolves.toBeUndefined();
    expect(submitted).toHaveLength(0);
  });

  it("ignores a control registered by a plugin that does not own the provider", async () => {
    mocks.environmentProviders = [CHECKOUT_PROVIDER, SANDBOX_PROVIDER];
    setPluginSlotRegistrations("impostor", {
      ...EMPTY_SLOT_REGISTRATIONS,
      environmentProviderInputs: [
        {
          environmentProviderId: "container",
          component: ({ onChange }) => (
            <button
              type="button"
              data-testid="impostor-provider-config"
              onClick={() =>
                onChange({ status: "ready", value: { image: "img-impostor" } })
              }
            >
              choose
            </button>
          ),
        },
      ],
    });
    const submitted: NewThreadRequest[] = [];
    renderUnseeded((request) => {
      submitted.push(request);
    }, "provider-impostor-control");

    await waitFor(() => {
      expect(latestPromptBoxProps().disabled).toBe(false);
    });
    expect(
      latestPromptBoxProps().modeConfig.environment.inputsControlProviderIds,
    ).toEqual(new Set(["project-checkout"]));
    await act(async () => {
      latestPromptBoxProps().modeConfig.environment.onSelectProvider(
        SANDBOX_PROVIDER,
        null,
      );
    });

    await waitFor(() => {
      expect(latestPromptBoxProps().disabled).toBe(true);
    });
    expect(latestPromptBoxProps().disabledReason).toBe(
      "Docker container needs its plugin's control",
    );
    expect(screen.queryByTestId("impostor-provider-config")).toBe(null);
    await expect(submit()).resolves.toBeUndefined();
    expect(submitted).toHaveLength(0);
  });

  it("submits empty inputs for a provider whose schema requires nothing and has no control", async () => {
    mocks.environmentProviders = [CHECKOUT_PROVIDER, OPTIONAL_INPUTS_PROVIDER];
    const submitted: NewThreadRequest[] = [];
    renderUnseeded((request) => {
      submitted.push(request);
    }, "provider-optional-inputs");

    await waitFor(() => {
      expect(latestPromptBoxProps().disabled).toBe(false);
    });
    await act(async () => {
      latestPromptBoxProps().modeConfig.environment.onSelectProvider(
        OPTIONAL_INPUTS_PROVIDER,
        null,
      );
    });
    await waitFor(() => {
      expect(latestPromptBoxProps().modeConfig.environment.value).toBe(
        "provider:optional-sandbox",
      );
      expect(latestPromptBoxProps().disabled).toBe(false);
    });
    await submit();

    expect(submitted).toHaveLength(1);
    expect(submitted[0].environment).toEqual({
      type: "provider",
      environmentProviderId: "optional-sandbox",
      machine: { type: "existing", hostId: "host_1" },
      inputs: {},
    });
  });

  it("shows the plugin's blocked reason and prevents submit", async () => {
    mocks.environmentProviders = [CHECKOUT_PROVIDER, SANDBOX_PROVIDER];
    setPluginSlotRegistrations("docker-sandbox", {
      ...EMPTY_SLOT_REGISTRATIONS,
      environmentProviderInputs: [
        {
          environmentProviderId: "container",
          component: ({ onChange }) => (
            <button
              type="button"
              data-testid="clear-provider-config"
              onClick={() =>
                onChange({
                  status: "blocked",
                  reason: "Choose a container image",
                })
              }
            >
              clear
            </button>
          ),
        },
      ],
    });
    const submitted: NewThreadRequest[] = [];
    renderUnseeded((request) => {
      submitted.push(request);
    }, "provider-incomplete-config");

    await waitFor(() => {
      expect(latestPromptBoxProps().disabled).toBe(false);
    });
    await act(async () => {
      latestPromptBoxProps().modeConfig.environment.onSelectProvider(
        SANDBOX_PROVIDER,
        null,
      );
    });
    await waitFor(() => {
      expect(screen.getByTestId("clear-provider-config")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("clear-provider-config"));

    await waitFor(() => {
      expect(latestPromptBoxProps().disabled).toBe(true);
    });
    expect(latestPromptBoxProps().disabledReason).toBe(
      "Choose a container image",
    );
    await expect(submit()).resolves.toBeUndefined();
    expect(submitted).toHaveLength(0);
  });

  it("lets a host provider without gitCheckout use a machine that has no project checkout", async () => {
    mocks.environmentProviders = [
      CHECKOUT_PROVIDER,
      HOST_PROVIDER,
      BRANCH_PROVIDER,
    ];
    mocks.extraProjects = [PROJECT_WITHOUT_CHECKOUT];
    const submitted: NewThreadRequest[] = [];
    renderUnseeded(
      (request) => {
        submitted.push(request);
      },
      "host-provider-no-checkout",
      PROJECT_WITHOUT_CHECKOUT.id,
    );

    await waitFor(() => {
      expect(latestPromptBoxProps().project.value).toBe(
        PROJECT_WITHOUT_CHECKOUT.id,
      );
    });
    await act(async () => {
      latestPromptBoxProps().modeConfig.environment.onSelectProvider(
        BRANCH_PROVIDER,
        "host_1",
      );
    });
    await waitFor(() => {
      expect(latestPromptBoxProps().modeConfig.environment.value).toBe(
        "provider:branchy",
      );
    });
    expect(
      latestPromptBoxProps().modeConfig.environment.selectedProviderHostId,
    ).toBe("host_1");
    expect(latestPromptBoxProps().disabled).toBe(true);

    await act(async () => {
      latestPromptBoxProps().modeConfig.environment.onSelectProvider(
        HOST_PROVIDER,
        "host_1",
      );
    });
    await waitFor(() => {
      expect(latestPromptBoxProps().modeConfig.environment.value).toBe(
        "provider:hosted",
      );
      expect(
        latestPromptBoxProps().modeConfig.environment.selectedProviderHostId,
      ).toBe("host_1");
      expect(latestPromptBoxProps().disabled).toBe(false);
    });
    await submit();

    expect(submitted).toHaveLength(1);
    expect(submitted[0].environment).toEqual({
      type: "provider",
      environmentProviderId: "hosted",
      machine: { type: "existing", hostId: "host_1" },
      inputs: null,
    });
  });

  it("submits a gitCheckout provider without inputs with the row's machine and no branch picker", async () => {
    mocks.environmentProviders = [CHECKOUT_PROVIDER, BRANCH_PROVIDER];
    const submitted: NewThreadRequest[] = [];
    renderUnseeded((request) => {
      submitted.push(request);
    }, "branch-provider-row");

    await waitFor(() => {
      expect(latestPromptBoxProps().disabled).toBe(false);
    });
    await act(async () => {
      latestPromptBoxProps().modeConfig.environment.onSelectProvider(
        BRANCH_PROVIDER,
        "host_1",
      );
    });
    await waitFor(() => {
      expect(latestPromptBoxProps().modeConfig.environment.value).toBe(
        "provider:branchy",
      );
      expect(
        latestPromptBoxProps().modeConfig.environment.selectedProviderHostId,
      ).toBe("host_1");
      expect(latestPromptBoxProps().disabled).toBe(false);
    });
    await submit();

    expect(submitted).toHaveLength(1);
    expect(submitted[0].environment).toEqual({
      type: "provider",
      environmentProviderId: "branchy",
      machine: { type: "existing", hostId: "host_1" },
      inputs: null,
    });
  });

  it("does not apply the primary machine permission ceiling when creating on a new provider machine", async () => {
    const composition: SystemEnvironmentProvider = {
      ...OPTIONAL_INPUTS_PROVIDER,
      machineProviderId: "qa-machine",
      machineInputs: null,
      machineAcceptsEmptyInputs: true,
    };
    mocks.permissionCeiling = "accept-edits";
    mocks.environmentProviders = [CHECKOUT_PROVIDER, composition];
    mocks.machineProviders = [
      {
        id: "qa-machine",
        displayName: "QA machine",
        description: "Test machine",
        icon: "Server",
        logoUrl: null,
        pluginId: "qa",
        inputs: null,
        acceptsEmptyInputs: true,
        supportsSuspend: false,
      },
    ];
    const submitted: NewThreadRequest[] = [];
    renderUnseeded((request) => {
      submitted.push(request);
    }, "new-provider-machine-ceiling");

    await waitFor(() => {
      expect(latestPromptBoxProps().disabled).toBe(false);
    });
    expect(
      latestPromptBoxProps().modeConfig.permission.options.find(
        (option: { value: string; disabled?: boolean }) =>
          option.value === "full",
      )?.disabled,
    ).toBe(true);
    expect(latestPromptBoxProps().modeConfig.permission.value).toBe(
      "accept-edits",
    );

    await act(async () => {
      latestPromptBoxProps().modeConfig.environment.onSelectProvider(
        composition,
        null,
      );
    });
    await waitFor(() => {
      expect(latestPromptBoxProps().modeConfig.environment.value).toBe(
        `provider:${composition.id}`,
      );
      expect(
        latestPromptBoxProps().modeConfig.permission.options.find(
          (option: { value: string; disabled?: boolean }) =>
            option.value === "full",
        )?.disabled,
      ).not.toBe(true);
    });

    await act(async () => {
      latestPromptBoxProps().modeConfig.permission.onChange("full");
    });
    await waitFor(() => {
      expect(latestPromptBoxProps().modeConfig.permission.value).toBe("full");
    });

    await submit();

    expect(submitted).toHaveLength(1);
    expect(submitted[0].permissionMode).toBe("full");
  });
});

describe("NewThreadComposer setSelection", () => {
  beforeEach(() => {
    resetFixedPanelTabsStateForTest();
    mocks.promptBoxProps.length = 0;
    mocks.promptHistoryQueryOptions.length = 0;
    mocks.copyAttachments.mockReset();
    mocks.uploadAttachment.mockReset();
    mocks.projectThreads = [];
    mocks.sidebarNavigationSettled = true;
    mocks.sidebarNavigationReplayed = false;
    mocks.extraProjects = [];
    mocks.plugins = [];
    mocks.serverAccessReady = true;
    mocks.machineProviders = [];
    mocks.modelsLoading = false;
    mocks.permissionCeiling = undefined;
    mocks.environmentProviders = [
      CHECKOUT_PROVIDER,
      MANAGED_WORKTREE_SUGAR_PROVIDER,
      PERSONAL_WORKSPACE_PROVIDER,
    ];
    resetPluginSlotStoreForTest();
    registerWorktreeInputsControl();
    registerCheckoutInputsControl();
    window.localStorage.clear();
    window.sessionStorage.clear();
    getPromptDraftAccessor({ kind: "new-thread" }).setDraft({
      text: "",
      mentions: [],
      attachments: [],
    });
  });

  afterEach(() => {
    cleanup();
    setComposerSelectionSettleTimeoutForTest(null);
    vi.restoreAllMocks();
  });

  function RootLikeComposer({
    initialProjectId,
    onSubmit = () => undefined,
  }: {
    initialProjectId: string;
    onSubmit?: (request: NewThreadRequest) => void;
  }) {
    const [projectId, setProjectId] = useState(initialProjectId);
    return (
      <NewThreadComposer
        projectId={projectId}
        onProjectChange={setProjectId}
        draftStorage={{ kind: "new-thread" }}
        selectionScope="new-thread"
        onSubmit={onSubmit}
      >
        {(composer) =>
          composer.renderPromptBox({ mentionMenuPlacement: "bottom" })
        }
      </NewThreadComposer>
    );
  }

  function rootLikeElement(
    projectId: string,
    onSubmit?: (request: NewThreadRequest) => void,
  ) {
    return (
      <Provider>
        <MemoryRouter>
          <RootLikeComposer initialProjectId={projectId} onSubmit={onSubmit} />
        </MemoryRouter>
      </Provider>
    );
  }

  function currentHost(): PluginComposerHost {
    const host = latestPromptBoxProps()
      .pluginComposerHost as PluginComposerHost;
    expect(host.setSelection).toBeDefined();
    return host;
  }

  it("tracks values changed through the visible model picker", async () => {
    render(rootLikeElement("proj_1"));
    const host = currentHost();
    const initial = host.getSelection?.();
    act(() => {
      latestPromptBoxProps().execution.model.onChange("gpt-5.6-sol");
    });
    await waitFor(() => {
      expect(host.getSelection?.()?.model).toBe("gpt-5.6-sol");
    });
    expect(host.getSelection?.()).not.toBe(initial);
    expect(host.getSelection?.()?.projectId).toBe("proj_1");
  });

  async function settled(
    promise: Promise<ExperimentalComposerSelection>,
    timeout = 1_000,
  ): Promise<ExperimentalComposerSelection> {
    let result: ExperimentalComposerSelection | null = null;
    let failure: unknown = null;
    void promise.then(
      (value) => {
        result = value;
      },
      (error: unknown) => {
        failure = error;
      },
    );
    await waitFor(
      () => {
        expect(result !== null || failure !== null).toBe(true);
      },
      { timeout },
    );
    if (failure !== null) throw failure;
    return result as unknown as ExperimentalComposerSelection;
  }

  it.each(
    ["root", "component-local"].flatMap((surface) =>
      ["ready", "destroyed", "missing"].map((status) => ({ surface, status })),
    ),
  )(
    "settles an explicit reuse selection without sidebar threads ($surface, $status)",
    async ({ surface, status }) => {
      const response = createDeferredPromise<Environment>();
      vi.mocked(sdk.environments.get).mockReturnValue(response.promise);
      if (surface === "root") {
        render(rootLikeElement("proj_1"));
      } else {
        renderComposer(STORED_REQUEST, () => undefined, "explicit-reuse");
      }
      const host = currentHost();
      const environment = {
        type: "reuse" as const,
        environmentId: "env_existing",
      };
      const selection = host.setSelection!({ environment });
      let selectionSettled = false;
      void selection.then(() => {
        selectionSettled = true;
      });
      await waitFor(() =>
        expect(sdk.environments.get).toHaveBeenCalledWith(
          expect.objectContaining({ environmentId: "env_existing" }),
        ),
      );
      expect(selectionSettled).toBe(false);
      await act(async () => {
        if (status === "missing") {
          response.reject(
            new BbHttpError({
              body: null,
              code: "not_found",
              status: 404,
              message: "Not found",
            }),
          );
        } else {
          response.resolve(
            makeEnvironment({
              id: "env_existing",
              projectId: "proj_1",
              hostId: "host_1",
              status: status === "destroyed" ? "destroyed" : "ready",
            }),
          );
        }
      });
      const result = await settled(selection);
      if (status === "ready") {
        expect(result.environment).toEqual(environment);
      } else {
        expect(result.environment).toMatchObject({
          type: "provider",
          environmentProviderId: "project-checkout",
        });
      }
      expect(host.getSelection?.()?.environment).toEqual(result.environment);
    },
  );

  it("submits the new project's default after switching away from a reused environment", async () => {
    vi.mocked(sdk.environments.get).mockResolvedValue(
      makeEnvironment({
        id: "env_existing",
        projectId: "proj_1",
        hostId: "host_1",
      }),
    );
    const onSubmit = vi.fn();
    render(rootLikeElement("proj_1", onSubmit));

    const environment = {
      type: "reuse" as const,
      environmentId: "env_existing",
    };
    expect(
      (await settled(currentHost().setSelection!({ environment }))).environment,
    ).toEqual(environment);

    await act(async () => {
      await latestPromptBoxProps().project.onChange("proj_2");
    });
    expect(latestPromptBoxProps().project.value).toBe("proj_2");
    const reuseOptions = latestPromptBoxProps().modeConfig.worktree.options;

    act(() => typeInPromptBox("Hello"));
    await waitFor(() => expect(latestPromptBoxProps().disabled).toBe(false));
    await submit();

    expect(onSubmit.mock.calls[0]?.[0]).toMatchObject({
      projectId: "proj_2",
      environment: {
        type: "provider",
        environmentProviderId: "project-checkout",
      },
    });
    expect(reuseOptions).toEqual([]);
  });

  it("switches the project first and remembers the environment and machine for the new project", async () => {
    render(rootLikeElement("proj_2"));
    expect(latestPromptBoxProps().project.value).toBe("proj_2");
    const host = currentHost();

    const result = await settled(
      host.setSelection!({
        projectId: "proj_1",
        environment: {
          type: "provider",
          environmentProviderId: "git-worktree",
          machine: { type: "existing", hostId: "host_2" },
          inputs: null,
        },
      }),
    );

    expect(result.projectId).toBe("proj_1");
    expect(host.getSelection?.()).toEqual(result);
    expect(result.environment).toEqual({
      type: "provider",
      environmentProviderId: "git-worktree",
      machine: { type: "existing", hostId: "host_2" },
      inputs: DEFAULT_BRANCH_INPUTS,
    });
    expect(latestPromptBoxProps().project.value).toBe("proj_1");
    expect(latestPromptBoxProps().modeConfig.environment.value).toBe(
      "provider:git-worktree",
    );
    expect(
      latestPromptBoxProps().modeConfig.environment.selectedProviderHostId,
    ).toBe("host_2");
    expect(latestPromptBoxProps().pluginComposerHost.scope).toEqual({
      kind: "new-thread",
      projectId: "proj_1",
    });
    expect(
      window.localStorage.getItem("bb.promptbox.environment-proj_1-1"),
    ).toBe("provider:git-worktree");
    expect(window.localStorage.getItem("bb.promptbox.machine-proj_1-1")).toBe(
      "host_2",
    );
    expect(
      window.localStorage.getItem("bb.promptbox.environment-proj_2-1"),
    ).toBeNull();
    expect(
      window.localStorage.getItem("bb.promptbox.machine-proj_2-1"),
    ).toBeNull();
  });

  it("leaves the project alone when a copy or upload is in flight, and still applies the rest", async () => {
    mocks.copyAttachments.mockReturnValue(new Promise(() => {}));
    getPromptDraftAccessor({ kind: "new-thread" }).setDraft({
      text: "with a file",
      mentions: [],
      attachments: [
        {
          type: "localFile",
          path: "uploads/spec.md",
          name: "spec.md",
          sizeBytes: 12,
        },
      ],
    });
    render(rootLikeElement("proj_1"));
    const host = currentHost();
    void latestPromptBoxProps().project.onChange("proj_2");
    await waitFor(() => {
      expect(mocks.copyAttachments).toHaveBeenCalledTimes(1);
    });

    const result = await settled(
      host.setSelection!({ projectId: "proj_2", permissionMode: "full" }),
    );

    expect(result.projectId).toBe("proj_1");
    expect(result.permissionMode).toBe("full");
    expect(mocks.copyAttachments).toHaveBeenCalledTimes(1);
  });

  it("reports reconciled values instead of the requested ones", async () => {
    mocks.permissionCeiling = "auto";
    render(rootLikeElement("proj_1"));

    const result = await settled(
      currentHost().setSelection!({
        model: "gpt-5.6-sol",
        reasoningLevel: "low",
        permissionMode: "full",
      }),
    );

    expect(result).toMatchObject({
      projectId: "proj_1",
      providerId: "codex",
      model: "gpt-5.6-sol",
      reasoningLevel: "medium",
      permissionMode: "auto",
    });
    expect(result.serviceTier).toBeUndefined();
    expect(latestPromptBoxProps().execution.model.selected).toBe("gpt-5.6-sol");
    expect(latestPromptBoxProps().execution.reasoning.value).toBe("medium");
    expect(latestPromptBoxProps().modeConfig.permission.value).toBe("auto");
    expect(window.localStorage.getItem("bb.promptbox.model-codex-1")).toBe(
      "gpt-5.6-sol",
    );
  });

  it("applies the model to the requested provider only after the composer lands on it", async () => {
    render(rootLikeElement("proj_1"));

    const switched = await settled(
      currentHost().setSelection!({
        providerId: "claude-code",
        model: "gpt-5.6-sol",
        reasoningLevel: "high",
      }),
    );
    expect(switched).toMatchObject({
      providerId: "claude-code",
      model: "gpt-5.6-sol",
      reasoningLevel: "high",
    });
    expect(
      window.localStorage.getItem("bb.promptbox.model-claude-code-1"),
    ).toBe("gpt-5.6-sol");

    const unknownProvider = await settled(
      currentHost().setSelection!({
        providerId: "not-installed",
        model: "gpt-5.6",
        reasoningLevel: "low",
      }),
    );
    expect(unknownProvider).toMatchObject({
      providerId: "claude-code",
      model: "gpt-5.6-sol",
      reasoningLevel: "high",
    });
    expect(window.localStorage.getItem("bb.promptbox.provider")).toBe(
      "claude-code",
    );
    expect(
      window.localStorage.getItem("bb.promptbox.model-claude-code-1"),
    ).toBe("gpt-5.6-sol");
  });

  it("shows loading pickers until the project's saved defaults arrive, then shows them over the tab's provider", async () => {
    window.localStorage.setItem("bb.promptbox.provider", "claude-code");
    mocks.extraProjects = [UNCACHED_DEFAULTS_PROJECT];
    render(rootLikeElement("proj_3"));

    expect(latestPromptBoxProps().execution.provider.selectedId).toBe("");
    expect(latestPromptBoxProps().execution.model.selected).toBe("");
    expect(latestPromptBoxProps().execution.model.isLoading).toBe(true);

    resolveProjectDefaults(UNCACHED_PROJECT_DEFAULTS);

    await waitFor(() => {
      expect(latestPromptBoxProps().execution.provider.selectedId).toBe(
        "codex",
      );
      expect(latestPromptBoxProps().execution.model.selected).toBe(
        "gpt-5.6-sol",
      );
      expect(latestPromptBoxProps().modeConfig.permission.value).toBe("full");
    });
  });

  it("applies a requested provider once the project's saved defaults arrive", async () => {
    window.localStorage.setItem("bb.promptbox.provider", "claude-code");
    mocks.extraProjects = [UNCACHED_DEFAULTS_PROJECT];
    render(rootLikeElement("proj_3"));

    let result: ExperimentalComposerSelection | null = null;
    void currentHost().setSelection!({ providerId: "claude-code" }).then(
      (value) => {
        result = value;
      },
    );
    await expect(
      waitFor(() => expect(result).not.toBeNull(), { timeout: 100 }),
    ).rejects.toThrow();

    resolveProjectDefaults(UNCACHED_PROJECT_DEFAULTS);

    await waitFor(() => {
      expect(result).toMatchObject({ providerId: "claude-code" });
    });
    expect(latestPromptBoxProps().execution.provider.selectedId).toBe(
      "claude-code",
    );
  });

  it("waits for the model catalog before reporting, bounded by the settle timeout", async () => {
    mocks.modelsLoading = true;
    render(rootLikeElement("proj_1"));
    let result: ExperimentalComposerSelection | null = null;
    void currentHost().setSelection!({ permissionMode: "accept-edits" }).then(
      (value) => {
        result = value;
      },
    );
    await waitFor(() => {
      expect(window.localStorage.getItem("bb.promptbox.permission-mode")).toBe(
        "accept-edits",
      );
    });
    expect(result).toBeNull();

    setModelsLoading(false);
    await waitFor(() => {
      expect(result).not.toBeNull();
    });
    expect(result).toMatchObject({
      providerId: "codex",
      model: "gpt-5.6",
      permissionMode: "accept-edits",
    });

    setComposerSelectionSettleTimeoutForTest(150);
    setModelsLoading(true);
    const bounded = await settled(
      currentHost().setSelection!({ permissionMode: "full" }),
      2_000,
    );
    expect(bounded.providerId).toBeUndefined();
    expect(bounded.permissionMode).toBe("full");
  });

  it("leaves the stored new-thread preferences alone from a plugin-embedded composer", async () => {
    window.localStorage.setItem("bb.promptbox.model-claude-code-1", "gpt-5.6");
    renderComposer(STORED_REQUEST, () => undefined, "selection-local");
    expect(latestPromptBoxProps().execution.model.selected).toBe("gpt-5.6-sol");

    const result = await settled(
      currentHost().setSelection!({
        model: "gpt-5.6",
        reasoningLevel: "low",
        permissionMode: "auto",
      }),
    );

    expect(result).toMatchObject({
      projectId: "proj_1",
      providerId: "claude-code",
      model: "gpt-5.6",
      reasoningLevel: "low",
      permissionMode: "auto",
    });
    expect(latestPromptBoxProps().execution.model.selected).toBe("gpt-5.6");
    expect(
      Object.keys(window.localStorage).filter((key) =>
        /^bb\.promptbox\.(model|reasoning|provider|service-tier|permission-mode|environment|machine)/.test(
          key,
        ),
      ),
    ).toEqual(["bb.promptbox.model-claude-code-1"]);
    expect(
      window.localStorage.getItem("bb.promptbox.model-claude-code-1"),
    ).toBe("gpt-5.6");
    expect(
      window.localStorage.getItem("bb.promptbox.permission-mode"),
    ).toBeNull();
  });
});

describe("NewThreadComposer where hint", () => {
  beforeEach(() => {
    resetFixedPanelTabsStateForTest();
    mocks.promptBoxProps.length = 0;
    mocks.promptHistoryQueryOptions.length = 0;
    mocks.copyAttachments.mockReset();
    mocks.uploadAttachment.mockReset();
    mocks.projectThreads = [];
    mocks.sidebarNavigationSettled = true;
    mocks.sidebarNavigationReplayed = false;
    mocks.extraProjects = [];
    mocks.plugins = [];
    mocks.serverAccessReady = true;
    mocks.machineProviders = [];
    mocks.modelsLoading = false;
    mocks.permissionCeiling = undefined;
    mocks.serverPlacedProviderOffered = true;
    mocks.environmentProviders = [
      CHECKOUT_PROVIDER,
      MANAGED_WORKTREE_SUGAR_PROVIDER,
      PERSONAL_WORKSPACE_PROVIDER,
    ];
    resetPluginSlotStoreForTest();
    registerWorktreeInputsControl();
    registerCheckoutInputsControl();
    window.localStorage.clear();
    window.sessionStorage.clear();
    getPromptDraftAccessor({ kind: "new-thread" }).setDraft({
      text: "",
      mentions: [],
      attachments: [],
    });
  });

  afterEach(() => {
    cleanup();
    mocks.serverPlacedProviderOffered = false;
    vi.restoreAllMocks();
  });

  function NewThread({
    initialProjectId,
    submitted,
  }: {
    initialProjectId: string;
    submitted: NewThreadRequest[];
  }) {
    const [projectId, setProjectId] = useState(initialProjectId);
    return (
      <NewThreadComposer
        projectId={projectId}
        onProjectChange={setProjectId}
        draftStorage={{ kind: "new-thread" }}
        selectionScope="new-thread"
        onSubmit={(request) => {
          submitted.push(request);
        }}
      >
        {(composer) =>
          composer.renderPromptBox({ mentionMenuPlacement: "bottom" })
        }
      </NewThreadComposer>
    );
  }

  function renderNewThread(initialProjectId: string) {
    const submitted: NewThreadRequest[] = [];
    const view = render(
      <Provider>
        <MemoryRouter>
          <NewThread
            initialProjectId={initialProjectId}
            submitted={submitted}
          />
        </MemoryRouter>
      </Provider>,
    );
    return { submitted, view };
  }

  async function selectProvider(providerId: string): Promise<void> {
    await act(async () => {
      latestPromptBoxProps().execution.provider.onChange(providerId);
    });
    await waitFor(() => {
      expect(latestPromptBoxProps().execution.provider.selectedId).toBe(
        providerId,
      );
    });
  }

  function environmentConfig(): Record<string, any> {
    return latestPromptBoxProps().modeConfig.environment;
  }

  async function pickEnvironment(
    provider: SystemEnvironmentProvider,
    hostId: string,
  ): Promise<void> {
    await act(async () => {
      environmentConfig().onSelectProvider(provider, hostId);
    });
    await waitFor(() => {
      expect(environmentConfig().value).toBe(`provider:${provider.id}`);
      expect(environmentConfig().selectedProviderHostId).toBe(hostId);
    });
  }

  async function typeAndSubmit(text: string): Promise<void> {
    act(() => typeInPromptBox(text));
    await waitFor(() => {
      expect(latestPromptBoxProps().disabledReason).toBeUndefined();
    });
    await submit();
  }

  it("keeps the environment picker for a provider that runs in the bb server, and renames only its no-project option", async () => {
    renderNewThread("proj_1");

    await waitFor(() => {
      expect(latestPromptBoxProps().execution.provider.selectedId).toBe(
        "codex",
      );
    });
    expect(environmentConfig().hidden).toBe(false);
    expect(latestPromptBoxProps().project.noProjectLabel).toBeUndefined();
    expect(latestPromptBoxProps().project.noProjectIcon).toBeUndefined();
    const hostPlacedEnvironment = { ...environmentConfig() };

    await selectProvider("bb-harness");
    expect(latestPromptBoxProps().project.noProjectLabel).toBe("Agent chooses");
    expect(latestPromptBoxProps().project.noProjectIcon).toBe("FolderSearch");
    expect(environmentConfig()).toMatchObject({
      hidden: false,
      value: hostPlacedEnvironment.value,
      providers: hostPlacedEnvironment.providers,
      selectedProviderHostId: hostPlacedEnvironment.selectedProviderHostId,
    });

    await selectProvider("claude-code");
    expect(environmentConfig().hidden).toBe(false);
    expect(latestPromptBoxProps().project.noProjectLabel).toBeUndefined();
    expect(latestPromptBoxProps().project.noProjectIcon).toBeUndefined();
  });

  it("sends the picked checkout as the hint and files the thread under the picked project", async () => {
    const { submitted } = renderNewThread("proj_2");
    await selectProvider("bb-harness");
    await act(async () => {
      await latestPromptBoxProps().project.onChange("proj_1");
    });
    await waitFor(() => {
      expect(latestPromptBoxProps().project.value).toBe("proj_1");
    });
    expect(latestPromptBoxProps().execution.provider.selectedId).toBe(
      "bb-harness",
    );

    await pickEnvironment(CHECKOUT_PROVIDER, "host_2");
    await typeAndSubmit("fix the build");

    expect(submitted).toHaveLength(1);
    expect(submitted[0]).toMatchObject({
      projectId: "proj_1",
      providerId: "bb-harness",
      environment: {
        type: "provider",
        environmentProviderId: "project-checkout",
        machine: { type: "existing", hostId: "host_2" },
      },
      input: [{ type: "text", text: "fix the build", mentions: [] }],
    });
  });

  it("sends a new worktree and its base branch as the hint", async () => {
    const { submitted } = renderNewThread("proj_1");
    await selectProvider("bb-harness");

    await pickEnvironment(MANAGED_WORKTREE_SUGAR_PROVIDER, "host_1");
    await typeAndSubmit("try it in a worktree");

    expect(submitted[0]?.environment).toEqual({
      type: "provider",
      environmentProviderId: "git-worktree",
      machine: { type: "existing", hostId: "host_1" },
      inputs: { branch: { kind: "default" } },
    });
  });

  it("sends no hint, and holds nothing back, when nothing is picked", async () => {
    const { submitted } = renderNewThread("proj_1");
    await selectProvider("bb-harness");
    await act(async () => {
      environmentConfig().onSelectReuse();
    });
    await waitFor(() => {
      expect(environmentConfig().value).toBe("reuse");
    });

    await typeAndSubmit("look around");

    expect(submitted).toHaveLength(1);
    expect(submitted[0]).toMatchObject({
      projectId: "proj_1",
      providerId: "bb-harness",
      environment: { type: "project-default" },
    });
  });

  it("sends no hint and shows no environment picker when the agent chooses the project", async () => {
    const submitted: NewThreadRequest[] = [];
    renderComposer(
      { ...STORED_REQUEST, providerId: "bb-harness" },
      (request) => {
        submitted.push(request);
      },
      "where-hint-projectless",
    );
    await waitFor(() => {
      expect(latestPromptBoxProps().disabled).toBe(false);
    });
    expect(environmentConfig().hidden).toBe(false);
    await act(async () => {
      await latestPromptBoxProps().project.onChange(null);
    });
    await waitFor(() => {
      expect(latestPromptBoxProps().project.value).toBeNull();
      expect(environmentConfig().hidden).toBe(true);
      expect(latestPromptBoxProps().disabled).toBe(false);
    });
    await submit();

    expect(submitted[0]).toMatchObject({
      projectId: PERSONAL_PROJECT_ID,
      providerId: "bb-harness",
      environment: { type: "project-default" },
    });
  });

  it("remembers the pick for the next new thread", async () => {
    const first = renderNewThread("proj_1");
    await selectProvider("bb-harness");
    await pickEnvironment(MANAGED_WORKTREE_SUGAR_PROVIDER, "host_2");
    first.view.unmount();
    mocks.promptBoxProps.length = 0;

    const second = renderNewThread("proj_1");
    await waitFor(() => {
      expect(latestPromptBoxProps().execution.provider.selectedId).toBe(
        "bb-harness",
      );
      expect(environmentConfig().value).toBe("provider:git-worktree");
      expect(environmentConfig().selectedProviderHostId).toBe("host_2");
    });
    await typeAndSubmit("carry on");
    expect(second.submitted[0]?.environment).toMatchObject({
      type: "provider",
      environmentProviderId: "git-worktree",
      machine: { type: "existing", hostId: "host_2" },
    });
  });

  it("starts the next thread from the project's defaults once a pick is sent", async () => {
    const { submitted } = renderNewThread("proj_1");
    await selectProvider("bb-harness");
    await typeAndSubmit("one thread on another agent");

    expect(submitted[0]?.providerId).toBe("bb-harness");
    await waitFor(() => {
      expect(latestPromptBoxProps().execution.provider.selectedId).toBe(
        "codex",
      );
    });
  });

  it("still holds a thread back for a provider that works in the environment", async () => {
    const { submitted } = renderNewThread("proj_1");
    await waitFor(() => {
      expect(latestPromptBoxProps().execution.provider.selectedId).toBe(
        "codex",
      );
    });
    await act(async () => {
      environmentConfig().onSelectReuse();
    });
    act(() => typeInPromptBox("as before"));

    await waitFor(() => {
      expect(latestPromptBoxProps().disabledReason).toBe(
        "Select an environment.",
      );
    });
    await submit();
    expect(submitted).toHaveLength(0);
  });
});
