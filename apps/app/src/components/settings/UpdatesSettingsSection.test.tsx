// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Host } from "@bb/domain";
import { makeHost as makeHostFixture } from "@bb/test-helpers/domain-fixtures";
import type { BbDesktopApi, BbDesktopInfo } from "@bb/desktop-contract";
import { BbHttpError } from "@bb/sdk/browser";
import type { SystemAppUpdateStatus } from "@bb/server-contract";
import {
  HOST_DAEMON_PROTOCOL_VERSION,
  type ProviderCliKey,
} from "@bb/host-daemon-contract";
import { TooltipProvider } from "@bb/shared-ui/tooltip";
import type {
  ProviderCliIssue,
  ProviderCliActionableIssue,
} from "@/components/provider-cli/provider-cli-install";
import { useProviderCliInstallRunner } from "@/components/provider-cli/provider-cli-install";
import { resetAppUpdateCheckStoreForTests } from "@/components/settings/app-update-check-store";
import { resetProviderCliInstallStoreForTests } from "@/components/provider-cli/provider-cli-install-store";
import {
  closeProviderCliInstallLog,
  getProviderCliInstallLogState,
} from "@/components/provider-cli/provider-cli-install-log";
import { appToast } from "@/components/ui/app-toast";
import { makePluginShellSummary } from "@/test/fixtures/plugins";
import { makeSystemConfig } from "@/test/fixtures/system-config";
import { buildUpdateInventoryPlugins } from "@/hooks/useUpdateInventory";
import { sdk } from "@/lib/sdk";
import { useDesktopUpdateInfo } from "@/hooks/useDesktopUpdateInfo";
import {
  useUpdateInventory,
  type UpdateInventory,
  type UpdateInventoryMachine,
} from "@/hooks/useUpdateInventory";
import { recordTelemetryEvent } from "@/components/onboarding/onboarding-telemetry";
import {
  BbUpdatesCard,
  MobileAppUpdateRow,
  UpdateActionButton,
  UpdatesSettingsSection,
} from "./UpdatesSettingsSection";

vi.mock("@/components/onboarding/onboarding-telemetry", () => ({
  recordTelemetryEvent: vi.fn(),
}));

vi.mock("@/components/ui/app-toast", () => ({
  appToast: {
    dismiss: vi.fn(),
    error: vi.fn(),
    loading: vi.fn(),
    message: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
  },
}));

vi.mock("@/lib/sdk", async () => {
  const { makeProviderInfo } = await import("@bb/test-helpers/domain-fixtures");
  const { makeSystemConfig } = await import("@/test/fixtures/system-config");
  return {
    sdk: {
      system: {
        acknowledgeAppUpdate: vi.fn(),
        appUpdate: vi.fn(),
        applyAppUpdate: vi.fn(),
        experimental_cancelScheduledAppUpdate: vi.fn(),
        experimental_setAppUpdateAuto: vi.fn(),
        version: vi.fn(),
        config: vi.fn(async () =>
          makeSystemConfig({ primaryHostId: "host_primary" }),
        ),
      },
      providers: {
        list: vi.fn(async () => [
          makeProviderInfo({ id: "codex", displayName: "Codex" }),
          makeProviderInfo({ id: "claude-code", displayName: "Claude Code" }),
          makeProviderInfo({ id: "acp-grok", displayName: "Grok Build" }),
          makeProviderInfo({
            id: "acp-antigravity",
            displayName: "Antigravity",
          }),
        ]),
      },
    },
  };
});

vi.mock("@/lib/ws", () => ({
  wsManager: { subscribe: vi.fn(), unsubscribe: vi.fn() },
}));

vi.mock("@/hooks/useUpdateInventory", async (original) => ({
  ...(await original<typeof import("@/hooks/useUpdateInventory")>()),
  useUpdateInventory: vi.fn(),
}));

vi.mock("@/hooks/useDesktopUpdateInfo", () => ({
  useDesktopUpdateInfo: vi.fn(),
}));

const hostDaemon = vi.hoisted(() => ({
  localDaemonHostId: null as string | null,
}));

vi.mock("@/hooks/useHostDaemon", () => ({
  useHostDaemon: () => ({
    localDaemonHostId: hostDaemon.localDaemonHostId,
  }),
}));

const openUrlInExternalBrowserMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/url-open-routing", () => ({
  openUrlInExternalBrowser: openUrlInExternalBrowserMock,
}));

const retryHostUpdateMutateMock = vi.hoisted(() => vi.fn());

vi.mock("@/hooks/mutations/host-mutations", () => ({
  useRetryHostUpdate: () => ({
    isPending: false,
    mutate: retryHostUpdateMutateMock,
    variables: undefined,
  }),
}));

const startInstallMock = vi.fn();

const startPluginUpdateMock = vi.hoisted(() => vi.fn());
const pluginUpdateJobs = vi.hoisted(() => ({
  current: [] as import("@bb/server-contract").PluginUpdateJob[],
}));

vi.mock("@/hooks/queries/plugin-management-queries", () => ({
  usePluginUpdateCheck: () => ({ isFetching: false }),
}));

vi.mock("@/hooks/queries/plugin-update-job-queries", async (original) => ({
  ...(await original<
    typeof import("@/hooks/queries/plugin-update-job-queries")
  >()),
  startPluginUpdate: startPluginUpdateMock,
  usePluginUpdateJobs: () => ({ data: pluginUpdateJobs.current }),
}));

vi.mock("@/components/provider-cli/provider-cli-install", async (original) => {
  const actual =
    await original<
      typeof import("@/components/provider-cli/provider-cli-install")
    >();
  return {
    ...actual,
    useProviderCliInstallRunner: vi.fn(() => ({
      failuresByJobKey: new Map(),
      queuedJobKeys: new Set<string>(),
      runningJobKey: null,
      startInstall: startInstallMock,
    })),
  };
});

function makeHost(overrides: Partial<Host> & Pick<Host, "id" | "name">): Host {
  return makeHostFixture({
    lastSeenAt: Date.now(),
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...overrides,
  });
}

function makeUpdateIssue(args: {
  provider: ProviderCliKey;
}): ProviderCliActionableIssue {
  const identity =
    args.provider === "codex"
      ? { displayName: "Codex", executableName: "codex" }
      : args.provider === "claude-code"
        ? { displayName: "Claude Code", executableName: "claude" }
        : args.provider === "acp-antigravity"
          ? { displayName: "Antigravity", executableName: "agy" }
          : { displayName: "Grok Build", executableName: "grok" };
  const { displayName, executableName } = identity;
  const action = {
    kind: "update" as const,
    label: "Update" as const,
    command: `${executableName} update`,
  };
  return {
    provider: args.provider,
    status: {
      displayName,
      executableName,
      executablePath: `/usr/local/bin/${executableName}`,
      installed: true,
      installSource: "npmGlobal",
      currentVersion: "1.0.0",
      latestVersion: "1.0.1",
      minimumSupportedVersion: null,
      npmPackageName: null,
      npmGlobalPackageVersion: null,
      installAction: action,
      needsUpdate: true,
      versionUnsupported: false,
    },
    action,
    title: `${displayName} update available`,
    description: "1.0.0 -> 1.0.1",
    fingerprint: `${args.provider}:outdated`,
  };
}

function makeManualUpdateIssue(args: {
  provider: "codex" | "claude-code";
}): ProviderCliIssue {
  const issue = makeUpdateIssue(args);
  return {
    ...issue,
    action: null,
    status: {
      ...issue.status,
      installSource: "external",
      installAction: null,
    },
  };
}

function makeMachine(args: {
  host: Host;
  issues?: ProviderCliIssue[];
  isPrimary?: boolean;
  statusPending?: boolean;
  statusError?: boolean;
  canRetryDaemonUpdate?: boolean;
}): UpdateInventoryMachine {
  const issues = args.issues ?? [];
  const upToDate = (provider: ProviderCliKey) => {
    const issue = issues.find((entry) => entry.provider === provider);
    if (issue !== undefined) {
      return issue.status;
    }
    const base = makeUpdateIssue({ provider }).status;
    return {
      ...base,
      latestVersion: base.currentVersion,
      needsUpdate: false,
    };
  };
  const grokIssue = issues.find((entry) => entry.provider === "acp-grok");
  const grokStatus =
    grokIssue?.status ??
    ({
      ...makeUpdateIssue({ provider: "acp-grok" }).status,
      installed: false,
      currentVersion: null,
      latestVersion: null,
      needsUpdate: false,
      installAction: null,
    } as const);
  const antigravityIssue = issues.find(
    (entry) => entry.provider === "acp-antigravity",
  );
  return {
    host: args.host,
    isPrimary: args.isPrimary ?? false,
    providerStatus:
      args.host.status === "connected"
        ? {
            codex: upToDate("codex"),
            "claude-code": upToDate("claude-code"),
            "acp-grok": grokStatus,
            ...(antigravityIssue === undefined
              ? {}
              : { "acp-antigravity": antigravityIssue.status }),
          }
        : null,
    statusPending: args.statusPending ?? false,
    statusFetching: args.statusPending ?? false,
    statusError: args.statusError ?? false,
    issues,
    canRetryDaemonUpdate: args.canRetryDaemonUpdate ?? false,
  };
}

