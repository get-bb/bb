// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { POINTER_COARSE_QUERY } from "@bb/shared-ui/hooks/use-pointer-coarse";
import {
  COMPACT_VIEWPORT_QUERY,
  CompactViewportOverrideProvider,
} from "@bb/shared-ui/hooks/use-compact-viewport";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@bb/shared-ui/dialog";
import { Popover, PopoverContent } from "@bb/shared-ui/popover";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@bb/shared-ui/dropdown-menu";
import { ActionMenuItem } from "@bb/shared-ui/action-menu-items";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb/shared-ui/select";
import { setGestureCommitFeedback } from "@bb/shared-ui/lib/gesture-commit-feedback";
import {
  measureDrawerKeyboardOverlap,
  PersistentResponsiveDrawerShell,
  ResponsiveDrawerShell,
} from "@bb/shared-ui/responsive-overlay";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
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

describe("ResponsiveDrawerShell", () => {
  it("does not create portal nodes before its first open", () => {
    mockPointerCoarse(true);
    render(
      <ResponsiveDrawerShell open={false} onOpenChange={() => {}}>
        <button type="button">Project option</button>
      </ResponsiveDrawerShell>,
    );

    expect(
      document.querySelector("[data-persistent-drawer-content]"),
    ).toBeNull();
    expect(
      document.querySelector("[data-persistent-drawer-backdrop]"),
    ).toBeNull();
  });

  it("starts the persistent shell before it realizes content two frames later", () => {
    mockPointerCoarse(true);
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      frames.push(callback);
      return frames.length;
    });
    const appTree = document.createElement("main");
    document.body.appendChild(appTree);

    try {
      render(
        <ResponsiveDrawerShell
          open={true}
          onOpenChange={() => {}}
          srLabel="Models"
        >
          <button type="button">Choose model</button>
        </ResponsiveDrawerShell>,
      );

      const content = document.querySelector<HTMLElement>(
        "[data-persistent-drawer-content]",
      );
      expect(content?.getAttribute("data-state")).toBe("open");
      expect(
        document.querySelector("[data-responsive-drawer-placeholder]"),
      ).not.toBeNull();
      expect(screen.queryByRole("button", { name: "Choose model" })).toBeNull();
      expect(appTree.hasAttribute("inert")).toBe(false);
      expect(appTree.getAttribute("aria-hidden")).toBeNull();

      act(() => frames.shift()?.(0));
      expect(screen.queryByRole("button", { name: "Choose model" })).toBeNull();
      act(() => frames.shift()?.(16));
      expect(screen.getByRole("button", { name: "Choose model" })).toBeTruthy();
    } finally {
      appTree.remove();
    }
  });

  it("retains realized content across close and reopen", () => {
    mockPointerCoarse(true);
    const frames: FrameRequestCallback[] = [];
    const requestAnimationFrame = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((callback) => {
        frames.push(callback);
        return frames.length;
      });

    const view = render(
      <ResponsiveDrawerShell open={true} onOpenChange={() => {}}>
        <input aria-label="Search models" />
      </ResponsiveDrawerShell>,
    );
    act(() => frames.shift()?.(0));
    act(() => frames.shift()?.(16));
    const input = screen.getByRole("textbox", { name: "Search models" });

    view.rerender(
      <ResponsiveDrawerShell open={false} onOpenChange={() => {}}>
        <input aria-label="Search models" />
      </ResponsiveDrawerShell>,
    );
    expect(
      screen.getByRole("textbox", { name: "Search models", hidden: true }),
    ).toBe(input);

    view.rerender(
      <ResponsiveDrawerShell open={true} onOpenChange={() => {}}>
        <input aria-label="Search models" />
      </ResponsiveDrawerShell>,
    );
    expect(screen.getByRole("textbox", { name: "Search models" })).toBe(input);
    expect(requestAnimationFrame).toHaveBeenCalledTimes(2);
  });

  it("uses the timer fallback when animation frames do not run", () => {
    vi.useFakeTimers();
    vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 1);
    render(
      <ResponsiveDrawerShell open={true} onOpenChange={() => {}}>
        <button type="button">Project option</button>
      </ResponsiveDrawerShell>,
    );
    act(() => {
      vi.advanceTimersByTime(120);
    });
    expect(screen.getByRole("button", { name: "Project option" })).toBeTruthy();
  });
});

