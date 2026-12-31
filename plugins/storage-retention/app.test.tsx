// @vitest-environment jsdom
import {
  act,
  cleanup,
  render,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Toaster, toast } from "sonner";
import { loadPluginApp, renderSlot } from "@get-bb/plugin/bb-only/testing/app";
import { makeHostResponse } from "@get-bb/plugin/testing";
import { z } from "zod";
import { policySchema, Retention } from "./src/contract.js";
import { makeSystemConfig } from "../../apps/app/src/test/fixtures/system-config.js";
import type { State } from "./src/contract.js";
import type { HostStorageListResponse } from "./src/storage-types.js";

afterEach(() => {
  cleanup();
  toast.dismiss();
  vi.restoreAllMocks();
});

const WIRE = "svc.bb--storage-retention.";

async function fixture(subPath = "host_test") {
  let state: State = {
    policy: {
      archiveAfterDays: null,
      coldStoreAfterDays: null,
      deleteAfterDays: null,
      deleteStorageOnArchive: false,
      deleteDevDataOnCheckoutRemoval: false,
    },
    lastRun: null,
  };
  const hosts: HostStorageListResponse["hosts"] = [
    {
      hostId: "host_test",
      scan: { state: "idle" },
      largeFileCleanup: { state: "idle" },
      archivedFileCleanup: { state: "idle" },
      maintenance: { state: "idle" },
      maintenanceJobs: [],
      externalWorktreeRemovals: [],
      report: {
        hostId: "host_test",
        scannedAt: Date.now(),
        disk: null,
        activeThreadBytes: 0,
        archivedThreadBytes: 100,
        orphanBytes: 10,
        leftoverWorktreeBytes: 0,
        threadsWithStorageCount: 1,
        archivedThreadCount: 1,
        orphanCount: 1,
        hiddenThreads: {
          activeCount: 0,
          activeBytes: 0,
          archivedCount: 0,
          archivedBytes: 0,
        },
        archivedFiles: { threadCount: 1, bytes: 100 },
        archivedLargeFiles: { threadCount: 0, fileCount: 0, bytes: 0 },
        largestThreads: [],
        leftoverWorktrees: [],
        projectWorktrees: [],
        externalWorktrees: [],
        developerStorage: {
          path: "/fixture/dev",
          sizeBytes: 20,
          entries: [
            {
              name: "after",
              sizeBytes: 20,
              sourcePath: "/fixture/after",
              sourcePathState: "exists",
              running: true,
              threads: [],
              current: false,
            },
          ],
        },
      },
    },
  ];
  const entryCleanups = new Map<
    string,
    import("./src/storage-types.js").EntryCleanup
  >();
  const reports = vi.fn(async () => ({
    hosts,
    entryCleanups: [...entryCleanups.values()],
  }));
  const configure = vi.fn(async (policy: State["policy"]) => {
    state = { ...state, policy };
    publish([`stream:${WIRE}policy`]);
    return state;
  });
  const remove = vi.fn(
    async (
      _input: z.infer<typeof Retention.members.removeDevInstances.input>,
    ) => ({
      running: [] as string[],
      removedCount: 1,
      removedBytes: 20,
      skippedCount: 0,
      stoppedProcessCount: 1,
    }),
  );
  const network = { droppedNotices: 0 };
  const settle = (
    id: string,
    target: import("./src/storage-types.js").EntryCleanupInput,
    status: import("./src/storage-types.js").EntryCleanupStatus,
  ) => {
    entryCleanups.set(id, { id, target, status });
    if (network.droppedNotices > 0) network.droppedNotices--;
    else setTimeout(() => void slot.emitRealtime(`${WIRE}changed`, null), 0);
  };
  const start = vi.fn(async () => null);
  const removeWorktree = vi.fn(async () => ({ state: "started" as const }));
  const handlers: Record<string, (input: unknown) => unknown> = {
    policy: () => state,
    coldThreads: () => ({
      threads: [],
      hasMore: false,
      totalCount: 0,
      totalBytes: 0,
      movingCount: 0,
      lastStoredAt: null,
    }),
    configure: (input) => configure(policySchema.parse(input)),
    hosts: reports,
    startEntryCleanup: (raw) => {
      const input = Retention.members.startEntryCleanup.input.parse(raw);
      const id = JSON.stringify(input);
      if (input.kind !== "development") throw new Error("Unexpected cleanup");
      entryCleanups.set(id, {
        id,
        target: input,
        status: { state: "running" },
      });
      void remove({
        hostId: input.hostId,
        names: input.names,
        stopRunning: input.stopRunning,
      }).then(
        (result) =>
          settle(id, input, {
            state: "completed",
            result: { kind: "development", ...result },
          }),
        (error: Error) =>
          settle(id, input, { state: "failed", message: error.message }),
      );
      return { id };
    },
    scanHost: async () => {
      await start();
      return hosts[0];
    },
    startClearArchivedFiles: start,
    startClearLargeFiles: start,
    startCleanup: start,
    startRemoveExternalWorktree: removeWorktree,
  };
  const calls: { method: string; input: unknown }[] = [];
  const owner = new AbortController();
  let publish: (tags: readonly string[] | null) => void = () => {};
  const app = await loadPluginApp(() => import("./app"), {
    pluginId: "bb--storage-retention",
    remote: {
      signal: owner.signal,
      async call(id, wire, input) {
        expect(id).toBe("bb--storage-retention");
        expect(wire.startsWith(WIRE)).toBe(true);
        const method = wire.slice(WIRE.length);
        calls.push({ method, input });
        const handler = handlers[method];
        if (!handler) throw Error("Unexpected method " + method);
        return handler(input);
      },
      onInvalidate(_id, listener) {
        publish = listener;
        return () => {
          publish = () => {};
        };
      },
    },
  });
  render(<Toaster />);
  const slot: ReturnType<typeof renderSlot> = renderSlot(
    app.navPanels[0]!,
    { subPath },
    {
      sdk: {
        hosts: {
          list: async () => [
            makeHostResponse({
              id: "host_test",
              name: "Test machine",
              status: "connected",
            }),
          ],
        },
        system: {
          config: async () => makeSystemConfig({ primaryHostId: "host_test" }),
        },
      },
    },
  );
  return {
    slot: { ...slot, rpcCalls: calls },
    invalidate: () => publish([`stream:${WIRE}policy`]),
    configure,
    remove,
    start,
    removeWorktree,
    hosts,
    reports,
    network,
    entryCleanups,
  };
}

