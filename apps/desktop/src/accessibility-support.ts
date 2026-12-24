/**
 * Chromium only builds its renderer accessibility tree once it detects an
 * assistive technology client. Dictation tools such as Wispr Flow use macOS
 * Accessibility / Windows UI Automation to find the focused text field and
 * verify insertion, but do not identify themselves as a screen reader, so
 * Electron's web content stays out of the tree. Without the tree, Flow falls
 * back to a clipboard paste and cannot verify insertion, so it never restores
 * the previous clipboard contents.
 */
export function shouldEnableAccessibilitySupport(
  platform: NodeJS.Platform,
): boolean {
  return platform === "darwin" || platform === "win32";
}
