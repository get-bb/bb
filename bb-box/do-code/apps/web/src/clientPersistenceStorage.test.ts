import { DEFAULT_CLIENT_SETTINGS } from "@do-code/shared/types";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

function createLocalStorageStub(): Storage {
  const store = new Map<string, string>();
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value);
    },
    removeItem: (key) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    key: (index) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    },
  };
}

function getTestWindow(): Window & typeof globalThis {
  const localStorage = createLocalStorageStub();
  const testWindow = {
    localStorage,
  } as Window & typeof globalThis;
  vi.stubGlobal("window", testWindow);
  vi.stubGlobal("localStorage", localStorage);
  return testWindow;
}

afterEach(() => {
  vi.resetModules();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("clientPersistenceStorage", () => {
  it("persists client settings in browser storage", async () => {
    getTestWindow();
    const { readBrowserClientSettings, writeBrowserClientSettings } =
      await import("./clientPersistenceStorage");
    const settings = {
      ...DEFAULT_CLIENT_SETTINGS,
      timestampFormat: "24-hour" as const,
    };

    writeBrowserClientSettings(settings);

    expect(readBrowserClientSettings()).toEqual(settings);
  });

  it("reads grouping overrides kept under a project's old `<environment>:<path>` key", async () => {
    getTestWindow();
    const { readBrowserClientSettings, writeBrowserClientSettings } =
      await import("./clientPersistenceStorage");
    writeBrowserClientSettings({
      ...DEFAULT_CLIENT_SETTINGS,
      sidebarProjectGroupingOverrides: {
        "do-code-0e51a7f5-6098-44e5-b8df-91d9e71562f2:/repo": "separate",
      },
    });

    expect(
      readBrowserClientSettings()?.sidebarProjectGroupingOverrides,
    ).toEqual({
      "/repo": "separate",
    });
  });

  it.each(["not-json", '{"wordWrap":"invalid"}'])(
    "does not treat invalid saved settings as absent: %s",
    async (value) => {
      const testWindow = getTestWindow();
      testWindow.localStorage.setItem("do-code:client-settings:v1", value);
      const { readBrowserClientSettings } =
        await import("./clientPersistenceStorage");

      expect(() => readBrowserClientSettings()).toThrow(
        expect.objectContaining({
          _tag: "LocalStorageOperationError",
          operation: "decode",
          storageKey: "do-code:client-settings:v1",
        }),
      );
      expect(
        testWindow.localStorage.getItem("do-code:client-settings:v1"),
      ).toBe(value);
    },
  );

  it("preserves saved settings across a transient read failure", async () => {
    const testWindow = getTestWindow();
    const settings = {
      ...DEFAULT_CLIENT_SETTINGS,
      timestampFormat: "12-hour" as const,
    };
    testWindow.localStorage.setItem(
      "do-code:client-settings:v1",
      JSON.stringify(settings),
    );
    const write = vi.spyOn(testWindow.localStorage, "setItem");
    const failure = new Error("storage unavailable");
    vi.spyOn(testWindow.localStorage, "getItem").mockImplementationOnce(() => {
      throw failure;
    });
    const { readBrowserClientSettings } =
      await import("./clientPersistenceStorage");

    expect(() => readBrowserClientSettings()).toThrow(
      expect.objectContaining({
        _tag: "LocalStorageOperationError",
        operation: "read",
        storageKey: "do-code:client-settings:v1",
        cause: failure,
      }),
    );
    expect(readBrowserClientSettings()).toEqual(settings);
    expect(write).not.toHaveBeenCalled();
  });

  it("defaults word wrap on and discards obsolete wrapping preferences", async () => {
    const testWindow = getTestWindow();
    testWindow.localStorage.setItem(
      "do-code:client-settings:v1",
      JSON.stringify({
        chatWordWrap: false,
        diffWordWrap: false,
      }),
    );
    const { readBrowserClientSettings } =
      await import("./clientPersistenceStorage");
    const settings = readBrowserClientSettings();

    expect(settings).toEqual(
      expect.objectContaining({
        wordWrap: true,
      }),
    );
    expect(settings).not.toHaveProperty("chatWordWrap");
    expect(settings).not.toHaveProperty("diffWordWrap");
  });

  it("keeps the default diff file state across reloads and defaults it to collapsed", async () => {
    const testWindow = getTestWindow();
    const { readBrowserClientSettings, writeBrowserClientSettings } =
      await import("./clientPersistenceStorage");

    testWindow.localStorage.setItem(
      "do-code:client-settings:v1",
      JSON.stringify({}),
    );
    expect(readBrowserClientSettings()?.diffFilesCollapsed).toBe(true);

    writeBrowserClientSettings({
      ...DEFAULT_CLIENT_SETTINGS,
      diffFilesCollapsed: true,
    });
    expect(readBrowserClientSettings()?.diffFilesCollapsed).toBe(true);

    writeBrowserClientSettings({
      ...DEFAULT_CLIENT_SETTINGS,
      diffFilesCollapsed: false,
    });
    expect(readBrowserClientSettings()?.diffFilesCollapsed).toBe(false);
  });

  it("keeps the diff layout across reloads and defaults it to stacked", async () => {
    const testWindow = getTestWindow();
    const { readBrowserClientSettings, writeBrowserClientSettings } =
      await import("./clientPersistenceStorage");

    expect(readBrowserClientSettings()).toBeNull();
    testWindow.localStorage.setItem(
      "do-code:client-settings:v1",
      JSON.stringify({}),
    );
    expect(readBrowserClientSettings()?.diffLayout).toBe("stacked");

    writeBrowserClientSettings({
      ...DEFAULT_CLIENT_SETTINGS,
      diffLayout: "split",
    });
    expect(readBrowserClientSettings()?.diffLayout).toBe("split");
  });
});