it("stops a running development instance only after the user confirms stop and remove", async () => {
  const { slot, remove } = await fixture();
  remove.mockResolvedValueOnce({
    running: ["after"],
    removedCount: 0,
    removedBytes: 0,
    skippedCount: 0,
    stoppedProcessCount: 0,
  });
  const page = within(slot.container);
  fireEvent.click(
    await page.findByRole("button", { name: "Remove instance: after" }),
  );
  const confirmation = await page.findByRole("region", {
    name: "Confirm cleanup",
  });
  expect(remove.mock.calls.map(([input]) => input)).toEqual([
    { hostId: "host_test", names: ["after"], stopRunning: false },
  ]);
  fireEvent.click(
    within(confirmation).getByRole("button", { name: "Stop and remove" }),
  );
  await waitFor(() =>
    expect(remove.mock.calls.map(([input]) => input)).toEqual([
      { hostId: "host_test", names: ["after"], stopRunning: false },
      { hostId: "host_test", names: ["after"], stopRunning: true },
    ]),
  );
});

it("shows cleanup failures as toasts, keeps other actions available, and permits retry", async () => {
  const { slot, start } = await fixture();
  start.mockRejectedValueOnce(new Error("Machine disconnected"));
  const page = within(slot.container);
  fireEvent.click(
    await page.findByRole("button", { name: "Clear archived files" }),
  );
  expect(
    page
      .getByRole("button", { name: "Remove orphans" })
      .hasAttribute("disabled"),
  ).toBe(false);
  let confirmation = page.getByRole("region", { name: "Confirm cleanup" });
  fireEvent.click(
    within(confirmation).getByRole("button", { name: "Clear archived files" }),
  );
  await waitFor(() =>
    expect(
      document.querySelector("[data-sonner-toast]")?.textContent,
    ).toContain("Machine disconnected"),
  );
  expect(page.queryByRole("alert")).toBeNull();
  confirmation = page.getByRole("region", { name: "Confirm cleanup" });
  fireEvent.click(
    within(confirmation).getByRole("button", { name: "Clear archived files" }),
  );
  await waitFor(() =>
    expect(page.queryByRole("region", { name: "Confirm cleanup" })).toBeNull(),
  );
  expect(start).toHaveBeenCalledTimes(2);
});

