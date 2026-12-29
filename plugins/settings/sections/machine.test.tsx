// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { Host, LastServerMove } from "@bb/domain";
import {
  makeHost,
  makeProviderInfo,
  makeThreadListEntry,
} from "@bb/test-helpers/domain-fixtures";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  fakeMachines,
  machineApi,
  resetMachineApi,
} from "../testing/fake-machines";
import { renderDetail } from "../testing/render-section";

const HOST_ID = "host_remote";
let hosts: Host[] = [];

function host(overrides: Partial<Host> = {}): Host {
  return makeHost({
    id: HOST_ID,
    name: "dev-vm",
    lastSeenAt: Date.now(),
    createdAt: Date.now() - 86_400_000,
    updatedAt: Date.now(),
    ...overrides,
  });
}

function show(options: Partial<Parameters<typeof fakeMachines>[0]> = {}) {
  return renderDetail(
    "machines",
    HOST_ID,
    fakeMachines({ hosts: () => hosts, ...options }),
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

beforeEach(resetMachineApi);
afterEach(cleanup);

it("says so when the machine is gone", async () => {
  hosts = [];
  await show();
  expect(await screen.findByText("Machine is no longer paired.")).toBeTruthy();
});

it("lists the installed provider CLIs and how many need an update", async () => {
  hosts = [host()];
  const cli = {
    installed: true,
    needsUpdate: false,
    versionUnsupported: false,
  };
  machineApi.providerCli.mockResolvedValue({
    codex: { ...cli, displayName: "Codex", currentVersion: "0.148.0" },
    "claude-code": {
      ...cli,
      displayName: "Claude Code",
      currentVersion: "2.1.235",
      needsUpdate: true,
    },
    "acp-grok": { ...cli, displayName: "Grok Build", installed: false },
  });
  await show({
    providers: [makeProviderInfo({ id: "codex", displayName: "Codex" })],
  });
  expect(await screen.findByText("0.148.0")).toBeTruthy();
  screen.getByText("Claude Code");
  expect(screen.queryByText("Grok Build")).toBeNull();
  expect(
    screen.getByRole("link", { name: "1 to fix" }).getAttribute("href"),
  ).toBe("/settings/updates");
});

it("does not ask an offline machine for its provider CLIs", async () => {
  hosts = [host({ status: "disconnected" })];
  await show();
  expect(await screen.findByText("Unavailable while offline")).toBeTruthy();
  expect(machineApi.providerCli).not.toHaveBeenCalled();
});

it("links to the projects on the machine", async () => {
  hosts = [host()];
  await show({
    projects: [
      { id: "proj_1", name: "Alpha", sources: [{ hostId: HOST_ID }] },
      { id: "proj_2", name: "Beta", sources: [{ hostId: "host_other" }] },
    ],
  });
  const link = await screen.findByRole("link", { name: "Alpha" });
  expect(link.getAttribute("href")).toBe("/settings/projects/proj_1");
  expect(screen.queryByText("Beta")).toBeNull();
});

it("lists a few of the machine's unarchived threads in the removal dialog", async () => {
  hosts = [host()];
  machineApi.listThreads.mockResolvedValue(
    [
      "Fix login",
      "Refactor auth",
      "Add retries",
      "Tune cache",
      "Ship docs",
    ].map((title, index) => makeThreadListEntry({ id: `thr_${index}`, title })),
  );
  machineApi.countThreads.mockResolvedValue({ total: 7 });
  await show();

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
  expect(machineApi.listThreads).toHaveBeenCalledWith(
    expect.objectContaining({ archived: false, hostId: HOST_ID, limit: 5 }),
  );
  expect(machineApi.countThreads).toHaveBeenCalledWith(
    expect.objectContaining({ hostId: HOST_ID }),
  );
});

it("offers removal without cleanup from the danger zone for a stranded machine", async () => {
  const stranded = host({ status: "disconnected" });
  hosts = [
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
  ];
  machineApi.delete.mockResolvedValue({
    ok: true,
    progress: "complete",
    warnings: [],
  });
  await show();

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
    expect(machineApi.delete).toHaveBeenCalledWith(HOST_ID, { force: true }),
  );
});

it("deletes the locked old server copy on the machine the server moved from", async () => {
  hosts = [host()];
  machineApi.moveStatus
    .mockResolvedValueOnce({ move: null, lastMove: lastMove() })
    .mockResolvedValue({
      move: null,
      lastMove: lastMove({ oldCopyDeletedAt: Date.now() }),
    });
  machineApi.deleteOldCopy.mockResolvedValue({
    deleted: true,
  });
  await show();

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
  expect(machineApi.deleteOldCopy).not.toHaveBeenCalled();
  fireEvent.click(
    within(confirm).getByRole("button", { name: "Delete old copy" }),
  );

  await waitFor(() => {
    expect(machineApi.deleteOldCopy).toHaveBeenCalledWith(HOST_ID);
  });
  await waitFor(() => {
    expect(
      screen.queryByRole("heading", { name: "Old server copy" }),
    ).toBeNull();
  });
});
