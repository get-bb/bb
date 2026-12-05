import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  compileResolvedKeybindingsConfig,
  DEFAULT_RESOLVED_KEYBINDINGS,
} from "@bb-box/agents-shared/keybindings";

import { act, fakeTimers, render, stubGlobal } from "../../test/render";
import { RightPanelTabs } from "./RightPanelTabs";

vi.mock("~/hooks/useTheme", () => ({
  useTheme: () => ({ resolvedTheme: "light" }),
}));

const noop = () => undefined;
// An Astryx menu is drawn in a popover layer, which stays in the page while closed.
const OPEN_MENU = ':popover-open [role="menu"]';

async function settle() {
  await act(() => vi.advanceTimersByTimeAsync(0));
  await act(() => vi.advanceTimersToNextFrame());
}

async function renderPanel(
  overrides: Partial<ComponentProps<typeof RightPanelTabs>> = {},
  platform = "MacIntel",
) {
  await using stack = new AsyncDisposableStack();
  stack.use(fakeTimers());
  stack.use(
    stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
        unobserve() {}
      },
    ),
  );
  // Menus wait for exit animations to finish, which never happens under fake timers.
  stack.use(vi.spyOn(Element.prototype, "getAnimations").mockReturnValue([]));
  stack.use(vi.spyOn(navigator, "platform", "get").mockReturnValue(platform));
  const addFiles = vi.fn();
  const panel = (props: Partial<ComponentProps<typeof RightPanelTabs>>) => (
    <RightPanelTabs
      mode="inline"
      open
      keybindings={DEFAULT_RESOLVED_KEYBINDINGS}
      getShortcutContext={() => ({
        terminalFocus: false,
        terminalOpen: false,
        previewFocus: false,
        previewOpen: false,
        isWeb: true,
        isDesktop: false,
      })}
      surfaces={[]}
      activeSurfaceId={null}
      pendingSurfaceIds={new Set()}
      terminalLabelsById={new Map()}
      onActivate={noop}
      onCloseSurface={noop}
      onCloseOtherSurfaces={noop}
      onCloseSurfacesToRight={noop}
      onCloseAllSurfaces={noop}
      onCopyFilePath={noop}
      onAddTerminal={noop}
      onAddDiff={noop}
      onAddFiles={addFiles}
      onAddPullRequests={noop}
      terminalAvailable={false}
      diffAvailable={false}
      filesAvailable
      pullRequestsAvailable={false}
      {...props}
    >
      content
    </RightPanelTabs>
  );
  // Nothing here navigates, and the test router would load on the fake clock too.
  const screen = stack.use(await render(panel(overrides), { router: false }));
  await settle();
  const environment = stack.move();
  return {
    container: screen.container,
    addFiles,
    rerender: async (props: Partial<ComponentProps<typeof RightPanelTabs>>) => {
      await screen.rerender(panel(props));
      await settle();
    },
    [Symbol.asyncDispose]: () => environment.disposeAsync(),
  };
}

async function press(key: string, options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
    ...options,
  });
  await act(() =>
    (document.activeElement ?? document.body).dispatchEvent(event),
  );
  await settle();
  return event;
}