it("saves switches immediately and rolls failed saves back without a storage scan", async () => {
  const { slot, configure } = await fixture("");
  const page = within(slot.container);
  const toggle = await page.findByRole("switch", {
    name: "Delete thread storage on archive",
  });
  configure.mockRejectedValueOnce(new Error("Save failed"));
  fireEvent.click(toggle);
  await waitFor(() =>
    expect(
      document.querySelector("[data-sonner-toast]")?.textContent,
    ).toContain("Save failed"),
  );
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
  expect(
    slot.rpcCalls.filter((call) => call.method === "configure"),
  ).toHaveLength(2);
  expect(
    slot.rpcCalls.some(
      (call) => call.method === "scanHost" || call.method === "preview",
    ),
  ).toBe(false);
});

it("keeps policy edits independent of slow reports and drops both leases on unmount", async () => {
  const { slot, configure, invalidate, reports, hosts } = await fixture("");
  const toggle = await within(slot.container).findByRole("switch", {
    name: "Delete thread storage on archive",
  });
  let release!: () => void;
  reports.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = () => resolve({ hosts, entryCleanups: [] });
      }),
  );
  await slot.emitRealtime(`${WIRE}changed`, null);
  await waitFor(() => expect(reports).toHaveBeenCalledTimes(2));
  fireEvent.click(toggle);
  await waitFor(() => expect(configure).toHaveBeenCalledOnce());
  await act(async () => release());
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  await waitFor(() =>
    expect(
      slot.rpcCalls.filter((call) => call.method === "policy"),
    ).toHaveLength(2),
  );
  const policy = configure.mock.calls[0]![0];
  await act(async () => {
    await configure({ ...policy, deleteStorageOnArchive: false });
  });
  await waitFor(() =>
    expect(toggle.getAttribute("aria-checked")).toBe("false"),
  );
  expect(reports).toHaveBeenCalledTimes(2);
  const count = slot.rpcCalls.length;
  slot.unmount();
  await slot.emitRealtime(`${WIRE}changed`, null);
  await act(async () => invalidate());
  expect(slot.rpcCalls).toHaveLength(count);
});

it("shows background progress on the action and toasts only completion", async () => {
  const { slot, hosts } = await fixture();
  await within(slot.container).findByRole("button", {
    name: "Clear archived files",
  });
  hosts[0]!.archivedFileCleanup = {
    state: "running",
    clearedThreads: 0,
    clearedBytes: 0,
  };
  await act(async () => {
    await slot.emitRealtime(`${WIRE}changed`, null);
  });
  const button = within(slot.container).getByRole("button", {
    name: "Clear archived files",
  });
  expect(button.getAttribute("aria-busy")).toBe("true");
  expect(button.hasAttribute("disabled")).toBe(true);
  expect(document.querySelector("[data-sonner-toast]")).toBeNull();
  hosts[0]!.archivedFileCleanup = {
    state: "completed",
    clearedThreads: 1,
    clearedBytes: 100,
  };
  await act(async () => {
    await slot.emitRealtime(`${WIRE}changed`, null);
  });
  await waitFor(() =>
    expect(
      document.querySelector("[data-sonner-toast]")?.textContent,
    ).toContain("Archived thread files deleted"),
  );
  expect(
    within(slot.container)
      .queryAllByRole("status")
      .some((node) =>
        node.textContent?.includes("Archived thread files deleted"),
      ),
  ).toBe(false);
});

