// @vitest-environment jsdom

import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { settleLazyModules } from "@/test/lazy-modules";
import type { NativeChromeSlotSpec } from "./native-chrome-store";

const SPEC: NativeChromeSlotSpec = {
  label: "Toggle sidebar",
  symbol: "sidebar.left",
  order: 0,
  target: "app",
};

function fakeRuntime(options: { threadDocument?: boolean } = {}) {
  const handle = {
    update: vi.fn(),
    setElement: vi.fn(),
    dispose: vi.fn(),
  };
  const stopObserving = vi.fn();
  return {
    handle,
    stopObserving,
    module: {
      isNativeChromeDocument: vi.fn(() => options.threadDocument ?? true),
      registerNativeChromeSlot: vi.fn(() => handle),
      observeNativeChromeLayerHost: vi.fn(() => stopObserving),
      presentDeleteActionSheet: vi.fn(() => Promise.resolve(true)),
    },
  };
}

type FakeRuntimeModule = ReturnType<typeof fakeRuntime>["module"];

async function loadSlotModule(options: {
  supported: boolean;
  runtime: () => FakeRuntimeModule;
}) {
  vi.resetModules();
  vi.doMock("@/lib/native-shell", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/native-shell")>()),
    shellSupportsGlassChrome: () => options.supported,
  }));
  vi.doMock("./native-chrome-runtime", options.runtime);
  const slots = await import("./use-native-chrome-slot");
  const { CompactViewportOverrideProvider } =
    await import("@bb/shared-ui/hooks/use-compact-viewport");
  function wrapper({ children }: { children: ReactNode }) {
    return (
      <CompactViewportOverrideProvider isCompactViewport>
        <MemoryRouter initialEntries={["/threads/thr_1"]}>
          {children}
        </MemoryRouter>
      </CompactViewportOverrideProvider>
    );
  }
  return { ...slots, wrapper };
}

