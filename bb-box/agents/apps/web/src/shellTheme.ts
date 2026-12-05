// agents: light or dark is bb box's, not Agents': the person chooses it in bb box's Settings
// (Appearance), and the shell tells the frame (bb-box/docs/protocol/4-frames.md, "Light and dark"):
// on the frame's address as it loads (`?bb-theme=`, which index.html's boot script reads too),
// then in `init` and with `theme` each time it changes. Agents' own Appearance picks the colour
// themes drawn in light and in dark (hooks/useTheme.ts), not which of the two is drawn.
import {
  addressTheme,
  type Session,
  type Theme,
} from "@bb-box/app-kit/frontend";

const SYSTEM_DARK = "(prefers-color-scheme: dark)";

let theme: Theme | undefined = addressTheme();
const listeners = new Set<() => void>();

/**
 * Whether the shell draws itself dark. Outside a frame (a component's own test, the page opened
 * on its own), as the system is.
 */
export function shellIsDark(): boolean {
  if (theme !== undefined) return theme === "dark";
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia(SYSTEM_DARK).matches
  );
}

/** Follows the shell's light or dark through the frame's session, from `init` on. */
export function followShellTheme(session: Session): () => void {
  return session.onTheme((next) => {
    if (next === theme) return;
    theme = next;
    for (const listener of listeners) listener();
  });
}

/** For tests: the shell's light or dark, as `init` or `theme` would say it; undefined for none. */
export function setShellThemeForTests(next: Theme | undefined): void {
  theme = next;
  for (const listener of listeners) listener();
}

/**
 * Calls `listener` each time the shell's light or dark changes (and, outside a frame, the
 * system's). Returns a function that stops it.
 */
export function onShellTheme(listener: () => void): () => void {
  listeners.add(listener);
  const system =
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia(SYSTEM_DARK)
      : null;
  const fromSystem = () => {
    if (theme === undefined) listener();
  };
  system?.addEventListener("change", fromSystem);
  return () => {
    listeners.delete(listener);
    system?.removeEventListener("change", fromSystem);
  };
}