function makeInventory(overrides: Partial<UpdateInventory>): UpdateInventory {
  return {
    isLoading: false,
    systemVersion: {
      currentVersion: "0.0.5",
      latestVersion: "0.0.5",
      currentCommit: null,
      installKind: "npm",
      source: "npm",
      updateAvailable: false,
      isDevelopment: false,
      upgradeCommand: "npx bb-app@latest",
    },
    desktopInfo: null,
    appUpdateAvailable: false,
    desktopUpdateReady: false,
    mobileApp: null,
    machines: [
      makeMachine({
        host: makeHost({ id: "host_primary", name: "workstation" }),
        isPrimary: true,
      }),
    ],
    plugins: { trackedCount: 0, items: [] },
    pluginAttentionCount: 0,
    actionableCount: 0,
    hasAttention: false,
    lastCheckedAt: null,
    ...overrides,
  };
}

function renderSection(): void {
  render(
    <MemoryRouter>
      <TooltipProvider>
        <QueryClientProvider
          client={
            new QueryClient({ defaultOptions: { queries: { retry: false } } })
          }
        >
          <UpdatesSettingsSection />
        </QueryClientProvider>
      </TooltipProvider>
    </MemoryRouter>,
  );
}

const useUpdateInventoryMock = vi.mocked(useUpdateInventory);
const useDesktopUpdateInfoMock = vi.mocked(useDesktopUpdateInfo);
const useProviderCliInstallRunnerMock = vi.mocked(useProviderCliInstallRunner);

function makeAppUpdateStatus(
  overrides: Partial<SystemAppUpdateStatus> = {},
): SystemAppUpdateStatus {
  return {
    activity: { phase: "idle" },
    available: {
      behindSince: null,
      channel: "latest",
      commit: null,
      commitCount: null,
      subjects: [],
      version: "0.0.6",
    },
    blocked: null,
    current: { commit: null, version: "0.0.5" },
    lastResult: null,
    autoUpdate: false,
    availableSkipped: false,
    runningThreadCount: 0,
    scheduled: null,
    support: { kind: "supported", mode: "npm" },
    ...overrides,
  };
}

function useWebApp(): void {
  useDesktopUpdateInfoMock.mockReturnValue({
    desktopApi: null,
    desktopInfo: null,
    isDesktop: false,
  });
  useUpdateInventoryMock.mockReturnValue(makeInventory({}));
  vi.mocked(sdk.system.version).mockResolvedValue({
    currentVersion: "0.0.5",
    isDevelopment: false,
    latestVersion: "0.0.6",
    currentCommit: null,
    installKind: "npm",
    source: "npm",
    updateAvailable: true,
    upgradeCommand: "npx bb-app@latest",
  });
}

beforeEach(() => {
  hostDaemon.localDaemonHostId = null;
  pluginUpdateJobs.current = [];
  vi.mocked(sdk.system.appUpdate).mockResolvedValue(
    makeAppUpdateStatus({
      available: null,
      support: { kind: "unsupported", reason: "unmanaged" },
    }),
  );
  vi.stubGlobal(
    "fetch",
    vi.fn().mockRejectedValue(new Error("Changelog unavailable offline")),
  );
  useProviderCliInstallRunnerMock.mockReturnValue({
    failuresByJobKey: new Map(),
    queuedJobKeys: new Set<string>(),
    runningJobKey: null,
    startInstall: startInstallMock,
  });
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  window.localStorage.clear();
  resetAppUpdateCheckStoreForTests();
  resetProviderCliInstallStoreForTests();
  closeProviderCliInstallLog();
  vi.clearAllMocks();
  vi.mocked(sdk.system.config).mockResolvedValue(
    makeSystemConfig({ primaryHostId: "host_primary" }),
  );
  vi.unstubAllGlobals();
});

