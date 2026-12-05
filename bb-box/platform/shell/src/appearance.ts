/**
 * The person's Appearance (platform/src/appearance.ts): light, dark, or as the system is. The
 * page was served drawn as they chose (`data-theme` on <html>, none for the system's), so that
 * is where the shell starts; `/shell/me` and Settings change it. What the shell draws, and what
 * it tells every app's frame (on the frame's address, in `init`, and with `theme`), is the
 * choice made light or dark (docs/protocol/4-frames.md, "Light and dark").
 */
import { useSyncExternalStore } from "react";

export type Appearance = "light" | "dark" | "system";
export type Theme = "light" | "dark";

const darkQuery = "(prefers-color-scheme: dark)";
const served = document.documentElement.dataset["theme"];
let choice: Appearance =
  served === "light" || served === "dark" ? served : "system";
const listeners = new Set<() => void>();

/** Draws the shell, and tells its frames, as `next` says. */
export const showAppearance = (next: Appearance) => {
  if (next === choice) return;
  choice = next;
  for (const listener of listeners) listener();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  const query = matchMedia(darkQuery);
  query.addEventListener("change", listener);
  return () => {
    listeners.delete(listener);
    query.removeEventListener("change", listener);
  };
};

/** The person's choice. */
export const useAppearance = () =>
  useSyncExternalStore(subscribe, () => choice);

/** Light or dark, as the shell draws itself now. */
export const shellTheme = (): Theme =>
  choice === "system"
    ? matchMedia(darkQuery).matches
      ? "dark"
      : "light"
    : choice;

/** Light or dark, as the shell draws itself now, kept current. */
export const useShellTheme = () => useSyncExternalStore(subscribe, shellTheme);
