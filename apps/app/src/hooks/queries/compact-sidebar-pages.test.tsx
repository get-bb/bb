// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { expect, it, vi } from "vitest";
import { makeThreadListEntry } from "@bb/test-helpers/domain-fixtures";
import {
  makeSidebarBootstrapResponse,
  makeProjectWithThreadsResponse,
} from "@/test/fixtures/projects";
import { sdk } from "@bb/app-kit/sdk";
import { compactSidebarNavigationQueryKey } from "./query-keys";
import { useCompactSidebarPages } from "./compact-sidebar-pages";

vi.mock("@bb/app-kit/sdk", () => ({
  sdk: { threads: { sidebarPage: vi.fn() } },
}));

it("loads lazily, retries failed requests, and keeps loaded pages when the bootstrap cursor changes", async () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const projectId = "proj_personal";
  const thread = (id: string) => makeThreadListEntry({ id, projectId });
  const first = thread("thr_first");
  const next = thread("thr_next");
  const last = thread("thr_last");
  const makeNavigation = (nextCursor: string) => ({
    ...makeSidebarBootstrapResponse({
      personalProject: makeProjectWithThreadsResponse({
        id: projectId,
        threads: [first],
      }),
    }),
    page: { nextCursor, hasUnread: false, pendingCount: 0 },
  });
  const wrapper = ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const navigation = makeNavigation("start");
  queryClient.setQueryData(compactSidebarNavigationQueryKey(), navigation);
  const { result, rerender, unmount } = renderHook(
    ({ data }) => useCompactSidebarPages(data),
    { wrapper, initialProps: { data: navigation } },
  );
  const ids = () =>
    result.current.data?.personalProject.threads.map(({ id }) => id);
  try {
    expect(ids()).toEqual([first.id]);
    expect(result.current.hasNextPage).toBe(true);
    expect(sdk.threads.sidebarPage).not.toHaveBeenCalled();

    vi.mocked(sdk.threads.sidebarPage)
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ threads: [first, next], nextCursor: "last" })
      .mockResolvedValueOnce({ threads: [last], nextCursor: null })
      .mockResolvedValueOnce({ threads: [next], nextCursor: "moved-last" })
      .mockResolvedValueOnce({ threads: [last], nextCursor: null });

    await act(() => result.current.fetchNextPage());
    await waitFor(() => expect(result.current.isFetchNextPageError).toBe(true));
    expect(ids()).toEqual([first.id]);
    await act(() => result.current.fetchNextPage());
    await waitFor(() => expect(ids()).toEqual([first.id, next.id]));
    await act(() => result.current.fetchNextPage());
    await waitFor(() => expect(ids()).toEqual([first.id, next.id, last.id]));
    expect(result.current.hasNextPage).toBe(false);

    const moved = makeNavigation("moved");
    queryClient.setQueryData(compactSidebarNavigationQueryKey(), moved);
    rerender({ data: moved });
    await waitFor(() => expect(result.current.hasNextPage).toBe(false));
    expect(ids()).toEqual([first.id, next.id, last.id]);
    expect(
      vi
        .mocked(sdk.threads.sidebarPage)
        .mock.calls.map(([args]) => args?.cursor),
    ).toEqual(["start", "start", "last", "moved", "moved-last"]);
    expect(
      vi
        .mocked(sdk.threads.sidebarPage)
        .mock.calls.every(([args]) => args?.limit === 50),
    ).toBe(true);
  } finally {
    unmount();
    queryClient.clear();
  }
});
