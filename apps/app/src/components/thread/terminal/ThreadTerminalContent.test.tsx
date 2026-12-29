// @vitest-environment jsdom

import type { TerminalSession } from "@bb/server-contract";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ThreadTerminalContent } from "./ThreadTerminalContent";
import type { ThreadTerminalController } from "./useThreadTerminalController";
import { makeTerminalSession } from "@/test/fixtures/terminal-sessions";

const terminalHost = vi.hoisted(() =>
  vi.fn((props: { autoFocus: boolean; isPanelOpen: boolean }) => (
    <div
      data-testid="terminal-view"
      data-panel-open={String(props.isPanelOpen)}
    />
  )),
);

vi.mock("./TerminalHost", () => ({
  TerminalHost: terminalHost,
  TerminalMissing: () => <p>Turn on Terminals</p>,
  TERMINALS_PLUGIN_ID: "bb--terminals",
}));
vi.mock("@/hooks/queries/plugin-shell-summary-queries", () => ({
  usePluginShellSummary: () =>
    useQuery({ queryKey: ["summary"], queryFn: () => [], enabled: false }),
}));

const session: TerminalSession = makeTerminalSession({
  id: "term_1",
  threadId: "thr_1",
  environmentId: "env_1",
  hostId: "host_1",
  createdAt: 1,
  updatedAt: 1,
});

function noop(): void {}

function controller(
  isPanelOpen: boolean,
  shouldMountTerminalView: boolean = isPanelOpen,
): ThreadTerminalController {
  return {
    activeSession: session,
    handleActiveTerminalSessionChange: () => undefined,
    handleActiveTerminalTitleChange: () => undefined,
    hasTerminalQueryError: false,
    isPanelOpen,
    shouldMountTerminalView,
    start: null,
    terminalBodyMessage: "No terminals",
  };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ThreadTerminalContent", () => {
  it("offers to turn the plugin on, and loads the terminals again after that", async () => {
    const queryClient = new QueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const turn = (enabled: boolean) =>
      queryClient.setQueryData(["summary"], [{ id: "bb--terminals", enabled }]);
    turn(false);
    const view = render(
      <QueryClientProvider client={queryClient}>
        <ThreadTerminalContent
          onCloseStart={noop}
          onRetryStart={noop}
          controller={{ ...controller(true), hasTerminalQueryError: true }}
        />
      </QueryClientProvider>,
    );
    expect(view.getByText("Turn on Terminals")).toBeTruthy();
    expect(invalidate).not.toHaveBeenCalled();
    act(() => void turn(true));
    await view.findByText("Failed to load terminals.");
    expect(invalidate).toHaveBeenCalledOnce();
  });

  it("keeps the mounted terminal view alive while a persisted panel is hidden", () => {
    const rendered = render(
      <ThreadTerminalContent
        onCloseStart={noop}
        onRetryStart={noop}
        autoFocus={false}
        controller={controller(true)}
      />,
    );
    const mountedView = rendered.getByTestId("terminal-view");

    rendered.rerender(
      <ThreadTerminalContent
        onCloseStart={noop}
        onRetryStart={noop}
        autoFocus={false}
        controller={controller(false, true)}
      />,
    );

    const hiddenView = rendered.getByTestId("terminal-view");
    expect(hiddenView).toBe(mountedView);
    expect(hiddenView.dataset.panelOpen).toBe("false");

    rendered.rerender(
      <ThreadTerminalContent
        onCloseStart={noop}
        onRetryStart={noop}
        autoFocus={false}
        controller={controller(true)}
      />,
    );
    expect(rendered.getByTestId("terminal-view")).toBe(mountedView);
  });
});
