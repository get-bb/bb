import type { NativeShellHandshake } from "@bb/mobile-bridge";
import { describe, expect, it } from "vitest";
import { RECOMMENDED_MOBILE_APP, mobileAppInstall } from "./mobile-app-update";

const handshake: NativeShellHandshake = {
  bridgeVersion: RECOMMENDED_MOBILE_APP.bridgeVersion,
  appVersion: "0.39.0",
  platform: "ios",
  profileMode: "direct",
  secureContext: true,
  safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
  capabilities: [],
  deviceAccess: "sign-in",
};

describe("mobileAppInstall", () => {
  it("asks apps below the recommended bridge version to update, whatever their profile", () => {
    expect(
      mobileAppInstall(
        {
          ...handshake,
          bridgeVersion: RECOMMENDED_MOBILE_APP.bridgeVersion - 1,
          profileMode: "connect",
          deviceAccess: undefined,
        },
        true,
      )?.updateNeeded,
    ).toBe(true);
    expect(mobileAppInstall(handshake, true)?.updateNeeded).toBe(false);
    expect(
      mobileAppInstall(
        {
          ...handshake,
          bridgeVersion: RECOMMENDED_MOBILE_APP.bridgeVersion + 1,
        },
        true,
      )?.updateNeeded,
    ).toBe(false);
  });

  it("does not ask an old app to update while this server cannot require sign-in", () => {
    expect(
      mobileAppInstall(
        {
          ...handshake,
          bridgeVersion: RECOMMENDED_MOBILE_APP.bridgeVersion - 1,
          platform: "android",
          androidVersionCode: 400,
        },
        false,
      ),
    ).toMatchObject({ label: "0.39.0 (build 400)", updateNeeded: false });
  });

  it("labels Android builds with their build number and points each platform at its download", () => {
    expect(
      mobileAppInstall(
        {
          ...handshake,
          platform: "android",
          androidVersionCode: 412,
        },
        true,
      ),
    ).toMatchObject({
      label: "0.39.0 (build 412)",
      androidVersionCode: 412,
      downloadUrl: expect.stringContaining("bb-android.apk"),
    });
    expect(mobileAppInstall(handshake, true)).toMatchObject({
      label: "0.39.0",
      androidVersionCode: null,
      downloadUrl: expect.stringContaining("testflight"),
    });
  });

  it("is absent outside the mobile app", () => {
    expect(mobileAppInstall(null, true)).toBeNull();
  });
});
