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
import { makeHost } from "@bb/test-helpers/domain-fixtures";
import type {
  ServerMoveStatus,
  SystemConfigResponse,
  SystemMachineProvider,
} from "@bb/server-contract";
import { MemoryRouter } from "react-router-dom";
import { defaultExperiments, type Host } from "@bb/domain";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sdk } from "@/lib/sdk";
import {
  hostsQueryKey,
  serverMoveStatusQueryKey,
} from "@/hooks/queries/query-keys";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { makeSystemConfig } from "@/test/fixtures/system-config";
import { MachinesSettingsSection } from "./MachinesSettingsSection";
import { focusWithKeyboard } from "@/test/keyboard-focus";
import { LocationProbe } from "@/test/location-probe";

vi.mock("@/lib/sdk", () => ({
  sdk: {
    experimental_server: {
      checkMove: vi.fn(),
      moveStatus: vi.fn(),
      startMove: vi.fn(),
    },
    hosts: {
      delete: vi.fn(),
      list: vi.fn(),
      experimental_listProviders: vi.fn(),
      experimental_reconnect: vi.fn(),
      experimental_resume: vi.fn(),
      experimental_retryCleanup: vi.fn(),
      retryUpdate: vi.fn(),
      experimental_suspend: vi.fn(),
      update: vi.fn(),
    },
    system: { config: vi.fn() },
    threads: {
      count: vi.fn(async () => ({ total: 0 })),
      list: vi.fn(async () => []),
    },
  },
}));

vi.mock("@/lib/ws", () => ({
  wsManager: { subscribe: vi.fn(), unsubscribe: vi.fn() },
}));

const hostDaemon = vi.hoisted(() => ({
  localDaemonHostId: "host_primary" as string | null,
  platform: "darwin" as "darwin" | "linux" | "wsl" | "unknown" | null,
}));

vi.mock("@/hooks/useHostDaemon", () => ({
  useHostDaemon: () => ({
    localDaemonHostId: hostDaemon.localDaemonHostId,
    platform: hostDaemon.platform,
  }),
}));

const NOW = Date.now();

function host(overrides: Partial<Host> & Pick<Host, "id" | "name">): Host {
  return makeHost({
    lastSeenAt: NOW,
    ...overrides,
  });
}

const primaryHost = host({
  id: "host_primary",
  name: "MacBook Pro",
  kind: "laptop",
  os: {
    family: "macos",
    id: null,
    idLike: [],
    name: "macOS",
    version: "26.6",
  },
});
const offlineHost = host({
  id: "host_remote",
  name: "dev-vm",
  status: "disconnected",
  lastSeenAt: NOW - 2 * 60 * 60 * 1000,
});
const sandboxHost = host({
  id: "host_sandbox",
  name: "Modal sandbox 3f9a",
  type: "ephemeral",
  machineProviderId: "modal-sandbox",
});
const modalMachineProvider: SystemMachineProvider = {
  id: "modal-sandbox",
  displayName: "Modal Sandbox",
  description: "Create a sandbox in your Modal account.",
  icon: "Box",
  logoUrl: null,
  pluginId: "environment-modal-sandbox",
  inputs: null,
  acceptsEmptyInputs: true,
  supportsSuspend: true,
};

function systemConfig(): SystemConfigResponse {
  return makeSystemConfig({
    primaryHostId: "host_primary",
    primaryHostPlatform: "darwin",
    experiments: { ...defaultExperiments, serverMove: true },
  });
}

function stubSidebarBootstrapFetch(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            projects: [
              {
                id: "proj_1",
                sources: [
                  { id: "src_1", hostId: "host_primary" },
                  { id: "src_2", hostId: "host_remote" },
                ],
                threads: [],
              },
              {
                id: "proj_2",
                sources: [{ id: "src_3", hostId: "host_primary" }],
                threads: [],
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    ),
  );
}

function renderSectionWithClient() {
  const { queryClient, wrapper } = createQueryClientTestHarness();
  render(
    <MemoryRouter>
      <MachinesSettingsSection />
      <LocationProbe />
    </MemoryRouter>,
    { wrapper },
  );
  return { queryClient };
}

function renderSection() {
  renderSectionWithClient();
}

async function openHostMenu(hostName: string): Promise<void> {
  fireEvent.pointerDown(
    await screen.findByRole("button", { name: `${hostName} actions` }),
    { button: 0 },
  );
}

function preparingMove(): ServerMoveStatus {
  return {
    moveId: "move_1",
    state: "preparing",
    mode: "connect",
    targetHostId: "host_desk",
    targetHostName: "desk",
    serverUrl: "https://sawyer.getbb.app",
    destinationStatusUrl: null,
    startedAt: NOW,
    finishedAt: null,
    error: null,
    steps: [{ id: "stop-work", status: "running", message: null }],
    cancellable: true,
  };
}

