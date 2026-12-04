import { act, Suspense, useEffect } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { lazyWithPreload } from "./lazyWithPreload";

let renderer: ReactTestRenderer | null = null;
afterEach(() => {
  act(() => renderer?.unmount());
  renderer = null;
});

function panel(mounted: () => void) {
  return function Panel(props: { name: string }) {
    useEffect(mounted, []);
    return props.name;
  };
}

describe("lazyWithPreload", () => {
  it("renders at once, with no fallback, when its code was fetched ahead", async () => {
    const mounted = vi.fn();
    const load = vi.fn(async () => ({ default: panel(mounted) }));
    const Panel = lazyWithPreload(load);
    await Panel.preload();
    const fallback = vi.fn(() => null);
    function Fallback() {
      fallback();
      return null;
    }
    act(() => {
      renderer = create(
        <Suspense fallback={<Fallback />}>
          <Panel name="files" />
        </Suspense>,
      );
    });
    // In the same act that rendered it: its effects have run and no fallback was ever shown.
    expect(renderer!.toJSON()).toBe("files");
    expect(mounted).toHaveBeenCalledTimes(1);
    expect(fallback).not.toHaveBeenCalled();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("is an ordinary lazy component when it was not, and keeps its mount once the code is here", async () => {
    const mounted = vi.fn();
    let arrive!: () => void;
    const Loaded = panel(mounted);
    const Panel = lazyWithPreload(
      () =>
        new Promise<{ default: typeof Loaded }>(
          (resolve) => (arrive = () => resolve({ default: Loaded })),
        ),
    );
    act(() => {
      renderer = create(
        <Suspense fallback="loading">
          <Panel name="one" />
        </Suspense>,
      );
    });
    expect(renderer!.toJSON()).toBe("loading");
    await act(async () => {
      arrive();
      await Panel.preload();
    });
    expect(renderer!.toJSON()).toBe("one");
    act(() => {
      renderer!.update(
        <Suspense fallback="loading">
          <Panel name="two" />
        </Suspense>,
      );
    });
    expect(renderer!.toJSON()).toBe("two");
    expect(mounted).toHaveBeenCalledTimes(1);
  });

  it("can be asked for again after a fetch that failed", async () => {
    const load = vi
      .fn<() => Promise<{ default: ReturnType<typeof panel> }>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ default: panel(() => undefined) });
    const Panel = lazyWithPreload(load);
    await expect(Panel.preload()).rejects.toThrow("offline");
    await Panel.preload();
    expect(load).toHaveBeenCalledTimes(2);
  });
});