describe("UpdatesSettingsSection", () => {
  it("renders an update from a server without update scheduling fields", async () => {
    useWebApp();
    const legacyStatus = makeAppUpdateStatus();
    Reflect.deleteProperty(legacyStatus, "scheduled");
    Reflect.deleteProperty(legacyStatus, "autoUpdate");
    Reflect.deleteProperty(legacyStatus, "availableSkipped");
    vi.mocked(sdk.system.appUpdate).mockResolvedValue(legacyStatus);

    renderSection();

    expect(
      await screen.findByRole("button", {
        name: "Update available · Download the update and restart bb",
      }),
    ).toBeDefined();
    expect(screen.queryByText(/updating shortly/i)).toBeNull();
  });

  it("checks for updates once when the view mounts", async () => {
    useDesktopUpdateInfoMock.mockReturnValue({
      desktopApi: null,
      desktopInfo: null,
      isDesktop: false,
    });
    const host = makeHost({ id: "host_1", name: "workstation" });
    useUpdateInventoryMock.mockReturnValue(
      makeInventory({ machines: [makeMachine({ host })] }),
    );
    vi.mocked(sdk.system.version).mockResolvedValue(
      makeInventory({}).systemVersion!,
    );

    renderSection();

    expect(screen.queryByRole("button", { name: /check/i })).toBeNull();
    await waitFor(() => {
      expect(sdk.system.version).toHaveBeenCalledWith({ force: true });
    });
    expect(sdk.system.version).toHaveBeenCalledTimes(1);
  });

  describe("release notes", () => {
    const updateInventory = () =>
      makeInventory({
        systemVersion: {
          currentVersion: "0.46.0",
          latestVersion: "0.47.0",
          currentCommit: null,
          installKind: "npm",
          source: "npm",
          updateAvailable: true,
          isDevelopment: false,
          upgradeCommand: "npx bb-app@latest",
        },
      });

    beforeEach(() => {
      useDesktopUpdateInfoMock.mockReturnValue({
        desktopApi: null,
        desktopInfo: null,
        isDesktop: false,
      });
      useUpdateInventoryMock.mockReturnValue(updateInventory());
    });

    function releaseNotesButton(version: string): HTMLElement {
      return screen.getByRole("button", {
        name: `Changelog for bb ${version}`,
      });
    }

    function releaseNotesPanel(version: string): HTMLElement | null {
      return screen.queryByRole("region", {
        name: `bb ${version} changelog`,
      });
    }

    it("offers the newest release's notes on a nightly build", () => {
      const nightly = "0.48.2-nightly.40981326765.1";
      useUpdateInventoryMock.mockReturnValue(
        makeInventory({
          systemVersion: {
            currentVersion: nightly,
            latestVersion: nightly,
            currentCommit: null,
            installKind: "npm",
            source: "npm",
            updateAvailable: false,
            isDevelopment: false,
            upgradeCommand: "npx bb-app@nightly",
          },
        }),
      );
      renderSection();
      fireEvent.click(releaseNotesButton(nightly));

      const panel = releaseNotesPanel(nightly)!;
      expect(
        within(panel).getByText("bb 0.48.0 · October 28, 2026"),
      ).toBeDefined();
      expect(
        within(panel).getByText("This build includes changes since 0.48.0"),
      ).toBeDefined();
      expect(recordTelemetryEvent).toHaveBeenCalledExactlyOnceWith({
        name: "release_notes_opened",
        properties: { release_version: "0.48.2", view: "inline" },
      });
    });

    it("prefers the published changelog over the bundled one", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(
          new Response(`# Changelog

## 0.47.0

The published lede.
`),
        ),
      );
      renderSection();
      fireEvent.click(releaseNotesButton("0.47.0"));

      expect(await screen.findByText("The published lede.")).toBeDefined();
      expect(screen.queryByRole("heading", { name: "Highlights" })).toBeNull();
    });

    function stubPublishedSources(changelog: string, metadata: string): void {
      vi.stubGlobal(
        "fetch",
        vi.fn((url: string) =>
          Promise.resolve(
            new Response(
              url.endsWith("changelog-metadata.ts") ? metadata : changelog,
            ),
          ),
        ),
      );
    }

    it("says the changelog couldn't load when the fetch fails", async () => {
      useUpdateInventoryMock.mockReturnValue(makeInventory({}));
      renderSection();
      fireEvent.click(releaseNotesButton("0.0.5"));

      const panel = releaseNotesPanel("0.0.5")!;
      expect(
        await within(panel).findByText("Couldn't load the changelog."),
      ).toBeDefined();
      expect(within(panel).queryByText(/has no changelog/)).toBeNull();
    });

    it("takes a newer release's headline from the published metadata", async () => {
      stubPublishedSources(
        "## 0.0.5\n\nA tiny lede.\n",
        `export const RELEASE_META = {
  "0.0.5": {
    date: "January 2, 2026",
    headline: "A tiny release",
  },
};
`,
      );
      useUpdateInventoryMock.mockReturnValue(makeInventory({}));
      renderSection();
      fireEvent.click(releaseNotesButton("0.0.5"));

      const panel = releaseNotesPanel("0.0.5")!;
      expect(
        await within(panel).findByRole("heading", { name: "A tiny release" }),
      ).toBeDefined();
      expect(
        within(panel).getByText("bb 0.0.5 · January 2, 2026"),
      ).toBeDefined();
      expect(within(panel).getByText("A tiny lede.")).toBeDefined();
    });

    describe("on a source checkout", () => {
      const FROM = "a".repeat(40);
      const TO = "b".repeat(40);

      function useSourceCheckout(
        current: string,
        available: SystemAppUpdateStatus["available"],
      ): void {
        useUpdateInventoryMock.mockReturnValue(
          makeInventory({
            systemVersion: {
              currentVersion: current,
              latestVersion: null,
              currentCommit: FROM,
              installKind: "source",
              source: "npm",
              updateAvailable: false,
              isDevelopment: false,
              upgradeCommand: "npx bb-app@latest",
            },
          }),
        );
        vi.mocked(sdk.system.appUpdate).mockResolvedValue(
          makeAppUpdateStatus({
            available,
            current: { commit: FROM, version: current },
            support: { kind: "supported", mode: "source" },
          }),
        );
      }

      it("lists the incoming commits instead of the installed release's notes", async () => {
        useSourceCheckout("0.48.0", {
          behindSince: "2026-11-02T12:00:00.000Z",
          channel: "main",
          commit: TO,
          commitCount: 41,
          subjects: ["Fix the sidebar (#6757)", "Add @someone to allow list"],
          version: "0.48.0",
        });
        renderSection();
        expect(await screen.findByText("bbbbbbb (+41 commits)")).toBeDefined();
        fireEvent.click(releaseNotesButton("0.48.0"));

        const panel = releaseNotesPanel("0.48.0")!;
        expect(
          within(panel).getByRole("heading", {
            name: "41 new commits on main",
          }),
        ).toBeDefined();
        expect(within(panel).getByText("aaaaaaa → bbbbbbb")).toBeDefined();
        expect(
          within(panel).getByText("Add @someone to allow list"),
        ).toBeDefined();
        expect(
          within(panel)
            .getByRole("link", { name: "#6757" })
            .getAttribute("href"),
        ).toBe("https://github.com/get-bb/bb/pull/6757");
        expect(within(panel).getByText("and 39 more")).toBeDefined();
        expect(
          within(panel).queryByRole("heading", { name: "Reliability" }),
        ).toBeNull();

        fireEvent.click(
          within(panel).getByRole("link", { name: /Compare on GitHub/ }),
        );
        expect(openUrlInExternalBrowserMock).toHaveBeenCalledExactlyOnceWith(
          `https://github.com/get-bb/bb/compare/${FROM}...${TO}`,
        );
      });
    });
  });

  it("does not claim up to date when the latest version is unknown", async () => {
    useDesktopUpdateInfoMock.mockReturnValue({
      desktopApi: null,
      desktopInfo: null,
      isDesktop: false,
    });
    const machine = makeMachine({
      host: makeHost({ id: "host_1", name: "workstation" }),
      isPrimary: true,
    });
    const codex = machine.providerStatus!.codex;
    machine.providerStatus!.codex = { ...codex, latestVersion: null };
    useUpdateInventoryMock.mockReturnValue(
      makeInventory({ lastCheckedAt: Date.now(), machines: [machine] }),
    );

    renderSection();

    expect(screen.getByText("Nothing to update on workstation.")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Show machines" }));
    fireEvent.click(screen.getByRole("button", { name: "workstation" }));
    const codexRow = document.querySelector('[data-provider-row="codex"]');
    expect(codexRow?.textContent).toContain("Latest unknown");
    expect(
      codexRow?.querySelector('[data-update-state="up-to-date"]'),
    ).toBeNull();
  });

  it("does not call an offline fleet all in sync", async () => {
    useDesktopUpdateInfoMock.mockReturnValue({
      desktopApi: null,
      desktopInfo: null,
      isDesktop: false,
    });
    useUpdateInventoryMock.mockReturnValue(
      makeInventory({
        machines: [
          makeMachine({
            host: makeHost({
              id: "host_1",
              name: "homelab",
              status: "disconnected",
            }),
          }),
        ],
      }),
    );

    renderSection();

    expect(screen.getByText("homelab is offline.")).toBeDefined();
    expect(screen.queryByText(/Nothing to update/)).toBeNull();
    expect(screen.queryByText(/all in sync/)).toBeNull();
    expect(document.querySelector("[data-updates-machine]")).toBeNull();
    expect(
      document.querySelector('[data-bb-update-role="app"]'),
    ).not.toBeNull();
    expect(screen.getByText("Server")).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Show machines" }));
    const row = document.querySelector<HTMLElement>(
      '[data-updates-machine="host_1"]',
    );
    expect(row).not.toBeNull();
    expect(within(row as HTMLElement).getByText("Offline")).toBeDefined();
    expect(
      within(row as HTMLElement).queryByRole("button", { name: "homelab" }),
    ).toBeNull();
    await waitFor(() => {
      expect(screen.getByText(/^Up to date/)).toBeDefined();
    });
  });

  it("lists only machines that need attention and folds the rest into the footer", () => {
    useDesktopUpdateInfoMock.mockReturnValue({
      desktopApi: null,
      desktopInfo: null,
      isDesktop: false,
    });
    const stalledHost = makeHost({
      id: "host_3",
      name: "homelab",
      status: "disconnected",
      lastRejectedProtocolVersion: HOST_DAEMON_PROTOCOL_VERSION - 1,
      updatedAt: Date.now() - 3 * 60 * 1000,
    });
    useUpdateInventoryMock.mockReturnValue(
      makeInventory({
        machines: [
          makeMachine({
            host: makeHost({ id: "host_1", name: "workstation" }),
          }),
          makeMachine({
            host: makeHost({
              id: "host_2",
              name: "studio-mac",
              status: "disconnected",
            }),
          }),
          makeMachine({
            host: stalledHost,
            canRetryDaemonUpdate: true,
          }),
        ],
      }),
    );

    renderSection();

    expect(document.querySelectorAll("[data-updates-machine]")).toHaveLength(1);
    expect(screen.getByText("homelab")).toBeDefined();
    expect(screen.queryByText("workstation")).toBeNull();
    expect(screen.queryByText("studio-mac")).toBeNull();
    expect(
      screen.getByText("2 other machines have nothing to update"),
    ).toBeDefined();
    expect(
      screen.getByRole("button", { name: /^Failed · Retry on/ }),
    ).toBeDefined();

    const showAll = screen.getByRole("button", { name: "Show all" });
    expect(showAll.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(showAll);

    expect(
      [...document.querySelectorAll("[data-updates-machine]")].map((row) =>
        row.getAttribute("data-updates-machine"),
      ),
    ).toEqual(["host_3", "host_1", "host_2"]);
    expect(screen.getByText("Offline")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Hide" }));
    expect(document.querySelectorAll("[data-updates-machine]")).toHaveLength(1);
  });

  it("treats a recent daemon protocol mismatch as an automatic update", () => {
    useDesktopUpdateInfoMock.mockReturnValue({
      desktopApi: null,
      desktopInfo: null,
      isDesktop: false,
    });
    const host = makeHost({
      id: "host_1",
      name: "homelab",
      status: "disconnected",
      lastRejectedProtocolVersion: HOST_DAEMON_PROTOCOL_VERSION - 1,
    });
    useUpdateInventoryMock.mockReturnValue(
      makeInventory({
        machines: [
          makeMachine({
            host,
            canRetryDaemonUpdate: true,
          }),
        ],
      }),
    );

    renderSection();

    const row = document.querySelector<HTMLElement>(
      '[data-updates-machine="host_1"]',
    );
    expect(row).not.toBeNull();
    expect(within(row as HTMLElement).getByText("homelab")).toBeDefined();
    expect(within(row as HTMLElement).getByText("Updating bb")).toBeDefined();
    expect(
      row?.querySelector('[data-update-state="in-progress"]'),
    ).not.toBeNull();
    expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull();
    expect(screen.queryByText(/can't connect/i)).toBeNull();
    expect(screen.queryByText("Offline")).toBeNull();
  });

  it("explains and retries a daemon update that has stalled", () => {
    useDesktopUpdateInfoMock.mockReturnValue({
      desktopApi: null,
      desktopInfo: null,
      isDesktop: false,
    });
    const host = makeHost({
      id: "host_1",
      name: "homelab",
      status: "disconnected",
      lastRejectedProtocolVersion: HOST_DAEMON_PROTOCOL_VERSION - 1,
      updatedAt: Date.now() - 3 * 60 * 1000,
    });
    useUpdateInventoryMock.mockReturnValue(
      makeInventory({
        machines: [
          makeMachine({
            host,
            canRetryDaemonUpdate: true,
          }),
        ],
      }),
    );

    renderSection();

    expect(screen.getByText("homelab")).toBeDefined();
    expect(screen.queryByText("1 needs attention")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Failed · Retry on homelab now" }),
    ).toBeDefined();
    expect(screen.queryByText("1 machine needs attention")).toBeNull();
    expect(screen.queryByText(/daemon protocol/)).toBeNull();
    expect(
      document.querySelector('[data-updates-machine="host_1"]')?.innerHTML,
    ).not.toContain("bg-surface-destructive");
    expect(screen.queryByText(/^Up to date/)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Update didn't finish").className).toContain(
      "text-destructive",
    );
    expect(
      screen.getAllByRole("button", { name: /^Failed · Retry on/ }),
    ).toHaveLength(1);

    expect(
      screen.queryByRole("button", { name: /Update all .* machines now/ }),
    ).toBeNull();

    fireEvent.click(
      screen.getByRole("button", {
        name: "Failed · Retry on homelab now",
      }),
    );
    expect(retryHostUpdateMutateMock).toHaveBeenCalledWith(
      host.id,
      expect.objectContaining({ onSuccess: expect.any(Function) }),
    );
  });

  it("names a machine running a newer bb than the server", () => {
    useDesktopUpdateInfoMock.mockReturnValue({
      desktopApi: null,
      desktopInfo: null,
      isDesktop: false,
    });
    useUpdateInventoryMock.mockReturnValue(
      makeInventory({
        machines: [
          makeMachine({
            host: makeHost({
              id: "host_1",
              name: "homelab",
              status: "disconnected",
              lastRejectedProtocolVersion: HOST_DAEMON_PROTOCOL_VERSION + 1,
            }),
            canRetryDaemonUpdate: false,
          }),
        ],
      }),
    );

    renderSection();

    expect(screen.getByText("Update this app to reconnect")).toBeDefined();
    expect(
      screen.queryByRole("button", { name: /Update homelab now/ }),
    ).toBeNull();
  });

  it("sweeps every machine stalled on the same bb update", () => {
    useDesktopUpdateInfoMock.mockReturnValue({
      desktopApi: null,
      desktopInfo: null,
      isDesktop: false,
    });
    const stalled = ["workstation", "studio-mac", "homelab"].map(
      (name, index) =>
        makeHost({
          id: `host_${index}`,
          name,
          status: "disconnected",
          lastRejectedProtocolVersion: HOST_DAEMON_PROTOCOL_VERSION - 1,
          updatedAt: Date.now() - 3 * 60 * 1000,
        }),
    );
    useUpdateInventoryMock.mockReturnValue(
      makeInventory({
        machines: stalled.map((host) =>
          makeMachine({ host, canRetryDaemonUpdate: true }),
        ),
      }),
    );

    renderSection();

    expect(screen.queryByText(/^Up to date/)).toBeNull();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Update all 3 machines now",
      }),
    );
    expect(retryHostUpdateMutateMock).toHaveBeenCalledTimes(3);
    for (const host of stalled) {
      expect(retryHostUpdateMutateMock).toHaveBeenCalledWith(host.id);
    }
    expect(
      screen.getByRole("button", {
        name: "Failed · Retry on studio-mac now",
      }),
    ).toBeDefined();
  });

  it("names the updater from the command the machine reports", () => {
    useDesktopUpdateInfoMock.mockReturnValue({
      desktopApi: null,
      desktopInfo: null,
      isDesktop: false,
    });
    const host = makeHost({ id: "host_1", name: "workstation" });
    const withCommand = (
      provider: "codex" | "claude-code",
      command: string,
    ): ProviderCliActionableIssue => {
      const issue = makeUpdateIssue({ provider });
      const action = { ...issue.action, command };
      return {
        ...issue,
        action,
        status: { ...issue.status, installAction: action },
      };
    };
    useUpdateInventoryMock.mockReturnValue(
      makeInventory({
        machines: [
          makeMachine({
            host,
            issues: [
              withCommand("codex", "mise upgrade npm:@openai/codex"),
              withCommand(
                "claude-code",
                "/opt/homebrew/bin/brew upgrade claude-code",
              ),
            ],
          }),
        ],
      }),
    );

    renderSection();
    fireEvent.click(screen.getByRole("button", { name: "workstation" }));

    expect(
      [...document.querySelectorAll("[data-provider-updater]")].map(
        (label) => label.textContent,
      ),
    ).toEqual(["mise", "Homebrew"]);
  });

  it("recognizes a provider's own updater when the machine reports its executable by path", () => {
    useDesktopUpdateInfoMock.mockReturnValue({
      desktopApi: null,
      desktopInfo: null,
      isDesktop: false,
    });
    const host = makeHost({ id: "host_1", name: "workstation" });
    const withExecutable = (
      provider: "codex" | "claude-code",
      executableName: string,
      command: string,
    ): ProviderCliActionableIssue => {
      const issue = makeUpdateIssue({ provider });
      const action = { ...issue.action, command };
      return {
        ...issue,
        action,
        status: {
          ...issue.status,
          executableName,
          executablePath: executableName,
          installAction: action,
        },
      };
    };
    useUpdateInventoryMock.mockReturnValue(
      makeInventory({
        machines: [
          makeMachine({
            host,
            issues: [
              withExecutable(
                "codex",
                "C:\\Users\\Jo's PC\\.local\\bin\\codex.exe",
                "'C:\\Users\\Jo'\\''s PC\\.local\\bin\\codex.exe' update",
              ),
              withExecutable(
                "claude-code",
                "/home/user/.local/bin/claude",
                "/home/user/.local/bin/claude update",
              ),
            ],
          }),
        ],
      }),
    );

    renderSection();
    fireEvent.click(screen.getByRole("button", { name: "workstation" }));

    expect(
      [...document.querySelectorAll("[data-provider-updater]")].map(
        (label) => label.textContent,
      ),
    ).toEqual(["Built-in updater", "Built-in updater"]);
  });

  it("shows Homebrew and Built-in updater labels and runs Update all for acp-antigravity", () => {
    useDesktopUpdateInfoMock.mockReturnValue({
      desktopApi: null,
      desktopInfo: null,
      isDesktop: false,
    });
    const homebrewHost = makeHost({ id: "host_brew", name: "macbook" });
    const nativeHost = makeHost({ id: "host_native", name: "linux-box" });
    const withAntigravityCommand = (
      command: string,
    ): ProviderCliActionableIssue => {
      const issue = makeUpdateIssue({ provider: "acp-antigravity" });
      const action = { ...issue.action, command };
      return {
        ...issue,
        action,
        status: {
          ...issue.status,
          installSource: "external",
          installAction: action,
        },
      };
    };
    const brewIssue = withAntigravityCommand(
      "brew upgrade --cask antigravity-cli",
    );
    const nativeIssue = withAntigravityCommand("agy update");
    useUpdateInventoryMock.mockReturnValue(
      makeInventory({
        machines: [
          makeMachine({ host: homebrewHost, issues: [brewIssue] }),
          makeMachine({ host: nativeHost, issues: [nativeIssue] }),
        ],
        actionableCount: 2,
        hasAttention: true,
      }),
    );

    renderSection();
    fireEvent.click(screen.getByRole("button", { name: "macbook" }));
    fireEvent.click(screen.getByRole("button", { name: "linux-box" }));

    expect(
      [...document.querySelectorAll("[data-provider-updater]")].map(
        (label) => label.textContent,
      ),
    ).toEqual(["Homebrew", "Built-in updater"]);

    fireEvent.click(
      screen.getByRole("button", { name: "Update all 2 CLI tools" }),
    );
    expect(startInstallMock).toHaveBeenCalledTimes(2);
    expect(startInstallMock).toHaveBeenNthCalledWith(1, {
      hostId: "host_brew",
      issue: brewIssue,
    });
    expect(startInstallMock).toHaveBeenNthCalledWith(2, {
      hostId: "host_native",
      issue: nativeIssue,
    });
  });

  it("ignores repeat Retry clicks while the retry is running", () => {
    const onClick = vi.fn();
    render(
      <TooltipProvider>
        <UpdateActionButton
          label="Retry on homelab now"
          icon="RotateCcw"
          loading
          onClick={onClick}
        />
      </TooltipProvider>,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Retry on homelab now" }),
    );

    expect(onClick).not.toHaveBeenCalled();
  });

  it("leaves never-installed CLIs off an update page", () => {
    useDesktopUpdateInfoMock.mockReturnValue({
      desktopApi: null,
      desktopInfo: null,
      isDesktop: false,
    });
    const host = makeHost({ id: "host_1", name: "workstation" });
    const missingCodex = makeUpdateIssue({ provider: "codex" });
    useUpdateInventoryMock.mockReturnValue(
      makeInventory({
        machines: [
          makeMachine({
            host,
            issues: [
              {
                ...missingCodex,
                status: {
                  ...missingCodex.status,
                  installed: false,
                  currentVersion: null,
                },
              },
              makeUpdateIssue({ provider: "claude-code" }),
            ],
          }),
        ],
      }),
    );

    renderSection();

    expect(
      [...document.querySelectorAll("[data-provider-avatar]")].map((avatar) =>
        avatar.getAttribute("data-provider-avatar"),
      ),
    ).toEqual(["claude-code"]);
    fireEvent.click(screen.getByRole("button", { name: "workstation" }));
    expect(screen.getByText("Claude Code")).toBeDefined();
    expect(screen.queryByText("Codex")).toBeNull();
  });

  it("swaps Update all for progress while every job is running or queued", () => {
    useDesktopUpdateInfoMock.mockReturnValue({
      desktopApi: null,
      desktopInfo: null,
      isDesktop: false,
    });
    const host = makeHost({
      id: "host_1",
      name: "workstation",
      kind: "desktop",
      os: {
        family: "linux",
        id: "ubuntu",
        idLike: ["debian"],
        name: "Ubuntu",
        version: "24.04",
      },
    });
    const codexIssue = makeUpdateIssue({ provider: "codex" });
    const claudeIssue = makeUpdateIssue({ provider: "claude-code" });
    useUpdateInventoryMock.mockReturnValue(
      makeInventory({
        machines: [makeMachine({ host, issues: [codexIssue, claudeIssue] })],
      }),
    );
    useProviderCliInstallRunnerMock.mockReturnValue({
      failuresByJobKey: new Map(),
      queuedJobKeys: new Set(["host_1:claude-code"]),
      runningJobKey: "host_1:codex",
      startInstall: startInstallMock,
    });

    renderSection();

    expect(screen.queryByRole("button", { name: /Update all/ })).toBeNull();
    expect(document.querySelector("[data-updates-progress]")?.textContent).toBe(
      "Updating 1 of 2",
    );
    expect(
      document
        .querySelector('[data-provider-avatar="codex"]')
        ?.getAttribute("data-provider-activity"),
    ).toBe("running");
    expect(
      document
        .querySelector('[data-provider-avatar="claude-code"]')
        ?.getAttribute("data-provider-activity"),
    ).toBe("queued");

    fireEvent.click(screen.getByRole("button", { name: "workstation" }));
    expect(
      document.querySelectorAll(
        '[data-updates-machine="host_1"] [data-provider-row] [data-update-state="in-progress"]',
      ).length,
    ).toBe(2);
    expect(
      screen.queryByRole("button", { name: "Update workstation" }),
    ).toBeNull();
  });

  it("counts progress through an Update all batch", () => {
    useDesktopUpdateInfoMock.mockReturnValue({
      desktopApi: null,
      desktopInfo: null,
      isDesktop: false,
    });
    const host = makeHost({ id: "host_1", name: "workstation" });
    useUpdateInventoryMock.mockReturnValue(
      makeInventory({
        machines: [
          makeMachine({
            host,
            issues: [
              makeUpdateIssue({ provider: "codex" }),
              makeUpdateIssue({ provider: "claude-code" }),
              makeUpdateIssue({ provider: "acp-grok" }),
            ],
          }),
        ],
      }),
    );
    const runner = (runningJobKey: string | null, queued: string[]) => ({
      failuresByJobKey: new Map(),
      queuedJobKeys: new Set(queued),
      runningJobKey,
      startInstall: startInstallMock,
    });
    const queryClient = new QueryClient();
    const tree = () => (
      <MemoryRouter>
        <TooltipProvider>
          <QueryClientProvider client={queryClient}>
            <UpdatesSettingsSection />
          </QueryClientProvider>
        </TooltipProvider>
      </MemoryRouter>
    );
    const progress = () =>
      document.querySelector("[data-updates-progress]")?.textContent ?? null;

    useProviderCliInstallRunnerMock.mockReturnValue(
      runner("host_1:codex", ["host_1:claude-code", "host_1:acp-grok"]),
    );
    const view = render(tree());
    expect(progress()).toBe("Updating 1 of 3");

    useProviderCliInstallRunnerMock.mockReturnValue(
      runner("host_1:claude-code", ["host_1:acp-grok"]),
    );
    view.rerender(tree());
    expect(progress()).toBe("Updating 2 of 3");

    useProviderCliInstallRunnerMock.mockReturnValue(
      runner("host_1:acp-grok", []),
    );
    view.rerender(tree());
    expect(progress()).toBe("Updating 3 of 3");

    useProviderCliInstallRunnerMock.mockReturnValue(runner(null, []));
    view.rerender(tree());
    expect(progress()).toBeNull();
    expect(
      screen.getByRole("button", { name: "Update all 3 CLI tools" }),
    ).toBeDefined();
  });

  it("keeps a provider update failure and its command log on the machine", () => {
    useDesktopUpdateInfoMock.mockReturnValue({
      desktopApi: null,
      desktopInfo: null,
      isDesktop: false,
    });
    const host = makeHost({ id: "host_1", name: "workstation" });
    const issue = makeUpdateIssue({ provider: "claude-code" });
    const logDialogState = {
      displayName: "Claude Code",
      log: "$ claude update\npermission denied\n",
      message: "Command exited with code 1",
      title: "Claude Code update log",
    };
    useUpdateInventoryMock.mockReturnValue(
      makeInventory({
        machines: [makeMachine({ host, issues: [issue] })],
      }),
    );
    useProviderCliInstallRunnerMock.mockReturnValue({
      failuresByJobKey: new Map([
        [
          "host_1:claude-code",
          {
            issueFingerprint: issue.fingerprint,
            kind: "interrupted",
            logDialogState,
          },
        ],
      ]),
      queuedJobKeys: new Set(),
      runningJobKey: null,
      startInstall: startInstallMock,
    });

    renderSection();

    expect(screen.getByText("Claude Code failed").className).toContain(
      "text-destructive",
    );
    expect(
      document
        .querySelector('[data-provider-avatar="claude-code"]')
        ?.getAttribute("data-provider-activity"),
    ).toBe("failed");
    fireEvent.click(
      screen.getByRole("button", {
        name: "Failed · Retry failed updates on workstation",
      }),
    );
    expect(startInstallMock).toHaveBeenCalledWith({ hostId: "host_1", issue });

    fireEvent.click(screen.getByRole("button", { name: "workstation" }));
    expect(
      screen.getByText("Connection lost during update").className,
    ).toContain("sr-only");
    expect(screen.queryByText("Command exited with code 1")).toBeNull();
    expect(
      screen.getByRole("button", {
        name: "Failed · Retry Claude Code on workstation",
      }),
    ).toBeDefined();
    fireEvent.click(
      screen.getByRole("button", { name: "View Claude Code update log" }),
    );
    expect(getProviderCliInstallLogState()).toEqual(logDialogState);
  });

  it("explains an unknown desktop release and retries through the desktop bridge", async () => {
    const desktopInfo: BbDesktopInfo = {
      downloadState: "idle",
      lastCheckedAt: "2026-07-19T00:00:00.000Z",
      latestVersion: null,
      pendingVersion: null,
      platform: "macos",
      updateAvailable: false,
      updateDownloaded: false,
      version: "0.0.5",
    };
    const checkForUpdates = vi.fn().mockResolvedValue(desktopInfo);
    useDesktopUpdateInfoMock.mockReturnValue({
      desktopApi: { checkForUpdates } as unknown as BbDesktopApi,
      desktopInfo,
      isDesktop: true,
    });
    useUpdateInventoryMock.mockReturnValue(makeInventory({ desktopInfo }));

    renderSection();
    await waitFor(() => {
      expect(checkForUpdates).toHaveBeenCalledTimes(1);
      expect(
        (
          screen.getByRole("button", {
            name: /Retry the desktop release check/,
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false);
    });
    expect(
      screen.getByText("Couldn't determine the latest desktop release."),
    ).toBeTruthy();

    let finishCheck: (() => void) | undefined;
    checkForUpdates.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishCheck = resolve;
        }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: /Retry the desktop release check/ }),
    );
    await waitFor(() => {
      expect(checkForUpdates).toHaveBeenCalledTimes(2);
      expect(
        (
          screen.getByRole("button", {
            name: /Retry the desktop release check/,
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(true);
    });
    expect(
      screen.getByText("Checking for a newer desktop release…"),
    ).toBeTruthy();
    await act(async () => finishCheck?.());
    await waitFor(() => {
      expect(
        (
          screen.getByRole("button", {
            name: /Retry the desktop release check/,
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false);
    });
  });

  it("retries a failed desktop download through the desktop bridge", async () => {
    const desktopInfo: BbDesktopInfo = {
      downloadState: "failed",
      lastCheckedAt: null,
      latestVersion: "0.0.6",
      pendingVersion: null,
      platform: "macos",
      updateAvailable: true,
      updateDownloaded: false,
      version: "0.0.5",
    };
    const checkForUpdates = vi.fn().mockResolvedValue(desktopInfo);
    useDesktopUpdateInfoMock.mockReturnValue({
      desktopApi: { checkForUpdates } as unknown as BbDesktopApi,
      desktopInfo,
      isDesktop: true,
    });
    useUpdateInventoryMock.mockReturnValue(makeInventory({ desktopInfo }));

    renderSection();
    await waitFor(() => {
      expect(checkForUpdates).toHaveBeenCalledTimes(1);
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Failed · Retry the download" }),
    );

    await waitFor(() => {
      expect(checkForUpdates).toHaveBeenCalledTimes(2);
    });
  });

  it("runs every actionable provider update across machines from Update all", async () => {
    useDesktopUpdateInfoMock.mockReturnValue({
      desktopApi: null,
      desktopInfo: null,
      isDesktop: false,
    });
    const laptop = makeHost({ id: "host_1", name: "laptop" });
    const homelab = makeHost({ id: "host_2", name: "homelab" });
    const laptopIssue = makeUpdateIssue({ provider: "codex" });
    const homelabIssue = makeUpdateIssue({ provider: "claude-code" });
    useUpdateInventoryMock.mockReturnValue(
      makeInventory({
        machines: [
          makeMachine({ host: laptop, issues: [laptopIssue] }),
          makeMachine({ host: homelab, issues: [homelabIssue] }),
        ],
        actionableCount: 2,
        hasAttention: true,
      }),
    );

    renderSection();
    expect(useProviderCliInstallRunnerMock).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "laptop" })).toBeDefined();
    expect(screen.getByRole("button", { name: "homelab" })).toBeDefined();
    const updateAll = screen.getByRole("button", {
      name: "Update all 2 CLI tools",
    });
    expect(updateAll.textContent).toBe("Update all");
    expect(
      updateAll.querySelector("[data-icon]")?.getAttribute("data-icon"),
    ).toBe("Download");

    fireEvent.click(updateAll);
    expect(startInstallMock).toHaveBeenCalledTimes(2);
    expect(startInstallMock).toHaveBeenNthCalledWith(1, {
      hostId: "host_1",
      issue: laptopIssue,
    });
    expect(startInstallMock).toHaveBeenNthCalledWith(2, {
      hostId: "host_2",
      issue: homelabIssue,
    });
  });

  it("updates tracking plugins from the Plugins section and leaves blocked ones alone", async () => {
    useWebApp();
    startPluginUpdateMock.mockImplementation(async (pluginId: string) => ({
      id: `job_${pluginId}`,
      pluginId,
      displayName: pluginId,
      state: "queued",
    }));
    useUpdateInventoryMock.mockReturnValue(
      makeInventory({
        plugins: buildUpdateInventoryPlugins([
          makePluginShellSummary({
            id: "notes",
            name: "Notes",
            source: "npm:@acme/notes@^1.0.0",
            version: "1.0.0",
            updateState: {
              outcome: "update-available",
              availableVersion: "1.2.0",
              availableLabel: "1.2.0",
            },
          }),
          makePluginShellSummary({
            id: "linear",
            name: "Linear",
            source: "git:github.com/acme/linear@^0.8.0",
            version: "0.8.0",
            updateState: {
              outcome: "update-available",
              availableVersion: "0.8.4",
              availableLabel: "0.8.4",
            },
          }),
          makePluginShellSummary({
            id: "legacy",
            name: "Legacy",
            source: "npm:@acme/legacy@^2.0.0",
            version: "2.0.0",
            updateState: {
              outcome: "incompatible",
              blockedVersion: "3.0.0",
              blockedLabel: "3.0.0",
              blockedReasons: ["engines.bb requires >=9.0.0"],
            },
          }),
        ]),
      }),
    );

    renderSection();

    const legacy = document.querySelector('[data-plugin-update-row="legacy"]');
    expect(legacy?.textContent).toContain("3.0.0: engines.bb requires >=9.0.0");
    expect(within(legacy as HTMLElement).queryByRole("button")).toBeNull();
    expect(
      within(legacy as HTMLElement)
        .getByRole("link")
        .getAttribute("href"),
    ).toBe("/settings/plugins/legacy?view=installed");

    fireEvent.click(
      screen.getByRole("button", {
        name: "Update available · Update Notes to 1.2.0",
      }),
    );
    expect(startPluginUpdateMock).toHaveBeenCalledTimes(1);
    expect(startPluginUpdateMock).toHaveBeenLastCalledWith("notes");

    fireEvent.click(
      screen.getByRole("button", { name: "Update all 2 plugins" }),
    );
    expect(startPluginUpdateMock.mock.calls.slice(1)).toEqual([
      ["linear"],
      ["notes"],
    ]);
  });

  it("tracks plugin update jobs on their rows and counts through the batch", () => {
    useWebApp();
    const plugin = (id: string) =>
      makePluginShellSummary({
        id,
        name: id,
        source: `npm:@acme/${id}@^1.0.0`,
        updateState: {
          outcome: "update-available",
          availableVersion: "1.1.0",
          availableLabel: "1.1.0",
        },
      });
    useUpdateInventoryMock.mockReturnValue(
      makeInventory({
        plugins: buildUpdateInventoryPlugins([
          plugin("alpha"),
          plugin("beta"),
          plugin("gamma"),
        ]),
      }),
    );
    const job = (
      pluginId: string,
      state: "queued" | "running",
    ): import("@bb/server-contract").PluginUpdateJob =>
      state === "queued"
        ? { id: `job_${pluginId}`, pluginId, displayName: pluginId, state }
        : {
            id: `job_${pluginId}`,
            pluginId,
            displayName: pluginId,
            state,
            phase: "preparing",
          };
    const queryClient = new QueryClient();
    const tree = () => (
      <MemoryRouter>
        <TooltipProvider>
          <QueryClientProvider client={queryClient}>
            <UpdatesSettingsSection />
          </QueryClientProvider>
        </TooltipProvider>
      </MemoryRouter>
    );
    const section = () =>
      document.querySelector('[data-updates-domain="plugins"]') as HTMLElement;
    const progress = () =>
      section().querySelector("[data-updates-progress]")?.textContent ?? null;
    const rowState = (id: string) =>
      section()
        .querySelector(`[data-plugin-update-row="${id}"] [data-update-state]`)
        ?.getAttribute("data-update-state") ?? null;

    pluginUpdateJobs.current = [
      job("alpha", "running"),
      job("beta", "queued"),
      job("gamma", "queued"),
    ];
    const view = render(tree());
    expect(progress()).toBe("Updating 1 of 3");
    expect(rowState("alpha")).toBe("in-progress");
    expect(rowState("gamma")).toBe("in-progress");
    expect(
      within(section()).queryByRole("button", { name: /Update all/u }),
    ).toBeNull();

    pluginUpdateJobs.current = [job("gamma", "running")];
    view.rerender(tree());
    expect(progress()).toBe("Updating 3 of 3");
    expect(rowState("alpha")).toBeNull();
    expect(
      within(section()).getByRole("button", {
        name: "Update available · Update alpha to 1.1.0",
      }),
    ).toBeDefined();

    pluginUpdateJobs.current = [];
    view.rerender(tree());
    expect(progress()).toBeNull();
    expect(
      within(section()).getByRole("button", { name: "Update all 3 plugins" }),
    ).toBeDefined();
  });

  it("toasts a plugin update the server refuses to start", async () => {
    useWebApp();
    startPluginUpdateMock.mockRejectedValue(
      new Error("server move in progress"),
    );
    useUpdateInventoryMock.mockReturnValue(
      makeInventory({
        plugins: buildUpdateInventoryPlugins([
          makePluginShellSummary({
            id: "notes",
            name: "Notes",
            source: "npm:@acme/notes@^1.0.0",
            updateState: {
              outcome: "update-available",
              availableVersion: "1.2.0",
              availableLabel: "1.2.0",
            },
          }),
        ]),
      }),
    );

    renderSection();
    fireEvent.click(
      screen.getByRole("button", { name: "Update all 1 plugin" }),
    );

    await waitFor(() => {
      expect(appToast.error).toHaveBeenCalledWith("Plugin update failed", {
        description: "Notes — server move in progress",
      });
    });
  });

  it("shows an external Claude installation as a manual update without an update button", () => {
    useDesktopUpdateInfoMock.mockReturnValue({
      desktopApi: null,
      desktopInfo: null,
      isDesktop: false,
    });
    const host = makeHost({ id: "host_1", name: "workstation" });
    const issue = makeManualUpdateIssue({ provider: "claude-code" });
    useUpdateInventoryMock.mockReturnValue(
      makeInventory({
        machines: [makeMachine({ host, issues: [issue] })],
        actionableCount: 1,
        hasAttention: true,
      }),
    );

    renderSection();

    expect(screen.getByText("1 manual")).toBeDefined();
    expect(
      document
        .querySelector('[data-provider-avatar="claude-code"]')
        ?.hasAttribute("data-provider-manual"),
    ).toBe(true);
    expect(screen.queryByRole("button", { name: /Update all/ })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "workstation" }));
    expect(
      document.querySelector('[data-provider-row="claude-code"]')?.textContent,
    ).toContain("Update in terminal");
    expect(
      screen.queryByRole("button", { name: "Update workstation" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Update" })).toBeNull();
  });

  it("updates bb from the app when the launcher supports it", async () => {
    useWebApp();
    vi.mocked(sdk.system.appUpdate).mockResolvedValue(makeAppUpdateStatus());
    vi.mocked(sdk.system.applyAppUpdate).mockResolvedValue(
      makeAppUpdateStatus({
        activity: {
          output: [],
          phase: "preparing",
          startedAt: "2026-09-23T00:00:00.000Z",
          step: "Downloading bb-app 0.0.6",
          targetVersion: "0.0.6",
        },
      }),
    );

    renderSection();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Update available · Download the update and restart bb",
      }),
    );

    await waitFor(() => {
      expect(sdk.system.applyAppUpdate).toHaveBeenCalledWith({
        confirmInterruptingThreads: false,
      });
    });
    expect(await screen.findByText("Downloading bb-app 0.0.6")).toBeDefined();
    expect(sdk.system.appUpdate).toHaveBeenCalledWith({ force: true });
  });

  it("asks before an update interrupts running threads", async () => {
    useWebApp();
    vi.mocked(sdk.system.appUpdate).mockResolvedValue(
      makeAppUpdateStatus({ runningThreadCount: 2 }),
    );
    vi.mocked(sdk.system.applyAppUpdate).mockResolvedValue(
      makeAppUpdateStatus(),
    );

    renderSection();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Update available · Download the update and restart bb",
      }),
    );

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/2 threads are running/)).toBeDefined();
    expect(sdk.system.applyAppUpdate).not.toHaveBeenCalled();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Update and restart" }),
    );

    await waitFor(() => {
      expect(sdk.system.applyAppUpdate).toHaveBeenCalledWith({
        confirmInterruptingThreads: true,
      });
    });
  });

  it("turns on automatic updates and shows the update waiting for threads", async () => {
    useWebApp();
    vi.mocked(sdk.system.appUpdate).mockResolvedValue(
      makeAppUpdateStatus({ runningThreadCount: 2 }),
    );
    vi.mocked(sdk.system.experimental_setAppUpdateAuto).mockResolvedValue(
      makeAppUpdateStatus({
        autoUpdate: true,
        runningThreadCount: 2,
        scheduled: {
          requestedAt: "2026-10-23T00:00:00.000Z",
          requiredIdleMs: 5_000,
        },
      }),
    );

    renderSection();
    fireEvent.click(
      await screen.findByRole("switch", {
        name: "Restart and update bb automatically",
      }),
    );

    expect(
      await screen.findByText("Updates when all threads are idle (2 running)"),
    ).toBeDefined();
    expect(sdk.system.experimental_setAppUpdateAuto).toHaveBeenCalledWith({
      enabled: true,
    });
    expect(sdk.system.applyAppUpdate).not.toHaveBeenCalled();
  });

  it("skips a waiting update and says why it is not installing", async () => {
    useWebApp();
    vi.mocked(sdk.system.appUpdate).mockResolvedValue(
      makeAppUpdateStatus({
        autoUpdate: true,
        runningThreadCount: 2,
        scheduled: {
          requestedAt: "2026-10-23T00:00:00.000Z",
          requiredIdleMs: 5_000,
        },
      }),
    );
    vi.mocked(
      sdk.system.experimental_cancelScheduledAppUpdate,
    ).mockResolvedValue(
      makeAppUpdateStatus({
        autoUpdate: true,
        availableSkipped: true,
        runningThreadCount: 2,
      }),
    );

    renderSection();
    fireEvent.pointerDown(
      await screen.findByRole("button", { name: "More update options" }),
      { button: 0, ctrlKey: false },
    );
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Skip this version" }),
    );

    expect(
      await screen.findByText(
        "Skipped until a newer version · 2 threads running",
      ),
    ).toBeDefined();
    expect(sdk.system.experimental_cancelScheduledAppUpdate).toHaveBeenCalled();
    expect(
      screen.getByRole("button", {
        name: "Update available · Download the update and restart bb",
      }),
    ).toBeDefined();
  });

  it("updates now from a waiting update after confirming the interruption", async () => {
    useWebApp();
    vi.mocked(sdk.system.appUpdate).mockResolvedValue(
      makeAppUpdateStatus({
        autoUpdate: true,
        runningThreadCount: 1,
        scheduled: {
          requestedAt: "2026-10-23T00:00:00.000Z",
          requiredIdleMs: 5_000,
        },
      }),
    );
    vi.mocked(sdk.system.applyAppUpdate).mockResolvedValue(
      makeAppUpdateStatus({ runningThreadCount: 1 }),
    );

    renderSection();
    fireEvent.click(await screen.findByRole("button", { name: "Update now" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/1 thread is running/)).toBeDefined();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Update and restart" }),
    );
    await waitFor(() => {
      expect(sdk.system.applyAppUpdate).toHaveBeenCalledWith({
        confirmInterruptingThreads: true,
      });
    });
  });

  it("asks for confirmation when threads started after the status was fetched", async () => {
    useWebApp();
    vi.mocked(sdk.system.appUpdate).mockResolvedValue(makeAppUpdateStatus());
    vi.mocked(sdk.system.applyAppUpdate)
      .mockRejectedValueOnce(
        new BbHttpError({
          body: {
            code: "threads_running",
            details: { runningThreadCount: 1 },
            message: "1 thread is running.",
          },
          code: "threads_running",
          message: "1 thread is running.",
          status: 409,
        }),
      )
      .mockResolvedValueOnce(makeAppUpdateStatus());

    renderSection();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Update available · Download the update and restart bb",
      }),
    );

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/1 thread is running/)).toBeDefined();
    expect(appToast.error).not.toHaveBeenCalled();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Update and restart" }),
    );
    await waitFor(() => {
      expect(sdk.system.applyAppUpdate).toHaveBeenLastCalledWith({
        confirmInterruptingThreads: true,
      });
    });
  });

  it("retries an unavailable release check from the app row", async () => {
    useWebApp();
    vi.mocked(sdk.system.appUpdate).mockResolvedValue(
      makeAppUpdateStatus({
        available: null,
        blocked: {
          reason: "fetch-failed",
          message: "Couldn't check npm for a newer release.",
        },
      }),
    );
    useUpdateInventoryMock.mockReturnValue(
      makeInventory({
        systemVersion: {
          currentVersion: "0.0.5",
          currentCommit: null,
          installKind: "npm",
          source: "npm",
          latestVersion: null,
          updateAvailable: false,
          isDevelopment: false,
          upgradeCommand: "npx bb-app@latest",
        },
      }),
    );
    renderSection();
    const retry = await screen.findByRole("button", {
      name: "Latest unknown · Retry the release check",
    });
    expect(
      screen.getByText("Couldn't check npm for a newer release."),
    ).toBeDefined();
    expect(retry.querySelector('[data-icon="CircleQuestion"]')).toBeNull();
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", {
            name: "Latest unknown · Retry the release check",
          })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
    vi.mocked(sdk.system.version).mockClear();
    vi.mocked(sdk.system.appUpdate).mockResolvedValue(
      makeAppUpdateStatus({ available: null, blocked: null }),
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: "Latest unknown · Retry the release check",
      }),
    );
    await waitFor(() =>
      expect(sdk.system.version).toHaveBeenCalledWith({ force: true }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("button", {
          name: "Latest unknown · Retry the release check",
        }),
      ).toBeNull(),
    );
  });

  it.each([
    {
      installKind: "source" as const,
      currentCommit: "a".repeat(40),
      latestVersion: "9.9.9",
      updateAvailable: true,
    },
    {
      installKind: "source" as const,
      currentCommit: null,
      latestVersion: null,
      updateAvailable: false,
    },
    {
      installKind: "npm" as const,
      currentCommit: null,
      latestVersion: null,
      updateAvailable: false,
    },
  ])(
    "does not claim freshness without a relevant check: %j",
    async (version) => {
      useWebApp();
      useUpdateInventoryMock.mockReturnValue(
        makeInventory({
          machines: [
            {
              ...makeMachine({
                host: makeHost({ id: "host_primary", name: "workstation" }),
                isPrimary: true,
              }),
              providerStatus: null,
            },
          ],
          systemVersion: {
            currentVersion: "0.0.5",
            source: "npm",
            isDevelopment: false,
            upgradeCommand: "npx bb-app@latest",
            ...version,
          },
        }),
      );

      renderSection();

      await screen.findByText("Server");
      expect(screen.queryByText("Latest unknown")).toBeNull();
      expect(document.querySelector('[data-icon="CircleQuestion"]')).toBeNull();
      expect(screen.queryByText("Up to date")).toBeNull();
      expect(
        screen.queryByRole("button", {
          name: "Update available · Copy the upgrade command",
        }),
      ).toBeNull();
      if (version.installKind === "npm") {
        expect(
          await screen.findByText("Couldn't check npm for a newer release."),
        ).toBeDefined();
      }
      if (version.installKind === "source") {
        expect(
          screen.queryByText(
            "Update this checkout with Git. Automatic update checks are off.",
          ),
        ).toBeNull();
        expect(screen.getByText("Source checkout")).toBeDefined();
        expect(
          screen.getByText(
            version.currentCommit === null ? "Build 0.0.5" : "aaaaaaa",
          ),
        ).toBeDefined();
        expect(screen.queryByText(/9.9.9/)).toBeNull();
      }
    },
  );

  it.each([true, false])(
    "explains why a source checkout cannot update without an action (incoming: %s)",
    async (incoming) => {
      useWebApp();
      useUpdateInventoryMock.mockReturnValue(
        makeInventory({
          systemVersion: {
            currentVersion: "0.0.5",
            latestVersion: null,
            source: "npm",
            currentCommit: null,
            installKind: "source",
            updateAvailable: false,
            isDevelopment: false,
            upgradeCommand: "npx bb-app@latest",
          },
        }),
      );
      vi.mocked(sdk.system.appUpdate).mockResolvedValue(
        makeAppUpdateStatus({
          available: incoming
            ? {
                behindSince: "2026-11-02T12:00:00.000Z",
                channel: "main",
                commit: "b".repeat(40),
                commitCount: 3,
                subjects: ["Fix bug"],
                version: "0.0.5",
              }
            : null,
          blocked: {
            message:
              "The checkout is on feature. Only main can be updated from the app.",
            reason: "not-on-main",
          },
          current: { commit: "a".repeat(40), version: "0.0.5" },
          support: { kind: "supported", mode: "source" },
        }),
      );

      renderSection();

      expect(
        await screen.findByText(
          "The checkout is on feature. Only main can be updated from the app.",
        ),
      ).toBeDefined();
      if (incoming)
        expect(screen.getByText("bbbbbbb (+3 commits)")).toBeDefined();
      else expect(screen.queryByText("bbbbbbb (+3 commits)")).toBeNull();
      expect(document.querySelector('[data-icon="Terminal"]')).toBeNull();
      expect(
        document.querySelector('[data-update-state="update-available"]'),
      ).toBeNull();
      expect(screen.getByText("Source checkout")).toBeDefined();
      expect(
        screen.queryByRole("button", {
          name: "Update available · Download the update and restart bb",
        }),
      ).toBeNull();
    },
  );

  function useDesktopApp(): {
    checkForUpdates: ReturnType<typeof vi.fn>;
    installUpdate: ReturnType<typeof vi.fn>;
  } {
    const desktopInfo: BbDesktopInfo = {
      downloadState: "idle",
      lastCheckedAt: null,
      latestVersion: "0.0.5",
      pendingVersion: null,
      platform: "macos",
      updateAvailable: false,
      updateDownloaded: false,
      version: "0.0.5",
    };
    const checkForUpdates = vi.fn().mockResolvedValue(desktopInfo);
    const installUpdate = vi.fn();
    useDesktopUpdateInfoMock.mockReturnValue({
      desktopApi: {
        checkForUpdates,
        installUpdate,
      } as unknown as BbDesktopApi,
      desktopInfo,
      isDesktop: true,
    });
    return { checkForUpdates, installUpdate };
  }

  function desktopFleet(): UpdateInventory {
    return makeInventory({
      machines: [
        makeMachine({
          host: makeHost({ id: "host_primary", name: "bee" }),
          isPrimary: true,
        }),
        makeMachine({ host: makeHost({ id: "host_laptop", name: "laptop" }) }),
      ],
    });
  }

  it("updates a server the desktop does not own from its own Server row", async () => {
    const { checkForUpdates } = useDesktopApp();
    hostDaemon.localDaemonHostId = "host_laptop";
    useUpdateInventoryMock.mockReturnValue(desktopFleet());
    vi.mocked(sdk.system.appUpdate).mockResolvedValue(makeAppUpdateStatus());
    vi.mocked(sdk.system.applyAppUpdate).mockResolvedValue(
      makeAppUpdateStatus(),
    );

    renderSection();

    const bbCard = document.querySelector<HTMLElement>(
      '[data-updates-domain="bb"]',
    );
    if (bbCard === null) throw new Error("expected the bb card");
    fireEvent.click(
      await within(bbCard).findByRole("button", {
        name: "Update available · Download the update and restart bb",
      }),
    );
    expect(within(bbCard).getByText("Server")).toBeDefined();
    expect(within(bbCard).queryByText("Desktop")).toBeNull();
    expect(bbCard.querySelectorAll('[data-bb-update-role="app"]')).toHaveLength(
      1,
    );
    await waitFor(() => {
      expect(sdk.system.applyAppUpdate).toHaveBeenCalledWith({
        confirmInterruptingThreads: false,
      });
    });
    await waitFor(() => {
      expect(checkForUpdates).toHaveBeenCalledOnce();
      expect(sdk.system.appUpdate).toHaveBeenCalledWith({ force: true });
    });
  });

  it.each(["host_laptop", null])(
    "shows a desktop-hosted server's own version when the viewing host is %s",
    async (localHostId) => {
      const { checkForUpdates } = useDesktopApp();
      hostDaemon.localDaemonHostId = localHostId;
      const inventory = desktopFleet();
      const serverVersion = {
        ...inventory.systemVersion!,
        currentVersion: "0.0.4",
        installKind: "desktop" as const,
        updateAvailable: true,
      };
      useUpdateInventoryMock.mockReturnValue(
        makeInventory({ ...inventory, systemVersion: serverVersion }),
      );
      vi.mocked(sdk.system.version).mockResolvedValue(serverVersion);
      vi.mocked(sdk.system.appUpdate).mockResolvedValue(
        makeAppUpdateStatus({
          current: { commit: null, version: "0.0.4" },
          support: { kind: "unsupported", reason: "desktop" },
        }),
      );

      renderSection();

      const bbCard = screen.getByRole("region", { name: "bb" });
      await waitFor(() => expect(checkForUpdates).toHaveBeenCalledOnce());
      expect(within(bbCard).getByText("Server")).toBeDefined();
      expect(within(bbCard).getByText("0.0.4")).toBeDefined();
      expect(within(bbCard).queryByText("Desktop")).toBeNull();
      expect(
        within(bbCard).queryByText(/Update bb in the desktop app on/),
      ).toBeNull();
      expect(
        within(bbCard).queryByRole("button", {
          name: /Copy the upgrade command|Relaunch bb|Download the update/,
        }),
      ).toBeNull();
      expect(sdk.system.version).toHaveBeenCalledWith({ force: true });
    },
  );
  it.each(["host_primary", "host_laptop", null])(
    "uses the shared server update action for a desktop-hosted server viewed from %s",
    async (localHostId) => {
      const { installUpdate } = useDesktopApp();
      hostDaemon.localDaemonHostId = localHostId;
      useUpdateInventoryMock.mockReturnValue(desktopFleet());
      const status = makeAppUpdateStatus({
        support: { kind: "unsupported", reason: "desktop" },
        desktopUpdateSupported: true,
      });
      vi.mocked(sdk.system.appUpdate).mockResolvedValue(status);
      vi.mocked(sdk.system.applyAppUpdate).mockResolvedValue(status);
      renderSection();
      const update = await screen.findByRole("button", {
        name: "Update available · Download the update and restart bb",
      });
      expect(screen.getByText("Server")).toBeDefined();
      expect(screen.queryByText("Desktop")).toBeNull();
      expect(screen.queryByText(/Update bb in the desktop app on/)).toBeNull();
      fireEvent.click(update);
      await waitFor(() =>
        expect(sdk.system.applyAppUpdate).toHaveBeenCalledWith({
          confirmInterruptingThreads: false,
        }),
      );
      expect(installUpdate).not.toHaveBeenCalled();
    },
  );
});

