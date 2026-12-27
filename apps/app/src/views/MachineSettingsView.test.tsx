// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  makeHost as makeHostFixture,
  makeThreadListEntry,
} from "@bb/test-helpers/domain-fixtures";
import type { SystemConfigResponse } from "@bb/server-contract";
import type {
  ProviderCliKey,
  ProviderCliStatus,
  ProviderCliStatusResponse,
} from "@bb/host-daemon-contract";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import {
  defaultExperiments,
  graduatedExperiments,
  type Host,
  type LastServerMove,
} from "@bb/domain";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sdk } from "@bb/app-kit/sdk";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { makeSystemConfig } from "@/test/fixtures/system-config";
import { makeProviderInfo } from "@bb/test-helpers/domain-fixtures";
import { MachineSettingsView } from "./MachineSettingsView";

vi.mock("@bb/app-kit/sdk", () => ({
  sdk: {
    experimental_server: {
      checkMove: vi.fn(),
      moveStatus: vi.fn(),
      startMove: vi.fn(),
    },
    hosts: {
      delete: vi.fn(),
      experimental_deleteOldServerCopy: vi.fn(),
      list: vi.fn(),
      experimental_listProviders: vi.fn(),
      providerCliStatus: vi.fn(),
      experimental_resume: vi.fn(),
      experimental_retryCleanup: vi.fn(),
      retryUpdate: vi.fn(),
      experimental_suspend: vi.fn(),
      update: vi.fn(),
    },
    providers: { list: vi.fn() },
    system: { config: vi.fn(), version: vi.fn() },
    threads: { count: vi.fn(), list: vi.fn() },
  },
}));

vi.mock("@/lib/ws", () => ({
  wsManager: { subscribe: vi.fn(), unsubscribe: vi.fn() },
}));

const hostDaemon = vi.hoisted(() => ({
  localDaemonHostId: null as string | null,
  platform: null as "darwin" | "linux" | "wsl" | "unknown" | null,
}));

vi.mock("@/hooks/useHostDaemon", () => ({
  useHostDaemon: () => ({
    localDaemonHostId: hostDaemon.localDaemonHostId,
    platform: hostDaemon.platform,
  }),
}));

const HOST_ID = "host_remote";

function host(overrides: Partial<Host> = {}): Host {
  return makeHostFixture({
    id: HOST_ID,
    name: "dev-vm",
    lastSeenAt: Date.now(),
    createdAt: Date.now() - 86_400_000,
    updatedAt: Date.now(),
    ...overrides,
  });
}

function systemConfig(): SystemConfigResponse {
  return makeSystemConfig({
    primaryHostId: "host_primary",
    primaryHostPlatform: "darwin",
    experiments: {
      ...defaultExperiments,
      ...graduatedExperiments,
      serverMove: true,
    },
  });
}

function providerCliStatus(
  provider: ProviderCliKey,
  currentVersion: string,
): ProviderCliStatus {
  const identity =
    provider === "codex"
      ? { displayName: "Codex", executableName: "codex" }
      : provider === "claude-code"
        ? { displayName: "Claude Code", executableName: "claude" }
        : { displayName: "Grok Build", executableName: "grok" };
  return {
    ...identity,
    executablePath: `/usr/local/bin/${identity.executableName}`,
    installed: true,
    installSource: "npmGlobal",
    currentVersion,
    latestVersion: currentVersion,
    minimumSupportedVersion: null,
    npmPackageName: null,
    npmGlobalPackageVersion: null,
    installAction: null,
    needsUpdate: false,
    versionUnsupported: false,
  };
}

function providerCliStatusResponse(): ProviderCliStatusResponse {
  return {
    codex: providerCliStatus("codex", "0.148.0"),
    "claude-code": providerCliStatus("claude-code", "2.1.235"),
    "acp-grok": providerCliStatus("acp-grok", "1.4.6"),
  };
}

function renderView() {
  const { wrapper } = createQueryClientTestHarness();
  return render(
    <MemoryRouter initialEntries={[`/settings/machines/${HOST_ID}`]}>
      <Routes>
        <Route
          path="/settings/machines/:hostId"
          element={<MachineSettingsView />}
        />
      </Routes>
    </MemoryRouter>,
    { wrapper },
  );
}

