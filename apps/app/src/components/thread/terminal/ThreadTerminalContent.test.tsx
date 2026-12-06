// @vitest-environment jsdom

import type { TerminalSession } from "@bb/server-contract";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ThreadTerminalContent } from "./ThreadTerminalContent";
import type { ThreadTerminalController } from "./useThreadTerminalController";
import { makeTerminalSession } from "@/test/fixtures/terminal-sessions";

const threadTerminalView = vi.hoisted(() =>
  vi.fn((props: { autoFocus: boolean; isPanelOpen: boolean }) => (
    <div
      data-testid="terminal-view"
      data-panel-open={String(props.isPanelOpen)}
    />
  )),
);

vi.mock("./ThreadTerminalView", () => ({
  ThreadTerminalView: threadTerminalView,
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