describe("responsive Popover", () => {
  it.each([
    ["compact viewports", true, false, false],
    ["coarse pointers", false, true, false],
    ["fine-pointer desktop", false, false, true],
  ])("applies search focus policy on %s", (_, compact, coarse, focused) => {
    vi.useFakeTimers();
    mockPointerCoarse(coarse);
    const focusRef = { current: null as HTMLInputElement | null };
    const content = (ref?: typeof focusRef) => (
      <CompactViewportOverrideProvider isCompactViewport={compact}>
        <Popover defaultOpen>
          <PopoverContent autoFocusRef={ref}>
            {ref ? <input ref={ref} aria-label="Search" /> : null}
          </PopoverContent>
        </Popover>
      </CompactViewportOverrideProvider>
    );

    const view = render(content(focusRef));
    act(() => {
      vi.advanceTimersByTime(120);
    });
    expect(document.activeElement === focusRef.current).toBe(focused);
    view.rerender(content());
    view.rerender(content(focusRef));
    act(() => {
      vi.advanceTimersByTime(120);
    });
    expect(document.activeElement === focusRef.current).toBe(focused);
  });

  it("cancels caller widths on the compact sheet and keeps them on desktop", () => {
    vi.useFakeTimers();
    mockPointerCoarse(true);
    const renderAt = (compact: boolean) =>
      render(
        <CompactViewportOverrideProvider isCompactViewport={compact}>
          <Popover defaultOpen>
            <PopoverContent
              className="w-56 min-w-28 max-w-72"
              style={{ width: "13rem", maxWidth: "13rem", color: "red" }}
              data-testid="width-content"
            >
              <span>Option</span>
            </PopoverContent>
          </Popover>
        </CompactViewportOverrideProvider>,
      );

    const compactView = renderAt(true);
    act(() => {
      vi.advanceTimersByTime(120);
    });
    const sheet = screen.getByTestId("width-content");
    expect(sheet.style.width).toBe("auto");
    expect(sheet.style.minWidth).toBe("auto");
    expect(sheet.style.maxWidth).toBe("none");
    expect(sheet.style.color).toBe("red");
    compactView.unmount();

    renderAt(false);
    const desktop = screen.getByTestId("width-content");
    expect(desktop.className).toContain("w-56");
    expect(desktop.style.width).toBe("13rem");
    expect(desktop.style.maxWidth).toBe("13rem");
  });
});

describe("responsive DropdownMenu", () => {
  it.each([true, false])(
    "renders an action link as the menu item and closes on selection (compact: %s)",
    (isCompactViewport) => {
      vi.useFakeTimers();
      mockPointerCoarse(isCompactViewport);
      const onSelect = vi.fn();
      const onOpenChange = vi.fn();
      render(
        <CompactViewportOverrideProvider isCompactViewport={isCompactViewport}>
          <DropdownMenu defaultOpen onOpenChange={onOpenChange}>
            <DropdownMenuContent>
              <ActionMenuItem
                surface="dropdown"
                icon="Settings"
                href="#project-settings"
                onSelect={onSelect}
              >
                Project settings
              </ActionMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </CompactViewportOverrideProvider>,
      );
      act(() => {
        vi.advanceTimersByTime(120);
      });

      const item = screen.getByRole("menuitem", { name: "Project settings" });
      expect(item.tagName).toBe("A");
      expect(item.getAttribute("href")).toBe("#project-settings");
      expect(item.closest("button")).toBeNull();
      expect(item.querySelector('[data-icon="Settings"]')?.parentElement).toBe(
        item,
      );
      fireEvent.click(item);
      expect(onSelect).toHaveBeenCalledTimes(1);
      expect(onOpenChange).toHaveBeenCalledWith(false);
    },
  );

  it("keeps its compact width reset when the caller passes an inline style", () => {
    vi.useFakeTimers();
    mockPointerCoarse(true);
    render(
      <CompactViewportOverrideProvider isCompactViewport={true}>
        <DropdownMenu defaultOpen>
          <DropdownMenuContent
            className="w-64"
            style={{ maxWidth: "17rem", color: "red" }}
            data-testid="menu-content"
          >
            <span>Item</span>
          </DropdownMenuContent>
        </DropdownMenu>
      </CompactViewportOverrideProvider>,
    );
    act(() => {
      vi.advanceTimersByTime(120);
    });

    const sheet = screen.getByTestId("menu-content");
    expect(sheet.style.width).toBe("auto");
    expect(sheet.style.minWidth).toBe("auto");
    expect(sheet.style.maxWidth).toBe("none");
    expect(sheet.style.color).toBe("red");
  });

  it("draws an item from a separately bundled copy inside its compact sheet", async () => {
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      matches:
        query === COMPACT_VIEWPORT_QUERY || query === POINTER_COARSE_QUERY,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }));
    vi.resetModules();
    const pluginCopy = await import("@bb/shared-ui/dropdown-menu");
    expect(pluginCopy.DropdownMenuItem).not.toBe(DropdownMenuItem);
    vi.useFakeTimers();
    const onSelect = vi.fn();
    render(
      <pluginCopy.DropdownMenu defaultOpen>
        <pluginCopy.DropdownMenuContent mobileTitle="Send options">
          <DropdownMenuItem onSelect={onSelect}>Save draft</DropdownMenuItem>
        </pluginCopy.DropdownMenuContent>
      </pluginCopy.DropdownMenu>,
    );
    act(() => {
      vi.advanceTimersByTime(120);
    });

    fireEvent.click(screen.getByRole("menuitem", { name: "Save draft" }));
    expect(onSelect).toHaveBeenCalledTimes(1);
  });
});

