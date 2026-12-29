// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { Host } from "@bb/domain";
import { makeHost } from "@bb/test-helpers/domain-fixtures";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  fakeMachines,
  machineApi,
  resetMachineApi,
} from "../testing/fake-machines";
import { modalProvider } from "../testing/machine-providers";
import { renderSection } from "../testing/render-section";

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
  name: "Modal sandbox 3f9a",
  type: "ephemeral",
  machineProviderId: "modal-sandbox",
});
const deskHost = makeHost({ id: "host_desk", name: "desk" });

let hosts: Host[] = [];

function show(options: Partial<Parameters<typeof fakeMachines>[0]> = {}) {
  return renderSection(
    "machines",
    fakeMachines({ hosts: () => hosts, ...options }),
  );
}

async function openHostMenu(hostName: string): Promise<void> {
  fireEvent.pointerDown(
    await screen.findByRole("button", { name: `${hostName} actions` }),
    { button: 0 },
  );
}

beforeEach(resetMachineApi);
afterEach(cleanup);

it("explains offline machines and removes the warning after reconnection", async () => {
  hosts = [primaryHost, offlineHost];
  const slot = await show();
  const banner = await screen.findByRole("region", {
    name: "dev-vm is offline",
  });
  expect(within(banner).getByText("dev-vm is offline")).toBeTruthy();
  expect(within(banner).queryByRole("button")).toBeNull();
  hosts = [primaryHost, { ...offlineHost, status: "connected" }];
  await slot.tell("host-connected");
  await waitFor(() =>
    expect(
      screen.queryByRole("region", { name: "dev-vm is offline" }),
    ).toBeNull(),
  );
});

it("shows other people what they can change only on their own machine", async () => {
  hosts = [primaryHost, deskHost];
  machineApi.shared.mockResolvedValue({
    machines: [{ id: deskHost.id, mayChange: true }],
    plugins: [],
  });
  await show({ isMember: true });
  await screen.findByRole("button", { name: "desk actions" });
  screen.getByText("MacBook Pro");
  expect(
    screen.queryByRole("button", { name: "MacBook Pro actions" }),
  ).toBeNull();
  expect(screen.queryByRole("link", { name: "Open MacBook Pro" })).toBeNull();
  screen.getByRole("button", { name: "Add a machine" });
});

it("links to the page of a machine and says what it holds", async () => {
  hosts = [primaryHost, offlineHost];
  await show({
    projects: [
      {
        id: "proj_1",
        sources: [{ hostId: "host_primary" }, { hostId: "host_remote" }],
      },
      { id: "proj_2", sources: [{ hostId: "host_primary" }] },
    ],
  });
  const primary = await screen.findByRole("link", { name: "Open MacBook Pro" });
  expect(primary.getAttribute("href")).toBe("/settings/machines/host_primary");
  expect(primary.textContent).toContain("macOS");
  expect(primary.textContent).toContain("2 projects");
  const remote = screen.getByRole("link", { name: "Open dev-vm" });
  expect(remote.textContent).toContain("1 project");
  expect(remote.textContent).toContain("last seen 2h ago");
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
  hosts = [primaryHost, failedHost];
  machineApi.retryCleanup.mockResolvedValue({
    ok: true,
    progress: "in-progress",
    warnings: [],
  });
  await show();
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
    expect(machineApi.retryCleanup).toHaveBeenCalledWith("host_remote"),
  );
});

