import { mobileAppDownloads } from "@bb/domain";
import type { NativeShellHandshake } from "@bb/mobile-bridge";

export const RECOMMENDED_MOBILE_APP = {
  bridgeVersion: 6,
  updateReason: "This version of the bb app can't sign in to bb on its own.",
  updateBenefit: "Update it to keep using bb when sign-in is required.",
  learnMoreUrl:
    "https://github.com/get-bb/bb/blob/main/docs/multiple-devices.md#sign-in",
} as const;

export interface MobileAppInstall {
  platform: NativeShellHandshake["platform"];
  label: string;
  androidVersionCode: number | null;
  downloadUrl: string;
  updateNeeded: boolean;
}

export function mobileAppInstall(
  handshake: NativeShellHandshake | null,
): MobileAppInstall | null {
  if (handshake === null) return null;
  return {
    platform: handshake.platform,
    label:
      handshake.androidVersionCode === undefined
        ? handshake.appVersion
        : `${handshake.appVersion} (build ${String(handshake.androidVersionCode)})`,
    androidVersionCode: handshake.androidVersionCode ?? null,
    downloadUrl: mobileAppDownloads[handshake.platform],
    updateNeeded:
      handshake.bridgeVersion < RECOMMENDED_MOBILE_APP.bridgeVersion,
  };
}

export function mobileAppUpdateFingerprint(): string {
  return `mobile-app:${String(RECOMMENDED_MOBILE_APP.bridgeVersion)}`;
}
