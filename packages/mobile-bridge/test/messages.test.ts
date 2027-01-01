import { describe, expect, it } from "vitest";
import {
  parseBridgeServers,
  parsePageToShellMessage,
  parseShellToPageEvent,
  parseNativeShellHandshake,
  type NativeShellHandshake,
} from "../src/index.js";

function json(value: unknown): string {
  return JSON.stringify(value);
}

const handshake: NativeShellHandshake = {
  bridgeVersion: 2,
  appVersion: "0.39.0",
  platform: "ios",
  profileMode: "connect",
  secureContext: true,
  safeArea: { top: 59, right: 0, bottom: 34, left: 0 },
  capabilities: [
    "haptic",
    "badge",
    "share",
    "open-external",
    "safe-area",
    "open-native",
  ],
};

it("only accepts Android Back without a navigation target", () => {
  const event = { type: "android-back" };
  expect(parseShellToPageEvent(event)).toEqual(event);
  expect(parseShellToPageEvent({ ...event, path: "/" })).toBeNull();
});

describe("parsePageToShellMessage", () => {
  it("accepts every message kind the contract defines", () => {
    const cases: unknown[] = [
      { type: "ready", path: "/threads/thr_1" },
      { type: "capabilities", capabilities: ["navigate"] },
      { type: "title", title: "bb", path: "/" },
      { type: "haptic", kind: "impact-medium" },
      { type: "badge", count: 0 },
      { type: "open-external", url: "https://example.com/docs" },
      { type: "open-native", screen: "device-settings" },
      { type: "open-native", screen: "add-server" },
      { type: "switch-server", id: "profile-2" },
      {
        type: "request",
        id: "r1-app",
        request: {
          kind: "open-application",
          payload: { url: "reflect://note/Project%20X" },
        },
      },
      {
        type: "request",
        id: "r1-2",
        request: {
          kind: "share",
          payload: { url: "https://bee.getbb.app/threads/thr_1" },
        },
      },
    ];
    for (const value of cases) {
      const parsed = parsePageToShellMessage(json(value));
      expect(parsed.ok, JSON.stringify(value)).toBe(true);
    }
  });

  it("rejects a payload that is not a JSON string", () => {
    expect(parsePageToShellMessage({ type: "ready", path: "/" })).toEqual({
      ok: false,
      reason: "message was not a string",
    });
    expect(parsePageToShellMessage("not json").ok).toBe(false);
  });

  it("keeps the page capabilities this shell knows and drops newer ones", () => {
    expect(
      parsePageToShellMessage(
        json({
          type: "capabilities",
          capabilities: ["navigate", "android-back", "picture-in-picture"],
        }),
      ),
    ).toEqual({
      ok: true,
      message: {
        type: "capabilities",
        capabilities: ["navigate", "android-back"],
      },
    });
  });

  it("drops a message type an older shell does not know", () => {
    const parsed = parsePageToShellMessage(
      json({ type: "open-camera", lens: "front" }),
    );
    expect(parsed.ok).toBe(false);
  });

  it("refuses a native screen the shell does not own", () => {
    expect(
      parsePageToShellMessage(
        json({ type: "open-native", screen: "/settings/servers" }),
      ).ok,
    ).toBe(false);
    expect(
      parsePageToShellMessage(json({ type: "open-native", screen: "" })).ok,
    ).toBe(false);
  });

  it("rejects extra fields so a typo never travels silently", () => {
    const parsed = parsePageToShellMessage(
      json({ type: "badge", count: 3, colour: "red" }),
    );
    expect(parsed.ok).toBe(false);
  });

  it("rejects a badge count that is negative or fractional", () => {
    expect(parsePageToShellMessage(json({ type: "badge", count: -1 })).ok).toBe(
      false,
    );
    expect(
      parsePageToShellMessage(json({ type: "badge", count: 1.5 })).ok,
    ).toBe(false);
  });

  it("refuses any external link that is not http or https", () => {
    for (const url of [
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "file:///etc/passwd",
      "bb://settings",
      "not a url",
    ]) {
      expect(
        parsePageToShellMessage(json({ type: "open-external", url })).ok,
        url,
      ).toBe(false);
    }
    expect(
      parsePageToShellMessage(
        json({ type: "open-external", url: "https://example.com/docs" }),
      ).ok,
    ).toBe(true);
  });

  it("applies the same rule to a share url", () => {
    expect(
      parsePageToShellMessage(
        json({
          type: "request",
          id: "r1",
          request: { kind: "share", payload: { url: "javascript:alert(1)" } },
        }),
      ).ok,
    ).toBe(false);
  });

  it("requires a share to carry text or a url", () => {
    expect(
      parsePageToShellMessage(
        json({
          type: "request",
          id: "r1",
          request: { kind: "share", payload: { title: "bb" } },
        }),
      ).ok,
    ).toBe(false);
  });
});

describe("parseNativeShellHandshake", () => {
  it("accepts the handshake the shell injects", () => {
    expect(parseNativeShellHandshake(handshake)).toEqual(handshake);
    const android = {
      ...handshake,
      platform: "android",
      androidVersionCode: 4,
    };
    expect(parseNativeShellHandshake(android)).toEqual(android);
    for (const androidVersionCode of [0, -1, 1.5, "4"]) {
      expect(
        parseNativeShellHandshake({ ...android, androidVersionCode }),
      ).toBeNull();
    }
  });

  it("reads a malformed or absent bridge as no bridge", () => {
    expect(parseNativeShellHandshake(undefined)).toBeNull();
    expect(parseNativeShellHandshake({})).toBeNull();
    expect(
      parseNativeShellHandshake({ ...handshake, safeArea: { top: 1 } }),
    ).toBeNull();
  });

  it("keeps the native capabilities this page knows and drops newer ones", () => {
    expect(
      parseNativeShellHandshake({
        ...handshake,
        capabilities: ["share", "teleport"],
      }),
    ).toEqual({ ...handshake, capabilities: ["share"] });
  });
});

describe("native download support", () => {
  it("advertises native downloads without extending the capability enum", () => {
    const supported = { ...handshake, nativeDownloads: true };
    expect(parseNativeShellHandshake(supported)).toEqual(supported);
    expect(parseNativeShellHandshake(handshake)).toEqual(handshake);
    expect(
      parseNativeShellHandshake({ ...handshake, nativeDownloads: "true" }),
    ).toBeNull();
    expect(
      parseNativeShellHandshake({
        ...handshake,
        capabilities: ["native-downloads"],
      }),
    ).toEqual({ ...handshake, capabilities: [] });
  });

  it("advertises device sign-in outside the capability list older pages parse", () => {
    const signIn = {
      ...handshake,
      profileMode: "direct",
      deviceAccess: "sign-in",
    };
    expect(parseNativeShellHandshake(signIn)).toEqual(signIn);
    expect(
      parseNativeShellHandshake({ ...handshake, deviceAccess: "device" }),
    ).toBeNull();
  });
});

describe("server lists", () => {
  const server = {
    id: "profile-1",
    name: "Studio",
    origin: "https://studio.getbb.app",
    kind: "account",
    active: true,
  };

  it("reads a list the shell injects and treats any malformed entry as no list", () => {
    expect(parseBridgeServers([server])).toEqual([server]);
    expect(parseBridgeServers(undefined)).toBeNull();
    expect(parseBridgeServers([{ ...server, kind: "teleport" }])).toBeNull();
    expect(
      parseBridgeServers([
        { ...server, url: "https://user:password@studio.getbb.app" },
      ]),
    ).toBeNull();
  });
});