it("keeps all-machines cleanup busy until the machine jobs complete", async () => {
  const { slot, hosts, start } = await fixture("");
  hosts[0]!.report!.archivedLargeFiles = {
    threadCount: 1,
    fileCount: 2,
    bytes: 2 * 1024 * 1024 * 1024,
  };
  const page = within(slot.container);
  fireEvent.click(
    await page.findByRole("button", { name: "Delete large files" }),
  );
  fireEvent.click(
    within(page.getByRole("region", { name: "Confirm cleanup" })).getByRole(
      "button",
      { name: "Delete large files" },
    ),
  );
  await waitFor(() => expect(start).toHaveBeenCalled());
  expect(document.querySelector("[data-sonner-toast]")).toBeNull();
  hosts[0]!.largeFileCleanup = { state: "running", startedAt: Date.now() };
  await act(async () => {
    await slot.emitRealtime(`${WIRE}changed`, null);
  });
  expect(
    page
      .getByRole("button", { name: "Delete large files" })
      .getAttribute("aria-busy"),
  ).toBe("true");
  expect(document.querySelector("[data-sonner-toast]")).toBeNull();
  hosts[0]!.largeFileCleanup = {
    state: "completed",
    clearedFiles: 2,
    clearedBytes: 2 * 1024 * 1024 * 1024,
  };
  await act(async () => {
    await slot.emitRealtime(`${WIRE}changed`, null);
  });
  await waitFor(() =>
    expect(
      document.querySelector('[data-sonner-toast][data-type="success"]')
        ?.textContent,
    ).toContain("Large archived files deleted"),
  );
  expect(
    page
      .getByRole("button", { name: "Delete large files" })
      .getAttribute("aria-busy"),
  ).toBe("false");
});

it("does not keep cleanup controls locked while the follow-up report is slow", async () => {
  const { slot, reports, hosts } = await fixture();
  const page = within(slot.container);
  fireEvent.click(
    await page.findByRole("button", { name: "Clear archived files" }),
  );
  let finish = () => {};
  reports.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ hosts, entryCleanups: [] });
      }),
  );
  try {
    fireEvent.click(
      within(page.getByRole("region", { name: "Confirm cleanup" })).getByRole(
        "button",
        { name: "Clear archived files" },
      ),
    );
    await waitFor(() =>
      expect(
        page.queryByRole("region", { name: "Confirm cleanup" }),
      ).toBeNull(),
    );
    expect(
      page
        .getByRole("button", { name: "Remove orphans" })
        .hasAttribute("disabled"),
    ).toBe(false);
  } finally {
    await act(async () => finish());
  }
});

it("starts orphan cleanup in the background without locking the page and toasts completion", async () => {
  const { slot, hosts, start } = await fixture();
  const page = within(slot.container);
  fireEvent.click(await page.findByRole("button", { name: "Remove orphans" }));
  fireEvent.click(
    within(page.getByRole("region", { name: "Confirm cleanup" })).getByRole(
      "button",
      { name: "Remove orphans" },
    ),
  );
  await waitFor(() => expect(start).toHaveBeenCalled());
  expect(
    slot.rpcCalls.find((call) => call.method === "startCleanup")?.input,
  ).toEqual({ hostId: "host_test", kind: "orphans" });
  hosts[0]!.maintenanceJobs = [{ state: "running", kind: "orphans" }];
  await act(async () => {
    await slot.emitRealtime(`${WIRE}changed`, null);
  });
  expect(document.querySelector("[data-sonner-toast]")).toBeNull();
  expect(
    page
      .getByRole("button", { name: "Remove orphans" })
      .getAttribute("aria-busy"),
  ).toBe("true");
  expect(
    page
      .getByRole("button", { name: "Remove orphans" })
      .hasAttribute("disabled"),
  ).toBe(true);
  hosts[0]!.maintenanceJobs = [
    {
      state: "completed",
      kind: "orphans",
      message: "Removed 1 orphaned storage folder",
      freedBytes: 10,
    },
  ];
  await act(async () => {
    await slot.emitRealtime(`${WIRE}changed`, null);
  });
  await waitFor(() =>
    expect(
      [...document.querySelectorAll("[data-sonner-toast]")].some((node) =>
        node.textContent?.includes("Removed 1 orphaned"),
      ),
    ).toBe(true),
  );
  expect(
    page
      .getByRole("button", { name: "Remove orphans" })
      .hasAttribute("disabled"),
  ).toBe(false);
});