type DismissalCaseProps = {
  onOpenChange: (open: boolean) => void;
  guard: (event: Event) => void;
};

const compactDismissalCases: [
  string,
  (props: DismissalCaseProps) => React.ReactElement,
][] = [
  [
    "Dialog",
    ({ onOpenChange, guard }) => (
      <Dialog open onOpenChange={onOpenChange}>
        <DialogContent
          onEscapeKeyDown={guard}
          onPointerDownOutside={guard}
          onInteractOutside={guard}
        >
          <DialogTitle>Details</DialogTitle>
        </DialogContent>
      </Dialog>
    ),
  ],
  [
    "Popover",
    ({ onOpenChange, guard }) => (
      <Popover open onOpenChange={onOpenChange}>
        <PopoverContent
          onEscapeKeyDown={guard}
          onPointerDownOutside={guard}
          onInteractOutside={guard}
        >
          Details
        </PopoverContent>
      </Popover>
    ),
  ],
  [
    "DropdownMenu",
    ({ onOpenChange, guard }) => (
      <DropdownMenu open onOpenChange={onOpenChange}>
        <DropdownMenuContent
          onEscapeKeyDown={guard}
          onPointerDownOutside={guard}
          onInteractOutside={guard}
        >
          Details
        </DropdownMenuContent>
      </DropdownMenu>
    ),
  ],
  [
    "Select",
    ({ onOpenChange, guard }) => (
      <Select open onOpenChange={onOpenChange} defaultValue="details">
        <SelectTrigger aria-label="Details">
          <SelectValue />
        </SelectTrigger>
        <SelectContent onEscapeKeyDown={guard} onPointerDownOutside={guard}>
          <SelectItem value="details">Details</SelectItem>
        </SelectContent>
      </Select>
    ),
  ],
];

describe("compact overlay dismissal callbacks", () => {
  it.each(compactDismissalCases)(
    "lets %s callers veto Escape and backdrop dismissal",
    (_, renderOverlay) => {
      mockPointerCoarse(true);
      const onOpenChange = vi.fn();
      let vetoed = true;
      const guard = vi.fn((event: Event) => {
        if (vetoed) event.preventDefault();
      });
      render(
        <CompactViewportOverrideProvider isCompactViewport>
          {renderOverlay({ onOpenChange, guard })}
        </CompactViewportOverrideProvider>,
      );
      const backdrop = document.querySelector<HTMLElement>(
        '[data-persistent-drawer-backdrop][data-state="open"]',
      ) as HTMLElement;

      fireEvent.keyDown(document.body, { key: "Escape" });
      fireEvent.pointerDown(backdrop);
      fireEvent.click(backdrop);
      expect(onOpenChange).not.toHaveBeenCalled();
      const [escape, ...outside] = guard.mock.calls.map(([event]) => event);
      expect(escape).toBeInstanceOf(KeyboardEvent);
      expect(outside.length).toBeGreaterThan(0);
      for (const event of outside) {
        expect(event).toBeInstanceOf(CustomEvent);
        expect(
          (event as CustomEvent<{ originalEvent: Event }>).detail.originalEvent
            .type,
        ).toBe("pointerdown");
      }

      vetoed = false;
      fireEvent.keyDown(document.body, { key: "Escape" });
      expect(onOpenChange).toHaveBeenLastCalledWith(false);
      fireEvent.pointerDown(backdrop);
      fireEvent.click(backdrop);
      expect(onOpenChange).toHaveBeenCalledTimes(2);
    },
  );
});

describe("responsive Dialog", () => {
  it("keeps showing its last open content until the compact close animation settles", () => {
    vi.useFakeTimers();
    mockPointerCoarse(true);
    vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 1);
    const renderAt = (target: string | null) => (
      <CompactViewportOverrideProvider isCompactViewport>
        <Dialog open={target !== null}>
          <DialogContent>
            <DialogTitle>Rename</DialogTitle>
            {target ? <p>Renaming {target}</p> : null}
          </DialogContent>
        </Dialog>
      </CompactViewportOverrideProvider>
    );

    const view = render(renderAt("alpha"));
    act(() => {
      vi.advanceTimersByTime(120);
    });
    expect(screen.getByText("Renaming alpha")).toBeTruthy();

    view.rerender(renderAt(null));
    expect(screen.getByText("Renaming alpha")).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.queryByText("Renaming alpha")).toBeNull();

    view.rerender(renderAt("beta"));
    expect(screen.getByText("Renaming beta")).toBeTruthy();
  });

  it("links the persistent mobile dialog to its title and description", () => {
    mockPointerCoarse(true);
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      frames.push(callback);
      return frames.length;
    });

    render(
      <CompactViewportOverrideProvider isCompactViewport>
        <Dialog open>
          <DialogContent>
            <DialogTitle>New project</DialogTitle>
            <DialogDescription>Choose a project location.</DialogDescription>
          </DialogContent>
        </Dialog>
      </CompactViewportOverrideProvider>,
    );

    act(() => frames.shift()?.(0));
    act(() => frames.shift()?.(16));

    const dialog = screen.getByRole("dialog", { name: "New project" });
    expect(dialog.getAttribute("aria-describedby")).toBe(
      screen.getByText("Choose a project location.").id,
    );
  });

  it("uses custom IDs and asChild elements for mobile dialog labels", () => {
    mockPointerCoarse(true);
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      frames.push(callback);
      return frames.length;
    });

    render(
      <CompactViewportOverrideProvider isCompactViewport>
        <Dialog open>
          <DialogContent>
            <DialogTitle asChild id="custom-title">
              <h3>Custom project</h3>
            </DialogTitle>
            <DialogDescription asChild id="custom-description">
              <div>Custom project details.</div>
            </DialogDescription>
          </DialogContent>
        </Dialog>
      </CompactViewportOverrideProvider>,
    );

    act(() => frames.shift()?.(0));
    act(() => frames.shift()?.(16));

    const dialog = screen.getByRole("dialog", { name: "Custom project" });
    expect(screen.getByRole("heading", { level: 3 }).id).toBe("custom-title");
    expect(dialog.getAttribute("aria-labelledby")).toBe("custom-title");
    expect(dialog.getAttribute("aria-describedby")).toBe("custom-description");
    expect(document.querySelector("#custom-description")?.tagName).toBe("DIV");
  });
});

