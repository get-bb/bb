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
import type { Host } from "@bb/domain";
import { makeHost } from "@bb/test-helpers/domain-fixtures";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import {
  PageHeaderActionsProvider,
  PageHeaderActionsTarget,
} from "@/components/layout/page-header-actions";
import { RouteNavigationProvider } from "@/components/ui/app-route-anchor";
import {
  pluginShellSummaryQueryKey,
  sidebarNavigationQueryKey,
  systemConfigQueryKey,
} from "@/hooks/queries/query-keys";
import { setMembership } from "@/lib/membership";
import {
  markPluginFrontendsSettled,
  resetPluginFrontendBootStateForTest,
} from "@/lib/plugin-frontend-boot-state";
import { PluginActionContextProvider } from "@/lib/plugin-action-context-provider";
import { resetPluginSlotStoreForTest } from "@/lib/plugin-slots";
import {
  SETTINGS_MACHINE_ROUTE_PATH,
  SETTINGS_SECTION_ROUTE_PATH,
} from "@/lib/route-paths";
import { sdk } from "@/lib/sdk";
import { loadSettingsViews } from "@/settings-sections/parts";
import { makeSidebarBootstrapResponse } from "@/test/fixtures/projects";
import { registerSettingsPlugin } from "@/test/fixtures/settings-plugin";
import { makeSystemConfig } from "@/test/fixtures/system-config";
import { focusWithKeyboard } from "@/test/keyboard-focus";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { SettingsDetailView } from "./SettingsDetailView";
import { SettingsView } from "./SettingsView";

vi.mock("@/lib/ws", async (importOriginal) => {
  const { wsManager } = await importOriginal<typeof import("@/lib/ws")>();
  return {
    wsManager: Object.assign(Object.create(wsManager), {
      subscribe: vi.fn(),
      unsubscribe: vi.fn(),
    }),
  };
});

const hostDaemon = vi.hoisted(() => ({
  id: null as string | null,
  platform: null as "darwin" | "linux" | null,
}));
vi.mock("@/hooks/useHostDaemon", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useHostDaemon")>()),
  useHostDaemon: () => ({
    localDaemonHostId: hostDaemon.id,
    localHostId: hostDaemon.id,
    hasDaemon: hostDaemon.id !== null,
    supportsNativeFolderPicker: false,
    platform: hostDaemon.platform,
    isLocalDaemonHost: (hostId: string | null) => hostId === hostDaemon.id,
  }),
}));

const NOW = Date.now();
const primaryHost = makeHost({
  id: "host_primary",
  name: "MacBook Pro",
  kind: "laptop",
  lastSeenAt: NOW,
  os: { family: "macos", id: null, idLike: [], name: "macOS", version: "26.6" },
});
const offlineHost = makeHost({
  id: "host_remote",
  name: "dev-vm",
  status: "disconnected",
  lastSeenAt: NOW - 2 * 60 * 60 * 1000,
});
const sandboxHost = makeHost({
  id: "host_sandbox",
  name: "Sandbox",
  type: "ephemeral",
});
const deskHost = makeHost({ id: "host_desk", name: "desk" });

function systemConfig() {
  const config = makeSystemConfig({
    primaryHostId: "host_primary",
    primaryHostPlatform: "darwin",
  });
  return {
    ...config,
    experiments: { ...config.experiments, serverMove: true },
  };
}

