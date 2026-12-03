// @vitest-environment jsdom

import {
  buildBridgeInjectionScript,
  parsePageToShellMessage,
  type NativeShellHandshake,
} from "@bb/mobile-bridge";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@bb/shared-ui/context-menu";
import { Dialog, DialogContent, DialogTitle } from "@bb/shared-ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@bb/shared-ui/dropdown-menu";
import { CompactViewportOverrideProvider } from "@bb/shared-ui/hooks/use-compact-viewport";
import { Popover, PopoverContent, PopoverTrigger } from "@bb/shared-ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb/shared-ui/select";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useEffect, useState, type ReactNode } from "react";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CompactSecondaryPanelShelf } from "@/components/secondary-panel/CompactSecondaryPanelShelf";
import { browserNavigationEdgeGuardPx } from "@/components/ui/gesture-dom";
import { ImageLightbox } from "@/components/ui/image-lightbox";
import {
  resetAppRouteHistoryForTest,
  useRouteStateHistoryNavigation,
} from "@/lib/app-route-history";
import { resetNativeShellForTests } from "@/lib/native-shell/native-shell";
import { NativeBackGestureReporter } from "./NativeBackGestureReporter";

const sidebar = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  let state = { openMobile: false, isMobileSidebarClosing: false };
  return {
    get: () => state,
    set(openMobile: boolean) {
      state = { openMobile, isMobileSidebarClosing: false };
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
});

vi.mock("@/components/ui/sidebar", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useSidebar: () =>
      useSyncExternalStore(sidebar.subscribe, sidebar.get, sidebar.get),
  };
});

const handshake: NativeShellHandshake = {
  bridgeVersion: 7,
  appVersion: "0.53.0",
  platform: "ios",
  profileMode: "direct",
  secureContext: true,
  safeArea: { top: 59, right: 0, bottom: 34, left: 0 },
  capabilities: ["haptic", "badge", "share", "open-external", "safe-area"],
};

const posted: string[] = [];

function installShell(overrides: Partial<NativeShellHandshake>): void {
  Object.defineProperty(window, "ReactNativeWebView", {
    configurable: true,
    value: { postMessage: (raw: string) => posted.push(raw) },
  });
  new Function(
    "window",
    buildBridgeInjectionScript({ ...handshake, ...overrides }),
  )(window);
  resetNativeShellForTests();
}

function backGestureMessages(): boolean[] {
  return posted.flatMap((raw) => {
    const parsed = parsePageToShellMessage(raw);
    return parsed.ok && parsed.message.type === "back-gesture"
      ? [parsed.message.enabled]
      : [];
  });
}

function lastArming(): boolean | undefined {
  return backGestureMessages().at(-1);
}

function guards(): { left: number; right: number } {
  return {
    left: browserNavigationEdgeGuardPx("left"),
    right: browserNavigationEdgeGuardPx("right"),
  };
}

const overlayNames = [
  "dialog",
  "dropdown menu",
  "popover",
  "select",
  "image lightbox",
  "secondary panel shelf",
] as const;

type OverlayName = (typeof overlayNames)[number];

const overlays: Record<OverlayName, (open: boolean) => ReactNode> = {
  dialog: (open) => (
    <Dialog open={open}>
      <DialogContent>
        <DialogTitle>Rename thread</DialogTitle>
      </DialogContent>
    </Dialog>
  ),
  "dropdown menu": (open) => (
    <DropdownMenu open={open}>
      <DropdownMenuTrigger>Thread actions</DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuItem>Rename</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  ),
  popover: (open) => (
    <Popover open={open}>
      <PopoverTrigger>Details</PopoverTrigger>
      <PopoverContent>Thread details</PopoverContent>
    </Popover>
  ),
  select: (open) => (
    <Select open={open} value="opus">
      <SelectTrigger>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="opus">Opus</SelectItem>
      </SelectContent>
    </Select>
  ),
  "image lightbox": (open) => (
    <ImageLightbox
      imageSrc={open ? "/screenshot.png" : null}
      imageAlt="Screenshot"
      title="Image preview"
      onClose={() => undefined}
    />
  ),
  "secondary panel shelf": (open) => (
    <CompactSecondaryPanelShelf
      open={open}
      onClose={() => undefined}
      srLabel="Right panel"
    >
      Files
    </CompactSecondaryPanelShelf>
  ),
};

const handles: {
  navigate: ReturnType<typeof useNavigate>;
  setOpenOverlay: (name: OverlayName | null) => void;
} = { navigate: () => undefined, setOpenOverlay: () => undefined };

function Harness({ compact }: { compact: boolean }) {
  useRouteStateHistoryNavigation();
  const navigate = useNavigate();
  const [openOverlay, setOpenOverlay] = useState<OverlayName | null>(null);
  useEffect(() => {
    handles.navigate = navigate;
    handles.setOpenOverlay = setOpenOverlay;
  }, [navigate]);
  return (
    <CompactViewportOverrideProvider isCompactViewport={compact}>
      {overlayNames.map((name) => (
        <div key={name}>{overlays[name](openOverlay === name)}</div>
      ))}
      <ContextMenu modal={false}>
        <ContextMenuTrigger>Thread row</ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem>Archive</ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      <NativeBackGestureReporter />
    </CompactViewportOverrideProvider>
  );
}

function renderApp(compact = true): ReturnType<typeof render> {
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <Harness compact={compact} />
    </MemoryRouter>,
  );
}

function settle(): void {
  act(() => {
    vi.advanceTimersByTime(1000);
  });
}