it("spins the development trash button immediately and only toasts completion", async () => {
  const { slot, remove } = await fixture();
  const completion: {
    resolve: (value: Awaited<ReturnType<typeof remove>>) => void;
  } = { resolve: () => {} };
  remove.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        completion.resolve = resolve;
      }),
  );
  const page = within(slot.container);
  fireEvent.click(
    await page.findByRole("button", { name: "Remove instance: after" }),
  );
  const button = page.getByRole("button", { name: "Remove instance: after" });
  expect(button.getAttribute("aria-busy")).toBe("true");
  expect(button.hasAttribute("disabled")).toBe(true);
  expect(
    button.querySelector('[data-motion="spin"] [data-icon="Spinner"]'),
  ).not.toBeNull();
  expect(document.querySelector("[data-sonner-toast]")).toBeNull();
  fireEvent.click(button);
  await waitFor(() => expect(remove).toHaveBeenCalledTimes(1));
  await act(async () =>
    completion.resolve({
      running: [],
      removedCount: 1,
      removedBytes: 20,
      skippedCount: 0,
      stoppedProcessCount: 0,
    }),
  );
  await waitFor(() =>
    expect(
      document.querySelector("[data-sonner-toast] [data-title]")?.textContent,
    ).toBe("Development data deleted"),
  );
  expect(
    document.querySelector("[data-sonner-toast] [data-description]")
      ?.textContent,
  ).toBe("/fixture/dev/after · 20 B freed");
  expect(document.querySelectorAll("[data-sonner-toast]")).toHaveLength(1);
});

it.each([
  ["orphans", "Orphaned files deleted"],
  ["development", "Development data deleted"],
  ["worktrees", "Leftover worktree cleanup finished"],
] as const)(
  "keeps the %s completion title specific when the running update is missed",
  async (kind, title) => {
    const { slot, hosts } = await fixture();
    await within(slot.container).findByRole("button", {
      name: "Remove orphans",
    });
    hosts[0]!.maintenanceJobs = [
      {
        state: "completed",
        kind,
        message: "Test machine",
        freedBytes: null,
      },
    ];
    await act(async () => {
      await slot.emitRealtime(`${WIRE}changed`, null);
    });
    await waitFor(() =>
      expect(
        document.querySelector("[data-sonner-toast] [data-title]")?.textContent,
      ).toBe(title),
    );
  },
);

it("keeps worktree removal spinning through queued and running states, then toasts completion", async () => {
  const { slot, hosts, removeWorktree } = await fixture();
  const worktreePath = "/fixture/worktrees/heavy";
  hosts[0]!.report!.externalWorktrees = [
    {
      projectId: "proj_test",
      repositoryPath: "/fixture/repo",
      path: worktreePath,
      branch: "heavy",
      locked: false,
      changedFileCount: 0,
      unsavedCommitCount: 0,
      lastActivityAt: null,
      sizeBytes: 4096,
      threads: [],
      lastUsedAt: null,
      origin: "outsideBb",
    },
  ];
  const page = within(slot.container);
  fireEvent.click(
    await page.findByRole("button", { name: "Remove worktree: heavy" }),
  );
  await waitFor(() => expect(removeWorktree).toHaveBeenCalledTimes(1));
  expect(document.querySelector("[data-sonner-toast]")).toBeNull();
  hosts[0]!.externalWorktreeRemovals = [
    { path: worktreePath, state: "queued" },
  ];
  await act(async () => {
    await slot.emitRealtime(`${WIRE}changed`, null);
  });
  const button = page.getByRole("button", { name: "Remove worktree: heavy" });
  expect(button.getAttribute("aria-busy")).toBe("true");
  expect(button.hasAttribute("disabled")).toBe(true);
  expect(document.querySelector("[data-sonner-toast]")).toBeNull();
  hosts[0]!.externalWorktreeRemovals = [
    { path: worktreePath, state: "running" },
  ];
  await act(async () => {
    await slot.emitRealtime(`${WIRE}changed`, null);
  });
  hosts[0]!.report!.externalWorktrees = [];
  hosts[0]!.externalWorktreeRemovals = [
    { path: worktreePath, state: "completed", removedBytes: 4096 },
  ];
  await act(async () => {
    await slot.emitRealtime(`${WIRE}changed`, null);
  });
  await waitFor(() =>
    expect(
      document.querySelector("[data-sonner-toast] [data-title]")?.textContent,
    ).toBe("Worktree removed"),
  );
  expect(document.querySelectorAll("[data-sonner-toast]")).toHaveLength(1);
  expect(
    document.querySelector("[data-sonner-toast] [data-description]")
      ?.textContent,
  ).toBe(`${worktreePath} · 4 KB freed`);
});