beforeAll(async () => {
  await loadSettingsViews();
  await import("../../../../plugins/settings/sections/machine");
}, 60_000);
beforeEach(async () => {
  hostDaemon.id = "host_primary";
  hostDaemon.platform = "darwin";
  markPluginFrontendsSettled();
  vi.spyOn(sdk.system, "config").mockResolvedValue(systemConfig());
  vi.spyOn(sdk.hosts, "list").mockResolvedValue([primaryHost, offlineHost]);
  vi.spyOn(sdk.hosts, "experimental_listProviders").mockResolvedValue([]);
  vi.spyOn(sdk.hosts, "providerCliStatus").mockResolvedValue({});
  vi.spyOn(sdk.hosts, "experimental_reconnect").mockReturnValue(
    new Promise(() => {}),
  );
  vi.spyOn(sdk.hosts, "retryUpdate").mockReturnValue(new Promise(() => {}));
  vi.spyOn(sdk.hosts, "delete").mockResolvedValue({
    ok: true,
    progress: "complete",
    warnings: [],
  });
  vi.spyOn(sdk.experimental_server, "checkMove").mockReturnValue(
    new Promise(() => {}),
  );
  vi.spyOn(sdk.providers, "list").mockResolvedValue([]);
  vi.spyOn(sdk.projects, "list").mockResolvedValue([]);
  vi.spyOn(sdk.threads, "list").mockResolvedValue([]);
  vi.spyOn(sdk.threads, "count").mockResolvedValue({ total: 0 });
  vi.spyOn(sdk.experimental_server, "moveStatus").mockResolvedValue({
    move: null,
    lastMove: null,
  });
  await registerSettingsPlugin();
});

afterEach(() => {
  act(() => setMembership(false));
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resetPluginSlotStoreForTest();
  resetPluginFrontendBootStateForTest();
});

function open(path: string) {
  const { queryClient, wrapper } = createQueryClientTestHarness();
  queryClient.setQueryData(pluginShellSummaryQueryKey(), []);
  queryClient.setQueryData(systemConfigQueryKey(), systemConfig());
  queryClient.setQueryData(
    sidebarNavigationQueryKey(),
    makeSidebarBootstrapResponse({ projects: [] }),
  );
  const router = createMemoryRouter(
    [
      { path: SETTINGS_SECTION_ROUTE_PATH, element: <SettingsView /> },
      {
        path: SETTINGS_MACHINE_ROUTE_PATH,
        element: <SettingsDetailView section="machines" param="hostId" />,
      },
    ].map(({ path, element }) => ({
      path,
      element: (
        <PluginActionContextProvider>
          <RouteNavigationProvider>
            <PageHeaderActionsProvider>
              <PageHeaderActionsTarget />
              {element}
            </PageHeaderActionsProvider>
          </RouteNavigationProvider>
        </PluginActionContextProvider>
      ),
    })),
    { initialEntries: [path] },
  );
  render(<RouterProvider router={router} />, { wrapper });
  return router;
}

async function openHostMenu(hostName: string): Promise<void> {
  fireEvent.pointerDown(
    await screen.findByRole("button", { name: `${hostName} actions` }),
    { button: 0 },
  );
}

const rowOf = (name: string) =>
  screen.getByRole("link", { name: `Open ${name}` }).textContent;

it("opens a machine from the list, with its actions in the header", async () => {
  const router = open("/settings/machines");
  const link = await screen.findByRole("link", { name: "Open dev-vm" });
  expect(link.getAttribute("href")).toBe("/settings/machines/host_remote");
  expect(
    within(screen.getByTestId("page-header-actions")).getByRole("button", {
      name: "Add a machine",
    }),
  ).toBeTruthy();
  fireEvent.click(link);
  expect(await screen.findByText("Danger zone")).toBeTruthy();
  expect(router.state.location.pathname).toBe("/settings/machines/host_remote");
  expect(
    within(screen.getByTestId("page-header-actions")).getByRole("button", {
      name: "dev-vm actions",
    }),
  ).toBeTruthy();
});

it("tells the computer in use from the server machine", async () => {
  hostDaemon.id = "host_remote";
  hostDaemon.platform = "linux";
  open("/settings/machines");
  await screen.findByText("this machine");
  expect(rowOf("MacBook Pro")).toContain("server");
  expect(rowOf("MacBook Pro")).not.toContain("this machine");
  expect(rowOf("dev-vm")).toContain("this machine");
  expect(rowOf("dev-vm")).not.toContain("server");
  expect(rowOf("dev-vm")).toContain("Linux");
});

it("does not guess which computer is in use when bb cannot reach it", async () => {
  hostDaemon.id = null;
  hostDaemon.platform = null;
  open("/settings/machines");
  await screen.findByText("server");
  expect(screen.queryByText("this machine")).toBeNull();
});

it("does not mark a lone server machine as this machine", async () => {
  vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, sandboxHost]);
  open("/settings/machines");
  await screen.findByText("server");
  expect(screen.queryByText("this machine")).toBeNull();
});

