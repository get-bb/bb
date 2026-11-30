export type ShellPlatform = "ios" | "android";

export function backGestureHandshakeFields(platform: ShellPlatform): {
  backGesture?: true;
} {
  return platform === "ios" ? { backGesture: true } : {};
}

export function allowsWebViewBackGesture(
  platform: ShellPlatform,
  armedByPage: boolean,
): boolean {
  return platform === "ios" && armedByPage;
}