describe("MobileAppUpdateRow", () => {
  const android = {
    platform: "android" as const,
    label: "0.39.0 (build 400)",
    androidVersionCode: 400,
    downloadUrl: "https://example.test/bb-android.apk",
    updateNeeded: false,
  };
  const release = {
    version: "0.41.0",
    versionCode: 412,
    sha256: "a".repeat(64),
    size: 1,
    updatedAt: "2026-12-07T00:00:00.000Z",
  };

  function renderRow(props: Parameters<typeof MobileAppUpdateRow>[0]) {
    return render(
      <TooltipProvider>
        <BbUpdatesCard>
          <MobileAppUpdateRow {...props} />
        </BbUpdatesCard>
      </TooltipProvider>,
    );
  }

  it("offers a newer Android build without calling it required", () => {
    renderRow({
      install: android,
      androidRelease: release,
      checkingAndroidRelease: false,
    });
    expect(document.body.textContent).toContain("0.39.0 (build 400)→build 412");
    expect(document.body.textContent).not.toContain("can't sign in");
    fireEvent.click(
      screen.getByRole("button", {
        name: /Download the latest Android app/,
      }),
    );
    expect(openUrlInExternalBrowserMock).toHaveBeenCalledWith(
      "https://example.test/bb-android.apk",
    );
  });

  it("only claims an Android app is up to date once the release check has answered", () => {
    const { unmount } = renderRow({
      install: android,
      androidRelease: null,
      checkingAndroidRelease: true,
    });
    expect(
      document.querySelector('[data-update-state="in-progress"]'),
    ).toBeTruthy();
    expect(
      document.querySelector('[data-update-state="up-to-date"]'),
    ).toBeNull();
    unmount();

    renderRow({
      install: android,
      androidRelease: null,
      checkingAndroidRelease: false,
    });
    expect(
      document.querySelector('[data-update-state="latest-unknown"]'),
    ).toBeTruthy();
    expect(
      document.querySelector('[data-update-state="up-to-date"]'),
    ).toBeNull();
  });

  it("points an iOS app at TestFlight instead of claiming it is up to date", () => {
    renderRow({
      install: {
        ...android,
        platform: "ios",
        androidVersionCode: null,
        label: "0.39.0",
        downloadUrl: "https://example.test/testflight",
      },
      androidRelease: null,
      checkingAndroidRelease: false,
    });
    expect(document.querySelector("[data-update-state]")).toBeNull();
    expect(document.body.textContent).toContain("TestFlight installs");
    fireEvent.click(
      screen.getByRole("button", { name: "Open the bb app in TestFlight" }),
    );
    expect(openUrlInExternalBrowserMock).toHaveBeenCalledWith(
      "https://example.test/testflight",
    );
  });

  it("makes no up-to-date claim for an Android app that does not report its build", () => {
    renderRow({
      install: { ...android, androidVersionCode: null, label: "0.39.0" },
      androidRelease: release,
      checkingAndroidRelease: false,
    });
    expect(
      document.querySelector('[data-update-state="latest-unknown"]'),
    ).toBeTruthy();
  });

  it("calls the app up to date once it has the latest build", () => {
    renderRow({
      install: { ...android, androidVersionCode: 412 },
      androidRelease: release,
      checkingAndroidRelease: false,
    });
    expect(document.body.textContent).not.toContain("→");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("explains why an app below the recommended version must update", () => {
    renderRow({
      install: { ...android, androidVersionCode: 412, updateNeeded: true },
      androidRelease: release,
      checkingAndroidRelease: false,
    });
    expect(document.body.textContent).toContain("can't sign in");
    expect(
      screen.getByRole("button", { name: /Open the bb app download/ }),
    ).toBeTruthy();
  });
});