it("shows the routes to this server only to its owner", async () => {
  open("/settings/machines");
  expect(await screen.findByText("How devices reach this server")).toBeTruthy();
});

it("opens bb's dialog to add a machine", async () => {
  open("/settings/machines");
  await screen.findByText("this machine");
  fireEvent.click(screen.getByRole("button", { name: "Add a machine" }));
  expect(await screen.findByRole("dialog")).toBeTruthy();
});

it("keeps a dialog chosen from the row menu with the keyboard open", async () => {
  vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, offlineHost]);
  vi.mocked(sdk.hosts.experimental_reconnect).mockReturnValue(
    new Promise(() => {}),
  );
  open("/settings/machines");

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
  vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, offlineHost]);
  vi.mocked(sdk.hosts.experimental_reconnect).mockResolvedValue({
    command:
      "curl -fsSL -H 'X-BB-Enrollment: bbde_test' 'https://bb.example.com/install.sh' | sh",
    windowsCommand:
      "irm -Headers @{ 'X-BB-Enrollment' = 'bbde_test' } 'https://bb.example.com/install.ps1' | iex",
    expiresAt: NOW + 15 * 60 * 1000,
    hostId: offlineHost.id,
  });
  open("/settings/machines");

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

it("explains why the server machine cannot be removed", async () => {
  open("/settings/machines");
  await openHostMenu("MacBook Pro");
  focusWithKeyboard(
    await screen.findByRole("menuitem", { name: "Remove machine" }),
  );
  expect(
    await screen.findByRole("tooltip", {
      name: "The server machine can't be removed. Move the server to another machine first.",
    }),
  ).toBeDefined();
});

it("offers to retry a daemon update that did not work", async () => {
  vi.mocked(sdk.hosts.list).mockResolvedValue([
    primaryHost,
    { ...offlineHost, lastRejectedProtocolVersion: 1 },
  ]);
  open("/settings/machines/host_remote");
  expect(await screen.findByText(/^Needs update · daemon/u)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Retry update" }));
  await waitFor(() =>
    expect(sdk.hosts.retryUpdate).toHaveBeenCalledWith({
      hostId: "host_remote",
    }),
  );
});

it("writes the selected limit to the owner-only route", async () => {
  const requests: { url: string; body: string }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/permission-ceiling"))
        requests.push({ url, body: String(init?.body ?? "") });
      return new Response(JSON.stringify(offlineHost), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }),
  );
  open("/settings/machines/host_remote");
  fireEvent.click(await screen.findByRole("radio", { name: /Accept Edits/u }));
  await waitFor(() => expect(requests).toHaveLength(1));
  expect(requests[0]?.url).toContain(
    "/api/v1/hosts/host_remote/permission-ceiling",
  );
  expect(JSON.parse(requests[0]?.body ?? "{}")).toEqual({
    maxPermissionMode: "accept-edits",
  });
});

it("goes back to the list after a removal", async () => {
  let hosts: Host[] = [primaryHost, offlineHost];
  vi.mocked(sdk.hosts.list).mockImplementation(async () => hosts);
  vi.mocked(sdk.hosts.delete).mockImplementation(async () => {
    hosts = [primaryHost];
    return { ok: true, progress: "complete", warnings: [] };
  });
  const router = open("/settings/machines/host_remote");
  fireEvent.click(
    await screen.findByRole("button", { name: "Remove machine" }),
  );
  fireEvent.click(
    within(await screen.findByRole("dialog")).getByRole("button", {
      name: "Remove machine",
    }),
  );
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/settings/machines"),
  );
  await waitFor(() => expect(screen.queryByText("dev-vm")).toBeNull());
});

it("checks a machine before the server moves there", async () => {
  vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, deskHost]);
  open("/settings/machines");
  await openHostMenu("desk");
  fireEvent.click(
    await screen.findByRole("menuitem", { name: "Move server here" }),
  );
  await screen.findByRole("dialog", { name: "Move the server to desk" });
  expect(sdk.experimental_server.checkMove).toHaveBeenCalledWith({
    targetHostId: "host_desk",
    serverUrl: null,
  });
});