it("shows scan progress immediately and waits for the updated report before toasting", async () => {
  const { slot, hosts, start } = await fixture();
  let finish = () => {};
  start.mockImplementationOnce(
    () =>
      new Promise<null>((resolve) => {
        finish = () => resolve(null);
      }),
  );
  const page = within(slot.container);
  fireEvent.click(await page.findByRole("button", { name: "Rescan machine" }));
  const button = page.getByRole("button", { name: "Scanning…" });
  expect(button.hasAttribute("disabled")).toBe(true);
  expect(button.querySelector('[data-motion="spin"]')).not.toBeNull();
  expect(document.querySelector("[data-sonner-toast]")).toBeNull();
  hosts[0]!.scan = { state: "scanning", startedAt: Date.now() };
  await waitFor(() => expect(start).toHaveBeenCalledOnce());
  await act(async () => finish());
  expect(
    page.getByRole("button", { name: "Scanning…" }).hasAttribute("disabled"),
  ).toBe(true);
  expect(document.querySelector("[data-sonner-toast]")).toBeNull();
  hosts[0]!.scan = { state: "idle" };
  hosts[0]!.report!.scannedAt += 1000;
  await act(async () => {
    await slot.emitRealtime(`${WIRE}changed`, null);
  });
  await waitFor(() =>
    expect(
      document.querySelector("[data-sonner-toast] [data-title]")?.textContent,
    ).toBe("Storage scan completed"),
  );
  expect(
    page
      .getByRole("button", { name: "Rescan machine" })
      .hasAttribute("disabled"),
  ).toBe(false);
});

it("aggregates background completions across cleanup types while keeping failures separate", async () => {
  const { slot, hosts } = await fixture();
  await within(slot.container).findByRole("button", {
    name: "Clear archived files",
  });
  hosts[0]!.archivedFileCleanup = {
    state: "completed",
    clearedThreads: 1,
    clearedBytes: 100,
  };
  hosts[0]!.largeFileCleanup = {
    state: "completed",
    clearedFiles: 2,
    clearedBytes: 200,
  };
  hosts[0]!.externalWorktreeRemovals = [
    { path: "/fixture/worktree", state: "completed", removedBytes: 300 },
  ];
  hosts[0]!.maintenanceJobs = [
    { kind: "orphans", state: "failed", message: "Machine disconnected" },
  ];
  await act(async () => {
    await slot.emitRealtime(`${WIRE}changed`, null);
  });
  await waitFor(() =>
    expect(
      document.querySelector('[data-sonner-toast][data-type="success"]')
        ?.textContent,
    ).toContain("3 storage actions completed"),
  );
  expect(
    document.querySelector('[data-sonner-toast][data-type="success"]')
      ?.textContent,
  ).toContain("600 B freed");
  expect(
    document.querySelectorAll('[data-sonner-toast][data-type="success"]'),
  ).toHaveLength(1);
  expect(
    document.querySelector('[data-sonner-toast][data-type="error"]')
      ?.textContent,
  ).toContain("Machine disconnected");
  await act(async () => {
    await slot.emitRealtime(`${WIRE}changed`, null);
  });
  expect(
    document.querySelector('[data-sonner-toast][data-type="success"]')
      ?.textContent,
  ).toContain("3 storage actions completed");
});