describe("PersistentResponsiveDrawerShell", () => {
  it("opens without applying modal state to the app tree", () => {
    mockPointerCoarse(true);
    const onContentAnimationEnd = vi.fn();
    const view = render(
      <>
        <main data-testid="large-app-tree" />
        <PersistentResponsiveDrawerShell
          open={false}
          onOpenChange={() => {}}
          srLabel="Details"
          onContentAnimationEnd={onContentAnimationEnd}
        >
          <button type="button">Panel action</button>
        </PersistentResponsiveDrawerShell>
      </>,
    );

    const appTree = screen.getByTestId("large-app-tree");
    const content = document.querySelector<HTMLElement>(
      "[data-persistent-drawer-content]",
    );
    expect(content).not.toBeNull();
    expect(content?.getAttribute("aria-hidden")).toBe("true");
    expect(appTree.getAttribute("aria-hidden")).toBeNull();
    expect(appTree.hasAttribute("inert")).toBe(false);
    const backdrop = document.querySelector<HTMLElement>(
      "[data-persistent-drawer-backdrop]",
    );
    expect(backdrop?.className).not.toContain("backdrop-blur");

    view.rerender(
      <>
        <main data-testid="large-app-tree" />
        <PersistentResponsiveDrawerShell
          open={true}
          onOpenChange={() => {}}
          srLabel="Details"
          onContentAnimationEnd={onContentAnimationEnd}
        >
          <button type="button">Panel action</button>
        </PersistentResponsiveDrawerShell>
      </>,
    );

    expect(content?.getAttribute("aria-hidden")).toBe("false");
    expect(appTree.getAttribute("aria-hidden")).toBeNull();
    fireEvent.transitionEnd(content as HTMLElement, {
      propertyName: "transform",
    });
    expect(onContentAnimationEnd).toHaveBeenLastCalledWith(true);
  });

  it("closes from the backdrop and the Escape key", () => {
    mockPointerCoarse(true);
    const onOpenChange = vi.fn();
    render(
      <PersistentResponsiveDrawerShell
        open={true}
        onOpenChange={onOpenChange}
        srLabel="Details"
      >
        <button type="button">Panel action</button>
      </PersistentResponsiveDrawerShell>,
    );

    fireEvent.click(
      document.querySelector<HTMLElement>(
        "[data-persistent-drawer-backdrop]",
      ) as HTMLElement,
    );
    expect(onOpenChange).toHaveBeenLastCalledWith(false);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
    expect(onOpenChange).toHaveBeenCalledTimes(2);
  });

  it("lets a nested portaled surface handle Escape first", () => {
    mockPointerCoarse(true);
    const onOpenChange = vi.fn();
    const onEscapeKeyDown = vi.fn();
    render(
      <PersistentResponsiveDrawerShell
        open={true}
        onOpenChange={onOpenChange}
        onEscapeKeyDown={onEscapeKeyDown}
        srLabel="Details"
      >
        <button type="button">Panel action</button>
      </PersistentResponsiveDrawerShell>,
    );

    const nestedAction = document.createElement("button");
    nestedAction.setAttribute("data-bb-portaled-overlay", "");
    nestedAction.addEventListener("keydown", (event) => {
      event.preventDefault();
    });
    document.body.appendChild(nestedAction);

    try {
      fireEvent.keyDown(nestedAction, { key: "Escape" });
      expect(onEscapeKeyDown).not.toHaveBeenCalled();
      expect(onOpenChange).not.toHaveBeenCalled();
    } finally {
      nestedAction.remove();
    }
  });

  it("does not take Tab focus from a portaled child surface", () => {
    mockPointerCoarse(true);
    render(
      <PersistentResponsiveDrawerShell
        open={true}
        onOpenChange={() => {}}
        srLabel="Details"
      >
        <button type="button">Panel action</button>
      </PersistentResponsiveDrawerShell>,
    );

    const nestedAction = document.createElement("button");
    nestedAction.setAttribute("data-bb-portaled-overlay", "");
    document.body.appendChild(nestedAction);
    nestedAction.focus();

    try {
      fireEvent.keyDown(nestedAction, { key: "Tab" });
      expect(document.activeElement).toBe(nestedAction);
      fireEvent.keyDown(nestedAction, { key: "Tab", shiftKey: true });
      expect(document.activeElement).toBe(nestedAction);
    } finally {
      nestedAction.remove();
    }
  });

  it("closes nested drawers from the top and then closes the parent", () => {
    mockPointerCoarse(true);

    function NestedDrawers() {
      const [parentOpen, setParentOpen] = useState(true);
      const [childOpen, setChildOpen] = useState(false);
      return (
        <>
          <output data-testid="parent-state">{String(parentOpen)}</output>
          <output data-testid="child-state">{String(childOpen)}</output>
          <PersistentResponsiveDrawerShell
            open={parentOpen}
            onOpenChange={setParentOpen}
            srLabel="Parent"
          >
            <button type="button">Parent action</button>
            <button type="button" onClick={() => setChildOpen(true)}>
              Open child
            </button>
            <PersistentResponsiveDrawerShell
              open={childOpen}
              onOpenChange={setChildOpen}
              srLabel="Child"
            >
              <button type="button">Child action</button>
            </PersistentResponsiveDrawerShell>
          </PersistentResponsiveDrawerShell>
        </>
      );
    }

    render(<NestedDrawers />);
    fireEvent.click(screen.getByRole("button", { name: "Open child" }));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByTestId("child-state").textContent).toBe("false");
    expect(screen.getByTestId("parent-state").textContent).toBe("true");

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByTestId("parent-state").textContent).toBe("false");
  });

  it("closes the top drawer first when it comes from a separately bundled copy", async () => {
    mockPointerCoarse(true);
    vi.resetModules();
    const pluginCopy = await import("@bb/shared-ui/responsive-overlay");
    const PluginDrawerShell = pluginCopy.PersistentResponsiveDrawerShell;
    expect(PluginDrawerShell).not.toBe(PersistentResponsiveDrawerShell);

    function HostShelfWithPluginDialog() {
      const [shelfOpen, setShelfOpen] = useState(true);
      const [dialogOpen, setDialogOpen] = useState(false);
      return (
        <>
          <output data-testid="shelf-state">{String(shelfOpen)}</output>
          <output data-testid="dialog-state">{String(dialogOpen)}</output>
          <PersistentResponsiveDrawerShell
            open={shelfOpen}
            onOpenChange={setShelfOpen}
            srLabel="Right panel"
          >
            <button type="button" onClick={() => setDialogOpen(true)}>
              New project
            </button>
            <PluginDrawerShell
              open={dialogOpen}
              onOpenChange={setDialogOpen}
              srLabel="New project"
            >
              <input aria-label="Project name" />
            </PluginDrawerShell>
          </PersistentResponsiveDrawerShell>
        </>
      );
    }

    render(<HostShelfWithPluginDialog />);
    fireEvent.click(screen.getByRole("button", { name: "New project" }));
    const pluginDialog = screen.getByRole("dialog", { name: "New project" });
    const name = screen.getByRole("textbox", { name: "Project name" });
    name.focus();

    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Tab" });
    expect(pluginDialog.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    expect(screen.getByTestId("dialog-state").textContent).toBe("false");
    expect(screen.getByTestId("shelf-state").textContent).toBe("true");

    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    expect(screen.getByTestId("shelf-state").textContent).toBe("false");
  });

  it("traps focus on coarse pointers and restores the trigger after close", () => {
    mockPointerCoarse(true);
    const onAfterCloseAutoFocus = vi.fn();

    function FocusDrawer() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Open details
          </button>
          <PersistentResponsiveDrawerShell
            open={open}
            onOpenChange={setOpen}
            onAfterCloseAutoFocus={() =>
              onAfterCloseAutoFocus(document.activeElement)
            }
            srLabel="Details"
          >
            <button type="button">First action</button>
            <button type="button">Last action</button>
          </PersistentResponsiveDrawerShell>
        </>
      );
    }

    render(<FocusDrawer />);
    const trigger = screen.getByRole("button", { name: "Open details" });
    trigger.focus();
    fireEvent.click(trigger);
    const panel = screen.getByRole("dialog", { name: "Details" });
    expect(document.activeElement).toBe(panel);

    fireEvent.keyDown(document, { key: "Tab" });
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "First action" }),
    );
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Last action" }),
    );

    fireEvent.keyDown(document, { key: "Escape" });
    expect(document.activeElement).toBe(trigger);
    expect(onAfterCloseAutoFocus).toHaveBeenCalledOnce();
    expect(onAfterCloseAutoFocus).toHaveBeenCalledWith(trigger);
  });

  it("retries focus restoration after closing chrome becomes visible", () => {
    mockPointerCoarse(true);
    const onAfterCloseAutoFocus = vi.fn();
    let frameCallback: FrameRequestCallback | undefined;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      frameCallback = callback;
      return 1;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    function FocusDrawer() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Open details
          </button>
          <PersistentResponsiveDrawerShell
            open={open}
            onOpenChange={setOpen}
            onAfterCloseAutoFocus={onAfterCloseAutoFocus}
            srLabel="Details"
          >
            <button type="button">Panel action</button>
          </PersistentResponsiveDrawerShell>
        </>
      );
    }

    render(<FocusDrawer />);
    const trigger = screen.getByRole("button", { name: "Open details" });
    trigger.focus();
    fireEvent.click(trigger);
    const nativeFocus = trigger.focus.bind(trigger);
    let restoreAttempts = 0;
    vi.spyOn(trigger, "focus").mockImplementation((options) => {
      restoreAttempts += 1;
      if (restoreAttempts > 1) nativeFocus(options);
    });

    fireEvent.keyDown(document, { key: "Escape" });
    expect(document.activeElement).not.toBe(trigger);
    expect(onAfterCloseAutoFocus).not.toHaveBeenCalled();
    act(() => frameCallback?.(0));
    expect(document.activeElement).toBe(trigger);
    expect(onAfterCloseAutoFocus).toHaveBeenCalledOnce();
  });

  it("keeps panel focus and uses the latest close callback after a parent rerender", () => {
    mockPointerCoarse(false);
    const requestAnimationFrame = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((callback) => {
        callback(performance.now());
        return 1;
      });
    const firstOnOpenChange = vi.fn();
    const nextOnOpenChange = vi.fn();
    const view = render(
      <PersistentResponsiveDrawerShell
        open={true}
        onOpenChange={firstOnOpenChange}
        srLabel="Details"
      >
        <input aria-label="Panel input" />
      </PersistentResponsiveDrawerShell>,
    );
    const input = screen.getByRole("textbox", { name: "Panel input" });
    input.focus();

    view.rerender(
      <PersistentResponsiveDrawerShell
        open={true}
        onOpenChange={nextOnOpenChange}
        srLabel="Details"
      >
        <input aria-label="Panel input" />
      </PersistentResponsiveDrawerShell>,
    );

    expect(requestAnimationFrame).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input);
    fireEvent.click(
      document.querySelector<HTMLElement>(
        "[data-persistent-drawer-backdrop]",
      ) as HTMLElement,
    );
    expect(firstOnOpenChange).not.toHaveBeenCalled();
    expect(nextOnOpenChange).toHaveBeenCalledWith(false);
    requestAnimationFrame.mockRestore();
  });

  it("closes when the handle is released past the sheet midpoint", () => {
    mockPointerCoarse(true);
    const onOpenChange = vi.fn();
    render(
      <PersistentResponsiveDrawerShell
        open={true}
        onOpenChange={onOpenChange}
        srLabel="Details"
      >
        <button type="button">Panel action</button>
      </PersistentResponsiveDrawerShell>,
    );

    const content = document.querySelector<HTMLElement>(
      "[data-persistent-drawer-content]",
    ) as HTMLElement;
    const handle = document.querySelector<HTMLElement>(
      "[data-persistent-drawer-handle]",
    ) as HTMLElement;
    const readHeight = vi.fn(() => 400);
    Object.defineProperty(content, "clientHeight", {
      configurable: true,
      get: readHeight,
    });
    handle.setPointerCapture = vi.fn();

    fireEvent.pointerDown(handle, {
      button: 0,
      clientY: 200,
      pointerId: 1,
    });
    fireEvent.pointerMove(handle, { clientY: 430, pointerId: 1 });
    fireEvent.pointerUp(handle, { clientY: 430, pointerId: 1 });

    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(readHeight).toHaveBeenCalledTimes(1);
  });
});

