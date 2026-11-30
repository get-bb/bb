// @vitest-environment jsdom

import {
  buildBridgeInjectionScript,
  parsePageToShellMessage,
  type NativeShellHandshake,
} from "@bb/mobile-bridge";
import { useNavigationGestureBlocker } from "@bb/shared-ui/hooks/use-navigation-gesture-blocker";
import { act, cleanup, render } from "@testing-library/react";
import { useEffect, useState } from "react";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { browserNavigationEdgeGuardPx } from "@/components/ui/gesture-dom";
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
  bridgeVersion: 6,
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

const handles: {
  navigate: ReturnType<typeof useNavigate>;
  setSheetOpen: (open: boolean) => void;
} = { navigate: () => undefined, setSheetOpen: () => undefined };

function Sheet({ open }: { open: boolean }) {
  useNavigationGestureBlocker(open);
  return null;
}

function Harness() {
  useRouteStateHistoryNavigation();
  const navigate = useNavigate();
  const [sheetOpen, setOpen] = useState(false);
  useEffect(() => {
    handles.navigate = navigate;
    handles.setSheetOpen = setOpen;
  }, [navigate]);
  return (
    <>
      <Sheet open={sheetOpen} />
      <NativeBackGestureReporter />
    </>
  );
}

function renderApp(): ReturnType<typeof render> {
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <Harness />
    </MemoryRouter>,
  );
}

async function go(to: string | number): Promise<void> {
  await act(async () => {
    if (typeof to === "number") await handles.navigate(to);
    else await handles.navigate(to);
  });
}

beforeEach(() => {
  posted.length = 0;
  sidebar.set(false);
  resetAppRouteHistoryForTest();
  resetNativeShellForTests();
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window as unknown as Record<string, unknown>, "bb");
  Reflect.deleteProperty(
    window as unknown as Record<string, unknown>,
    "ReactNativeWebView",
  );
  resetNativeShellForTests();
});

describe("NativeBackGestureReporter", () => {
  it("arms WebKit's back swipe only when a different screen is behind", async () => {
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

  it("disarms while the entry directly behind is the same screen", async () => {
    installShell({ backGesture: true });
    renderApp();
    await go("/threads/thr_a");
    await go("/threads/thr_a");
    expect(lastArming()).toBe(false);
    expect(guards().left).toBe(0);
  });

  it("disarms while a sheet or the mobile sidebar is open", async () => {
    installShell({ backGesture: true });
    renderApp();
    await go("/threads/thr_a");
    expect(lastArming()).toBe(true);

    act(() => handles.setSheetOpen(true));
    expect(lastArming()).toBe(false);
    expect(guards().left).toBe(0);
    act(() => handles.setSheetOpen(false));
    expect(lastArming()).toBe(true);

    act(() => sidebar.set(true));
    expect(lastArming()).toBe(false);
    act(() => sidebar.set(false));
    expect(lastArming()).toBe(true);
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
