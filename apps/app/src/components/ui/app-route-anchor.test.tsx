// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { useLayoutEffect } from "react";
import { createPortal } from "react-dom";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PERSONAL_PROJECT_ID } from "@bb/domain";
import { CompactViewportOverrideProvider } from "@bb/shared-ui/hooks/use-compact-viewport";
import {
  threadDetailBootstrapQueryKey,
  threadTimelineQueryKey,
} from "@/hooks/queries/query-keys";
import {
  createQueryClientTestHarness,
  TestQueryClientProvider,
} from "@/test/queryClientTestHarness";
import {
  PluginDetailRouteNavigationProvider,
  RouteAnchor,
  RouteNavigationProvider,
  RouteNavigationCallbackContext,
  useImmediateRouteNavigate,
  useIsRouteNavigationPending,
  useRouteAnchorDelegate,
  useRouteNavigate,
} from "./app-route-anchor";

const openPaneContentInSplit = vi.hoisted(() => vi.fn());

vi.mock("@/lib/split-layout/openPaneContentInSplit", () => ({
  openPaneContentInSplit,
}));

afterEach(() => {
  cleanup();
  openPaneContentInSplit.mockReset();
});

interface NavigationSample {
  isPending: boolean;
  pathname: string;
}

const samples: NavigationSample[] = [];

function NavigationSampler() {
  const isPending = useIsRouteNavigationPending();
  const { pathname } = useLocation();
  samples.push({ isPending, pathname });
  return null;
}

function PluginDetailLinkDelegate() {
  const onRouteAnchorClick = useRouteAnchorDelegate();
  return (
    <div onClick={onRouteAnchorClick}>
      <a href="/plugins/secrets">Open Secrets plugin</a>
    </div>
  );
}

function PortaledThreadLinkDelegate({
  overlayPluginId,
}: {
  overlayPluginId: string;
}) {
  const onRouteAnchorClick = useRouteAnchorDelegate();
  return (
    <div data-bb-plugin="thread-list" onClick={onRouteAnchorClick}>
      {createPortal(
        <div data-bb-portaled-overlay="" data-bb-plugin={overlayPluginId}>
          <a href="/threads/thr-next">Open next thread</a>
        </div>,
        document.body,
      )}
    </div>
  );
}

function CurrentPath() {
  return <output data-testid="current-path">{useLocation().pathname}</output>;
}

