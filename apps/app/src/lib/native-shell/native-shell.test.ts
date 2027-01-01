// @vitest-environment jsdom

import {
  buildBridgeInjectionScript,
  buildBridgeEventScript,
  parsePageToShellMessage,
  type NativeShellHandshake,
} from "@bb/mobile-bridge";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  openApplicationUrl,
  resolveApplicationUrlConfirmation,
} from "../application-url";
import { appToast } from "@/components/ui/app-toast";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { createElement, useState, type ReactNode } from "react";
import { CompactViewportOverrideProvider } from "@bb/shared-ui/hooks/use-compact-viewport";
import { Dialog, DialogContent, DialogTitle } from "@bb/shared-ui/dialog";
import { DropdownMenu, DropdownMenuContent } from "@bb/shared-ui/dropdown-menu";
import { CompactSecondaryPanelShelf } from "@/components/secondary-panel/CompactSecondaryPanelShelf";
import { AppUpdateRestartingOverlay } from "@/components/app-update/AppUpdateHostViews";
import { ImageLightbox } from "@/components/ui/image-lightbox";
import { MemoryRouter, useLocation } from "react-router-dom";
import { NativeShellNavigator } from "./NativeShellNavigator";
import { NativeShellReporter } from "./NativeShellReporter";
import {
  getNativeShell,
  isInsideNativeShell,
  resetNativeShellForTests,
  shellOpenExternal,
} from "./native-shell";

const handshake: NativeShellHandshake = {
  bridgeVersion: 1,
  appVersion: "0.39.0",
  platform: "ios",
  profileMode: "connect",
  secureContext: true,
  safeArea: { top: 59, right: 0, bottom: 34, left: 0 },
  capabilities: ["haptic", "badge", "share", "open-external", "safe-area"],
};

const posted: string[] = [];

function installShell(overrides: Partial<NativeShellHandshake> = {}): void {
  Object.defineProperty(window, "ReactNativeWebView", {
    configurable: true,
    value: {
      postMessage: (raw: string) => {
        posted.push(raw);
      },
    },
  });
  // eslint-disable-next-line no-new-func
  new Function(
    "window",
    buildBridgeInjectionScript({ ...handshake, ...overrides }),
  )(window);
  resetNativeShellForTests();
}

function lastMessage(): unknown {
  const raw = posted.at(-1);
  const parsed = parsePageToShellMessage(raw);
  if (!parsed.ok) throw new Error(`shell could not parse: ${parsed.reason}`);
  return parsed.message;
}

beforeEach(() => {
  posted.length = 0;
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
  vi.restoreAllMocks();
});

describe("getNativeShell", () => {
  it("reads the handshake the shell installed", () => {
    installShell();
    const shell = getNativeShell();
    expect(shell).not.toBeNull();
    expect(shell?.handshake.profileMode).toBe("connect");
    expect(shell?.safeArea()).toEqual({
      top: 59,
      right: 0,
      bottom: 34,
      left: 0,
    });
    expect(isInsideNativeShell()).toBe(true);
  });

  it("ignores a global that is not a usable bridge", () => {
    Object.defineProperty(window, "bb", {
      configurable: true,
      value: { native: { post: "not a function" } },
    });
    expect(getNativeShell()).toBeNull();
  });

  it("keeps working with a shell newer than this page", () => {
    installShell({ bridgeVersion: 99 });
    expect(getNativeShell()).not.toBeNull();
  });
});

describe("shellOpenExternal", () => {
  it("hands the link to the shell and says it took it", () => {
    installShell();
    expect(shellOpenExternal("https://example.com/docs")).toBe(true);
    expect(lastMessage()).toEqual({
      type: "open-external",
      url: "https://example.com/docs",
    });
  });
});