async function loadRuntime(): Promise<void> {
  await act(async () => {
    await settleLazyModules();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

afterEach(() => {
  vi.doUnmock("@/lib/native-shell");
  vi.doUnmock("./native-chrome-runtime");
});

describe("native chrome runtime loading", () => {
  it("never loads the runtime when the shell has no glass chrome", async () => {
    const fake = fakeRuntime();
    const runtime = vi.fn(() => fake.module);
    const slots = await loadSlotModule({ supported: false, runtime });

    slots.preloadNativeChrome();
    const { result } = renderHook(
      () => slots.useNativeChromeSlot("sidebar-toggle", SPEC),
      { wrapper: slots.wrapper },
    );
    const stop = slots.observeNativeChromeLayerHost(
      document.createElement("div"),
    );
    await loadRuntime();

    expect(result.current.active).toBe(false);
    expect(stop).toBeUndefined();
    expect(runtime).not.toHaveBeenCalled();
    await expect(
      slots.presentNativeDeleteSheet({ threadCount: 1, childThreadCount: 0 }),
    ).resolves.toBeNull();
  });

  it("holds a hidden placeholder while the runtime loads, then registers the slot", async () => {
    const fake = fakeRuntime();
    const slots = await loadSlotModule({
      supported: true,
      runtime: () => fake.module,
    });

    const { result, unmount } = renderHook(
      () =>
        slots.useNativeChromeSlot<HTMLButtonElement>("sidebar-toggle", SPEC),
      { wrapper: slots.wrapper },
    );
    const button = document.createElement("button");
    act(() => result.current.attach(button));
    expect(result.current.active).toBe(true);
    expect(fake.module.registerNativeChromeSlot).not.toHaveBeenCalled();
    await expect(
      slots.presentNativeDeleteSheet({ threadCount: 1, childThreadCount: 0 }),
    ).resolves.toBeNull();

    await loadRuntime();

    expect(result.current.active).toBe(true);
    expect(fake.module.registerNativeChromeSlot).toHaveBeenCalledTimes(1);
    expect(fake.module.registerNativeChromeSlot).toHaveBeenCalledWith(
      "sidebar-toggle",
      SPEC,
    );
    expect(fake.handle.setElement).toHaveBeenLastCalledWith(button);

    unmount();
    expect(fake.handle.dispose).toHaveBeenCalledTimes(1);
  });

  it("passes the glass gate while the runtime loads and fails it once the import fails", async () => {
    const slots = await loadSlotModule({
      supported: true,
      runtime: () => {
        throw new Error("chunk failed to load");
      },
    });

    slots.preloadNativeChrome();
    const { result } = renderHook(() => slots.useNativeGlassChrome(), {
      wrapper: slots.wrapper,
    });
    expect(result.current).toBe(true);
    await loadRuntime();
    expect(result.current).toBe(false);
  });

  it("keeps a null-spec slot on the web control while the runtime loads", async () => {
    const fake = fakeRuntime();
    const slots = await loadSlotModule({
      supported: true,
      runtime: () => fake.module,
    });

    slots.preloadNativeChrome();
    const { result } = renderHook(
      () => slots.useNativeChromeSlot("sidebar-toggle", null),
      { wrapper: slots.wrapper },
    );

    expect(result.current.active).toBe(false);
    await loadRuntime();
    expect(result.current.active).toBe(false);
    expect(fake.module.registerNativeChromeSlot).not.toHaveBeenCalled();
  });

  it("returns to the web control when the loaded classifier rejects the document", async () => {
    const fake = fakeRuntime({ threadDocument: false });
    const slots = await loadSlotModule({
      supported: true,
      runtime: () => fake.module,
    });

    slots.preloadNativeChrome();
    const { result } = renderHook(
      () => slots.useNativeChromeSlot("sidebar-toggle", SPEC),
      { wrapper: slots.wrapper },
    );
    expect(result.current.active).toBe(true);
    await loadRuntime();

    expect(result.current.active).toBe(false);
    expect(fake.module.registerNativeChromeSlot).not.toHaveBeenCalled();
  });

  it("returns to the web controls and the web delete dialog when the runtime fails to load, and retries on the next load", async () => {
    const fake = fakeRuntime();
    let attempts = 0;
    const slots = await loadSlotModule({
      supported: true,
      runtime: () => {
        attempts += 1;
        if (attempts === 1) throw new Error("chunk failed to load");
        return fake.module;
      },
    });

    slots.preloadNativeChrome();
    const { result } = renderHook(
      () => slots.useNativeChromeSlot("sidebar-toggle", SPEC),
      { wrapper: slots.wrapper },
    );
    expect(result.current.active).toBe(true);
    await loadRuntime();

    expect(result.current.active).toBe(false);
    await expect(
      slots.presentNativeDeleteSheet({ threadCount: 1, childThreadCount: 0 }),
    ).resolves.toBeNull();

    slots.preloadNativeChrome();
    await loadRuntime();

    expect(attempts).toBe(2);
    expect(result.current.active).toBe(true);
    expect(fake.module.registerNativeChromeSlot).toHaveBeenCalledTimes(1);
  });

  it("observes the layer host once the runtime loads, and not at all after an early stop", async () => {
    const fake = fakeRuntime();
    const slots = await loadSlotModule({
      supported: true,
      runtime: () => fake.module,
    });

    const stopped = document.createElement("div");
    slots.observeNativeChromeLayerHost(stopped)?.();
    const host = document.createElement("div");
    const stop = slots.observeNativeChromeLayerHost(host);
    await loadRuntime();

    expect(fake.module.observeNativeChromeLayerHost).toHaveBeenCalledTimes(1);
    expect(fake.module.observeNativeChromeLayerHost).toHaveBeenCalledWith(host);
    stop?.();
    expect(fake.stopObserving).toHaveBeenCalledTimes(1);
  });

  it("passes the native sheet's answer through once the runtime has loaded", async () => {
    const fake = fakeRuntime();
    const slots = await loadSlotModule({
      supported: true,
      runtime: () => fake.module,
    });

    await expect(
      slots.presentNativeDeleteSheet({ threadCount: 2, childThreadCount: 3 }),
    ).resolves.toBeNull();

    slots.preloadNativeChrome();
    await loadRuntime();
    await expect(
      slots.presentNativeDeleteSheet({ threadCount: 2, childThreadCount: 3 }),
    ).resolves.toBe(true);
    expect(fake.module.presentDeleteActionSheet).toHaveBeenCalledWith({
      threadCount: 2,
      childThreadCount: 3,
    });
  });
});