describe("measureDrawerKeyboardOverlap", () => {
  it("reports the software keyboard overlap and ignores small insets", () => {
    expect(
      measureDrawerKeyboardOverlap({
        layoutViewportHeight: 844,
        visualViewportHeight: 508,
        visualViewportOffsetTop: 0,
      }),
    ).toBe(336);

    expect(
      measureDrawerKeyboardOverlap({
        layoutViewportHeight: 844,
        visualViewportHeight: 800,
        visualViewportOffsetTop: 0,
      }),
    ).toBe(0);
  });

  it("subtracts a panned visual viewport from the overlap", () => {
    expect(
      measureDrawerKeyboardOverlap({
        layoutViewportHeight: 844,
        visualViewportHeight: 508,
        visualViewportOffsetTop: 120,
      }),
    ).toBe(216);
  });
});

describe("drawer software keyboard inset", () => {
  function mockVisualViewport(height: number) {
    const listeners = new Map<string, Set<() => void>>();
    const visualViewport = {
      height,
      offsetTop: 0,
      scale: 1,
      addEventListener: (type: string, listener: () => void) => {
        const set = listeners.get(type) ?? new Set<() => void>();
        set.add(listener);
        listeners.set(type, set);
      },
      removeEventListener: (type: string, listener: () => void) => {
        listeners.get(type)?.delete(listener);
      },
    };
    const original = Object.getOwnPropertyDescriptor(window, "visualViewport");
    Object.defineProperty(window, "visualViewport", {
      configurable: true,
      value: visualViewport,
    });
    return {
      visualViewport,
      emit: (type: string) => {
        for (const listener of listeners.get(type) ?? []) listener();
      },
      restore: () => {
        if (original === undefined) {
          Reflect.deleteProperty(window, "visualViewport");
          return;
        }
        Object.defineProperty(window, "visualViewport", original);
      },
    };
  }

  it("lifts the panel above the keyboard and restores it when dismissed", () => {
    mockPointerCoarse(true);
    Object.defineProperty(document.documentElement, "clientHeight", {
      configurable: true,
      value: 844,
    });
    const viewport = mockVisualViewport(844);
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      frames.push(callback);
      return frames.length;
    });

    try {
      render(
        <PersistentResponsiveDrawerShell
          open={true}
          onOpenChange={() => {}}
          srLabel="Model"
        >
          <button type="button">Panel action</button>
        </PersistentResponsiveDrawerShell>,
      );
      const panel = document.querySelector<HTMLElement>(
        "[data-persistent-drawer-content]",
      ) as HTMLElement;
      expect(panel.style.bottom).toBe("");

      act(() => {
        viewport.visualViewport.height = 508;
        viewport.emit("resize");
        for (const frame of frames.splice(0)) frame(0);
      });
      expect(panel.style.bottom).toBe("336px");
      expect(panel.style.getPropertyValue("--bb-drawer-keyboard-inset")).toBe(
        "336px",
      );

      act(() => {
        viewport.visualViewport.height = 844;
        viewport.emit("resize");
        for (const frame of frames.splice(0)) frame(0);
      });
      expect(panel.style.bottom).toBe("");
      expect(panel.style.getPropertyValue("--bb-drawer-keyboard-inset")).toBe(
        "",
      );
    } finally {
      viewport.restore();
    }
  });

  it("does not treat a zoomed and panned viewport as a keyboard", () => {
    mockPointerCoarse(true);
    Object.defineProperty(document.documentElement, "clientHeight", {
      configurable: true,
      value: 844,
    });
    const viewport = mockVisualViewport(844);
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      frames.push(callback);
      return frames.length;
    });

    try {
      render(
        <PersistentResponsiveDrawerShell
          open={true}
          onOpenChange={() => {}}
          srLabel="Image preview"
        >
          <img src="/preview.png" alt="Preview" />
        </PersistentResponsiveDrawerShell>,
      );
      const panel = document.querySelector<HTMLElement>(
        "[data-persistent-drawer-content]",
      ) as HTMLElement;

      act(() => {
        viewport.visualViewport.height = 422;
        viewport.visualViewport.offsetTop = 140;
        viewport.visualViewport.scale = 2;
        viewport.emit("resize");
        viewport.emit("scroll");
        for (const frame of frames.splice(0)) frame(0);
      });

      expect(panel.style.bottom).toBe("");
      expect(panel.style.getPropertyValue("--bb-drawer-keyboard-inset")).toBe(
        "",
      );
    } finally {
      viewport.restore();
    }
  });
});