describe("right panel new-tab shortcut", () => {
  it.each(["MacIntel", "Win32", "Linux x86_64"])(
    "opens the menu on %s and chooses a tab",
    async (platform) => {
      await using screen = await renderPanel({}, platform);
      const event = await press(
        "t",
        platform === "MacIntel" ? { metaKey: true } : { ctrlKey: true },
      );
      expect(event.defaultPrevented).toBe(true);
      // agents: the menu lists the surfaces available for the thread and no others.
      expect(document.querySelector(OPEN_MENU)?.textContent).toContain("Files");
      expect(document.querySelector(OPEN_MENU)?.textContent).not.toContain(
        "Linked pull requests",
      );
      expect(document.activeElement?.closest('[role="menu"]')).not.toBeNull();
      expect(
        (
          await press("t", {
            metaKey: platform === "MacIntel",
            ctrlKey: platform !== "MacIntel",
            repeat: true,
          })
        ).defaultPrevented,
      ).toBe(true);
      await press("f");
      expect(screen.addFiles).toHaveBeenCalledOnce();
      expect(document.querySelector(OPEN_MENU)).toBeNull();
    },
  );

  it("opens Files while a closed popup remains mounted", async () => {
    await using screen = await renderPanel();
    const popup = document.createElement("div");
    popup.dataset.slot = "menu-popup";
    popup.dataset.closed = "";
    screen.container.append(popup);

    expect((await press("f")).defaultPrevented).toBe(true);
    expect(screen.addFiles).toHaveBeenCalledOnce();
  });

  it("opens the add-surface menu while a closed popup remains mounted", async () => {
    await using screen = await renderPanel();
    const popup = document.createElement("div");
    popup.dataset.slot = "menu-popup";
    popup.dataset.closed = "";
    screen.container.append(popup);

    expect((await press("t", { metaKey: true })).defaultPrevented).toBe(true);
    expect(document.querySelector(OPEN_MENU)).not.toBeNull();
  });

  it("leaves the shortcut alone while the mounted panel is closed", async () => {
    await using _screen = await renderPanel({ open: false });
    expect((await press("t", { metaKey: true })).defaultPrevented).toBe(false);
    expect(document.querySelector(OPEN_MENU)).toBeNull();
  });

  it.each(["Win32", "Linux x86_64"])(
    "leaves Ctrl+T for the focused terminal on %s",
    async (platform) => {
      await using screen = await renderPanel(
        {
          getShortcutContext: () => ({
            terminalFocus: true,
            terminalOpen: true,
            previewFocus: false,
            previewOpen: false,
            isWeb: true,
            isDesktop: false,
          }),
        },
        platform,
      );
      const terminal = document.createElement("textarea");
      const onKeyDown = vi.fn();
      terminal.addEventListener("keydown", onKeyDown);
      screen.container.append(terminal);
      await act(() => terminal.focus());
      const event = await press("t", { ctrlKey: true });
      expect(event.defaultPrevented).toBe(false);
      expect(onKeyDown).toHaveBeenCalledWith(event);
      expect(document.querySelector(OPEN_MENU)).toBeNull();
    },
  );

  it("uses a custom binding from a text field and closes on Escape", async () => {
    const input = document.createElement("input");
    await using screen = await renderPanel({
      keybindings: compileResolvedKeybindingsConfig([
        { key: "mod+y", command: "rightPanel.new" },
      ]),
    });
    document.body.append(input);
    using _input = { [Symbol.dispose]: () => input.remove() };
    input.focus();
    expect((await press("t", { metaKey: true })).defaultPrevented).toBe(false);
    await press("y", { metaKey: true });
    expect(document.querySelector(OPEN_MENU)).not.toBeNull();
    await press("Escape");
    expect(document.querySelector(OPEN_MENU)).toBeNull();
    // The menu hands focus back to its trigger once its close finishes, a few frames later.
    // Timers are fake here, so advance them instead of polling in real time.
    const trigger = screen.container.querySelector(
      '[aria-label="Add panel surface"]',
    );
    for (
      let frame = 0;
      frame < 10 && document.activeElement !== trigger;
      frame++
    ) {
      await act(() => vi.advanceTimersToNextFrame());
    }
    expect(document.activeElement).toBe(trigger);
  });

  it("does not open over a modal dialog or during text composition", async () => {
    await using screen = await renderPanel();
    expect(
      (await press("t", { metaKey: true, isComposing: true })).defaultPrevented,
    ).toBe(false);
    const dialog = document.createElement("dialog");
    dialog.setAttribute("aria-modal", "true");
    screen.container.append(dialog);
    dialog.showModal();
    expect((await press("f")).defaultPrevented).toBe(false);
    expect(screen.addFiles).not.toHaveBeenCalled();
    expect((await press("t", { metaKey: true })).defaultPrevented).toBe(false);
    expect(document.querySelector(OPEN_MENU)).toBeNull();
    dialog.close();
  });

  it("blocks panel shortcuts while another menu is open", async () => {
    await using screen = await renderPanel();
    const popover = document.createElement("div");
    popover.popover = "manual";
    popover.innerHTML = '<div role="menu"></div>';
    screen.container.append(popover);
    popover.showPopover();

    expect((await press("t", { metaKey: true })).defaultPrevented).toBe(false);
    expect((await press("f")).defaultPrevented).toBe(false);
    // Only the other menu is open.
    expect(document.querySelectorAll(OPEN_MENU)).toHaveLength(1);
    expect(screen.addFiles).not.toHaveBeenCalled();

    popover.hidePopover();
    expect((await press("f")).defaultPrevented).toBe(true);
    expect(screen.addFiles).toHaveBeenCalledOnce();
    expect((await press("t", { metaKey: true })).defaultPrevented).toBe(true);
    expect(document.querySelector(OPEN_MENU)?.textContent).toContain("Files");
    expect(document.activeElement?.closest('[role="menu"]')).not.toBeNull();
  });

  it("supports arrow keys with an existing tab in sheet mode and clears the menu on close", async () => {
    const panel = {
      mode: "sheet" as const,
      surfaces: [{ id: "files" as const, kind: "files" as const }],
    };
    await using screen = await renderPanel(panel);
    await press("t", { metaKey: true });
    await press("ArrowDown");
    await press("ArrowDown");
    await press("ArrowDown");
    expect(document.activeElement?.textContent).toContain("Files");
    await press("Enter");
    expect(screen.addFiles).toHaveBeenCalledOnce();
    await press("t", { metaKey: true });
    await screen.rerender({ ...panel, open: false });
    expect(document.querySelector(OPEN_MENU)).toBeNull();
    await screen.rerender(panel);
    expect(document.querySelector(OPEN_MENU)).toBeNull();
  });
});