const deskHost = host({ id: "host_desk", name: "desk" });

beforeEach(() => {
  hostDaemon.localDaemonHostId = "host_primary";
  hostDaemon.platform = "darwin";
  vi.mocked(sdk.hosts.experimental_listProviders).mockResolvedValue([]);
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

describe("MachinesSettingsSection", () => {
  it("explains offline machines and removes the warning after reconnection", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, offlineHost]);
    stubSidebarBootstrapFetch();
    const { queryClient } = renderSectionWithClient();
    const banner = await screen.findByRole("region", {
      name: "dev-vm is offline",
    });
    expect(within(banner).getByText("dev-vm is offline")).toBeTruthy();
    expect(within(banner).queryByRole("button")).toBeNull();
    vi.mocked(sdk.hosts.list).mockResolvedValue([
      primaryHost,
      { ...offlineHost, status: "connected" },
    ]);
    await queryClient.invalidateQueries();
    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: "dev-vm is offline" }),
      ).toBeNull(),
    );
  });

  it("shows the cleanup error in the warning and keeps recovery in the machine menu", async () => {
    const failedHost = {
      ...offlineHost,
      lifecycle: {
        ...offlineHost.lifecycle,
        phase: "removing" as const,
        message: "Provider credentials expired.",
        teardown: {
          status: "failed" as const,
          attempt: 3,
          needsRecovery: false,
          blockedByEnvironmentId: null,
        },
      },
    };
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, failedHost]);
    vi.mocked(sdk.hosts.experimental_retryCleanup).mockResolvedValue({
      ok: true,
      progress: "in-progress",
      warnings: [],
    });
    stubSidebarBootstrapFetch();
    renderSection();
    const banner = await screen.findByRole("region", {
      name: "dev-vm cleanup failed",
    });
    expect(
      within(banner).getByText("Provider credentials expired."),
    ).toBeTruthy();
    expect(within(banner).queryByRole("button")).toBeNull();
    await openHostMenu(failedHost.name);
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Retry cleanup" }),
    );
    await waitFor(() =>
      expect(sdk.hosts.experimental_retryCleanup).toHaveBeenCalledWith({
        hostId: "host_remote",
      }),
    );
  });

  it("reveals sandboxes in the machine list behind Show all machines", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, sandboxHost]);
    vi.mocked(sdk.hosts.experimental_listProviders).mockResolvedValue([
      modalMachineProvider,
    ]);
    stubSidebarBootstrapFetch();

    renderSection();

    const persistentName = await screen.findByText(primaryHost.name);
    expect(
      persistentName.parentElement?.querySelector(
        '[data-icon="machine:laptop:apple"]',
      ),
    ).not.toBeNull();
    expect(screen.queryByText(sandboxHost.name)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Show all machines" }));

    const sandboxName = screen.getByText(sandboxHost.name);
    expect(sandboxName.parentElement?.querySelector("svg")).not.toBeNull();
    expect(
      sandboxName.parentElement?.querySelector('[data-icon^="machine:"]'),
    ).toBeNull();
    expect(screen.queryByText(modalMachineProvider.displayName)).toBeNull();
    await openHostMenu(sandboxHost.name);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Suspend" }));
    await waitFor(() => {
      expect(vi.mocked(sdk.hosts.experimental_suspend)).toHaveBeenCalledWith({
        hostId: sandboxHost.id,
      });
    });

    fireEvent.click(
      screen.getByRole("button", { name: "Show fewer machines" }),
    );
    expect(screen.queryByText(sandboxHost.name)).toBeNull();
  });

  it("shows one loading line and nothing else until the machine list has arrived", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    let resolveHosts: (hosts: Host[]) => void = () => undefined;
    vi.mocked(sdk.hosts.list).mockReturnValue(
      new Promise<Host[]>((resolve) => {
        resolveHosts = resolve;
      }),
    );
    stubSidebarBootstrapFetch();

    renderSection();

    await screen.findByText("Loading machines…");
    expect(screen.queryByText("How machines connect")).toBeNull();
    expect(document.querySelector("[data-machine-row]")).toBeNull();

    resolveHosts([primaryHost]);
    await screen.findByText(primaryHost.name);
    expect(screen.queryByText("Loading machines…")).toBeNull();
    expect(screen.getByText("How machines connect")).toBeDefined();
  });

  it("keeps known machine rows and their actions when a background refresh fails", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost]);
    stubSidebarBootstrapFetch();
    const { queryClient } = renderSectionWithClient();
    await screen.findByText(primaryHost.name);

    vi.mocked(sdk.hosts.list).mockRejectedValue(new Error("503"));
    await act(async () => {
      await queryClient
        .refetchQueries({ queryKey: hostsQueryKey(true) })
        .catch(() => undefined);
    });

    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "Couldn't refresh machines. Showing the last known list.",
    );
    expect(screen.getByText(primaryHost.name)).toBeDefined();
    expect(
      screen.getByRole("button", { name: `${primaryHost.name} actions` }),
    ).toBeDefined();
    expect(screen.queryByText("Couldn't load machines.")).toBeNull();
  });

  it("shows the error alone when the first load fails", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockRejectedValue(new Error("503"));
    stubSidebarBootstrapFetch();
    renderSection();

    expect(await screen.findByText("Couldn't load machines.")).toBeDefined();
    expect(document.querySelector("[data-machine-row]")).toBeNull();
  });

  it("distinguishes the client-local daemon from the server machine", async () => {
    hostDaemon.localDaemonHostId = "host_remote";
    hostDaemon.platform = "linux";
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, offlineHost]);
    stubSidebarBootstrapFetch();

    renderSection();

    const primaryName = await screen.findByText("MacBook Pro");
    const localName = screen.getByText("dev-vm");
    expect(primaryName.parentElement?.parentElement?.textContent).toContain(
      "server",
    );
    expect(primaryName.parentElement?.parentElement?.textContent).not.toContain(
      "this machine",
    );
    expect(localName.parentElement?.parentElement?.textContent).toContain(
      "this machine",
    );
    expect(localName.parentElement?.parentElement?.textContent).not.toContain(
      "server",
    );
    expect(screen.getByText("Linux")).toBeDefined();
  });

  it("does not infer client-local identity when no daemon is reachable", async () => {
    hostDaemon.localDaemonHostId = null;
    hostDaemon.platform = null;
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, offlineHost]);
    stubSidebarBootstrapFetch();

    renderSection();

    await screen.findByText("MacBook Pro");
    expect(screen.queryByText("this machine")).toBeNull();
    expect(screen.getByText("server")).toBeDefined();
  });

  it("does not promote a fallback host to the server badge", async () => {
    hostDaemon.localDaemonHostId = null;
    vi.mocked(sdk.system.config).mockResolvedValue({
      ...systemConfig(),
      primaryHostId: null,
      primaryHostPlatform: null,
    });
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, offlineHost]);
    stubSidebarBootstrapFetch();

    renderSection();

    await screen.findByText("MacBook Pro");
    expect(screen.queryByText("server")).toBeNull();
    await openHostMenu("MacBook Pro");
    expect(
      screen
        .getByRole("menuitem", { name: "Remove machine" })
        .getAttribute("aria-disabled"),
    ).toBeNull();
  });

  it("badges a lone server machine without marking it as this machine", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, sandboxHost]);
    stubSidebarBootstrapFetch();

    renderSection();

    await screen.findByText("MacBook Pro");
    expect(screen.getByText("server")).toBeDefined();
    expect(screen.queryByText("this machine")).toBeNull();
  });

  it("stays on the machines list when a row menu item is selected", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, offlineHost]);
    stubSidebarBootstrapFetch();

    renderSection();

    const trigger = await screen.findByRole("button", {
      name: "dev-vm actions",
    });
    fireEvent.pointerDown(trigger, { button: 0 });
    fireEvent.click(trigger);
    expect(screen.getByTestId("location").textContent).toBe("/");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));

    expect(await screen.findByLabelText("Machine name")).toBeDefined();
    expect(screen.getByTestId("location").textContent).toBe("/");
  });

  it("removes a machine after confirmation", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, offlineHost]);
    vi.mocked(sdk.hosts.delete).mockResolvedValue({
      ok: true,
      progress: "complete",
      warnings: [],
    });
    stubSidebarBootstrapFetch();

    renderSection();

    await screen.findByText("dev-vm");
    await openHostMenu("dev-vm");
    fireEvent.click(
      await screen.findByRole("menuitem", { name: /Remove machine/ }),
    );

    fireEvent.click(
      await screen.findByRole("button", { name: "Remove machine" }),
    );

    await waitFor(() => {
      expect(vi.mocked(sdk.hosts.delete)).toHaveBeenCalledWith({
        hostId: "host_remote",
        force: false,
      });
    });
  });

  it("removes a stranded machine without cleanup after confirmation", async () => {
    const strandedHost = {
      ...offlineHost,
      lifecycle: {
        ...offlineHost.lifecycle,
        phase: "removing" as const,
        message: "Host is not connected",
        teardown: {
          status: "failed" as const,
          attempt: 0,
          needsRecovery: false,
          blockedByEnvironmentId: null,
        },
      },
    };
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, strandedHost]);
    vi.mocked(sdk.hosts.delete).mockResolvedValue({
      ok: true,
      progress: "complete",
      warnings: [],
    });
    stubSidebarBootstrapFetch();

    renderSection();

    await openHostMenu(strandedHost.name);
    fireEvent.click(
      await screen.findByRole("menuitem", { name: /Remove machine/ }),
    );
    expect(
      await screen.findByText(/files and worktrees left on its disk/),
    ).toBeTruthy();
    fireEvent.click(
      await screen.findByRole("button", { name: "Remove anyway" }),
    );

    await waitFor(() => {
      expect(vi.mocked(sdk.hosts.delete)).toHaveBeenCalledWith({
        hostId: "host_remote",
        force: true,
      });
    });
  });

  it("disables removal of the server machine", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, offlineHost]);
    stubSidebarBootstrapFetch();

    renderSection();

    await screen.findByText("MacBook Pro");
    await openHostMenu("MacBook Pro");

    const removeItem = await screen.findByRole("menuitem", {
      name: "Remove machine",
    });
    expect(removeItem.getAttribute("aria-disabled")).toBe("true");
    expect(removeItem.textContent).toBe("Remove machine");
    focusWithKeyboard(removeItem);
    expect(
      await screen.findByRole("tooltip", {
        name: "The server machine can't be removed. Move the server to another machine first.",
      }),
    ).toBeDefined();
    fireEvent.click(removeItem);
    expect(
      screen.queryByRole("heading", { name: "Remove MacBook Pro?" }),
    ).toBeNull();
    expect(vi.mocked(sdk.hosts.delete)).not.toHaveBeenCalled();
  });

  it("keeps a dialog chosen from the row menu with the keyboard open", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, offlineHost]);
    vi.mocked(sdk.hosts.experimental_reconnect).mockReturnValue(
      new Promise(() => {}),
    );
    stubSidebarBootstrapFetch();

    renderSection();

    for (const [itemName, dialogName] of [
      ["Remove machine", "Remove dev-vm?"],
      ["Reconnect", "Reconnect machine"],
    ]) {
      const trigger = await screen.findByRole("button", {
        name: "dev-vm actions",
      });
      trigger.focus();
      fireEvent.keyDown(trigger, { key: "ArrowDown" });
      const item = await screen.findByRole("menuitem", { name: itemName });
      item.focus();
      fireEvent.keyDown(item, { key: "Enter" });

      const dialog = await screen.findByRole("dialog", { name: dialogName });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(dialog.isConnected).toBe(true);
      fireEvent.keyDown(dialog, { key: "Escape" });
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });
    }
  });

  it("requests a reconnect command and shows it for the chosen machine", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, offlineHost]);
    vi.mocked(sdk.hosts.experimental_reconnect).mockResolvedValue({
      command:
        "curl -fsSL -H 'X-BB-Enrollment: bbde_test' 'https://bb.example.com/install.sh' | sh",
      windowsCommand:
        "irm -Headers @{ 'X-BB-Enrollment' = 'bbde_test' } 'https://bb.example.com/install.ps1' | iex",
      expiresAt: NOW + 15 * 60 * 1000,
      hostId: offlineHost.id,
    });
    stubSidebarBootstrapFetch();

    renderSection();

    await screen.findByText("dev-vm");
    await openHostMenu("dev-vm");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Reconnect" }));

    await waitFor(() => {
      expect(vi.mocked(sdk.hosts.experimental_reconnect)).toHaveBeenCalledWith({
        hostId: offlineHost.id,
      });
    });
    expect(await screen.findByText(/X-BB-Enrollment: bbde_test/)).toBeDefined();
    expect(
      await screen.findByText("Waiting for the machine to reconnect…"),
    ).toBeDefined();
  });

  it("hides Move server here while a move is underway", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, deskHost]);
    vi.mocked(sdk.experimental_server.moveStatus).mockResolvedValue({
      move: preparingMove(),
      lastMove: null,
    });
    stubSidebarBootstrapFetch();

    const { queryClient } = renderSectionWithClient();

    await screen.findByText("desk");
    await waitFor(() => {
      expect(queryClient.getQueryData(serverMoveStatusQueryKey())).toEqual({
        move: preparingMove(),
        lastMove: null,
      });
    });
    await openHostMenu("desk");
    await screen.findByRole("menuitem", { name: "Rename" });
    expect(
      screen.queryByRole("menuitem", { name: "Move server here" }),
    ).toBeNull();
  });
});