it("reveals sandboxes in the machine list behind Show all machines", async () => {
  hosts = [primaryHost, sandboxHost];
  await show({ machineProviders: [modalProvider] });
  await screen.findByText(primaryHost.name);
  expect(screen.queryByText(sandboxHost.name)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show all machines" }));
  screen.getByText(sandboxHost.name);
  expect(screen.queryByText(modalProvider.displayName)).toBeNull();
  await openHostMenu(sandboxHost.name);
  fireEvent.click(await screen.findByRole("menuitem", { name: "Suspend" }));
  await waitFor(() =>
    expect(machineApi.suspend).toHaveBeenCalledWith(sandboxHost.id),
  );
  fireEvent.click(screen.getByRole("button", { name: "Show fewer machines" }));
  expect(screen.queryByText(sandboxHost.name)).toBeNull();
});

it("does not promote a fallback host to the server badge", async () => {
  hosts = [primaryHost, offlineHost];
  await show({ primaryHostId: null });
  await screen.findByText("MacBook Pro");
  expect(screen.queryByText("server")).toBeNull();
  await openHostMenu("MacBook Pro");
  expect(
    screen
      .getByRole("menuitem", { name: "Remove machine" })
      .getAttribute("aria-disabled"),
  ).toBeNull();
});

it("renames a machine from its menu, and shows why when that fails", async () => {
  hosts = [primaryHost, offlineHost];
  machineApi.update.mockRejectedValueOnce(new Error("That name is taken"));
  await show();
  await openHostMenu("dev-vm");
  fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));
  const name = await screen.findByLabelText("Machine name");
  fireEvent.change(name, { target: { value: "  build box " } });
  fireEvent.click(screen.getByRole("button", { name: "Rename machine" }));
  expect(await screen.findByText("That name is taken")).toBeTruthy();
  machineApi.update.mockImplementation(async () => {
    const renamed = { ...offlineHost, name: "build box" };
    hosts = [primaryHost, renamed];
    return renamed;
  });
  fireEvent.click(screen.getByRole("button", { name: "Rename machine" }));
  expect(
    await screen.findByRole("link", { name: "Open build box" }),
  ).toBeTruthy();
  expect(machineApi.update).toHaveBeenLastCalledWith("host_remote", {
    name: "build box",
  });
});

it("removes a machine after confirmation", async () => {
  hosts = [primaryHost, offlineHost];
  machineApi.delete.mockResolvedValue({
    ok: true,
    progress: "complete",
    warnings: [],
  });
  await show();

  await screen.findByText("dev-vm");
  await openHostMenu("dev-vm");
  fireEvent.click(
    await screen.findByRole("menuitem", { name: /Remove machine/ }),
  );

  fireEvent.click(
    await screen.findByRole("button", { name: "Remove machine" }),
  );

  await waitFor(() => {
    expect(machineApi.delete).toHaveBeenCalledWith("host_remote", {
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
  hosts = [primaryHost, strandedHost];
  machineApi.delete.mockResolvedValue({
    ok: true,
    progress: "complete",
    warnings: [],
  });
  await show();

  await openHostMenu(strandedHost.name);
  fireEvent.click(
    await screen.findByRole("menuitem", { name: /Remove machine/ }),
  );
  expect(
    await screen.findByText(/files and worktrees left on its disk/),
  ).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: "Remove anyway" }));

  await waitFor(() => {
    expect(machineApi.delete).toHaveBeenCalledWith("host_remote", {
      force: true,
    });
  });
});

it("disables removal of the server machine", async () => {
  hosts = [primaryHost, offlineHost];
  await show();

  await screen.findByText("MacBook Pro");
  await openHostMenu("MacBook Pro");

  const removeItem = await screen.findByRole("menuitem", {
    name: "Remove machine",
  });
  expect(removeItem.getAttribute("aria-disabled")).toBe("true");
  expect(removeItem.textContent).toBe("Remove machine");
  fireEvent.click(removeItem);
  expect(
    screen.queryByRole("heading", { name: "Remove MacBook Pro?" }),
  ).toBeNull();
  expect(machineApi.delete).not.toHaveBeenCalled();
});

it("hides Move server here while a move is underway", async () => {
  hosts = [primaryHost, deskHost];
  const slot = await show();
  await openHostMenu("desk");
  await screen.findByRole("menuitem", { name: "Move server here" });
  machineApi.moveStatus.mockResolvedValue({
    move: { moveId: "move_1", state: "preparing" },
    lastMove: null,
  });
  await slot.tell("server-move-changed");
  await waitFor(() =>
    expect(
      screen.queryByRole("menuitem", { name: "Move server here" }),
    ).toBeNull(),
  );
  screen.getByRole("menuitem", { name: "Rename" });
});