it("finishes a row cleanup whose completion notice was lost while the connection was down", async () => {
  const { slot, remove, reports, network } = await fixture();
  let finish = () => {};
  remove.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () =>
          resolve({
            running: [],
            removedCount: 1,
            removedBytes: 20,
            skippedCount: 0,
            stoppedProcessCount: 0,
          });
      }),
  );
  network.droppedNotices = 1;
  const page = within(slot.container);
  await page.findByRole("button", { name: "Remove instance: after" });
  const loads = reports.mock.calls.length;
  fireEvent.click(page.getByRole("button", { name: "Remove instance: after" }));
  await waitFor(() => expect(reports.mock.calls.length).toBe(loads + 1));
  await act(async () => finish());
  await waitFor(() => expect(network.droppedNotices).toBe(0));
  expect(
    document.querySelector('[data-sonner-toast][data-type="success"]'),
  ).toBeNull();
  await slot.setRealtimeConnectionState("reconnecting");
  await slot.setRealtimeConnectionState("connected");
  await waitFor(
    () =>
      expect(
        document.querySelector('[data-sonner-toast][data-type="success"]')
          ?.textContent,
      ).toContain("Development data deleted"),
    { timeout: 3000 },
  );
  expect(
    document.querySelector('[data-sonner-toast][data-type="error"]'),
  ).toBeNull();
});

it("shows a row cleanup started before the page loaded as busy", async () => {
  const { slot, entryCleanups } = await fixture();
  entryCleanups.set("cleanup_1", {
    id: "cleanup_1",
    target: {
      kind: "development",
      hostId: "host_test",
      names: ["after"],
      stopRunning: false,
    },
    status: { state: "running" },
  });
  await slot.emitRealtime(`${WIRE}changed`, null);
  await waitFor(() =>
    expect(
      within(slot.container)
        .getByRole("button", { name: "Remove instance: after" })
        .getAttribute("aria-busy"),
    ).toBe("true"),
  );
});

it("does not toast scans that BB ran in the background", async () => {
  const { slot, hosts, reports } = await fixture();
  const page = within(slot.container);
  await page.findByRole("button", { name: "Rescan machine" });
  hosts[0]!.scan = { state: "scanning", startedAt: Date.now() };
  await act(async () => {
    await slot.emitRealtime(`${WIRE}changed`, null);
  });
  await page.findByRole("button", { name: "Scanning…" });
  const calls = reports.mock.calls.length;
  hosts[0]!.scan = { state: "idle" };
  hosts[0]!.report!.scannedAt += 1000;
  await act(async () => {
    await slot.emitRealtime(`${WIRE}changed`, null);
  });
  await page.findByRole("button", { name: "Rescan machine" });
  expect(reports.mock.calls.length).toBeGreaterThan(calls);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 100));
  });
  expect(document.querySelector("[data-sonner-toast]")).toBeNull();
});

it("omits freed space from a combined toast when one completion has no size", async () => {
  const { slot, hosts } = await fixture();
  await within(slot.container).findByRole("button", { name: "Rescan machine" });
  hosts[0]!.maintenanceJobs = [
    {
      kind: "externalWorktrees",
      state: "completed",
      message: "Removed 4 worktrees created outside BB; 2 kept",
      freedBytes: null,
    },
  ];
  hosts[0]!.externalWorktreeRemovals = [
    { path: "/fixture/worktree", state: "completed", removedBytes: 0 },
  ];
  await act(async () => {
    await slot.emitRealtime(`${WIRE}changed`, null);
  });
  await waitFor(() =>
    expect(
      document.querySelector('[data-sonner-toast][data-type="success"]')
        ?.textContent,
    ).toContain("2 storage actions completed"),
  );
  expect(
    document.querySelector('[data-sonner-toast][data-type="success"]')
      ?.textContent,
  ).not.toContain("freed");
});