describe("RouteAnchor transition navigation", () => {
  it.each([false, true])(
    "notifies a scoped host only for handled route navigation (delegate: %s)",
    (delegate) => {
      const onNavigate = vi.fn();
      function Links() {
        const onClick = useRouteAnchorDelegate();
        const Link = delegate ? "a" : RouteAnchor;
        return (
          <div onClick={delegate ? onClick : undefined}>
            <Link href="/threads/thr-new">Next thread</Link>
            <Link
              href="/threads/thr-declined"
              onClick={(event) => event.preventDefault()}
            >
              Declined
            </Link>
          </div>
        );
      }
      render(
        <MemoryRouter initialEntries={["/threads/thr-old"]}>
          <RouteNavigationProvider>
            <RouteNavigationCallbackContext.Provider value={onNavigate}>
              <Links />
            </RouteNavigationCallbackContext.Provider>
            <CurrentPath />
          </RouteNavigationProvider>
        </MemoryRouter>,
        { wrapper: TestQueryClientProvider },
      );
      fireEvent.click(screen.getByRole("link", { name: "Declined" }));
      expect(onNavigate).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("link", { name: "Next thread" }), {
        ctrlKey: true,
      });
      expect(onNavigate).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("link", { name: "Next thread" }));
      expect(onNavigate).toHaveBeenCalledOnce();
      expect(screen.getByTestId("current-path").textContent).toBe(
        "/threads/thr-new",
      );
    },
  );
  it("swaps the route in a later commit than the tap and signals pending in between", () => {
    samples.length = 0;
    render(
      <MemoryRouter initialEntries={["/threads/thr-old"]}>
        <RouteNavigationProvider>
          <NavigationSampler />
          <RouteAnchor href="/threads/thr-new">open thr-new</RouteAnchor>
        </RouteNavigationProvider>
      </MemoryRouter>,
      { wrapper: TestQueryClientProvider },
    );
    expect(samples).toEqual([
      { isPending: false, pathname: "/threads/thr-old" },
    ]);

    fireEvent.click(screen.getByRole("link", { name: "open thr-new" }));

    expect(samples).toContainEqual({
      isPending: true,
      pathname: "/threads/thr-old",
    });
    expect(samples.at(-1)).toEqual({
      isPending: false,
      pathname: "/threads/thr-new",
    });
  });

  it.each([
    {
      modifier: { metaKey: true },
      href: "/projects/prj-a/threads/thr-next",
      projectId: "prj-a",
    },
    {
      modifier: { ctrlKey: true },
      href: "/projects/prj-a/threads/thr-next",
      projectId: "prj-a",
    },
    {
      modifier: { metaKey: true },
      href: "/threads/thr-next",
      projectId: PERSONAL_PROJECT_ID,
    },
  ])(
    "opens $href in a split on modifier click $modifier",
    ({ modifier, href, projectId }) => {
      render(
        <MemoryRouter initialEntries={["/threads/thr-current"]}>
          <RouteNavigationProvider>
            <CurrentPath />
            <RouteAnchor href={href}>open thr-next</RouteAnchor>
          </RouteNavigationProvider>
        </MemoryRouter>,
        { wrapper: TestQueryClientProvider },
      );

      const notPrevented = fireEvent.click(
        screen.getByRole("link", { name: "open thr-next" }),
        modifier,
      );

      expect(notPrevented).toBe(false);
      expect(openPaneContentInSplit).toHaveBeenCalledTimes(1);
      expect(openPaneContentInSplit).toHaveBeenCalledWith(
        expect.objectContaining({
          content: { kind: "thread", projectId, threadId: "thr-next" },
          route: href,
        }),
      );
      expect(screen.getByTestId("current-path").textContent).toBe(
        "/threads/thr-current",
      );
    },
  );

  it("leaves shift-click to the browser", () => {
    render(
      <MemoryRouter initialEntries={["/threads/thr-current"]}>
        <RouteNavigationProvider>
          <CurrentPath />
          <RouteAnchor href="/projects/prj-a/threads/thr-next">
            open thr-next
          </RouteAnchor>
        </RouteNavigationProvider>
      </MemoryRouter>,
      { wrapper: TestQueryClientProvider },
    );

    const notPrevented = fireEvent.click(
      screen.getByRole("link", { name: "open thr-next" }),
      { shiftKey: true },
    );

    expect(notPrevented).toBe(true);
    expect(openPaneContentInSplit).not.toHaveBeenCalled();
    expect(screen.getByTestId("current-path").textContent).toBe(
      "/threads/thr-current",
    );
  });
});

describe("useRouteAnchorDelegate plugin-detail links", () => {
  it("opens plugin-detail links in a split when no plugin-detail navigation is provided", () => {
    render(
      <MemoryRouter initialEntries={["/threads/thr-current"]}>
        <RouteNavigationProvider>
          <CurrentPath />
          <PluginDetailLinkDelegate />
        </RouteNavigationProvider>
      </MemoryRouter>,
      { wrapper: TestQueryClientProvider },
    );

    const notPrevented = fireEvent.click(
      screen.getByRole("link", { name: "Open Secrets plugin" }),
    );

    expect(notPrevented).toBe(false);
    expect(openPaneContentInSplit).toHaveBeenCalledTimes(1);
    expect(openPaneContentInSplit).toHaveBeenCalledWith(
      expect.objectContaining({
        content: { kind: "plugin-detail", pluginId: "secrets" },
        route: "/plugins/secrets",
      }),
    );
    expect(screen.getByTestId("current-path").textContent).toBe(
      "/threads/thr-current",
    );
  });

  it("lets a plugin-detail navigation provider handle the link without opening a split", () => {
    const onOpenPluginDetail = vi.fn(() => true);
    render(
      <MemoryRouter initialEntries={["/threads/thr-current"]}>
        <RouteNavigationProvider>
          <CurrentPath />
          <PluginDetailRouteNavigationProvider
            onOpenPluginDetail={onOpenPluginDetail}
          >
            <PluginDetailLinkDelegate />
          </PluginDetailRouteNavigationProvider>
        </RouteNavigationProvider>
      </MemoryRouter>,
      { wrapper: TestQueryClientProvider },
    );

    const notPrevented = fireEvent.click(
      screen.getByRole("link", { name: "Open Secrets plugin" }),
    );

    expect(notPrevented).toBe(false);
    expect(onOpenPluginDetail).toHaveBeenCalledWith("secrets");
    expect(openPaneContentInSplit).not.toHaveBeenCalled();
    expect(screen.getByTestId("current-path").textContent).toBe(
      "/threads/thr-current",
    );
  });
});

