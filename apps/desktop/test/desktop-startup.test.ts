import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createDeferredPromise } from "@bb/test-helpers";

const mocks = vi.hoisted(() => ({
  dataDir: "",
  refresh: vi.fn<() => Promise<void>>(),
  whenReady: vi.fn(async () => {}),
  loadUrl: vi.fn(async () => {}),
  restoreSavedWindows: vi.fn(async () => []),
  connectStart: vi.fn(),
  updateStart: vi.fn(),
  spawn: vi.fn(() => {
    throw new Error("Stop before launching a real process");
  }),
  logError: vi.fn(),
}));

vi.mock("electron", () => ({
  app: {
    getAppPath: () => mocks.dataDir,
    getPath: () => mocks.dataDir,
    isPackaged: true,
    on() {},
    requestSingleInstanceLock: () => true,
    setAboutPanelOptions() {},
    setAppUserModelId() {},
    setName() {},
    whenReady: mocks.whenReady,
  },
  autoUpdater: { on() {} },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle() {}, on() {} },
  nativeImage: { createFromPath() {} },
  powerMonitor: { on() {} },
  safeStorage: {},
  session: { defaultSession: { async clearCache() {} } },
}));
vi.mock("electron-updater", () => ({ autoUpdater: {} }));
vi.mock("../src/desktop-about-panel.js", () => ({
  createDesktopAboutPanelOptions: () => ({}),
}));
vi.mock("@bb/process-utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@bb/process-utils")>()),
  hostToolchain: {
    refresh: mocks.refresh,
    environment: () => ({ HTTPS_PROXY: "http://proxy.example:8080" }),
  },
}));
vi.mock("../src/app-paths.js", () => ({
  assertPathExists() {},
  resolveDesktopBridgePath: () => join(mocks.dataDir, "bridge.js"),
  resolveDesktopIconPath: () => join(mocks.dataDir, "icon.png"),
}));
vi.mock("../src/desktop-logger.js", () => ({
  createDesktopLogger: () => ({ error: mocks.logError, info() {}, warn() {} }),
}));
vi.mock("../src/desktop-shutdown.js", () => ({
  registerDesktopShutdownSignalHandlers() {},
}));
vi.mock("../src/desktop-window-factory.js", () => ({
  createDesktopWindowFactory: () => ({
    loadUrl: mocks.loadUrl,
    restoreSavedWindows: mocks.restoreSavedWindows,
  }),
}));
vi.mock("../src/menu.js", () => ({ installApplicationMenu() {} }));
vi.mock("../src/connect-server-sync.js", () => ({
  createConnectServerSync: () => ({ start: mocks.connectStart }),
}));
vi.mock("../src/desktop-update-check.js", () => ({
  createDesktopUpdateService: () => ({
    start: mocks.updateStart,
    subscribe() {},
  }),
}));
vi.mock("../src/desktop-auto-update.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/desktop-auto-update.js")>()),
  createDesktopAutoUpdateService: () => ({ start() {}, subscribe() {} }),
  createElectronAutoUpdaterAdapter() {},
}));
vi.mock("../src/server-probe.js", () => ({
  probeBbServer: async () => ({ kind: "unavailable" }),
}));
vi.mock("../src/server-moved.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/server-moved.js")>()),
  createServerMovedWatcher: () => ({ start() {}, stop() {} }),
}));
vi.mock("../src/bb-process.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/bb-process.js")>()),
  startBbAppProcess: mocks.spawn,
}));

it("opens the packaged loading window while host discovery is pending", async () => {
  const refresh = createDeferredPromise<void>();
  mocks.refresh.mockReturnValue(refresh.promise);
  mocks.dataDir = await mkdtemp(join(tmpdir(), "bb-desktop-startup-"));
  vi.stubEnv("BB_DATA_DIR", mocks.dataDir);
  vi.stubEnv("BB_DESKTOP_VERSION", "1.2.3");
  vi.stubEnv("HTTPS_PROXY", undefined);

  try {
    await import("../src/main.js");
    expect(mocks.logError).not.toHaveBeenCalled();
    expect(mocks.refresh).toHaveBeenCalledOnce();
    await vi.waitFor(() => {
      expect({
        readinessCalls: mocks.whenReady.mock.calls.length,
        windowRestoreCalls: mocks.restoreSavedWindows.mock.calls.length,
      }).toEqual({ readinessCalls: 1, windowRestoreCalls: 1 });
    });
    expect(mocks.restoreSavedWindows).toHaveBeenCalledWith({
      initialUrl: expect.stringMatching(/^data:text\/html/),
    });
    expect(mocks.loadUrl).toHaveBeenCalled();
    expect(mocks.connectStart).not.toHaveBeenCalled();
    expect(mocks.updateStart).not.toHaveBeenCalled();
    expect(mocks.spawn).not.toHaveBeenCalled();
    expect(process.env.HTTPS_PROXY).toBeUndefined();
  } finally {
    refresh.resolve();
    try {
      await vi.waitFor(() =>
        expect(mocks.logError).toHaveBeenCalledWith(
          expect.stringContaining("Stop before launching a real process"),
        ),
      );
    } finally {
      vi.unstubAllEnvs();
      await rm(mocks.dataDir, { recursive: true, force: true });
    }
  }

  expect(mocks.connectStart).toHaveBeenCalledOnce();
  expect(mocks.updateStart).toHaveBeenCalledOnce();
  expect(mocks.spawn).toHaveBeenCalledWith(
    expect.objectContaining({
      env: expect.objectContaining({
        HTTPS_PROXY: "http://proxy.example:8080",
      }),
    }),
  );
}, 15000);
