import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { createStore } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BbHttpError } from "@bb/sdk/browser";
import {
  defaultUiPreferences,
  type UiPreferenceKey,
  type UiPreferenceValue,
} from "@bb/domain";
import type { UiPreferencesResponse } from "@bb/server-contract";
import { invalidateUiPreferences } from "@/hooks/cache-owners/system-cache-effects";
import { uiPreferencesQueryOptions } from "@/hooks/queries/system-queries";
import {
  createSyncedPreferenceAtom,
  syncedPreferenceKnownAtom,
} from "./synced-preference-atom";
import {
  hasPendingUiPreferenceWrite,
  reconcileUiPreferences,
  resetUiPreferencesSyncForTest,
  startUiPreferencesSync,
  waitForUiPreferenceWrites,
} from "./ui-preferences-sync";

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  set: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/lib/sdk", async () => {
  const actual = await import("@bb/sdk/browser");
  return {
    BbHttpError: actual.BbHttpError,
    sdk: {
      system: {
        uiPreferences: {
          list: mocks.list,
          set: mocks.set,
        },
      },
    },
  };
});

vi.mock("@/components/ui/app-toast", () => ({
  appToast: { error: mocks.toastError },
}));

function serverResponse(
  overrides: Partial<{
    [Key in UiPreferenceKey]: {
      revision: number;
      value: UiPreferenceValue<Key>;
    };
  }> = {},
): UiPreferencesResponse {
  const preferences = Object.fromEntries(
    Object.entries(defaultUiPreferences).map(([key, value]) => [
      key,
      { revision: 0, value },
    ]),
  ) as UiPreferencesResponse["preferences"];
  return { preferences: { ...preferences, ...overrides } };
}

function setCachedUiPreferences(
  client: QueryClient,
  response: UiPreferencesResponse,
): void {
  client.setQueryData(uiPreferencesQueryOptions().queryKey, response);
}
function getCachedUiPreferences(
  client: QueryClient,
): UiPreferencesResponse | undefined {
  return client.getQueryData(uiPreferencesQueryOptions().queryKey);
}

function responseWithout(key: UiPreferenceKey): UiPreferencesResponse {
  const response = serverResponse();
  response.preferences = Object.fromEntries(
    Object.entries(response.preferences).filter(([entry]) => entry !== key),
  ) as UiPreferencesResponse["preferences"];
  return response;
}

function conflict(currentRevision: number): BbHttpError {
  return new BbHttpError({
    body: { code: "ui_preference_conflict", details: { currentRevision } },
    code: "ui_preference_conflict",
    message: "UI preference changed on another client",
    status: 409,
  });
}

interface SetInput {
  expectedRevision: number;
  key: string;
  value: unknown;
}

interface SetResult {
  key: string;
  revision: number;
  value: unknown;
}

function acceptWrite(input: SetInput): SetResult {
  return {
    key: input.key,
    revision: input.expectedRevision + 1,
    value: input.value,
  };
}

function holdNextWrite(result?: SetResult): () => void {
  let release: (() => void) | null = null;
  mocks.set.mockImplementationOnce(
    (input: SetInput) =>
      new Promise((resolve) => {
        release = () => resolve(result ?? acceptWrite(input));
      }),
  );
  return () => {
    if (release === null) throw new Error("no write is being held");
    release();
  };
}

function createHarness() {
  const queryClient = new QueryClient();
  const store = createStore();
  const modeAtom = createSyncedPreferenceAtom("sidebar.organizationMode");
  const orderAtom = createSyncedPreferenceAtom("sidebar.sectionOrder");
  const hiddenFooterAtom = createSyncedPreferenceAtom(
    "sidebar.hiddenFooterItems",
  );
  return { hiddenFooterAtom, modeAtom, orderAtom, queryClient, store };
}

function startSyncedHarness(cached?: UiPreferencesResponse) {
  const harness = createHarness();
  const { queryClient, store } = harness;
  startUiPreferencesSync({ queryClient, store });
  if (cached !== undefined) setCachedUiPreferences(harness.queryClient, cached);
  return harness;
}

