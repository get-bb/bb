// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ResolvedThreadExecutionOptions } from "@bb/domain";
import { afterEach, describe, expect, it, vi } from "vitest";
import { threadDefaultExecutionOptionsQueryKey } from "./query-keys";
import {
  readCachedThreadExecutionOptions,
  threadExecutionOptionsCacheKey,
} from "@/lib/thread-execution-options-cache";
import { sdk } from "@bb/app-kit/sdk";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { useThreadDefaultExecutionOptions } from "./thread-default-execution-options-query";

vi.mock("@bb/app-kit/sdk", () => ({
  sdk: {
    threads: {
      defaultExecutionOptions: vi.fn(),
    },
  },
}));

vi.mock("@/hooks/useRealtimeSubscription", () => ({
  useThreadDetailRealtimeSubscription: vi.fn(),
  useThreadTimelineRealtimeSubscription: vi.fn(),
}));

const RESOLVED: ResolvedThreadExecutionOptions = {
  model: "gpt-5.6-sol",
  serviceTier: "default",
  reasoningLevel: "xhigh",
  permissionMode: "full",
  source: "client/turn/start",
};

const pendingForever = () => new Promise<never>(() => {});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  window.localStorage.clear();
});

describe("useThreadDefaultExecutionOptions", () => {
  it("replays the thread's last resolution as placeholder data on the next mount", async () => {
    vi.mocked(sdk.threads.defaultExecutionOptions).mockResolvedValue(RESOLVED);
    const first = createQueryClientTestHarness();
    const warm = renderHook(() => useThreadDefaultExecutionOptions("thr_1"), {
      wrapper: first.wrapper,
    });
    await waitFor(() => expect(warm.result.current.data).toEqual(RESOLVED));
    expect(warm.result.current.isPlaceholderData).toBe(false);
    warm.unmount();

    vi.mocked(sdk.threads.defaultExecutionOptions).mockImplementation(
      pendingForever,
    );
    const reload = createQueryClientTestHarness();
    const { result } = renderHook(
      () => useThreadDefaultExecutionOptions("thr_1"),
      { wrapper: reload.wrapper },
    );
    expect(result.current.data).toEqual(RESOLVED);
    expect(result.current.isPlaceholderData).toBe(true);
    await waitFor(() =>
      expect(sdk.threads.defaultExecutionOptions).toHaveBeenCalledWith(
        expect.objectContaining({ threadId: "thr_1" }),
      ),
    );
  });

  it("does not replay one thread's resolution for another", async () => {
    vi.mocked(sdk.threads.defaultExecutionOptions).mockResolvedValue(RESOLVED);
    const first = createQueryClientTestHarness();
    const warm = renderHook(() => useThreadDefaultExecutionOptions("thr_1"), {
      wrapper: first.wrapper,
    });
    await waitFor(() => expect(warm.result.current.data).toEqual(RESOLVED));
    warm.unmount();

    vi.mocked(sdk.threads.defaultExecutionOptions).mockImplementation(
      pendingForever,
    );
    const reload = createQueryClientTestHarness();
    const { result } = renderHook(
      () => useThreadDefaultExecutionOptions("thr_2"),
      { wrapper: reload.wrapper },
    );
    expect(result.current.data).toBeUndefined();
    expect(result.current.isPlaceholderData).toBe(false);
  });

  it("does not remember an unresolved (null) answer", async () => {
    vi.mocked(sdk.threads.defaultExecutionOptions).mockResolvedValue(null);
    const first = createQueryClientTestHarness();
    const warm = renderHook(() => useThreadDefaultExecutionOptions("thr_1"), {
      wrapper: first.wrapper,
    });
    await waitFor(() => expect(warm.result.current.data).toBeNull());
    warm.unmount();

    expect(
      window.localStorage.getItem(threadExecutionOptionsCacheKey("thr_1")),
    ).toBeNull();
  });

  it("does not persist a canceled response over newer execution defaults", async () => {
    let resolveOld!: (value: ResolvedThreadExecutionOptions) => void;
    vi.mocked(sdk.threads.defaultExecutionOptions)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveOld = resolve;
          }),
      )
      .mockResolvedValue(RESOLVED);
    const { queryClient, wrapper } = createQueryClientTestHarness();
    const { result } = renderHook(
      () => useThreadDefaultExecutionOptions("thr_1"),
      { wrapper },
    );
    await waitFor(() =>
      expect(sdk.threads.defaultExecutionOptions).toHaveBeenCalledTimes(1),
    );
    const queryKey = threadDefaultExecutionOptionsQueryKey("thr_1");
    await act(async () => {
      await queryClient.cancelQueries({ queryKey });
      await queryClient.invalidateQueries({ queryKey });
    });
    await waitFor(() => expect(result.current.data).toEqual(RESOLVED));
    await act(async () => {
      resolveOld({ ...RESOLVED, serviceTier: "fast" });
    });
    expect(result.current.data).toEqual(RESOLVED);
    expect(
      readCachedThreadExecutionOptions(threadExecutionOptionsCacheKey("thr_1")),
    ).toEqual(RESOLVED);
  });
});
