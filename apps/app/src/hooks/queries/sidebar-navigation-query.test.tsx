// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import {
  sidebarBootstrapResponseSchema,
  type SidebarBootstrapResponse,
} from "@bb/server-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { request } from "@bb/app-kit/api";
import { apiClient } from "@bb/app-kit/api-server";
import { sdk } from "@bb/app-kit/sdk";
import { earlyAdopterExperiments, graduatedExperiments } from "@bb/domain";
import { makeSystemConfig } from "@/test/fixtures/system-config";
import { systemConfigQueryKey } from "./query-keys";

import { CompactViewportOverrideProvider } from "@bb/shared-ui/hooks/use-compact-viewport";
import type { PropsWithChildren } from "react";
import {
  MAX_CACHED_SIDEBAR_THREADS_PER_PROJECT,
  SIDEBAR_BOOTSTRAP_CACHE_KEY,
  resetSidebarBootstrapCacheForTest,
  writeCachedSidebarBootstrap,
} from "@/lib/sidebar-bootstrap-cache";
import { makeThreadListEntry } from "@bb/test-helpers/domain-fixtures";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { useSidebarNavigation } from "./sidebar-navigation-query";
import { useCompactSidebarPages } from "./compact-sidebar-pages";
import {
  makeProjectWithThreadsResponse,
  makeSidebarBootstrapResponse,
} from "@/test/fixtures/projects";

vi.mock("@bb/app-kit/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@bb/app-kit/api")>();
  return { ...actual, request: vi.fn() };
});

vi.mock("@bb/app-kit/api-server", () => ({
  apiClient: { "sidebar-bootstrap": { $get: vi.fn(() => ({})) } },
}));

vi.mock("@/hooks/useRealtimeSubscription", () => ({
  useEnvironmentListRealtimeSubscription: vi.fn(),
  useHostListRealtimeSubscription: vi.fn(),
  useProjectListRealtimeSubscription: vi.fn(),
  useSystemRealtimeSubscription: vi.fn(),
  useThreadListRealtimeSubscription: vi.fn(),
}));

const PERSONAL_PROJECT: SidebarBootstrapResponse["personalProject"] =
  makeProjectWithThreadsResponse({
    id: "proj_personal",
    kind: "personal",
    name: "Personal",
    createdAt: 1,
    updatedAt: 1,
  });

const BOOTSTRAP: SidebarBootstrapResponse = makeSidebarBootstrapResponse({
  projects: [
    makeProjectWithThreadsResponse({
      id: "proj_felt",
      kind: "standard",
      name: "Felt walk",
      createdAt: 1,
      updatedAt: 1,
    }),
  ],
  personalProject: PERSONAL_PROJECT,
});

const pendingForever = () => new Promise<never>(() => {});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  window.localStorage.clear();
  resetSidebarBootstrapCacheForTest();
});