describe("ui preferences sync", () => {
  beforeEach(() => {
    mocks.list.mockReset();
    mocks.set.mockReset();
    mocks.toastError.mockReset();
    mocks.set.mockImplementation(async (input: SetInput) => acceptWrite(input));
  });

  afterEach(() => {
    resetUiPreferencesSyncForTest();
  });

  it("hydrates a preference whose module loads after sync starts", () => {
    const queryClient = new QueryClient();
    const store = createStore();
    setCachedUiPreferences(
      queryClient,
      serverResponse({
        "infoPanel.collapsedSections": { revision: 3, value: ["commits"] },
      }),
    );
    startUiPreferencesSync({ queryClient, store });

    const collapsedSectionsAtom = createSyncedPreferenceAtom(
      "infoPanel.collapsedSections",
    );

    expect(store.get(collapsedSectionsAtom)).toEqual(["commits"]);
  });

  it("starts from the last known value and remembers each value the server sends", () => {
    const queryClient = new QueryClient();
    const store = createStore();
    startUiPreferencesSync({ queryClient, store });
    const remembered: string[] = [];
    const providerAtom = createSyncedPreferenceAtom(
      "sidebar.navigationProvider",
      {
        read: () => "navigation/top-list",
        write: (value) => remembered.push(value),
      },
    );

    expect(store.get(providerAtom)).toBe("navigation/top-list");

    reconcileUiPreferences(
      serverResponse({
        "sidebar.navigationProvider": { revision: 2, value: "navigation/rail" },
      }),
    );

    expect(store.get(providerAtom)).toBe("navigation/rail");
    expect(remembered).toEqual(["navigation/rail"]);
  });

  it("marks a preference known and remembers it when the server answers with the value it already has", () => {
    const queryClient = new QueryClient();
    const store = createStore();
    startUiPreferencesSync({ queryClient, store });
    const remembered: boolean[] = [];
    let stored: boolean | null = null;
    const pinnedAtom = createSyncedPreferenceAtom("threadContextCard.pinned", {
      read: () => stored,
      write: (value) => {
        remembered.push(value);
        stored = value;
      },
    });
    const knownAtom = syncedPreferenceKnownAtom("threadContextCard.pinned");
    expect(store.get(knownAtom)).toBe(false);

    reconcileUiPreferences(serverResponse());

    expect(store.get(pinnedAtom)).toBe(true);
    expect(store.get(knownAtom)).toBe(true);
    expect(remembered).toEqual([true]);
    expect(createStore().get(knownAtom)).toBe(true);
  });

  it("moves a device-only pick to the server when the server is still at its default, and drops it otherwise", async () => {
    const queryClient = new QueryClient();
    const store = createStore();
    startUiPreferencesSync({ queryClient, store });
    let deviceA: string | null = "image-diff/lfs-images";
    const diffAtom = createSyncedPreferenceAtom("diff.provider", undefined, {
      read: () => deviceA,
      clear: () => {
        deviceA = null;
      },
    });
    expect(store.get(diffAtom)).toBe("image-diff/lfs-images");

    const atDefault = serverResponse();
    setCachedUiPreferences(queryClient, atDefault);
    reconcileUiPreferences(atDefault);
    await waitForUiPreferenceWrites();

    expect(mocks.set).toHaveBeenCalledWith({
      expectedRevision: 0,
      key: "diff.provider",
      value: "image-diff/lfs-images",
    });
    expect(deviceA).toBeNull();
    expect(store.get(diffAtom)).toBe("image-diff/lfs-images");

    resetUiPreferencesSyncForTest();
    mocks.set.mockClear();
    const otherClient = new QueryClient();
    const otherStore = createStore();
    startUiPreferencesSync({ queryClient: otherClient, store: otherStore });
    let deviceB: string | null = "__builtin__";
    const diffAtomB = createSyncedPreferenceAtom("diff.provider", undefined, {
      read: () => deviceB,
      clear: () => {
        deviceB = null;
      },
    });
    const picked = serverResponse({
      "diff.provider": { revision: 1, value: "image-diff/lfs-images" },
    });
    setCachedUiPreferences(otherClient, picked);
    reconcileUiPreferences(picked);
    await waitForUiPreferenceWrites();

    expect(mocks.set).not.toHaveBeenCalled();
    expect(deviceB).toBeNull();
    expect(otherStore.get(diffAtomB)).toBe("image-diff/lfs-images");
  });

  it("keeps another device's pick when it lands between this device's read and its migration write", async () => {
    const queryClient = new QueryClient();
    const store = createStore();
    startUiPreferencesSync({ queryClient, store });
    let legacy: Record<string, string> | null = { md: "wikilinks/editor" };
    const openerAtom = createSyncedPreferenceAtom(
      "fileOpener.byExtension",
      undefined,
      {
        read: () => legacy,
        clear: () => {
          legacy = null;
        },
      },
    );
    const otherDevice = { pdf: "__builtin__" };
    mocks.set.mockRejectedValueOnce(conflict(1));
    mocks.list.mockResolvedValue(
      serverResponse({
        "fileOpener.byExtension": { revision: 1, value: otherDevice },
      }),
    );
    const atDefault = serverResponse();
    setCachedUiPreferences(queryClient, atDefault);
    reconcileUiPreferences(atDefault);
    await waitForUiPreferenceWrites();

    expect(mocks.set).toHaveBeenCalledTimes(1);
    expect(store.get(openerAtom)).toEqual(otherDevice);
  });

  it("retains a local section order when the initial cache lacks its entry", () => {
    const { orderAtom, queryClient, store } = createHarness();
    const localOrder = ["threads", "projects", "pinned"];
    store.set(orderAtom, localOrder);
    setCachedUiPreferences(
      queryClient,
      responseWithout("sidebar.sectionOrder"),
    );

    startUiPreferencesSync({ queryClient, store });

    expect(store.get(orderAtom)).toEqual(localOrder);
    expect(mocks.set).not.toHaveBeenCalled();
  });

  it("keeps edits local without an error notification when the server lacks the entry", async () => {
    const { orderAtom, store } = startSyncedHarness(
      responseWithout("sidebar.sectionOrder"),
    );

    store.set(orderAtom, ["threads"]);
    await waitForUiPreferenceWrites();

    expect(store.get(orderAtom)).toEqual(["threads"]);
    expect(mocks.set).not.toHaveBeenCalled();
    expect(mocks.toastError).not.toHaveBeenCalled();
    expect(hasPendingUiPreferenceWrite("sidebar.sectionOrder")).toBe(false);
  });

  it("records an acknowledged write after its cached entry disappears", async () => {
    const { orderAtom, queryClient, store } =
      startSyncedHarness(serverResponse());
    mocks.set.mockImplementationOnce(async (input: SetInput) => {
      setCachedUiPreferences(
        queryClient,
        responseWithout("sidebar.sectionOrder"),
      );
      return { key: input.key, revision: 1, value: input.value };
    });

    store.set(orderAtom, ["threads"]);
    await waitForUiPreferenceWrites();

    store.set(orderAtom, ["projects"]);
    await waitForUiPreferenceWrites();
    expect(mocks.set).toHaveBeenLastCalledWith({
      expectedRevision: 1,
      key: "sidebar.sectionOrder",
      value: ["projects"],
    });
    expect(mocks.toastError).not.toHaveBeenCalled();
    expect(store.get(orderAtom)).toEqual(["projects"]);
  });

  it("keeps writes local when no sync context has started", () => {
    const { modeAtom, store } = createHarness();
    store.set(modeAtom, "machine");
    expect(store.get(modeAtom)).toBe("machine");
    expect(mocks.set).not.toHaveBeenCalled();
    expect(hasPendingUiPreferenceWrite("sidebar.organizationMode")).toBe(false);
  });

  it("adopts the server value over local state once it has a revision", () => {
    const { modeAtom, queryClient, store } = createHarness();
    store.set(modeAtom, "chronological");
    startUiPreferencesSync({ queryClient, store });
    reconcileUiPreferences(
      serverResponse({
        "sidebar.organizationMode": { revision: 2, value: "machine" },
      }),
    );
    expect(store.get(modeAtom)).toBe("machine");
    expect(mocks.set).not.toHaveBeenCalled();
  });

  it("persists an explicit choice of the current default", async () => {
    const { modeAtom, store } = startSyncedHarness(serverResponse());
    store.set(modeAtom, "chronological");
    await waitForUiPreferenceWrites();
    expect(mocks.set).toHaveBeenCalledWith({
      expectedRevision: 0,
      key: "sidebar.organizationMode",
      value: "chronological",
    });
  });

  it("writes with the cached revision and uses the saved revision for subsequent writes", async () => {
    const { orderAtom, store } = startSyncedHarness(
      serverResponse({
        "sidebar.sectionOrder": {
          revision: 3,
          value: ["pinned", "projects", "threads"],
        },
      }),
    );
    store.set(orderAtom, ["threads", "pinned", "projects"]);
    expect(hasPendingUiPreferenceWrite("sidebar.sectionOrder")).toBe(true);
    await waitForUiPreferenceWrites();
    expect(mocks.set).toHaveBeenCalledWith({
      expectedRevision: 3,
      key: "sidebar.sectionOrder",
      value: ["threads", "pinned", "projects"],
    });
    store.set(orderAtom, ["projects"]);
    await waitForUiPreferenceWrites();
    expect(mocks.set).toHaveBeenLastCalledWith({
      expectedRevision: 4,
      key: "sidebar.sectionOrder",
      value: ["projects"],
    });
    expect(mocks.list).not.toHaveBeenCalled();
  });

  it("keeps an acknowledged choice and its revision when refreshing fails", async () => {
    const { modeAtom, queryClient, store } = createHarness();
    mocks.list.mockResolvedValueOnce(serverResponse());
    const observer = new QueryObserver(queryClient, {
      ...uiPreferencesQueryOptions(),
      retry: false,
    });
    const stop = observer.subscribe(() => {});
    try {
      await vi.waitFor(() =>
        expect(observer.getCurrentResult().isSuccess).toBe(true),
      );
      startUiPreferencesSync({ queryClient, store });
      mocks.list.mockRejectedValue(new Error("offline"));
      store.set(modeAtom, "machine");
      await waitForUiPreferenceWrites();
      reconcileUiPreferences(serverResponse());
      expect(store.get(modeAtom)).toBe("machine");
      store.set(modeAtom, "project");
      await waitForUiPreferenceWrites();
      expect(mocks.set).toHaveBeenLastCalledWith({
        expectedRevision: 1,
        key: "sidebar.organizationMode",
        value: "project",
      });
      expect(mocks.toastError).not.toHaveBeenCalled();
    } finally {
      stop();
    }
  });

  it("fetches the current revision when nothing is cached", async () => {
    const { modeAtom, store } = startSyncedHarness();
    mocks.list.mockResolvedValueOnce(
      serverResponse({
        "sidebar.organizationMode": { revision: 5, value: "project" },
      }),
    );
    store.set(modeAtom, "machine");
    await waitForUiPreferenceWrites();
    expect(mocks.list).toHaveBeenCalledTimes(1);
    expect(mocks.set).toHaveBeenCalledWith({
      expectedRevision: 5,
      key: "sidebar.organizationMode",
      value: "machine",
    });
  });

  it("retries a plain value write with the fresh revision after a conflict", async () => {
    const { modeAtom, store } = startSyncedHarness(
      serverResponse({
        "sidebar.organizationMode": { revision: 1, value: "project" },
      }),
    );
    mocks.set.mockRejectedValueOnce(conflict(4));
    mocks.list.mockResolvedValueOnce(
      serverResponse({
        "sidebar.organizationMode": { revision: 4, value: "chronological" },
      }),
    );
    store.set(modeAtom, "machine");
    await waitForUiPreferenceWrites();
    expect(mocks.set).toHaveBeenLastCalledWith({
      expectedRevision: 4,
      key: "sidebar.organizationMode",
      value: "machine",
    });
    expect(store.get(modeAtom)).toBe("machine");
  });

  it("adopts the server value when the retry also conflicts", async () => {
    const { modeAtom, store } = startSyncedHarness(
      serverResponse({
        "sidebar.organizationMode": { revision: 1, value: "project" },
      }),
    );
    mocks.set
      .mockRejectedValueOnce(conflict(2))
      .mockRejectedValueOnce(conflict(3));
    mocks.list
      .mockResolvedValueOnce(
        serverResponse({
          "sidebar.organizationMode": { revision: 2, value: "chronological" },
        }),
      )
      .mockResolvedValueOnce(
        serverResponse({
          "sidebar.organizationMode": { revision: 3, value: "project" },
        }),
      );
    store.set(modeAtom, "machine");
    await waitForUiPreferenceWrites();
    expect(mocks.set).toHaveBeenCalledTimes(2);
    expect(store.get(modeAtom)).toBe("project");
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it("coalesces writes issued while one is in flight and skips reconcile meanwhile", async () => {
    const { modeAtom, store } = startSyncedHarness(
      serverResponse({
        "sidebar.organizationMode": { revision: 1, value: "project" },
      }),
    );
    const releaseFirst = holdNextWrite();
    store.set(modeAtom, "machine");
    store.set(modeAtom, "project");
    store.set(modeAtom, "chronological");
    reconcileUiPreferences(
      serverResponse({
        "sidebar.organizationMode": { revision: 9, value: "project" },
      }),
    );
    expect(store.get(modeAtom)).toBe("chronological");
    await vi.waitFor(() => expect(mocks.set).toHaveBeenCalledTimes(1));
    releaseFirst();
    await waitForUiPreferenceWrites();
    expect(mocks.set).toHaveBeenCalledTimes(2);
    expect(mocks.set).toHaveBeenLastCalledWith({
      expectedRevision: 2,
      key: "sidebar.organizationMode",
      value: "chronological",
    });
    expect(store.get(modeAtom)).toBe("chronological");
  });

  it("composes functional updates queued behind an in-flight write into one request", async () => {
    const { hiddenFooterAtom, store } = startSyncedHarness(
      serverResponse({
        "sidebar.hiddenFooterItems": { revision: 1, value: [] },
      }),
    );
    store.set(hiddenFooterAtom, (current) => [...current, "prj_a"]);
    store.set(hiddenFooterAtom, (current) => [...current, "prj_b"]);
    store.set(hiddenFooterAtom, (current) =>
      current.filter((id) => id !== "prj_a"),
    );
    expect(store.get(hiddenFooterAtom)).toEqual(["prj_b"]);
    await waitForUiPreferenceWrites();
    expect(mocks.set).toHaveBeenCalledTimes(2);
    expect(mocks.set).toHaveBeenNthCalledWith(1, {
      expectedRevision: 1,
      key: "sidebar.hiddenFooterItems",
      value: ["prj_a"],
    });
    expect(mocks.set).toHaveBeenNthCalledWith(2, {
      expectedRevision: 2,
      key: "sidebar.hiddenFooterItems",
      value: ["prj_b"],
    });
    expect(store.get(hiddenFooterAtom)).toEqual(["prj_b"]);
  });

  it("skips a write whose value already matches the server", async () => {
    const { modeAtom, store } = startSyncedHarness(
      serverResponse({
        "sidebar.organizationMode": { revision: 1, value: "machine" },
      }),
    );
    store.set(modeAtom, "machine");
    await waitForUiPreferenceWrites();
    expect(mocks.set).not.toHaveBeenCalled();
  });

  it("toasts once for failed UI preference writes and invalidates the query", async () => {
    const { modeAtom, queryClient, store } = startSyncedHarness(
      serverResponse({
        "sidebar.organizationMode": { revision: 1, value: "project" },
      }),
    );
    const collapsedSectionsAtom = createSyncedPreferenceAtom(
      "infoPanel.collapsedSections",
    );
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    mocks.set.mockRejectedValueOnce(new Error("offline"));
    store.set(collapsedSectionsAtom, ["commits"]);
    await waitForUiPreferenceWrites();
    mocks.set.mockRejectedValueOnce(new Error("offline"));
    store.set(modeAtom, "chronological");
    await waitForUiPreferenceWrites();
    expect(mocks.toastError).toHaveBeenCalledTimes(1);
    expect(mocks.toastError).toHaveBeenCalledWith(
      "Couldn’t sync UI preferences",
      {
        description: "offline",
      },
    );
    expect(invalidate).toHaveBeenCalledTimes(2);
    expect(store.get(collapsedSectionsAtom)).toEqual(["commits"]);
    expect(store.get(modeAtom)).toBe("chronological");
  });

  it("describes a failed UI preference write by the server's reason, not its HTTP status", async () => {
    const { modeAtom, store } = startSyncedHarness(
      serverResponse({
        "sidebar.organizationMode": { revision: 1, value: "project" },
      }),
    );
    mocks.set.mockRejectedValueOnce(
      new BbHttpError({
        status: 500,
        code: "internal_error",
        message: "Database is locked",
        body: { code: "internal_error", message: "Database is locked" },
      }),
    );
    store.set(modeAtom, "chronological");
    await waitForUiPreferenceWrites();
    expect(mocks.toastError).toHaveBeenCalledWith(
      "Couldn’t sync UI preferences",
      { description: "Database is locked" },
    );
  });

  it("says the server is unreachable when a UI preference write cannot connect", async () => {
    const { modeAtom, store } = startSyncedHarness(
      serverResponse({
        "sidebar.organizationMode": { revision: 1, value: "project" },
      }),
    );
    mocks.set.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    store.set(modeAtom, "chronological");
    await waitForUiPreferenceWrites();
    expect(mocks.toastError).toHaveBeenCalledWith(
      "Couldn’t sync UI preferences",
      {
        description:
          "Could not reach the server. Check that it is running and try again.",
      },
    );
  });

  it("does not let a delayed write response roll back a newer cached revision", async () => {
    const { modeAtom, queryClient, store } = startSyncedHarness(
      serverResponse({
        "sidebar.organizationMode": { revision: 1, value: "project" },
      }),
    );
    const release = holdNextWrite();
    store.set(modeAtom, "machine");
    await vi.waitFor(() => expect(mocks.set).toHaveBeenCalledTimes(1));
    const newer = serverResponse({
      "sidebar.organizationMode": { revision: 3, value: "chronological" },
    });
    setCachedUiPreferences(queryClient, newer);
    reconcileUiPreferences(newer);
    expect(store.get(modeAtom)).toBe("machine");
    release();
    await waitForUiPreferenceWrites();
    expect(
      getCachedUiPreferences(queryClient)?.preferences[
        "sidebar.organizationMode"
      ],
    ).toEqual({ revision: 3, value: "chronological" });
    expect(store.get(modeAtom)).toBe("chronological");
  });

  it("re-applies every queued functional update when their write conflicts", async () => {
    const { hiddenFooterAtom, store } = startSyncedHarness(
      serverResponse({
        "sidebar.hiddenFooterItems": { revision: 1, value: [] },
      }),
    );
    const releaseFirst = holdNextWrite({
      key: "sidebar.hiddenFooterItems",
      revision: 2,
      value: ["prj_a"],
    });
    mocks.set.mockRejectedValueOnce(conflict(3));
    mocks.list.mockResolvedValueOnce(
      serverResponse({
        "sidebar.hiddenFooterItems": {
          revision: 3,
          value: ["prj_a", "remote"],
        },
      }),
    );
    store.set(hiddenFooterAtom, (current) => [...current, "prj_a"]);
    await vi.waitFor(() => expect(mocks.set).toHaveBeenCalledTimes(1));
    store.set(hiddenFooterAtom, (current) => [...current, "prj_b"]);
    store.set(hiddenFooterAtom, (current) => [...current, "prj_c"]);
    releaseFirst();
    await waitForUiPreferenceWrites();
    expect(mocks.set).toHaveBeenCalledTimes(3);
    expect(mocks.set).toHaveBeenNthCalledWith(2, {
      expectedRevision: 2,
      key: "sidebar.hiddenFooterItems",
      value: ["prj_a", "prj_b", "prj_c"],
    });
    expect(mocks.set).toHaveBeenNthCalledWith(3, {
      expectedRevision: 3,
      key: "sidebar.hiddenFooterItems",
      value: ["prj_a", "remote", "prj_b", "prj_c"],
    });
    expect(store.get(hiddenFooterAtom)).toEqual([
      "prj_a",
      "remote",
      "prj_b",
      "prj_c",
    ]);
  });

  it("evaluates a functional update against the server value when local state is stale", async () => {
    const { hiddenFooterAtom, queryClient, store } = createHarness();
    store.set(hiddenFooterAtom, ["stale_local"]);
    startUiPreferencesSync({ queryClient, store });
    mocks.list.mockResolvedValueOnce(
      serverResponse({
        "sidebar.hiddenFooterItems": { revision: 4, value: ["remote"] },
      }),
    );
    store.set(hiddenFooterAtom, (current) => [...current, "prj_a"]);
    expect(store.get(hiddenFooterAtom)).toEqual(["stale_local", "prj_a"]);
    await waitForUiPreferenceWrites();
    expect(mocks.set).toHaveBeenCalledWith({
      expectedRevision: 4,
      key: "sidebar.hiddenFooterItems",
      value: ["remote", "prj_a"],
    });
    expect(store.get(hiddenFooterAtom)).toEqual(["remote", "prj_a"]);
  });

  it("applies a queued functional update on top of a conflicting in-flight write", async () => {
    const { orderAtom, store } = startSyncedHarness(
      serverResponse({
        "sidebar.sectionOrder": { revision: 1, value: ["remote"] },
      }),
    );
    let rejectFirst: (() => void) | null = null;
    mocks.set.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectFirst = () => reject(conflict(2));
        }),
    );
    mocks.list.mockResolvedValueOnce(
      serverResponse({
        "sidebar.sectionOrder": { revision: 2, value: ["remote", "other"] },
      }),
    );
    store.set(orderAtom, (current) => [...current, "a"]);
    await vi.waitFor(() => expect(mocks.set).toHaveBeenCalledTimes(1));
    store.set(orderAtom, (current) => [...current, "b"]);
    rejectFirst!();
    await waitForUiPreferenceWrites();
    expect(mocks.set).toHaveBeenNthCalledWith(2, {
      expectedRevision: 2,
      key: "sidebar.sectionOrder",
      value: ["remote", "other", "a"],
    });
    expect(mocks.set).toHaveBeenNthCalledWith(3, {
      expectedRevision: 3,
      key: "sidebar.sectionOrder",
      value: ["remote", "other", "a", "b"],
    });

    expect(store.get(orderAtom)).toEqual(["remote", "other", "a", "b"]);
  });

  it("ends pending at write acknowledgement and keeps the mirror while its refresh is held", async () => {
    const { orderAtom, queryClient, store } = createHarness();
    const previous = serverResponse({
      "sidebar.sectionOrder": { revision: 1, value: ["old"] },
    });
    setCachedUiPreferences(queryClient, previous);
    startUiPreferencesSync({ queryClient, store });
    let release!: (response: UiPreferencesResponse) => void;
    mocks.list.mockReturnValueOnce(
      new Promise<UiPreferencesResponse>((resolve) => {
        release = resolve;
      }),
    );
    const observer = new QueryObserver(
      queryClient,
      uiPreferencesQueryOptions(),
    );
    const stop = observer.subscribe(() => {});
    try {
      store.set(orderAtom, ["chosen"]);
      await waitForUiPreferenceWrites();
      expect(hasPendingUiPreferenceWrite("sidebar.sectionOrder")).toBe(false);
      invalidateUiPreferences({ queryClient });
      expect(mocks.list).toHaveBeenCalledTimes(1);
      expect(observer.getCurrentResult().isFetching).toBe(true);
      reconcileUiPreferences(previous);
      expect(store.get(orderAtom)).toEqual(["chosen"]);
      const confirmed = serverResponse({
        "sidebar.sectionOrder": { revision: 2, value: ["confirmed"] },
      });
      release(confirmed);
      await vi.waitFor(() =>
        expect(observer.getCurrentResult().isFetching).toBe(false),
      );
      reconcileUiPreferences(confirmed);
      expect(store.get(orderAtom)).toEqual(["confirmed"]);
    } finally {
      stop();
      queryClient.clear();
    }
  });

  it("reconciles the mirror to the cached entry once the pending write settles", async () => {
    const { hiddenFooterAtom, queryClient, store } = startSyncedHarness(
      serverResponse({
        "sidebar.hiddenFooterItems": { revision: 1, value: [] },
      }),
    );
    const release = holdNextWrite({
      key: "sidebar.hiddenFooterItems",
      revision: 2,
      value: [],
    });
    store.set(hiddenFooterAtom, (current) => [...current, "deleted"]);
    await vi.waitFor(() => expect(mocks.set).toHaveBeenCalledTimes(1));
    const broadcast = serverResponse({
      "sidebar.hiddenFooterItems": { revision: 2, value: [] },
    });
    setCachedUiPreferences(queryClient, broadcast);
    reconcileUiPreferences(broadcast);
    expect(store.get(hiddenFooterAtom)).toEqual(["deleted"]);
    release();
    await waitForUiPreferenceWrites();
    expect(store.get(hiddenFooterAtom)).toEqual([]);
    expect(mocks.list).not.toHaveBeenCalled();
  });
});