describe("PersistentResponsiveDrawerShell drag physics", () => {
  function touchList(touches: Touch[]): TouchList {
    const list = {
      length: touches.length,
      item: (i: number) => touches[i] ?? null,
    };
    touches.forEach((touch, index) => {
      Object.defineProperty(list, index, { value: touch });
    });
    return list as unknown as TouchList;
  }

  function fireSheetTouch(
    target: Element,
    type: "touchstart" | "touchmove" | "touchend",
    clientY: number,
  ) {
    const touch = { identifier: 1, clientX: 100, clientY } as Touch;
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperties(event, {
      touches: { value: touchList(type === "touchend" ? [] : [touch]) },
      changedTouches: { value: touchList([touch]) },
    });
    fireEvent(target, event);
  }

  function renderSheet() {
    vi.useFakeTimers();
    mockPointerCoarse(true);
    const onOpenChange = vi.fn();
    render(
      <PersistentResponsiveDrawerShell
        open={true}
        onOpenChange={onOpenChange}
        srLabel="Details"
      >
        <div data-testid="sheet-scroller" style={{ overflowY: "auto" }}>
          <button type="button">Panel action</button>
        </div>
      </PersistentResponsiveDrawerShell>,
    );
    const content = document.querySelector<HTMLElement>(
      "[data-persistent-drawer-content]",
    ) as HTMLElement;
    Object.defineProperty(content, "clientHeight", { value: 400 });
    return {
      content,
      onOpenChange,
      scroller: screen.getByTestId("sheet-scroller"),
    };
  }

  function flickDown(target: Element) {
    fireSheetTouch(target, "touchstart", 200);
    vi.advanceTimersByTime(16);
    fireSheetTouch(target, "touchmove", 215);
    vi.advanceTimersByTime(16);
    fireSheetTouch(target, "touchmove", 245);
    vi.advanceTimersByTime(8);
    fireSheetTouch(target, "touchend", 255);
  }

  it("dismisses from a quick pull-down on content scrolled to the top", () => {
    const { content, onOpenChange, scroller } = renderSheet();

    flickDown(scroller);

    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(content.style.transform).toBe("translate3d(0, 400px, 0)");
  });

  it("leaves a pull-down to the content while it is scrolled", () => {
    const { content, onOpenChange, scroller } = renderSheet();
    scroller.scrollTop = 40;

    flickDown(scroller);

    expect(onOpenChange).not.toHaveBeenCalled();
    expect(content.style.transform).toBe("translate3d(0, 0, 0)");
  });

  it("plays the app's gesture-commit feedback when a pull dismisses the sheet", () => {
    const feedback = vi.fn();
    setGestureCommitFeedback(document, feedback);
    const { scroller } = renderSheet();

    flickDown(scroller);

    expect(feedback).toHaveBeenCalledOnce();
    setGestureCommitFeedback(document, null);
  });

  it("claims touchmove only for a gesture that can still dismiss", () => {
    const { content, scroller } = renderSheet();
    const add = vi.spyOn(content, "addEventListener");
    const remove = vi.spyOn(content, "removeEventListener");
    const blockingMoves = () =>
      add.mock.calls.filter(
        ([type, , options]) =>
          type === "touchmove" &&
          typeof options === "object" &&
          options.passive === false,
      ).length;

    scroller.scrollTop = 40;
    fireSheetTouch(scroller, "touchstart", 200);
    expect(blockingMoves()).toBe(0);
    fireSheetTouch(scroller, "touchend", 200);

    scroller.scrollTop = 0;
    fireSheetTouch(scroller, "touchstart", 200);
    expect(blockingMoves()).toBe(1);
    vi.advanceTimersByTime(16);
    fireSheetTouch(scroller, "touchmove", 180);
    expect(
      remove.mock.calls.filter(([type]) => type === "touchmove"),
    ).toHaveLength(1);
  });

  it("covers the full rubber-band travel above the sheet with its own surface", () => {
    const { content } = renderSheet();
    const handle = document.querySelector<HTMLElement>(
      "[data-persistent-drawer-handle]",
    ) as HTMLElement;
    handle.setPointerCapture = vi.fn();
    const fill = content.querySelector<HTMLElement>(
      "[data-persistent-drawer-overscroll]",
    ) as HTMLElement;

    fireEvent.pointerDown(handle, { button: 0, clientY: 800, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientY: -5000, pointerId: 1 });
    const offset = Number(/, (-?[\d.]+)px/.exec(content.style.transform)?.[1]);

    expect(fill.className).toContain("h-full");
    expect(-offset).toBeLessThan(400);
  });

  it("does not fade the backdrop when reduced motion is requested", () => {
    vi.useFakeTimers();
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      matches:
        query === "(prefers-reduced-motion: reduce)" ||
        query === POINTER_COARSE_QUERY,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }));
    render(
      <PersistentResponsiveDrawerShell
        open={true}
        onOpenChange={vi.fn()}
        srLabel="Details"
      >
        <div data-testid="sheet-scroller" />
      </PersistentResponsiveDrawerShell>,
    );
    const backdrop = document.querySelector<HTMLElement>(
      "[data-persistent-drawer-backdrop]",
    ) as HTMLElement;
    const content = document.querySelector<HTMLElement>(
      "[data-persistent-drawer-content]",
    ) as HTMLElement;
    Object.defineProperty(content, "clientHeight", { value: 400 });
    expect(backdrop.style.transition).toBe("none");

    const scroller = screen.getByTestId("sheet-scroller");
    fireSheetTouch(scroller, "touchstart", 200);
    vi.advanceTimersByTime(16);
    fireSheetTouch(scroller, "touchmove", 240);
    vi.advanceTimersByTime(300);
    fireSheetTouch(scroller, "touchend", 240);
    expect(backdrop.style.transition).toBe("none");
    expect(content.style.transition).toBe("none");
  });

  it("resists dragging the handle above its resting position", () => {
    const { content, onOpenChange } = renderSheet();
    const handle = document.querySelector<HTMLElement>(
      "[data-persistent-drawer-handle]",
    ) as HTMLElement;
    handle.setPointerCapture = vi.fn();

    fireEvent.pointerDown(handle, { button: 0, clientY: 300, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientY: 200, pointerId: 1 });
    const offset = Number(/, (-?[\d.]+)px/.exec(content.style.transform)?.[1]);

    expect(offset).toBeLessThan(0);
    expect(offset).toBeGreaterThan(-60);
    fireEvent.pointerUp(handle, { clientY: 200, pointerId: 1 });
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(content.style.transform).toBe("translate3d(0, 0px, 0)");
  });
});
