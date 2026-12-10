import { getNativeShell } from "./native-shell";

export function playGestureCommitHaptic(): void {
  const shell = getNativeShell();
  if (shell?.has("haptic")) shell.post({ type: "haptic", kind: "selection" });
}