it("applies native bottom insets to portaled UI and updates them when the safe area changes", () => {
  installShell({
    platform: "android",
    safeArea: { top: 24, right: 0, bottom: 24, left: 0 },
  });
  const { unmount } = render(
    createElement(MemoryRouter, null, createElement(NativeShellReporter)),
  );
  expect(
    document.documentElement.style.getPropertyValue("--bb-safe-area-bottom"),
  ).toBe("24px");
  act(() => {
    new Function(
      "window",
      buildBridgeEventScript({
        type: "safe-area",
        safeArea: { top: 0, right: 24, bottom: 0, left: 0 },
      }),
    )(window);
  });
  expect(
    document.documentElement.style.getPropertyValue("--bb-safe-area-bottom"),
  ).toBe("0px");
  unmount();
  expect(
    document.documentElement.style.getPropertyValue("--bb-safe-area-bottom"),
  ).toBe("");
});

describe("NativeShellNavigator", () => {
  function CurrentPath() {
    const location = useLocation();
    return createElement(
      "output",
      { "data-testid": "path" },
      `${location.pathname}${location.search}`,
    );
  }

  function renderNavigator(children?: ReactNode, history: string[] = []) {
    return render(
      createElement(
        MemoryRouter,
        { initialEntries: [...history, "/projects/p1/threads/thr_open"] },
        createElement(NativeShellNavigator, null, children),
        createElement(CurrentPath),
      ),
    );
  }

  function sendEvent(event: unknown): void {
    act(() => {
      new Function("window", buildBridgeEventScript(event))(window);
    });
  }

  it("tells the shell it can take navigation and moves the live page in place", () => {
    installShell();
    const { getByTestId } = renderNavigator();
    expect(lastMessage()).toEqual({
      type: "capabilities",
      capabilities: ["navigate"],
    });
    sendEvent({ type: "navigate", path: "/projects/p1/threads/thr_notified" });
    expect(getByTestId("path").textContent).toBe(
      "/projects/p1/threads/thr_notified",
    );
    sendEvent({ type: "navigate", path: "/?initialPrompt=hello" });
    expect(getByTestId("path").textContent).toBe("/?initialPrompt=hello");
  });

  it.each([
    { history: [] },
    { history: ["/", "/projects/p1/threads/thr_previous"] },
  ])(
    "dismisses a preview without leaving the thread (history $history)",
    ({ history }) => {
      installShell({ platform: "android", bridgeVersion: 7 });
      const close = vi.fn();
      function Viewer() {
        const [open, setOpen] = useState(true);
        return createElement(ImageLightbox, {
          imageSrc: open ? "/preview.png" : null,
          imageAlt: "Attachment",
          title: "Preview",
          onClose: () => {
            close();
            setOpen(false);
          },
        });
      }
      const { getByTestId } = renderNavigator(createElement(Viewer), history);
      expect(lastMessage()).toEqual({
        type: "capabilities",
        capabilities: ["navigate", "android-back"],
      });
      sendEvent({ type: "android-back" });
      expect(close).toHaveBeenCalledTimes(1);
      expect(getByTestId("path").textContent).toBe(
        "/projects/p1/threads/thr_open",
      );
      expect(lastMessage()).toEqual({
        type: "capabilities",
        capabilities: ["navigate"],
      });
    },
  );

  it("closes a menu above the panel first, one layer per press", () => {
    installShell({ platform: "android", bridgeVersion: 7 });
    const closePanel = vi.fn();
    const changeMenu = vi.fn();
    function Panel() {
      const [menuOpen, setMenuOpen] = useState(false);
      return createElement(CompactViewportOverrideProvider, {
        isCompactViewport: true,
        children: createElement(CompactSecondaryPanelShelf, {
          open: true,
          onClose: closePanel,
          srLabel: "Panel",
          children: createElement(
            DropdownMenu,
            {
              open: menuOpen,
              onOpenChange: (open) => {
                changeMenu(open);
                setMenuOpen(open);
              },
            },
            createElement(
              "button",
              { onClick: () => setMenuOpen(true) },
              "Open menu",
            ),
            createElement(DropdownMenuContent, null, "Menu"),
          ),
        }),
      });
    }
    const { getByText } = renderNavigator(createElement(Panel));
    act(() => getByText("Open menu").click());
    sendEvent({ type: "android-back" });
    expect(changeMenu).toHaveBeenCalledExactlyOnceWith(false);
    expect(closePanel).not.toHaveBeenCalled();
    sendEvent({ type: "android-back" });
    expect(closePanel).toHaveBeenCalledTimes(1);
  });

  it("keeps Back on the restart overlay until it offers dismissal", async () => {
    installShell({ platform: "android", bridgeVersion: 7 });
    const onDismiss = vi.fn();
    const { findByText } = renderNavigator(
      createElement(AppUpdateRestartingOverlay, {
        onDismiss,
        patienceMs: 0,
        targetRevision: "next",
      }),
    );
    expect(lastMessage()).toEqual({
      type: "capabilities",
      capabilities: ["navigate", "android-back"],
    });
    sendEvent({ type: "android-back" });
    expect(onDismiss).not.toHaveBeenCalled();
    await findByText("Dismiss");
    sendEvent({ type: "android-back" });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])("respects a dialog veto (compact %s)", (compact) => {
    installShell({ platform: "android", bridgeVersion: 7 });
    const onOpenChange = vi.fn();
    const veto = vi.fn((event: KeyboardEvent) => event.preventDefault());
    const { getByTestId } = renderNavigator(
      createElement(CompactViewportOverrideProvider, {
        isCompactViewport: compact,
        children: createElement(
          Dialog,
          { open: true, onOpenChange },
          createElement(
            DialogContent,
            { onEscapeKeyDown: veto },
            createElement(DialogTitle, null, "Unsaved changes"),
          ),
        ),
      }),
    );
    sendEvent({ type: "android-back" });
    expect(veto).toHaveBeenCalledTimes(1);
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(getByTestId("path").textContent).toBe(
      "/projects/p1/threads/thr_open",
    );
    expect(lastMessage()).toEqual({
      type: "capabilities",
      capabilities: ["navigate", "android-back"],
    });
  });

  it.each([
    { platform: "android", bridgeVersion: 6 },
    { platform: "ios", bridgeVersion: 7 },
  ] as const)("leaves Back to $platform bridge $bridgeVersion", (config) => {
    installShell(config);
    const close = vi.fn();
    renderNavigator(
      createElement(ImageLightbox, {
        imageSrc: "/preview.png",
        imageAlt: "Attachment",
        title: "Preview",
        onClose: close,
      }),
    );
    expect(lastMessage()).toEqual({
      type: "capabilities",
      capabilities: ["navigate"],
    });
    sendEvent({ type: "android-back" });
    expect(close).not.toHaveBeenCalled();
  });

  it("ignores a navigation that leaves the app's own paths", () => {
    installShell();
    const { getByTestId } = renderNavigator();
    sendEvent({ type: "navigate", path: "//evil.example/threads" });
    sendEvent({ type: "navigate", path: "https://evil.example/" });
    expect(getByTestId("path").textContent).toBe(
      "/projects/p1/threads/thr_open",
    );
  });
});