async function navigateWithoutSettling(to: string | number): Promise<void> {
  await act(async () => {
    if (typeof to === "number") await handles.navigate(to);
    else await handles.navigate(to);
  });
}

async function go(to: string | number): Promise<void> {
  await navigateWithoutSettling(to);
  settle();
}

function openOverlay(name: OverlayName | null): void {
  act(() => handles.setOpenOverlay(name));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  posted.length = 0;
  sidebar.set(false);
  resetAppRouteHistoryForTest();
  resetNativeShellForTests();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  Reflect.deleteProperty(window as unknown as Record<string, unknown>, "bb");
  Reflect.deleteProperty(
    window as unknown as Record<string, unknown>,
    "ReactNativeWebView",
  );
  resetNativeShellForTests();
});

describe("NativeBackGestureReporter", () => {
  it("arms WebKit's swipe only when a different screen is behind", async () => {
    installShell({ backGesture: true });
    renderApp();
    expect(lastArming()).toBe(false);
    expect(guards()).toEqual({ left: 0, right: 0 });

    await go("/threads/thr_a");
    expect(lastArming()).toBe(true);
    expect(guards()).toEqual({ left: 24, right: 0 });

    await go("/threads/thr_b");
    await go(-1);
    expect(lastArming()).toBe(true);
    expect(guards()).toEqual({ left: 24, right: 24 });

    await go(-1);
    expect(lastArming()).toBe(false);
    expect(guards()).toEqual({ left: 0, right: 0 });
  });

  it("guards the right edge for WebKit's forward swipe whenever a forward entry exists", async () => {
    installShell({ backGesture: true });
    renderApp();
    await go("/threads/thr_a");
    await go("/threads/thr_a");
    await go(-1);
    expect(lastArming()).toBe(true);
    expect(guards()).toEqual({ left: 24, right: 24 });
  });

  it("updates the guards at once when a navigation keeps the swipe armed", async () => {
    installShell({ backGesture: true });
    renderApp();
    await go("/threads/thr_a");
    await go("/threads/thr_b");
    await navigateWithoutSettling(-1);
    expect(lastArming()).toBe(true);
    expect(guards()).toEqual({ left: 24, right: 24 });
  });

  it("disarms while the entry directly behind is the same screen", async () => {
    installShell({ backGesture: true });
    renderApp();
    await go("/threads/thr_a");
    await go("/threads/thr_a");
    expect(lastArming()).toBe(false);
    expect(guards()).toEqual({ left: 0, right: 0 });
  });

  for (const compact of [true, false]) {
    for (const name of overlayNames) {
      it(`disarms while the ${name} is open (${compact ? "phone" : "tablet"} width)`, async () => {
        installShell({ backGesture: true });
        renderApp(compact);
        await go("/threads/thr_a");
        expect(lastArming()).toBe(true);

        openOverlay(name);
        expect(lastArming()).toBe(false);
        expect(guards()).toEqual({ left: 0, right: 0 });

        openOverlay(null);
        settle();
        expect(lastArming()).toBe(true);
        expect(guards()).toEqual({ left: 24, right: 0 });
      });
    }
  }

  it("disarms while a context menu is open (tablet width)", async () => {
    installShell({ backGesture: true });
    renderApp(false);
    await go("/threads/thr_a");

    fireEvent.contextMenu(screen.getByText("Thread row"));
    expect(screen.getByText("Archive")).toBeTruthy();
    expect(lastArming()).toBe(false);
    expect(guards()).toEqual({ left: 0, right: 0 });

    fireEvent.keyDown(screen.getByText("Archive"), { key: "Escape" });
    settle();
    expect(screen.queryByText("Archive")).toBeNull();
    expect(lastArming()).toBe(true);
  });

  it("disarms while the mobile sidebar is open", async () => {
    installShell({ backGesture: true });
    renderApp();
    await go("/threads/thr_a");
    act(() => sidebar.set(true));
    expect(lastArming()).toBe(false);
    act(() => sidebar.set(false));
    settle();
    expect(lastArming()).toBe(true);
  });

  it("stays disarmed when a menu hands off to a dialog", async () => {
    installShell({ backGesture: true });
    renderApp(false);
    await go("/threads/thr_a");
    openOverlay("dropdown menu");
    const messagesBeforeHandoff = backGestureMessages().length;

    openOverlay(null);
    act(() => {
      vi.advanceTimersByTime(21);
    });
    openOverlay("dialog");
    settle();

    expect(backGestureMessages().slice(messagesBeforeHandoff)).not.toContain(
      true,
    );
    expect(guards()).toEqual({ left: 0, right: 0 });
  });

  it("reports its arming again after every navigation, so the shell recovers from a load-start reset", async () => {
    installShell({ backGesture: true });
    renderApp();
    await go("/threads/thr_a");
    const reports = backGestureMessages().length;
    await go("/threads/thr_b");
    expect(backGestureMessages().slice(reports)).toEqual([true]);
  });

  it("disarms when the page unmounts the reporter", async () => {
    installShell({ backGesture: true });
    const view = renderApp();
    await go("/threads/thr_a");
    view.unmount();
    expect(lastArming()).toBe(false);
    expect(guards()).toEqual({ left: 0, right: 0 });
  });

  it("sends nothing to a shell that did not advertise the back gesture", async () => {
    installShell({});
    renderApp();
    await go("/threads/thr_a");
    expect(backGestureMessages()).toEqual([]);
    expect(guards()).toEqual({ left: 0, right: 0 });
  });

  it("keeps the browser's navigation edges outside the native shell", () => {
    expect(guards()).toEqual({ left: 24, right: 24 });
  });
});
