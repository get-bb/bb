// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type {
  TerminalConnectOptions,
  TerminalRendererProps,
} from "@get-bb/plugin/ui";
import { Terminal } from "@xterm/xterm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TerminalView } from "./TerminalView";

const copyText = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("./copy-text", () => ({ useCopyText: () => copyText }));
vi.mock("@xterm/addon-webgl", () => {
  throw new Error("WebGL unavailable");
});

const send = vi.fn<(data: string) => void>();
const appKey = vi.fn<(event: KeyboardEvent) => boolean>(() => false);
const addToChat = vi.fn<(text: string) => void>();
let shell: TerminalConnectOptions | null = null;
let terminal: Terminal | null = null;

const props: TerminalRendererProps = {
  session: {
    id: "term_1",
    threadId: null,
    title: "zsh",
    status: "running",
    exitCode: null,
    initialCwd: "/repo",
    hostId: "host_1",
  } as TerminalRendererProps["session"],
  isOpen: true,
  autoFocus: false,
  onAutoFocusHandled: () => {},
  findRequest: 0,
  copyOnSelect: true,
  appearance: {
    fontFamily: "monospace",
    colors: {} as TerminalRendererProps["appearance"]["colors"],
  },
  connect: (options) => {
    shell = options;
    return { send, resize: () => {}, close: () => {} };
  },
  dispatchAppCommandKey: appKey,
  openUrl: () => {},
  openFile: () => {},
  addToChat,
  onTitleChange: () => {},
  tapFeedback: () => {},
};

beforeEach(() => {
  vi.stubGlobal("PointerEvent", MouseEvent);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    measureText: (text: string) => ({ width: text.length * 9 }),
  } as unknown as CanvasRenderingContext2D);
  const open = Terminal.prototype.open;
  vi.spyOn(Terminal.prototype, "open").mockImplementation(function (
    this: Terminal,
    parent: HTMLElement,
  ) {
    terminal = this;
    open.call(this, parent);
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  shell = null;
  terminal = null;
});

const nextFrame = () =>
  act(() => new Promise((resolve) => requestAnimationFrame(resolve)));

async function mount(overrides: Partial<TerminalRendererProps> = {}) {
  const draw = (next: Partial<TerminalRendererProps>) => (
    <TerminalView {...props} {...overrides} {...next} />
  );
  const view = render(draw({}));
  await waitFor(() => expect(shell).not.toBeNull(), { timeout: 10_000 });
  await act(
    () =>
      new Promise<void>((resolve) => {
        shell?.onOutput(new TextEncoder().encode("alpha bravo alpha"), resolve);
      }),
  );
  const drawnTerminal = terminal;
  const textarea = drawnTerminal?.textarea;
  const area = view.container.querySelector(".xterm-screen");
  if (!drawnTerminal || !textarea || area === null)
    throw new Error("Expected a terminal");
  return {
    terminal: drawnTerminal,
    textarea,
    area,
    update: (next: Partial<TerminalRendererProps>) => view.rerender(draw(next)),
  };
}

it.each(["inside", "outside"])(
  "copies only the finished drag that ends %s the terminal, and offers it to the chat",
  async (where) => {
    const { terminal, area } = await mount();
    fireEvent.pointerDown(area, { clientX: 0, clientY: 0 });
    act(() => terminal.select(0, 0, 3));
    await nextFrame();
    expect(copyText).not.toHaveBeenCalled();
    act(() => terminal.select(0, 0, 5));
    fireEvent.pointerUp(where === "inside" ? area : document.body, {
      clientX: 40,
      clientY: 0,
    });
    await waitFor(() =>
      expect(copyText).toHaveBeenCalledExactlyOnceWith(
        "alpha",
        "Selection copied",
        "Failed to copy selection",
      ),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Add to chat" }));
    expect(addToChat).toHaveBeenCalledExactlyOnceWith("alpha");
    expect(terminal.getSelection()).toBe("");
    expect(screen.queryByRole("button", { name: "Add to chat" })).toBeNull();
  },
);

it("follows a change of copy on select without a new terminal", async () => {
  const { terminal, textarea, update } = await mount({ copyOnSelect: false });
  act(() => terminal.select(0, 0, 5));
  await nextFrame();
  expect(copyText).not.toHaveBeenCalled();
  fireEvent.keyDown(textarea, {
    key: "c",
    keyCode: 67,
    ctrlKey: true,
    shiftKey: true,
  });
  expect(copyText).toHaveBeenCalledTimes(1);
  update({ copyOnSelect: true });
  act(() => terminal.select(6, 0, 5));
  await waitFor(() =>
    expect(copyText).toHaveBeenLastCalledWith(
      "bravo",
      "Selection copied",
      "Failed to copy selection",
    ),
  );
  expect(Terminal.prototype.open).toHaveBeenCalledTimes(1);
});

it("pastes the clipboard from the context menu", async () => {
  const readText = vi.fn().mockResolvedValue("echo hello");
  vi.stubGlobal("navigator", { platform: "", clipboard: { readText } });
  const { area } = await mount();
  fireEvent.contextMenu(area);
  fireEvent.click(await screen.findByRole("menuitem", { name: "Paste" }));
  await waitFor(() => expect(send).toHaveBeenCalledWith("echo hello"));
});

it("finds text when bb asks for it, and gives the focus back", async () => {
  const { terminal, textarea, update } = await mount();
  textarea.focus();
  update({ findRequest: 1 });
  const input = await screen.findByRole("textbox", {
    name: "Find in terminal",
  });
  expect(document.activeElement).toBe(input);
  fireEvent.change(input, { target: { value: "alpha" } });
  expect(terminal.getSelection()).toBe("alpha");
  expect(screen.getByRole("status").textContent).toBe("1 of 2");
  await nextFrame();
  expect(copyText).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: "Escape" });
  expect(screen.queryByRole("search")).toBeNull();
  expect(document.activeElement).toBe(textarea);
  update({ findRequest: 2 });
  expect(await screen.findByRole("search")).toBeTruthy();
});

it("does not open find for a request from before it was drawn", async () => {
  const { update } = await mount({ findRequest: 3 });
  expect(screen.queryByRole("search")).toBeNull();
  update({ findRequest: 4 });
  expect(await screen.findByRole("search")).toBeTruthy();
});

it("offers bb every key that the shell does not need, and keeps its repeats", async () => {
  appKey.mockImplementation((event) => event.key === "F5");
  const { textarea } = await mount();
  for (const init of [
    { key: "k", code: "KeyK", ctrlKey: true, keyCode: 75 },
    { key: "Escape", code: "Escape", keyCode: 27 },
  ])
    fireEvent.keyDown(textarea, init);
  expect(appKey).not.toHaveBeenCalled();
  expect(send.mock.calls).toEqual([["\x0b"], ["\x1b"]]);

  const f5 = { key: "F5", code: "F5", keyCode: 116 };
  fireEvent.keyDown(textarea, f5);
  expect(fireEvent.keyDown(textarea, { ...f5, repeat: true })).toBe(false);
  expect(appKey).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledTimes(2);
});