describe("useSidebarNavigation", () => {
  function viewportHarness(isCompactViewport: boolean) {
    const harness = createQueryClientTestHarness();
    return {
      ...harness,
      wrapper: ({ children }: PropsWithChildren) => (
        <harness.wrapper>
          <CompactViewportOverrideProvider
            isCompactViewport={isCompactViewport}
          >
            {children}
          </CompactViewportOverrideProvider>
        </harness.wrapper>
      ),
    };
  }

  it.each([false, true])(
    "uses only the paginated bootstrap for early adopters (mobile: %s)",
    async (mobile) => {
      window.localStorage.setItem(
        SIDEBAR_BOOTSTRAP_CACHE_KEY,
        JSON.stringify(BOOTSTRAP),
      );
      const compact = {
        ...BOOTSTRAP,
        page: { nextCursor: "next", hasUnread: false, pendingCount: 0 },
      };
      vi.spyOn(sdk.system, "config").mockImplementation(pendingForever);
      vi.mocked(request).mockResolvedValue(compact);
      const { queryClient, wrapper } = viewportHarness(mobile);
      const { result } = renderHook(() => useSidebarNavigation(), { wrapper });
      expect(result.current.data).toBeUndefined();
      const get = apiClient["sidebar-bootstrap"].$get;
      expect(get).not.toHaveBeenCalled();

      act(() => {
        queryClient.setQueryData(
          systemConfigQueryKey(),
          makeSystemConfig({
            experiments: {
              ...earlyAdopterExperiments,
              ...graduatedExperiments,
            },
          }),
        );
      });
      await waitFor(() => expect(result.current.data).toEqual(compact));
      expect(get).toHaveBeenCalledTimes(1);
      expect(get).toHaveBeenCalledWith(
        { query: { view: "compact" } },
        expect.anything(),
      );

      vi.mocked(request).mockResolvedValue(BOOTSTRAP);
      act(() => {
        queryClient.setQueryData(
          systemConfigQueryKey(),
          makeSystemConfig({
            experiments: {
              ...earlyAdopterExperiments,
              ...graduatedExperiments,
              sidebarPagination: false,
            },
          }),
        );
      });
      await waitFor(() => expect(result.current.data).toEqual(BOOTSTRAP));
      expect(get).toHaveBeenCalledTimes(2);
      expect(get).toHaveBeenLastCalledWith(undefined, expect.anything());
    },
  );

  it.each([false, true])(
    "uses the existing full bootstrap by default (mobile: %s)",
    async (mobile) => {
      vi.spyOn(sdk.system, "config").mockResolvedValue(makeSystemConfig());
      vi.mocked(request).mockResolvedValue(BOOTSTRAP);
      const { wrapper } = viewportHarness(mobile);
      const { result } = renderHook(() => useSidebarNavigation(), { wrapper });
      await waitFor(() => expect(result.current.data).toEqual(BOOTSTRAP));
      const get = apiClient["sidebar-bootstrap"].$get;
      expect(get).toHaveBeenCalledTimes(1);
      expect(get).toHaveBeenCalledWith(undefined, expect.anything());
    },
  );

  it("keeps custom bootstrap and continuation pages separate from the default size", async () => {
    const continuation = makeThreadListEntry({
      id: "thr_twentyfive",
      projectId: PERSONAL_PROJECT.id,
    });
    const compact = (nextCursor: string) => ({
      ...BOOTSTRAP,
      page: { nextCursor, hasUnread: false, pendingCount: 0 },
    });
    const first = compact("default-start");
    const small = compact("small-start");
    vi.spyOn(sdk.system, "config").mockResolvedValue(
      makeSystemConfig({
        experiments: { ...earlyAdopterExperiments, ...graduatedExperiments },
      }),
    );
    const loadNext = vi.spyOn(sdk.threads, "sidebarPage").mockResolvedValue({
      threads: [continuation],
      nextCursor: null,
    });
    vi.mocked(request)
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(small);
    const { wrapper } = viewportHarness(false);
    const { result, rerender } = renderHook(
      ({ limit }: { limit?: number }) => {
        const query = useSidebarNavigation({ limit });
        return useCompactSidebarPages(query.data, limit);
      },
      { wrapper, initialProps: {} },
    );
    await waitFor(() => expect(result.current.data).toEqual(first));
    rerender({ limit: 25 });
    await waitFor(() => expect(result.current.data).toEqual(small));
    expect(apiClient["sidebar-bootstrap"].$get).toHaveBeenLastCalledWith(
      { query: { view: "compact", limit: "25" } },
      expect.anything(),
    );
    expect(loadNext).not.toHaveBeenCalled();
    await act(() => result.current.fetchNextPage());
    await waitFor(() =>
      expect(result.current.data?.personalProject.threads).toEqual([
        continuation,
      ]),
    );
    expect(loadNext).toHaveBeenCalledExactlyOnceWith({
      cursor: "small-start",
      limit: 25,
      signal: expect.any(AbortSignal),
    });
    rerender({});
    expect(result.current.data).toEqual(first);
    expect(result.current.hasNextPage).toBe(true);
    expect(apiClient["sidebar-bootstrap"].$get).toHaveBeenCalledTimes(2);
  });

  it("requests the full badge ID lists only in the native desktop shell", async () => {
    vi.stubGlobal("bbDesktop", { setAttentionThreads: vi.fn() });
    vi.spyOn(sdk.system, "config").mockResolvedValue(
      makeSystemConfig({
        experiments: { ...earlyAdopterExperiments, ...graduatedExperiments },
      }),
    );
    vi.mocked(request).mockResolvedValue(BOOTSTRAP);
    const { wrapper } = viewportHarness(false);
    const { result } = renderHook(() => useSidebarNavigation(), { wrapper });
    await waitFor(() => expect(result.current.data).toEqual(BOOTSTRAP));
    expect(apiClient["sidebar-bootstrap"].$get).toHaveBeenCalledExactlyOnceWith(
      { query: { view: "compact", attention: "ids" } },
      expect.anything(),
    );
  });

  it("replays the last bootstrap while the live one loads", async () => {
    sidebarBootstrapResponseSchema.parse(BOOTSTRAP);

    vi.mocked(request).mockResolvedValue(BOOTSTRAP);
    const warmHarness = createQueryClientTestHarness();
    const warm = renderHook(() => useSidebarNavigation({ view: "full" }), {
      wrapper: warmHarness.wrapper,
    });
    await waitFor(() => expect(warm.result.current.data).toEqual(BOOTSTRAP));
    warm.unmount();

    vi.mocked(request).mockImplementation(pendingForever);
    const reloadHarness = createQueryClientTestHarness();
    const { result } = renderHook(
      () => useSidebarNavigation({ view: "full" }),
      {
        wrapper: reloadHarness.wrapper,
      },
    );
    expect(result.current.isPlaceholderData).toBe(true);
    expect(result.current.data?.projects[0]?.name).toBe("Felt walk");
    await waitFor(() => expect(request).toHaveBeenCalled());
  });

  it("keeps the cold-profile skeleton: no placeholder without a stored bootstrap", () => {
    vi.mocked(request).mockImplementation(pendingForever);
    const harness = createQueryClientTestHarness();
    const { result } = renderHook(
      () => useSidebarNavigation({ view: "full" }),
      {
        wrapper: harness.wrapper,
      },
    );
    expect(result.current.data).toBeUndefined();
    expect(result.current.isPlaceholderData).toBe(false);
    expect(result.current.isPending).toBe(true);
  });

  it("stores a bounded copy off the critical path and replays it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const manyThreads = Array.from(
        { length: MAX_CACHED_SIDEBAR_THREADS_PER_PROJECT + 20 },
        (_, index) =>
          makeThreadListEntry({ id: `thr_${index}`, projectId: "proj_felt" }),
      );
      const large: SidebarBootstrapResponse = {
        ...BOOTSTRAP,
        projects: [{ ...BOOTSTRAP.projects[0]!, threads: manyThreads }],
        personalProject: { ...PERSONAL_PROJECT, threads: manyThreads },
      };
      sidebarBootstrapResponseSchema.parse(large);

      vi.mocked(request).mockResolvedValue(large);
      const warmHarness = createQueryClientTestHarness();
      const warm = renderHook(() => useSidebarNavigation({ view: "full" }), {
        wrapper: warmHarness.wrapper,
      });
      await waitFor(() => expect(warm.result.current.data).toEqual(large));
      expect(
        window.localStorage.getItem(SIDEBAR_BOOTSTRAP_CACHE_KEY),
      ).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
      const stored = sidebarBootstrapResponseSchema.parse(
        JSON.parse(window.localStorage.getItem(SIDEBAR_BOOTSTRAP_CACHE_KEY)!),
      );
      expect(stored.projects[0]!.threads).toHaveLength(
        MAX_CACHED_SIDEBAR_THREADS_PER_PROJECT,
      );
      expect(stored.projects[0]!.threads[0]!.id).toBe("thr_0");
      expect(stored.personalProject.threads).toHaveLength(
        MAX_CACHED_SIDEBAR_THREADS_PER_PROJECT,
      );
      warm.unmount();

      resetSidebarBootstrapCacheForTest();
      vi.mocked(request).mockImplementation(pendingForever);
      const reloadHarness = createQueryClientTestHarness();
      const { result } = renderHook(
        () => useSidebarNavigation({ view: "full" }),
        {
          wrapper: reloadHarness.wrapper,
        },
      );
      expect(result.current.isPlaceholderData).toBe(true);
      expect(result.current.data?.projects[0]?.threads).toHaveLength(
        MAX_CACHED_SIDEBAR_THREADS_PER_PROJECT,
      );
    } finally {
      vi.useRealTimers();
    }
  });
});

it("ignores pre-reset sidebar flushes and coalesces later writes", () => {
  const flushes: Array<() => void> = [];
  vi.stubGlobal("requestIdleCallback", (flush: () => void) =>
    flushes.push(flush),
  );

  writeCachedSidebarBootstrap(BOOTSTRAP);
  resetSidebarBootstrapCacheForTest();
  writeCachedSidebarBootstrap(BOOTSTRAP);
  const latest = { ...BOOTSTRAP, projects: [] };
  writeCachedSidebarBootstrap(latest);

  expect(flushes).toHaveLength(2);
  flushes[0]!();
  expect(window.localStorage.getItem(SIDEBAR_BOOTSTRAP_CACHE_KEY)).toBeNull();
  flushes[1]!();
  expect(
    JSON.parse(window.localStorage.getItem(SIDEBAR_BOOTSTRAP_CACHE_KEY)!),
  ).toEqual(latest);
});