describe("application link compatibility", () => {
  it.each([2, 3])(
    "uses an acknowledged native request only with bridge version 3 (version %s)",
    async (bridgeVersion) => {
      installShell({ bridgeVersion });
      const error = vi
        .spyOn(appToast, "error")
        .mockImplementation(() => "toast");
      openApplicationUrl("reflect://note/Project%20X");
      expect(posted).toEqual([]);
      resolveApplicationUrlConfirmation("open");
      await act(async () => {});
      if (bridgeVersion === 2) {
        await waitFor(() =>
          expect(error).toHaveBeenCalledWith("Couldn't open application link", {
            description: "Update the BB mobile app to open application links.",
          }),
        );
        expect(posted).toEqual([]);
        return;
      }
      const parsed = parsePageToShellMessage(posted.at(-1));
      if (!parsed.ok || parsed.message.type !== "request")
        throw new Error("Missing native request");
      expect(parsed.message.request).toEqual({
        kind: "open-application",
        payload: { url: "reflect://note/Project%20X" },
      });
      new Function(
        "window",
        buildBridgeEventScript({
          type: "response",
          id: parsed.message.id,
          response: { ok: false, error: "App not installed" },
        }),
      )(window);
      await waitFor(() =>
        expect(error).toHaveBeenCalledWith("Couldn't open application link", {
          description: "App not installed",
        }),
      );
    },
  );
});