describe("useRouteAnchorDelegate portaled overlays", () => {
  it("navigates in-app for a link in the plugin's own portaled menu", () => {
    render(
      <MemoryRouter initialEntries={["/threads/thr-current"]}>
        <RouteNavigationProvider>
          <CurrentPath />
          <PortaledThreadLinkDelegate overlayPluginId="thread-list" />
        </RouteNavigationProvider>
      </MemoryRouter>,
      { wrapper: TestQueryClientProvider },
    );

    const notPrevented = fireEvent.click(
      screen.getByRole("link", { name: "Open next thread" }),
    );

    expect(notPrevented).toBe(false);
    expect(screen.getByTestId("current-path").textContent).toBe(
      "/threads/thr-next",
    );
  });

  it("ignores a link in another plugin's portaled overlay", () => {
    render(
      <MemoryRouter initialEntries={["/threads/thr-current"]}>
        <RouteNavigationProvider>
          <CurrentPath />
          <PortaledThreadLinkDelegate overlayPluginId="other-plugin" />
        </RouteNavigationProvider>
      </MemoryRouter>,
      { wrapper: TestQueryClientProvider },
    );

    const notPrevented = fireEvent.click(
      screen.getByRole("link", { name: "Open next thread" }),
    );

    expect(notPrevented).toBe(true);
    expect(screen.getByTestId("current-path").textContent).toBe(
      "/threads/thr-current",
    );
  });
});

describe("RouteNavigationProvider thread reads", () => {
  type Navigate = ReturnType<typeof useRouteNavigate>;
  interface EntryPoints {
    navigate: Navigate;
    navigateImmediately: Navigate;
  }

  function renderEntryPoints(compact: boolean): {
    queryClient: QueryClient;
    entryPoints: () => EntryPoints;
  } {
    const { queryClient } = createQueryClientTestHarness();
    let current: EntryPoints | null = null;
    function Probe() {
      const onRouteAnchorClick = useRouteAnchorDelegate();
      const navigate = useRouteNavigate();
      const navigateImmediately = useImmediateRouteNavigate();
      useLayoutEffect(() => {
        current = { navigate, navigateImmediately };
      });
      return (
        <div onClick={onRouteAnchorClick}>
          <RouteAnchor href="/projects/proj_a/threads/thr_target">
            Route link
          </RouteAnchor>
          <a href="/projects/proj_a/threads/thr_target?messageSeq=4">
            Delegated link
          </a>
        </div>
      );
    }
    render(
      <QueryClientProvider client={queryClient}>
        <CompactViewportOverrideProvider isCompactViewport={compact}>
          <MemoryRouter initialEntries={["/settings"]}>
            <RouteNavigationProvider>
              <Probe />
            </RouteNavigationProvider>
          </MemoryRouter>
        </CompactViewportOverrideProvider>
      </QueryClientProvider>,
    );
    return {
      queryClient,
      entryPoints: () => {
        if (current === null) throw new Error("probe did not render");
        return current;
      },
    };
  }

  const opens: [string, (entryPoints: () => EntryPoints) => void][] = [
    [
      "a route link",
      () => fireEvent.click(screen.getByRole("link", { name: "Route link" })),
    ],
    [
      "a delegated link",
      () =>
        fireEvent.click(screen.getByRole("link", { name: "Delegated link" })),
    ],
    [
      "route navigation",
      (entryPoints) =>
        act(() =>
          entryPoints().navigate("/projects/proj_a/threads/thr_target"),
        ),
    ],
    [
      "immediate route navigation",
      (entryPoints) =>
        act(() =>
          entryPoints().navigateImmediately(
            "/projects/proj_a/threads/thr_target#msg=4",
          ),
        ),
    ],
  ];

  it.each(opens)(
    "%s starts the thread's detail and timeline reads with the navigation",
    (_name, open) => {
      const { queryClient, entryPoints } = renderEntryPoints(false);
      open(entryPoints);
      for (const key of [
        threadDetailBootstrapQueryKey("thr_target"),
        threadTimelineQueryKey("thr_target"),
      ]) {
        expect(queryClient.getQueryState(key)?.fetchStatus).toBe("fetching");
      }
      queryClient.clear();
    },
  );

  it.each(opens)(
    "%s leaves the reads to the thread view on a compact viewport, where the sidebar drawer is still closing",
    (_name, open) => {
      const { queryClient, entryPoints } = renderEntryPoints(true);
      open(entryPoints);
      expect(queryClient.getQueryCache().getAll()).toEqual([]);
    },
  );

  it("starts no reads for a route that is not a thread", () => {
    const { queryClient, entryPoints } = renderEntryPoints(false);
    act(() => entryPoints().navigateImmediately("/projects/proj_a"));
    expect(queryClient.getQueryCache().getAll()).toEqual([]);
  });
});
