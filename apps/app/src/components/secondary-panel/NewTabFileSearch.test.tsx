// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { POINTER_COARSE_QUERY } from "@bb/shared-ui/hooks/use-pointer-coarse";
import { getThreadRecentItemsStorageKey } from "./threadRecentItems";
import { NewTabFileSearch } from "./NewTabFileSearch";

vi.mock("@/hooks/useFileSearchSuggestions", () => ({
  useFileSearchSuggestions: () => ({
    suggestions: [],
    isLoading: false,
    fileSearchError: false,
    isDebouncing: false,
    isUnavailable: false,
  }),
}));

const useHostDirectory = vi.fn((hostId: string | null, _path: null) => ({
  data: hostId === null ? undefined : { directory: "/home/ada" },
}));
vi.mock("@/hooks/queries/host-browse-queries", () => ({
  useHostDirectory: (hostId: string | null, path: null) =>
    useHostDirectory(hostId, path),
}));

vi.mock("@/hooks/queries/host-queries", () => ({
  useHosts: () => ({
    data: [
      { id: "host_a", name: "Alpha" },
      { id: "host_b", name: "Beta" },
    ],
  }),
}));

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.restoreAllMocks();
});

function mockPointerCoarse(matches: boolean) {
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    matches: query === POINTER_COARSE_QUERY && matches,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
}

function renderFileSearch({
  autoFocus,
  onAutoFocusHandled = () => undefined,
}: {
  autoFocus: boolean;
  onAutoFocusHandled?: () => void;
}) {
  render(
    <NewTabFileSearch
      autoFocus={autoFocus}
      projectId="proj_1"
      environmentId="env_1"
      currentThreadId="thr_1"
      actions={[]}
      onAutoFocusHandled={onAutoFocusHandled}
      onSelect={() => {}}
    />,
  );
}

describe("NewTabFileSearch", () => {
  it("does not autofocus when passively remounted", () => {
    mockPointerCoarse(false);
    const focusSpy = vi
      .spyOn(HTMLInputElement.prototype, "focus")
      .mockImplementation(() => {});

    renderFileSearch({ autoFocus: false });

    expect(focusSpy).not.toHaveBeenCalled();
  });

  it("consumes an explicit request without focusing on coarse pointers", () => {
    mockPointerCoarse(true);
    const focusSpy = vi
      .spyOn(HTMLInputElement.prototype, "focus")
      .mockImplementation(() => {});
    const onAutoFocusHandled = vi.fn();

    renderFileSearch({ autoFocus: true, onAutoFocusHandled });

    expect(focusSpy).not.toHaveBeenCalled();
    expect(onAutoFocusHandled).toHaveBeenCalledTimes(1);
  });

  it("autofocuses for an explicit request and consumes it", () => {
    mockPointerCoarse(false);
    const focusSpy = vi
      .spyOn(HTMLInputElement.prototype, "focus")
      .mockImplementation(() => {});
    const onAutoFocusHandled = vi.fn();
    let nextFrame: FrameRequestCallback | undefined;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      nextFrame = callback;
      return 1;
    });

    renderFileSearch({ autoFocus: true, onAutoFocusHandled });

    expect(focusSpy).toHaveBeenCalledTimes(1);
    expect(onAutoFocusHandled).toHaveBeenCalledTimes(1);

    act(() => nextFrame?.(0));

    expect(focusSpy).toHaveBeenCalledTimes(2);
  });

  it("loads machine files alongside existing history and selects the original machine", () => {
    const path = "/tmp/mockup.html";
    const threadId = "thr_recents";
    window.localStorage.setItem(
      getThreadRecentItemsStorageKey({ threadId }),
      JSON.stringify([
        {
          source: "workspace",
          environmentId: "env_a",
          path: "plan.md",
          openedAt: 5,
        },
        {
          source: "workspace",
          environmentId: "env_gone",
          path: "stale.md",
          openedAt: 4,
        },
        { source: "host", hostId: "host_a", path, openedAt: 3 },
        { source: "host", hostId: "host_b", path, openedAt: 2 },
        { source: "workspace", path: "README.md", openedAt: 1 },
      ]),
    );
    const onSelect = vi.fn();
    render(
      <NewTabFileSearch
        autoFocus={false}
        projectId="proj_1"
        environmentId={null}
        currentThreadId={threadId}
        worktrees={[
          {
            id: "env_a",
            hostId: "host_a",
            tag: "branch-a",
            path: "/work",
            unavailableLabel: null,
          },
        ]}
        actions={[]}
        onAutoFocusHandled={() => undefined}
        onSelect={onSelect}
      />,
    );
    const options = screen.getAllByRole("option");
    expect(new Set(options.map((option) => option.id)).size).toBe(4);
    expect(screen.queryByText("stale.md")).toBeNull();
    fireEvent.click(screen.getByText("branch-a"));
    expect(onSelect).toHaveBeenCalledWith({
      source: "workspace",
      environmentId: "env_a",
      path: "plan.md",
    });
    expect(screen.getByText("README.md")).toBeTruthy();
    expect(screen.getByText("Beta")).toBeTruthy();
    fireEvent.click(screen.getByText("Alpha"));
    expect(onSelect).toHaveBeenCalledWith({
      source: "host",
      hostId: "host_a",
      path,
    });
  });

  describe("typed host paths", () => {
    function renderPathSearch(hostPathHostId: string | null) {
      const onSelect = vi.fn();
      render(
        <NewTabFileSearch
          autoFocus={false}
          projectId="proj_1"
          environmentId="env_1"
          hostPathHostId={hostPathHostId}
          currentThreadId="thr_1"
          actions={[]}
          onAutoFocusHandled={() => undefined}
          onSelect={onSelect}
        />,
      );
      const input = screen.getByRole("combobox");
      const search = (query: string) =>
        fireEvent.change(input, { target: { value: query } });
      const pressEnter = () => fireEvent.keyDown(input, { key: "Enter" });
      return { onSelect, pressEnter, search };
    }

    it("opens an absolute path from the thread host", () => {
      const { onSelect, pressEnter, search } = renderPathSearch("host_1");

      search("  /etc/hosts.d/../hosts ");
      expect(screen.getByTitle("/etc/hosts")).toBeTruthy();
      pressEnter();

      expect(onSelect).toHaveBeenCalledWith({
        source: "host",
        path: "/etc/hosts",
      });
    });

    it("expands ~/ against the host home directory", () => {
      const { onSelect, pressEnter, search } = renderPathSearch("host_1");

      search("~/notes/todo.md");
      pressEnter();

      expect(useHostDirectory).toHaveBeenLastCalledWith("host_1", null);
      expect(onSelect).toHaveBeenCalledWith({
        source: "host",
        path: "/home/ada/notes/todo.md",
      });
    });

    it("offers no path result without a host", () => {
      const { onSelect, pressEnter, search } = renderPathSearch(null);

      search("/etc/hosts");
      pressEnter();

      expect(screen.queryByTitle("/etc/hosts")).toBeNull();
      expect(onSelect).not.toHaveBeenCalled();
    });
  });
});