function stubSupportingFetches(): void {
  vi.mocked(sdk.hosts.experimental_listProviders).mockResolvedValue([]);
  vi.mocked(sdk.hosts.providerCliStatus).mockResolvedValue(
    providerCliStatusResponse(),
  );
  vi.mocked(sdk.providers.list).mockResolvedValue([
    makeProviderInfo({ id: "codex", displayName: "Codex" }),
    makeProviderInfo({ id: "claude-code", displayName: "Claude Code" }),
    makeProviderInfo({ id: "acp-grok", displayName: "Grok Build" }),
  ]);
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(JSON.stringify({ projects: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    ),
  );
}

function lastMove(overrides: Partial<LastServerMove> = {}): LastServerMove {
  return {
    moveId: "move_1",
    fromHostId: HOST_ID,
    fromHostName: "dev-vm",
    toHostId: "host_primary",
    toHostName: "workstation",
    completedAt: Date.now() - 3_600_000,
    oldCopyDeletedAt: null,
    ...overrides,
  };
}

beforeEach(() => {
  hostDaemon.localDaemonHostId = null;
  hostDaemon.platform = null;
  vi.mocked(sdk.experimental_server.moveStatus).mockResolvedValue({
    move: null,
    lastMove: null,
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("MachineSettingsView", () => {
  it("writes the selected limit to the owner-only route", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([host()]);
    const requests: { url: string; body: string }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/permission-ceiling")) {
          requests.push({ url, body: String(init?.body ?? "") });
          return new Response(
            JSON.stringify(host({ maxPermissionMode: "accept-edits" })),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({ projects: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }),
    );

    renderView();

    fireEvent.click(
      await screen.findByRole("radio", { name: /Accept Edits/u }),
    );

    await waitFor(() => {
      expect(requests).toHaveLength(1);
    });
    expect(requests[0]?.url).toContain(
      `/api/v1/hosts/${HOST_ID}/permission-ceiling`,
    );
    expect(JSON.parse(requests[0]?.body ?? "{}")).toEqual({
      maxPermissionMode: "accept-edits",
    });
  });

  it("lists a few of the machine's unarchived threads in the removal dialog", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([host()]);
    stubSupportingFetches();
    vi.mocked(sdk.threads.list).mockResolvedValue(
      [
        "Fix login",
        "Refactor auth",
        "Add retries",
        "Tune cache",
        "Ship docs",
      ].map((title, index) =>
        makeThreadListEntry({ id: `thr_${index}`, title }),
      ),
    );
    vi.mocked(sdk.threads.count).mockResolvedValue({ total: 7 });
    renderView();

    fireEvent.click(
      await screen.findByRole("button", { name: "Remove machine" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(
      await within(dialog).findByText("7 unarchived threads on this machine:"),
    ).toBeDefined();
    expect(within(dialog).getAllByRole("listitem")).toHaveLength(5);
    expect(within(dialog).getByText("Refactor auth")).toBeDefined();
    expect(within(dialog).getByText("and 2 more")).toBeDefined();
    expect(sdk.threads.list).toHaveBeenCalledWith(
      expect.objectContaining({ archived: false, hostId: HOST_ID, limit: 5 }),
    );
    expect(sdk.threads.count).toHaveBeenCalledWith(
      expect.objectContaining({ hostId: HOST_ID }),
    );
  });

  it("offers removal without cleanup from the danger zone for a stranded machine", async () => {
    const stranded = host({ status: "disconnected" });
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([
      {
        ...stranded,
        lifecycle: {
          ...stranded.lifecycle,
          phase: "removing",
          message: "Host is not connected",
          teardown: {
            status: "failed",
            attempt: 0,
            needsRecovery: false,
            blockedByEnvironmentId: null,
          },
        },
      },
    ]);
    vi.mocked(sdk.hosts.delete).mockResolvedValue({
      ok: true,
      progress: "complete",
      warnings: [],
    });
    stubSupportingFetches();
    renderView();

    fireEvent.click(
      await screen.findByRole("button", { name: "Remove machine" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText(/The machine provider's removal still runs/),
    ).toBeDefined();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Remove anyway" }),
    );
    await waitFor(() =>
      expect(sdk.hosts.delete).toHaveBeenCalledWith({
        hostId: HOST_ID,
        force: true,
      }),
    );
  });

  it("deletes the locked old server copy on the machine the server moved from", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([host()]);
    vi.mocked(sdk.experimental_server.moveStatus)
      .mockResolvedValueOnce({ move: null, lastMove: lastMove() })
      .mockResolvedValue({
        move: null,
        lastMove: lastMove({ oldCopyDeletedAt: Date.now() }),
      });
    vi.mocked(sdk.hosts.experimental_deleteOldServerCopy).mockResolvedValue({
      deleted: true,
    });
    stubSupportingFetches();

    renderView();

    expect(
      await screen.findByRole("heading", { name: "Old server copy" }),
    ).toBeDefined();
    expect(
      screen.getByText(
        /The server moved from dev-vm to workstation\. The old server data is still on dev-vm/u,
      ),
    ).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Delete old copy" }));
    const confirm = await screen.findByRole("dialog", {
      name: "Delete the old server copy?",
    });
    expect(
      vi.mocked(sdk.hosts.experimental_deleteOldServerCopy),
    ).not.toHaveBeenCalled();
    fireEvent.click(
      within(confirm).getByRole("button", { name: "Delete old copy" }),
    );

    await waitFor(() => {
      expect(
        vi.mocked(sdk.hosts.experimental_deleteOldServerCopy),
      ).toHaveBeenCalledWith({ hostId: HOST_ID });
    });
    await waitFor(() => {
      expect(
        screen.queryByRole("heading", { name: "Old server copy" }),
      ).toBeNull();
    });
  });
});
