// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { getDefaultStore } from "jotai";
import type { ExperimentalTerminalRendererProps } from "@get-bb/plugin-sdk";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppNavigationHostProvider } from "@/lib/app-navigation-host";
import { AppCommandProvider } from "@/components/commands/AppCommandProvider";
import { resetCrashedPluginSlots } from "@/components/plugin/PluginSlotMount";
import {
  markPluginFrontendsSettled,
  resetPluginFrontendBootStateForTest,
} from "@/lib/plugin-frontend-boot-state";
import {
  removePluginSlotRegistrations,
  setBuiltinPluginIds,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import { makeTerminalSession } from "@/test/fixtures/terminal-sessions";
import { TerminalHost } from "./TerminalHost";
import {
  terminalRendererProviderAtom,
  usePreloadTerminal,
} from "./terminal-renderer";

vi.mock("@/components/plugin/RequiredPluginNotice", () => ({
  RequiredPluginNotice: ({ pluginId }: { pluginId: string }) => (
    <p>Turn on {pluginId}</p>
  ),
}));
vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemConfig: () => ({
    data: { generalSettings: { terminalCopyOnSelect: true } },
  }),
}));

const session = makeTerminalSession({ status: "running" });

beforeEach(() => {
  window.localStorage.clear();
  markPluginFrontendsSettled();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  for (const pluginId of ["neon", "bb--terminals"]) {
    removePluginSlotRegistrations(pluginId);
    resetCrashedPluginSlots(pluginId);
  }
  setBuiltinPluginIds([]);
  getDefaultStore().set(terminalRendererProviderAtom, "__automatic__");
  vi.restoreAllMocks();
});

function drawWith(
  component: (props: ExperimentalTerminalRendererProps) => React.ReactNode,
  preload?: () => void,
) {
  setPluginSlotRegistrations(
    "neon",
    makePluginRegistrationSet({
      terminalRenderers: [{ id: "neon", title: "Neon", component, preload }],
    }),
  );
}

function show(props: Partial<Parameters<typeof TerminalHost>[0]> = {}) {
  return render(
    <AppCommandProvider>
      <TerminalHost
        autoFocus={false}
        isPanelOpen
        session={session}
        {...props}
      />
    </AppCommandProvider>,
  );
}

it("offers to turn on the Terminals plugin when no plugin draws terminals", () => {
  resetPluginFrontendBootStateForTest();
  show();
  expect(screen.queryByText("Turn on bb--terminals")).toBeNull();
  act(markPluginFrontendsSettled);
  expect(screen.getByText("Turn on bb--terminals")).toBeTruthy();
});

it("preloads the terminal that will be drawn, and survives a broken one", () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const preload = vi.fn(() => {
    throw new Error("offline");
  });
  const view = renderHook(({ isLikely }) => usePreloadTerminal(isLikely), {
    initialProps: { isLikely: false },
  });
  act(() => drawWith(() => null, preload));
  expect(preload).not.toHaveBeenCalled();
  view.rerender({ isLikely: true });
  expect(preload).toHaveBeenCalledOnce();
  expect(error).toHaveBeenCalledOnce();
});

it("shows the bundled terminal when an installed one crashes, and a notice when that crashes too", () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  let isBundledBroken = false;
  setBuiltinPluginIds(["bb--terminals"]);
  setPluginSlotRegistrations(
    "bb--terminals",
    makePluginRegistrationSet({
      terminalRenderers: [
        {
          id: "terminal",
          title: "Terminal",
          component: () => {
            if (isBundledBroken) throw new Error("no canvas");
            return <p>Bundled terminal</p>;
          },
        },
      ],
    }),
  );
  drawWith(() => {
    throw new Error("no canvas");
  });
  const view = show();
  expect(screen.getByText("Bundled terminal")).toBeTruthy();
  isBundledBroken = true;
  view.unmount();
  show();
  expect(screen.getByText("Turn on bb--terminals")).toBeTruthy();
});

it("gives the plugin the user's setting and the panel's links and message box", () => {
  const onOpenLink = vi.fn(() => true);
  const onSelectionAddToChat = vi.fn();
  drawWith(({ copyOnSelect, openUrl, addToChat }) => (
    <>
      <button type="button" onClick={() => openUrl("https://example.com/")}>
        Link, copy on select {String(copyOnSelect)}
      </button>
      <button type="button" onClick={() => addToChat?.("some text")}>
        Quote
      </button>
    </>
  ));
  show({ onOpenLink, onSelectionAddToChat });
  fireEvent.click(screen.getByText("Link, copy on select true"));
  fireEvent.click(screen.getByText("Quote"));
  expect(onOpenLink).toHaveBeenCalledExactlyOnceWith({
    href: "https://example.com/",
  });
  expect(onSelectionAddToChat).toHaveBeenCalledExactlyOnceWith("some text");
});

it.each([
  [{ path: "../main.ts" }, "/main.ts", null],
  [
    { path: "a.ts", cwd: "/other", line: 12, column: 3 },
    "/other/a.ts",
    { kind: "line", line: 12, column: 3 },
  ],
  [
    { path: "/tmp/a.ts", line: 4 },
    "/tmp/a.ts",
    { kind: "line", line: 4, column: null },
  ],
  [{ path: "C:\\src\\a.ts" }, "C:\\src\\a.ts", null],
])("opens %j on the terminal's machine", (file, path, location) => {
  const openFilePreview = vi.fn(() => true);
  drawWith(({ openFile }) => (
    <button type="button" onClick={() => openFile(file)}>
      File
    </button>
  ));
  render(
    <AppNavigationHostProvider capabilities={{ openFilePreview }}>
      <AppCommandProvider>
        <TerminalHost autoFocus={false} isPanelOpen session={session} />
      </AppCommandProvider>
    </AppNavigationHostProvider>,
  );
  fireEvent.click(screen.getByText("File"));
  expect(openFilePreview).toHaveBeenCalledExactlyOnceWith({
    target: { kind: "host", hostId: session.hostId, path },
    location,
  });
});
