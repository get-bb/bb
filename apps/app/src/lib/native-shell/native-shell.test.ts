// @vitest-environment jsdom

import {
  buildBridgeInjectionScript,
  buildBridgeEventScript,
  buildPageNavigationEvent,
  parsePageToShellMessage,
  type NativeShellHandshake,
} from "@bb/mobile-bridge";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  openApplicationUrl,
  resolveApplicationUrlConfirmation,
} from "../application-url";
import { appToast } from "@/components/ui/app-toast";
import { INITIAL_PROMPT_MAX_LENGTH } from "@/views/root-compose-initial-prompt";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { createElement } from "react";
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
      { "data-testid": "path", "data-state": JSON.stringify(location.state) },
      `${location.pathname}${location.search}`,
    );
  }

  function renderNavigator() {
    return render(
      createElement(
        MemoryRouter,
        { initialEntries: ["/projects/p1/threads/thr_open"] },
        createElement(NativeShellNavigator),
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
      capabilities: ["navigate", "shared-prompt"],
    });
    sendEvent({ type: "navigate", path: "/projects/p1/threads/thr_notified" });
    expect(getByTestId("path").textContent).toBe(
      "/projects/p1/threads/thr_notified",
    );
    sendEvent({ type: "navigate", path: "/?initialPrompt=hello" });
    expect(getByTestId("path").textContent).toBe("/?initialPrompt=hello");
  });

  it.each(["legacy", "current"])(
    "opens a full-length prompt from a %s shell without putting the text in the page URL",
    (peer) => {
      installShell();
      const { getByTestId } = renderNavigator();
      const text = "界".repeat(INITIAL_PROMPT_MAX_LENGTH);
      const path = "/?initialPrompt=" + encodeURIComponent(text);
      const parsed = parsePageToShellMessage(posted.at(-1));
      if (!parsed.ok || parsed.message.type !== "capabilities")
        throw new Error("Missing capabilities");
      const event =
        peer === "legacy"
          ? { type: "navigate", path }
          : buildPageNavigationEvent(path, parsed.message.capabilities);
      sendEvent(event);
      const current = getByTestId("path");
      expect(current.textContent).toBe("/");
      expect(current.dataset.state).toBe(
        JSON.stringify({ initialPrompt: text, replaceInitialPrompt: true }),
      );
    },
  );

  it("rejects oversized messages and off-app navigation", () => {
    installShell();
    const { getByTestId } = renderNavigator();
    sendEvent({
      type: "shared-prompt",
      text: "界".repeat(INITIAL_PROMPT_MAX_LENGTH + 1),
    });
    sendEvent({ type: "navigate", path: "/" + "a".repeat(4096) });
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