describe("right panel tab middle click", () => {
  it("cancels middle-button defaults and closes once while preserving other buttons", async () => {
    const onActivate = vi.fn();
    const onCloseSurface = vi.fn();
    const files = { id: "files" as const, kind: "files" as const };
    await using screen = await renderPanel({
      surfaces: [files],
      activeSurfaceId: files.id,
      onActivate,
      onCloseSurface,
    });
    const tabLabel = screen.container.querySelector(
      "[data-active-tab] span.truncate",
    )!;
    const mouse = async (type: string, button: number) => {
      const event = new MouseEvent(type, {
        button,
        bubbles: true,
        cancelable: true,
      });
      await act(() => tabLabel.dispatchEvent(event));
      return event;
    };

    expect((await mouse("mousedown", 0)).defaultPrevented).toBe(false);
    expect((await mouse("mouseup", 0)).defaultPrevented).toBe(false);
    expect((await mouse("click", 0)).defaultPrevented).toBe(false);
    expect(onActivate).toHaveBeenCalledExactlyOnceWith(files);
    expect((await mouse("mousedown", 2)).defaultPrevented).toBe(false);
    expect((await mouse("mouseup", 2)).defaultPrevented).toBe(false);
    expect((await mouse("auxclick", 2)).defaultPrevented).toBe(false);
    expect(onCloseSurface).not.toHaveBeenCalled();

    expect((await mouse("mousedown", 1)).defaultPrevented).toBe(true);
    expect((await mouse("mouseup", 1)).defaultPrevented).toBe(true);
    expect(onCloseSurface).not.toHaveBeenCalled();
    expect((await mouse("auxclick", 1)).defaultPrevented).toBe(true);
    expect(onCloseSurface).toHaveBeenCalledExactlyOnceWith(files);
    expect(onActivate).toHaveBeenCalledTimes(1);
  });

  // agents: a thread's closed pages are passed in as extra entries (AgentsPanels.tsx).
  it("lists extra entries after the surfaces, with no letter of their own", async () => {
    const reopen = vi.fn();
    await using screen = await renderPanel({
      extraSurfaceActions: [
        {
          id: "notes",
          label: "Field notes",
          icon: () => null,
          onClick: reopen,
        },
      ],
    });
    // The launcher's letters are the surfaces' alone: "f" is Files, not the entry that begins so.
    const launcher = screen.container.querySelector(
      '[aria-label="Open in this panel"]',
    );
    expect(launcher?.getAttribute("data-surface-launcher-keys")).toBe("F");
    expect(launcher?.textContent).toMatch(/Files.*Field notes/);
    await press("f");
    expect(screen.addFiles).toHaveBeenCalledOnce();
    expect(reopen).not.toHaveBeenCalled();
    const row = [...(launcher?.querySelectorAll("button") ?? [])].find(
      (button) => button.textContent === "Field notes",
    );
    await act(() => row?.click());
    await settle();
    expect(reopen).toHaveBeenCalledOnce();

    // The menu lists it under the surfaces, and its own arrow keys reach it.
    await press("t", { metaKey: true });
    expect(document.querySelector(OPEN_MENU)?.textContent).toMatch(
      /Files.*Field notes/,
    );
    for (let presses = 0; presses < 3; presses += 1) {
      if (document.activeElement?.textContent === "Field notes") break;
      await press("ArrowDown");
    }
    expect(document.activeElement?.textContent).toBe("Field notes");
    await press("Enter");
    expect(reopen).toHaveBeenCalledTimes(2);
    expect(screen.addFiles).toHaveBeenCalledOnce();
  });
});
