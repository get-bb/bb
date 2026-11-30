import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  MOBILE_BRIDGE_VERSION,
  buildBridgeInjectionScript,
  compareBridgeVersions,
  isBridgeUsable,
  parseNativeShellHandshake,
  parsePageToShellMessage,
  type NativeShellHandshake,
} from "../src/index.js";

const shippedPageCapabilities = [
  "haptic",
  "badge",
  "share",
  "open-external",
  "safe-area",
  "open-native",
] as const;

const shippedPageHandshakeSchema = z
  .object({
    bridgeVersion: z.number().int().positive(),
    appVersion: z.string().min(1),
    androidVersionCode: z.number().int().positive().optional(),
    platform: z.enum(["ios", "android"]),
    profileMode: z.enum(["direct", "connect"]),
    secureContext: z.boolean(),
    safeArea: z
      .object({
        top: z.number().nonnegative(),
        right: z.number().nonnegative(),
        bottom: z.number().nonnegative(),
        left: z.number().nonnegative(),
      })
      .strict(),
    capabilities: z.array(z.enum(shippedPageCapabilities)).readonly(),
    nativeDownloads: z.literal(true).optional(),
  })
  .strict();

const shippedPageHandshakeFields = [
  "bridgeVersion",
  "appVersion",
  "androidVersionCode",
  "platform",
  "profileMode",
  "secureContext",
  "safeArea",
  "capabilities",
  "nativeDownloads",
] as const;

const shippedShellHandshake: NativeShellHandshake = {
  bridgeVersion: 5,
  appVersion: "0.52.0",
  platform: "ios",
  profileMode: "direct",
  secureContext: true,
  safeArea: { top: 59, right: 0, bottom: 34, left: 0 },
  capabilities: [...shippedPageCapabilities],
  nativeDownloads: true,
};

const currentIosShellHandshake: NativeShellHandshake = {
  ...shippedShellHandshake,
  bridgeVersion: MOBILE_BRIDGE_VERSION,
  backGesture: true,
};

function installedGlobal(
  handshake: NativeShellHandshake,
): Record<string, unknown> {
  const fakeWindow: { bb?: { native?: Record<string, unknown> } } = {};
  new Function("window", buildBridgeInjectionScript(handshake))(fakeWindow);
  const native = fakeWindow.bb?.native;
  if (native === undefined) throw new Error("bridge did not install");
  return native;
}

function pickFields(
  source: Record<string, unknown>,
  fields: readonly string[],
): Record<string, unknown> {
  return Object.fromEntries(fields.map((field) => [field, source[field]]));
}

describe("back-gesture bridge contract", () => {
  it("lets a page shipped with bridge 5 read the handshake a current iOS shell injects", () => {
    const native = installedGlobal(currentIosShellHandshake);
    expect(native.backGesture).toBe(true);
    const shipped = shippedPageHandshakeSchema.safeParse(
      pickFields(native, shippedPageHandshakeFields),
    );
    expect(shipped.success).toBe(true);
    expect(
      isBridgeUsable(compareBridgeVersions(MOBILE_BRIDGE_VERSION, 5)),
    ).toBe(true);
  });

  it("advertises the back gesture outside the capability enum", () => {
    expect(
      parseNativeShellHandshake({
        ...currentIosShellHandshake,
        backGesture: "true",
      }),
    ).toBeNull();
    expect(currentIosShellHandshake.capabilities).toEqual(
      shippedPageCapabilities,
    );
  });

  it("reads a shell shipped with bridge 5 as having no back gesture", () => {
    const native = installedGlobal(shippedShellHandshake);
    const parsed = parseNativeShellHandshake(
      pickFields(native, [...shippedPageHandshakeFields, "backGesture"]),
    );
    expect(parsed).not.toBeNull();
    expect(parsed?.backGesture).toBeUndefined();
    expect(isBridgeUsable(compareBridgeVersions(5))).toBe(true);
  });

  it("keeps the handshake when a newer shell names a capability this page does not know", () => {
    const parsed = parseNativeShellHandshake({
      ...currentIosShellHandshake,
      capabilities: ["haptic", "teleport", "badge"],
    });
    expect(parsed?.capabilities).toEqual(["haptic", "badge"]);
  });

  it("parses the page's arming message and rejects malformed ones", () => {
    for (const enabled of [true, false]) {
      expect(
        parsePageToShellMessage(
          JSON.stringify({ type: "back-gesture", enabled }),
        ),
      ).toEqual({ ok: true, message: { type: "back-gesture", enabled } });
    }
    for (const value of [
      { type: "back-gesture" },
      { type: "back-gesture", enabled: "true" },
      { type: "back-gesture", enabled: true, edge: "left" },
    ]) {
      expect(parsePageToShellMessage(JSON.stringify(value)).ok).toBe(false);
    }
  });
});
