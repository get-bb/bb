import { markCommandPaletteOpen } from "../commandPaletteBus";
import type {
  ResolvedKeybindingsConfig,
  ScopedThreadRef,
} from "@bb-box/agents-shared/types";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@bb-box/agents-shared/keybindings";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, render } from "../../test/render";

const state = vi.hoisted(() => ({
  keybindings: [] as ResolvedKeybindingsConfig,
  params: {} as Record<string, string>,
  workspaceAvailable: true,
  navigate: vi.fn(),
  toast: vi.fn(),
}));

vi.mock(import("@effect/atom-react"), async (original) => ({
  ...(await original()),
  useAtomValue: (() => state.keybindings) as never,
}));
vi.mock(import("@tanstack/react-router"), async (original) => ({
  ...(await original()),
  useNavigate: (() => state.navigate) as never,
  useParams: (() => state.params) as never,
}));
vi.mock(import("../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: unknown) => command) as never,
}));
// The server is known and its shell is live.
vi.mock(import("../state/connection"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  return {
    ...actual,
    pageServerAtom: Atom.make({
      isReady: true,
      server: { label: "Agents", httpBaseUrl: "https://agents.test" },
    }) as never,
  };
});
vi.mock(import("../state/shell"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  return { ...actual, shellStatusAtom: Atom.make("live") as never };
});
vi.mock(import("../state/entities"), async (original) => ({
  ...(await original()),
  readThreadShell: (() => ({
    projectId: "project-1",
    worktreePath: null,
  })) as never,
  readProject: (() =>
    state.workspaceAvailable
      ? { workspaceRoot: "/work/project" }
      : null) as never,
}));
vi.mock(import("~/toasts"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    toastManager: { ...actual.toastManager, add: state.toast },
  };
});

import { useClosedViewStore } from "../closedViewStore";
import {
  selectThreadRightPanelState,
  useRightPanelStore,
} from "../rightPanelStore";
import { useTerminalUiStateStore } from "../terminalUiStateStore";
import { ReopenClosedViewShortcut } from "./ReopenClosedViewShortcut";

const ref = { threadId: "thread-1" } as ScopedThreadRef;

function setup() {
  vi.clearAllMocks();
  Object.assign(state, {
    keybindings: DEFAULT_RESOLVED_KEYBINDINGS,
    params: {},
    workspaceAvailable: true,
  });
  state.navigate.mockResolvedValue(undefined);
  useClosedViewStore.setState({ entries: [] });
  useRightPanelStore.setState({
    byThreadKey: {},
    userActionRevisionByThreadKey: {},
  });
  useTerminalUiStateStore.setState({
    terminalUiStateByThreadKey: {},
    suppressedTerminalIdsByThreadKey: {},
  });
}

async function renderShortcut() {
  await using stack = new AsyncDisposableStack();
  stack.use(
    vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64"),
  );
  stack.use(await render(<ReopenClosedViewShortcut />));
  const environment = stack.move();
  return {
    /** Attaches an element to the document until the test ends. */
    append(element: HTMLElement) {
      document.body.append(element);
      environment.defer(() => element.remove());
      return element;
    },
    [Symbol.asyncDispose]: () => environment.disposeAsync(),
  };
}

function press(target: Element = document.body) {
  const event = new KeyboardEvent("keydown", {
    key: "T",
    ctrlKey: true,
    shiftKey: true,
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  return event;
}

describe("root reopen shortcut", () => {
  it("leaves native shortcuts alone without history or while the palette is open", async () => {
    setup();
    await using _view = await renderShortcut();
    expect(press().defaultPrevented).toBe(false);
    await act(() => {
      useClosedViewStore.getState().remember({
        kind: "panel-tab",
        threadRef: ref,
        surface: { kind: "diff", id: "diff" },
      });
    });
    const closePalette = markCommandPaletteOpen();
    try {
      expect(press().defaultPrevented).toBe(false);
      expect(state.navigate).not.toHaveBeenCalled();
      expect(useClosedViewStore.getState().entries).toHaveLength(1);
    } finally {
      closePalette();
    }
  });

  it("lets the keybinding recorder capture the chord", async () => {
    setup();
    useClosedViewStore.getState().remember({
      kind: "panel-tab",
      threadRef: ref,
      surface: { kind: "diff", id: "diff" },
    });
    await using view = await renderShortcut();
    const recorder = document.createElement("input");
    recorder.dataset.keybindingCapture = "";
    view.append(recorder);
    expect(press(recorder).defaultPrevented).toBe(false);
    expect(useClosedViewStore.getState().entries).toHaveLength(1);
  });

  it.each(["files", "file"] as const)(
    "keeps a failed %s restore retryable without blocking older history",
    async (kind) => {
      setup();
      const store = useClosedViewStore.getState();
      const older = store.remember({
        kind: "panel-tab",
        threadRef: ref,
        surface: { kind: "diff", id: "diff" },
      });
      const failed = store.remember({
        kind: "panel-tab",
        threadRef: ref,
        surface:
          kind === "files"
            ? { kind: "files", id: "files" }
            : {
                kind: "file",
                id: "file:src/app.ts",
                relativePath: "src/app.ts",
                revealLine: null,
                revealRequestId: 0,
              },
      });
      state.workspaceAvailable = false;
      await using _view = await renderShortcut();
      await act(() => {
        press();
      });
      expect(
        useClosedViewStore.getState().entries.map((entry) => entry.id),
      ).toEqual([older, failed]);
      expect(state.navigate).not.toHaveBeenCalled();
      await act(() => {
        press();
      });
      expect(
        selectThreadRightPanelState(
          useRightPanelStore.getState().byThreadKey,
          ref,
        ).activeSurfaceId,
      ).toBe("diff");
      expect(
        useClosedViewStore.getState().entries.map((entry) => entry.id),
      ).toEqual([failed]);
      state.workspaceAvailable = true;
      await act(() => {
        press();
      });
      expect(
        selectThreadRightPanelState(
          useRightPanelStore.getState().byThreadKey,
          ref,
        ).activeSurfaceId,
      ).toBe(kind === "file" ? "file:src/app.ts" : "files");
      expect(useClosedViewStore.getState().entries).toEqual([]);
    },
  );
});