it("disables single worktree removal while a bulk worktree removal runs", async () => {
  const { slot, hosts } = await fixture();
  hosts[0]!.report!.externalWorktrees = [
    {
      projectId: "proj_test",
      repositoryPath: "/fixture/repo",
      path: "/fixture/worktrees/heavy",
      branch: "heavy",
      locked: false,
      changedFileCount: 0,
      unsavedCommitCount: 0,
      lastActivityAt: null,
      sizeBytes: 4096,
      threads: [],
      lastUsedAt: null,
      origin: "outsideBb",
    },
  ];
  hosts[0]!.maintenanceJobs = [{ kind: "externalWorktrees", state: "running" }];
  const button = await within(slot.container).findByRole("button", {
    name: "Remove worktree: heavy",
  });
  expect(button.hasAttribute("disabled")).toBe(true);
});

it("bulk-removes worktrees unused for the chosen period in one confirmation, optionally keeping ones with changes", async () => {
  const { slot, hosts, start } = await fixture();
  const day = 86_400_000;
  const worktree = (name: string, ageDays: number, changed: number) => ({
    projectId: "proj_test",
    repositoryPath: "/fixture/repo",
    path: `/fixture/worktrees/${name}`,
    branch: name,
    locked: false,
    changedFileCount: changed,
    unsavedCommitCount: 0,
    lastActivityAt: null,
    sizeBytes: 1024,
    threads: [],
    lastUsedAt: Date.now() - ageDays * day,
    origin: "outsideBb" as const,
  });
  hosts[0]!.report!.externalWorktrees = [
    worktree("stale-clean", 40, 0),
    worktree("stale-dirty", 20, 3),
    worktree("fresh", 1, 0),
  ];
  const page = within(slot.container);
  fireEvent.click(
    await page.findByRole("button", { name: "Remove worktrees" }),
  );
  let confirmation = await page.findByRole("region", {
    name: "Confirm cleanup",
  });
  expect(confirmation.textContent).toContain(
    "Remove 2 worktrees not used in 1 week",
  );
  fireEvent.click(
    within(confirmation).getByRole("button", {
      name: "Keep the 1 with changes",
    }),
  );
  await waitFor(() =>
    expect(start).toHaveBeenLastCalledWith({
      hostId: "host_test",
      kind: "externalWorktrees",
      paths: ["/fixture/worktrees/stale-clean"],
      force: false,
    }),
  );
  fireEvent.click(page.getByRole("button", { name: "Remove worktrees" }));
  confirmation = await page.findByRole("region", { name: "Confirm cleanup" });
  fireEvent.click(
    within(confirmation).getByRole("button", { name: "Remove all 2" }),
  );
  await waitFor(() =>
    expect(start).toHaveBeenLastCalledWith({
      hostId: "host_test",
      kind: "externalWorktrees",
      paths: [
        "/fixture/worktrees/stale-clean",
        "/fixture/worktrees/stale-dirty",
      ],
      force: true,
    }),
  );
});

it("removes a whole development group from one confirmation", async () => {
  const { slot, hosts, remove } = await fixture();
  const storage = hosts[0]!.report!.developerStorage!;
  const template = storage.entries[0]!;
  storage.entries = ["one", "two"].map((name) => ({
    ...template,
    name,
    running: false,
    threads: [{ threadId: `thr_${name}`, title: name, archived: true }],
  }));
  remove.mockResolvedValue({
    running: [],
    removedCount: 2,
    removedBytes: 40,
    skippedCount: 0,
    stoppedProcessCount: 0,
  });
  const page = within(slot.container);
  fireEvent.click(
    await page.findByRole("button", { name: "Remove all archived threads" }),
  );
  const confirmation = await page.findByRole("region", {
    name: "Confirm cleanup",
  });
  fireEvent.click(
    within(confirmation).getByRole("button", { name: "Remove instances" }),
  );
  await waitFor(() =>
    expect(remove).toHaveBeenCalledWith({
      hostId: "host_test",
      names: ["one", "two"],
      stopRunning: true,
    }),
  );
});
