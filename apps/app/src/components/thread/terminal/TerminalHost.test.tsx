// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { getDefaultStore } from "jotai";
import type { ExperimentalTerminalRendererProps } from "@get-bb/plugin-sdk";
import { afterEach, expect, it, vi } from "vitest";
import { AppNavigationHostProvider } from "@/lib/app-navigation-host";
import { AppCommandProvider } from "@/components/commands/AppCommandProvider";
import { resetCrashedPluginSlots } from "@/components/plugin/PluginSlotMount";
import {
  removePluginSlotRegistrations,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import { makeTerminalSession } from "@/test/fixtures/terminal-sessions";
import { TerminalHost } from "./TerminalHost";
import { terminalRendererProviderAtom } from "./terminal-renderer";

vi.mock("./ThreadTerminalView", () => ({
  ThreadTerminalView: () => <p>bb's own terminal</p>,
}));
vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemConfig: () => ({
    data: { generalSettings: { terminalCopyOnSelect: true } },
  }),
}));

const session = makeTerminalSession({ status: "running" });

afterEach(() => {
  cleanup();
  removePluginSlotRegistrations("neon");
  resetCrashedPluginSlots("neon");
  getDefaultStore().set(terminalRendererProviderAtom, "__automatic__");
  vi.restoreAllMocks();
});

function drawWith(
  component: (props: ExperimentalTerminalRendererProps) => React.ReactNode,
) {
  setPluginSlotRegistrations(
    "neon",
    makePluginRegistrationSet({
      terminalRenderers: [{ id: "neon", title: "Neon", component }],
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

it("draws bb's own terminal until a plugin draws it, and again when the user picks it", () => {
  show();
  expect(screen.getByText("bb's own terminal")).toBeTruthy();
  act(() => drawWith(({ session }) => <p>Neon {session.id}</p>));
  expect(screen.getByText(`Neon ${session.id}`)).toBeTruthy();
  act(() => getDefaultStore().set(terminalRendererProviderAtom, "__builtin__"));
  expect(screen.getByText("bb's own terminal")).toBeTruthy();
});

it("goes back to bb's own terminal when the plugin's one crashes", () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  drawWith(() => {
    throw new Error("no canvas");
  });
  show();
  expect(screen.getByText("bb's own terminal")).toBeTruthy();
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
