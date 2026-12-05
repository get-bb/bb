// @vitest-environment jsdom

import {
  buildBridgeEventScript,
  buildBridgeInjectionScript,
  HAPTIC_KINDS,
  parsePageToShellMessage,
  type BridgeSharePayload,
  type HapticKind,
  type NativeShellHandshake,
  type PageToShellMessage,
  type SafeAreaInsets,
} from "@bb/mobile-bridge";
import type {
  ExperimentalNativeShellHapticKind,
  ExperimentalNativeShellSafeArea,
  ExperimentalNativeShellSharePayload,
} from "@get-bb/plugin-sdk";
import { act, cleanup, render, screen } from "@testing-library/react";
import { createElement } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  expectTypeOf,
  it,
  vi,
} from "vitest";
import { resetNativeShellForTests } from "./native-shell";
import {
  getPublicNativeShell,
  useNativeShellSafeArea,
} from "./native-shell-api";

const handshake: NativeShellHandshake = {
  bridgeVersion: 5,
  appVersion: "0.42.0",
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
  new Function(
    "window",
    buildBridgeInjectionScript({ ...handshake, ...overrides }),
  )(window);
  resetNativeShellForTests();
}

function sendEvent(event: unknown): void {
  new Function("window", buildBridgeEventScript(event))(window);
}

function postedMessages(): PageToShellMessage[] {
  return posted.map((raw) => {
    const parsed = parsePageToShellMessage(raw);
    if (!parsed.ok) throw new Error(`shell could not parse: ${parsed.reason}`);
    return parsed.message;
  });
}

function lastRequestId(): string {
  const message = postedMessages().at(-1);
  if (message?.type !== "request") throw new Error("no native request posted");
  return message.id;
}

function SafeAreaProbe() {
  const insets = useNativeShellSafeArea();
  return createElement(
    "output",
    { "aria-label": "insets" },
    insets === null
      ? "none"
      : `${insets.top} ${insets.right} ${insets.bottom} ${insets.left}`,
  );
}

beforeEach(() => {
  posted.length = 0;
  resetNativeShellForTests();
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "bb");
  Reflect.deleteProperty(window, "ReactNativeWebView");
  resetNativeShellForTests();
  vi.useRealTimers();
});

it("matches the bridge's haptic kinds, share payload, and insets", () => {
  expectTypeOf<ExperimentalNativeShellHapticKind>().toEqualTypeOf<HapticKind>();
  expectTypeOf<ExperimentalNativeShellSharePayload>().toEqualTypeOf<BridgeSharePayload>();
  expectTypeOf<ExperimentalNativeShellSafeArea>().toEqualTypeOf<SafeAreaInsets>();
});

describe("outside the native shell", () => {
  it("reports no shell and no safe area", () => {
    expect(getPublicNativeShell()).toBeNull();
    render(createElement(SafeAreaProbe));
    expect(screen.getByLabelText("insets").textContent).toBe("none");
  });
});

describe("getPublicNativeShell", () => {
  it("reports the platform, app version, and only the public capabilities", () => {
    installShell({ platform: "android" });
    const shell = getPublicNativeShell();
    expect(shell?.platform).toBe("android");
    expect(shell?.appVersion).toBe("0.42.0");
    expect(shell?.has("haptic")).toBe(true);
    expect(shell?.has("share")).toBe(true);
    expect(shell?.has("safe-area")).toBe(true);
    expect(shell?.has("badge" as never)).toBe(false);
    expect(getPublicNativeShell()).toBe(shell);
  });

  it("plays every bridge haptic kind", () => {
    installShell();
    for (const kind of HAPTIC_KINDS) getPublicNativeShell()?.haptic(kind);
    expect(postedMessages()).toEqual(
      HAPTIC_KINDS.map((kind) => ({ type: "haptic", kind })),
    );
  });

  it("drops haptics on a shell without the capability and unknown kinds", () => {
    installShell({ capabilities: ["share"] });
    getPublicNativeShell()?.haptic("selection");
    installShell();
    getPublicNativeShell()?.haptic("buzz" as never);
    expect(posted).toEqual([]);
  });
});

describe("share", () => {
  it.each([
    [true, "shared"],
    [false, "dismissed"],
  ] as const)("resolves %s from the shell as %s", async (shared, outcome) => {
    installShell();
    const result = getPublicNativeShell()?.share({
      title: "Thread",
      url: "https://example.com/t/1",
    });
    expect(postedMessages().at(-1)).toMatchObject({
      type: "request",
      request: {
        kind: "share",
        payload: { title: "Thread", url: "https://example.com/t/1" },
      },
    });
    sendEvent({
      type: "response",
      id: lastRequestId(),
      response: { ok: true, result: { shared } },
    });
    await expect(result).resolves.toBe(outcome);
  });

  it("is unavailable on a shell without the share capability", async () => {
    installShell({ capabilities: ["haptic"] });
    await expect(getPublicNativeShell()?.share({ text: "hi" })).resolves.toBe(
      "unavailable",
    );
    expect(posted).toEqual([]);
  });

  it.each([
    ["no text or url", { title: "Only a title" }],
    ["a non-http url", { url: "javascript:alert(1)" }],
    ["an unknown field", { text: "hi", image: "x" }],
    ["an over-long title", { title: "x".repeat(201), text: "hi" }],
  ])("fails without posting for %s", async (_label, payload) => {
    installShell();
    await expect(
      getPublicNativeShell()?.share(
        payload as ExperimentalNativeShellSharePayload,
      ),
    ).resolves.toBe("failed");
    expect(posted).toEqual([]);
  });

  it("fails when the shell reports an error or an unexpected result", async () => {
    installShell();
    const errored = getPublicNativeShell()?.share({ text: "hi" });
    sendEvent({
      type: "response",
      id: lastRequestId(),
      response: { ok: false, error: "share sheet unavailable" },
    });
    await expect(errored).resolves.toBe("failed");
    const odd = getPublicNativeShell()?.share({ text: "hi" });
    sendEvent({
      type: "response",
      id: lastRequestId(),
      response: { ok: true, result: null },
    });
    await expect(odd).resolves.toBe("failed");
  });

  it("is unknown when the shell does not answer within the bridge timeout", async () => {
    vi.useFakeTimers();
    installShell();
    const result = getPublicNativeShell()?.share({ text: "hi" });
    await vi.advanceTimersByTimeAsync(10_001);
    await expect(result).resolves.toBe("unknown");
  });
});

describe("useNativeShellSafeArea", () => {
  it("is null on a shell without the safe-area capability", () => {
    installShell({ capabilities: ["haptic", "share"] });
    render(createElement(SafeAreaProbe));
    expect(screen.getByLabelText("insets").textContent).toBe("none");
  });

  it("reports all four insets and follows safe-area events", () => {
    installShell();
    render(createElement(SafeAreaProbe));
    expect(screen.getByLabelText("insets").textContent).toBe("59 0 34 0");
    act(() =>
      sendEvent({
        type: "safe-area",
        safeArea: { top: 0, right: 59, bottom: 21, left: 47 },
      }),
    );
    expect(screen.getByLabelText("insets").textContent).toBe("0 59 21 47");
    expect(getPublicNativeShell()?.safeArea()).toEqual({
      top: 0,
      right: 59,
      bottom: 21,
      left: 47,
    });
  });
});
