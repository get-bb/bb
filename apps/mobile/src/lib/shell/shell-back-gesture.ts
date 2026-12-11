import type { NativeShellHandshake } from "@bb/mobile-bridge";

type ShellPlatform = NativeShellHandshake["platform"];

export interface PageBackGestureReport {
  scope: string;
  enabled: boolean;
}

export function backGestureHandshakeFields(platform: ShellPlatform): {
  backGesture?: true;
} {
  return platform === "ios" ? { backGesture: true } : {};
}

export function disarmBackGestureOnLoadStart(
  report: PageBackGestureReport | null,
): PageBackGestureReport | null {
  return report === null ? null : { scope: report.scope, enabled: false };
}

export function webViewBackGestureProps(
  platform: ShellPlatform,
  report: PageBackGestureReport | null,
  scope: string,
): {
  allowsBackForwardNavigationGestures: boolean;
  backForwardNavigationGesturesEnabled: boolean;
} {
  const installed =
    platform === "ios" && report !== null && report.scope === scope;
  return {
    allowsBackForwardNavigationGestures: installed,
    backForwardNavigationGesturesEnabled: installed && report.enabled,
  };
}
