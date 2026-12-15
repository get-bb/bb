import { useEffect, useState, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { PERSONAL_PROJECT_ID, type Host, type ProviderInfo } from "@bb/domain";
import type {
  SidebarBootstrapResponse,
  SystemAiServicesResponse,
  SystemVersionResponse,
} from "@bb/server-contract";
import type { ProviderCliStatusResponse } from "@bb/host-daemon-contract";
import {
  hostProviderCliStatusQueryKey,
  hostsQueryKey,
  machineEnvironmentQueryKey,
  pluginListQueryKey,
  pluginMarketplacesQueryKey,
  pluginShellSummaryQueryKey,
  serverMoveStatusQueryKey,
  sidebarNavigationQueryKey,
  systemAiServicesQueryKey,
  systemConfigQueryKey,
  systemProvidersQueryKey,
  systemVersionQueryKey,
} from "../src/hooks/queries/query-keys";
import {
  buildUpdateInventoryProviderIssues,
  type UpdateInventoryMachine,
} from "../src/hooks/useUpdateInventory";
import { createAppQueryClient } from "../src/lib/query-client";
import { makeSystemConfig } from "../src/test/fixtures/system-config";
import { systemMachineProvidersQueryKey } from "../src/hooks/queries/query-keys";
import {
  MANUAL_MACHINE_PROVIDER,
  MODAL_MACHINE_PROVIDER,
} from "./machine-story-fixtures";
import { makeProviderInfo } from "@bb/test-helpers/domain-fixtures";
import {
  BbAppUpdateRows,
  BbUpdatesCard,
  PluginUpdatesSection,
  ProviderCliUpdatesSection,
} from "../src/components/settings/UpdatesSettingsSection";
import {
  HOST_IDS,
  HOST_NAMES,
  PROJECT_IDS,
  PROJECT_NAMES,
  STORY_PROJECT_SOURCES,
  makeHost,
  makeProject,
  makeThreadListEntry,
  makeProviderCliStatus,
} from "./story-fixtures";
import codexLogoUrl from "../../../plugins/provider-codex/icons/codex.svg";
import claudeCodeLogoUrl from "../../../plugins/provider-claude-code/icons/claude-code.svg";
import grokBuildLogoUrl from "../../../plugins/provider-acp/icons/grok-build.svg";

const STORY_GIT_HEALTH = {
  status: "logged in" as const,
  statusMessage: "gh is authenticated",
};

const STORY_GLOBAL_VARIABLES = [
  { name: "ANTHROPIC_API_KEY", value: null, secret: true as const, note: null },
  {
    name: "DATABASE_URL",
    value: null,
    secret: true as const,
    note: "Points at the staging replica, not production.",
  },
  { name: "SENTRY_DSN", value: null, secret: true as const, note: null },
];

const STORY_AI_SERVICES: SystemAiServicesResponse = {
  selections: {
    "thread-title": { mode: "automatic" },
    "commit-message": { mode: "automatic" },
    voice: { mode: "automatic" },
  },
  services: [
    {
      id: "bb",
      displayName: "bb cloud",
      pluginId: "bb-ai",
      tasks: ["thread-title", "commit-message", "voice"],
      automaticRank: 0,
      status: { ready: true },
    },
    {
      id: "codex",
      displayName: "Codex",
      pluginId: "provider-codex",
      tasks: ["thread-title", "commit-message"],
      automaticRank: 1,
      status: { ready: false, message: "Run `codex login` to sign in" },
    },
  ],
};

const SETTINGS_STORY_NOW = Date.parse("2026-08-19T08:00:00.000Z");

const SETTINGS_STORY_PRIMARY_HOST = makeHost({
  createdAt: SETTINGS_STORY_NOW - 45 * 24 * 60 * 60_000,
  lastSeenAt: SETTINGS_STORY_NOW,
});

const SETTINGS_STORY_HOSTS = [
  SETTINGS_STORY_PRIMARY_HOST,
  makeHost({
    id: HOST_IDS.remote,
    name: HOST_NAMES.remote,
    maxPermissionMode: "auto",
    createdAt: SETTINGS_STORY_NOW - 18 * 24 * 60 * 60_000,
    lastSeenAt: SETTINGS_STORY_NOW - 3 * 60_000,
  }),
];

const localProviderStatus = {
  codex: makeProviderCliStatus("codex", {
    currentVersion: "0.145.0",
    latestVersion: "0.146.0",
    needsUpdate: true,
    installAction: {
      kind: "update",
      label: "Update",
      command: "codex update",
    },
  }),
  "claude-code": makeProviderCliStatus("claude-code", {
    currentVersion: "2.1.0",
    latestVersion: "2.1.0",
  }),
  "acp-grok": makeProviderCliStatus("acp-grok", {
    currentVersion: "0.49.0",
    latestVersion: "0.49.0",
  }),
} satisfies ProviderCliStatusResponse;

const remoteProviderStatus = {
  codex: makeProviderCliStatus("codex", {
    currentVersion: "0.145.0",
    latestVersion: "0.146.0",
    needsUpdate: true,
    installAction: {
      kind: "update",
      label: "Update",
      command: "codex update",
    },
  }),
  "claude-code": makeProviderCliStatus("claude-code", {
    currentVersion: "2.1.0",
    latestVersion: "2.1.0",
  }),
  "acp-grok": makeProviderCliStatus("acp-grok", {
    installed: false,
    executablePath: null,
    currentVersion: null,
    latestVersion: "0.49.0",
    installSource: undefined,
  }),
} satisfies ProviderCliStatusResponse;

const project = makeProject({
  id: PROJECT_IDS.bb,
  gitRemoteUrl: "git@github.com:get-bb/bb.git",
  sources: [...STORY_PROJECT_SOURCES],
});
const pierreProject = makeProject({
  id: PROJECT_IDS.pierre,
  name: PROJECT_NAMES.pierre,
  gitRemoteUrl: "https://github.com/get-bb/pierre.git",
  sources: [
    {
      id: "src_pierre_remote",
      projectId: PROJECT_IDS.pierre,
      type: "local_path",
      hostId: HOST_IDS.remote,
      path: "/home/michael/pierre",
      isDefault: true,
      createdAt: 0,
      updatedAt: 0,
    },
  ],
});
const ingestProject = makeProject({
  id: PROJECT_IDS.ingest,
  name: PROJECT_NAMES.ingest,
  gitRemoteUrl: null,
  sources: [],
});
const personalProject = makeProject({
  id: PERSONAL_PROJECT_ID,
  kind: "personal",
  name: "Personal",
  sources: [],
});

const sidebarNavigation = {
  sections: [],
  projects: [
    {
      ...project,
      defaultExecutionOptions: null,
      frecencyScore: 3,
      threads: [
        makeThreadListEntry({ id: "thr_bb_1", projectId: PROJECT_IDS.bb }),
        makeThreadListEntry({ id: "thr_bb_2", projectId: PROJECT_IDS.bb }),
        makeThreadListEntry({ id: "thr_bb_3", projectId: PROJECT_IDS.bb }),
      ],
    },
    {
      ...pierreProject,
      defaultExecutionOptions: null,
      frecencyScore: 1,
      threads: [
        makeThreadListEntry({
          id: "thr_pierre_1",
          projectId: PROJECT_IDS.pierre,
        }),
      ],
    },
    {
      ...ingestProject,
      defaultExecutionOptions: null,
      frecencyScore: 0,
      threads: [],
    },
  ],
  personalProject: {
    ...personalProject,
    defaultExecutionOptions: null,
    frecencyScore: 0,
    threads: [],
  },
} satisfies SidebarBootstrapResponse;

const systemConfig = makeSystemConfig({
  primaryHostId: HOST_IDS.local,
  primaryHostPlatform: "darwin",
  voiceTranscriptionEnabled: true,
  dataDir: "/Users/michael/.bb",
});

const systemVersion = {
  currentVersion: "0.39.0",
  latestVersion: "0.39.0",
  currentCommit: null,
  installKind: "npm",
  source: "npm",
  updateAvailable: false,
  isDevelopment: false,
  upgradeCommand: "npx bb-app@latest",
} satisfies SystemVersionResponse;

const systemProviders = [
  makeProviderInfo({
    id: "codex",
    displayName: "Codex",
    logoUrl: codexLogoUrl,
  }),
  makeProviderInfo({
    id: "claude-code",
    displayName: "Claude Code",
    logoUrl: claudeCodeLogoUrl,
  }),
  makeProviderInfo({
    id: "acp-grok",
    displayName: "Grok Build",
    logoUrl: grokBuildLogoUrl,
  }),
] satisfies ProviderInfo[];

const settingsUpdateMachine = {
  host: SETTINGS_STORY_PRIMARY_HOST,
  isPrimary: true,
  providerStatus: localProviderStatus,
  statusPending: false,
  statusError: false,
  statusFetching: false,
  issues: buildUpdateInventoryProviderIssues(localProviderStatus),
  canRetryDaemonUpdate: false,
} satisfies UpdateInventoryMachine;

const noJobs: ReadonlySet<string> = new Set();
const noFailures = new Map<string, never>();
const noop = () => {};

export function SettingsUpdatesStory() {
  return (
    <div className="space-y-6">
      <BbUpdatesCard>
        <BbAppUpdateRows
          systemVersion={systemVersion}
          desktopInfo={null}
          isDesktop={false}
          onRelaunchDesktop={null}
          onRetryDesktop={null}
        />
      </BbUpdatesCard>
      <ProviderCliUpdatesSection
        machines={[settingsUpdateMachine]}
        now={0}
        localDaemonHostId={null}
        serverHostId={null}
        retryPendingHostId={null}
        runningJobKey={null}
        queuedJobKeys={noJobs}
        failuresByJobKey={noFailures}
        onStartInstall={noop}
        onRetryDaemonUpdate={noop}
        onRetryAllDaemonUpdates={noop}
        onRecheckClis={noop}
      />
      <PluginUpdatesSection
        plugins={{ trackedCount: 0, items: [] }}
        updatingPluginIds={noJobs}
        checking={false}
        onStartUpdates={noop}
      />
    </div>
  );
}

function createSettingsStoryQueryClient(hosts: Host[] = SETTINGS_STORY_HOSTS) {
  const queryClient = createAppQueryClient({
    showMutationErrorToasts: false,
    defaultOptions: {
      mutations: { retry: false },
      queries: {
        gcTime: Infinity,
        retry: false,
        staleTime: Infinity,
      },
    },
  });
  queryClient.setQueryData(hostsQueryKey(), hosts);
  queryClient.setQueryData(hostsQueryKey(true), hosts);
  queryClient.setQueryData(systemConfigQueryKey(), systemConfig);
  queryClient.setQueryData(systemProvidersQueryKey(), systemProviders);
  queryClient.setQueryData(systemVersionQueryKey(), systemVersion);
  queryClient.setQueryData(sidebarNavigationQueryKey(), sidebarNavigation);
  queryClient.setQueryData(pluginMarketplacesQueryKey(), []);
  queryClient.setQueryData(systemAiServicesQueryKey(), STORY_AI_SERVICES);
  queryClient.setQueryData(machineEnvironmentQueryKey(null), {
    builtInGit: STORY_GIT_HEALTH,
    variables: STORY_GLOBAL_VARIABLES,
    inheritedVariables: [],
  });
  queryClient.setQueryData(machineEnvironmentQueryKey(PROJECT_IDS.bb), {
    builtInGit: STORY_GIT_HEALTH,
    variables: [
      {
        name: "DATABASE_URL",
        value: null,
        secret: true,
        note: "Points at the bb sandbox.",
      },
    ],
    inheritedVariables: STORY_GLOBAL_VARIABLES,
  });
  queryClient.setQueryData(
    hostProviderCliStatusQueryKey(HOST_IDS.local),
    localProviderStatus,
  );
  queryClient.setQueryData(
    hostProviderCliStatusQueryKey(HOST_IDS.remote),
    remoteProviderStatus,
  );
  queryClient.setQueryData(pluginListQueryKey(true), []);
  queryClient.setQueryData(pluginShellSummaryQueryKey(), []);
  queryClient.setQueryData(serverMoveStatusQueryKey(), {
    move: null,
    lastMove: null,
  });
  queryClient.setQueryData(systemMachineProvidersQueryKey(), [
    MANUAL_MACHINE_PROVIDER,
    MODAL_MACHINE_PROVIDER,
  ]);
  return queryClient;
}

export function SettingsStoryFixtures({
  children,
  hosts = SETTINGS_STORY_HOSTS,
}: {
  children: ReactNode;
  hosts?: Host[];
}) {
  const [queryClient] = useState(() => createSettingsStoryQueryClient(hosts));
  useEffect(() => {
    queryClient.setQueryData(hostsQueryKey(), hosts);
    queryClient.setQueryData(hostsQueryKey(true), hosts);
  }, [hosts, queryClient]);
  return (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}
