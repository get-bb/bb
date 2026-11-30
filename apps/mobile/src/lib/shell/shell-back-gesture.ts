export type ShellPlatform = "ios" | "android";

export interface ShellBackGestureState {
  reportedByPage: boolean;
  armedByPage: boolean;
}

export const INITIAL_SHELL_BACK_GESTURE: ShellBackGestureState = {
  reportedByPage: false,
  armedByPage: false,
};

export function backGestureHandshakeFields(platform: ShellPlatform): {
  backGesture?: true;
} {
  return platform === "ios" ? { backGesture: true } : {};
}

export function receiveBackGesture(enabled: boolean): ShellBackGestureState {
  return { reportedByPage: true, armedByPage: enabled };
}

export function webViewBackGestureProps(
  platform: ShellPlatform,
  state: ShellBackGestureState,
): {
  allowsBackForwardNavigationGestures: boolean;
  backForwardNavigationGesturesEnabled: boolean;
} {
  const installed = platform === "ios" && state.reportedByPage;
  return {
    allowsBackForwardNavigationGestures: installed,
    backForwardNavigationGesturesEnabled: installed && state.armedByPage,
  };
}
