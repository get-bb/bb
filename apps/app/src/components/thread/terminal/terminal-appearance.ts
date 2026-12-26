import { useState } from "react";
import type {
  ExperimentalTerminalAppearance,
  ExperimentalTerminalColor,
} from "@get-bb/plugin-sdk";
import { useAppThemeEpoch } from "@/hooks/useAppTheme";
import { usePreferredTheme } from "@/hooks/useTheme";

export const TERMINAL_FONT_FAMILY =
  '"JetBrainsMono Nerd Font Mono", "MesloLGS NF", "Symbols Nerd Font Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace';

const COLOR_VARIABLES: Readonly<Record<ExperimentalTerminalColor, string>> = {
  background: "--sidebar",
  foreground: "--foreground",
  cursor: "--foreground",
  cursorAccent: "--sidebar",
  selectionBackground: "--muted",
  selectionInactiveBackground: "--muted",
  black: "--ansi-0",
  red: "--ansi-1",
  green: "--ansi-2",
  yellow: "--ansi-3",
  blue: "--ansi-4",
  magenta: "--ansi-5",
  cyan: "--ansi-6",
  white: "--ansi-7",
  brightBlack: "--ansi-8",
  brightRed: "--ansi-9",
  brightGreen: "--ansi-10",
  brightYellow: "--ansi-11",
  brightBlue: "--ansi-12",
  brightMagenta: "--ansi-13",
  brightCyan: "--ansi-14",
  brightWhite: "--ansi-15",
};
const COLOR_NAMES = Object.keys(COLOR_VARIABLES) as ExperimentalTerminalColor[];

export function readTerminalAppearance(): ExperimentalTerminalAppearance {
  const variables = getComputedStyle(document.documentElement);
  const probe = document.createElement("span");
  probe.style.position = "absolute";
  probe.style.visibility = "hidden";
  probe.style.pointerEvents = "none";
  document.body.appendChild(probe);
  const resolved = getComputedStyle(probe);
  const colors = Object.fromEntries(
    COLOR_NAMES.map((name) => {
      const raw = variables.getPropertyValue(COLOR_VARIABLES[name]).trim();
      if (!raw) return [name, undefined];
      probe.style.color = raw;
      return [name, resolved.color];
    }),
  ) as Record<ExperimentalTerminalColor, string | undefined>;
  probe.remove();
  return {
    colors,
    fontFamily:
      variables.getPropertyValue("--font-terminal").trim() ||
      TERMINAL_FONT_FAMILY,
  };
}

function isSameAppearance(
  left: ExperimentalTerminalAppearance,
  right: ExperimentalTerminalAppearance,
): boolean {
  return (
    left.fontFamily === right.fontFamily &&
    COLOR_NAMES.every((name) => left.colors[name] === right.colors[name])
  );
}

export function useTerminalAppearance(): ExperimentalTerminalAppearance {
  const theme = `${usePreferredTheme()}/${useAppThemeEpoch()}`;
  const [current, setCurrent] = useState(() => ({
    theme,
    appearance: readTerminalAppearance(),
  }));
  if (current.theme !== theme) {
    const next = readTerminalAppearance();
    setCurrent({
      theme,
      appearance: isSameAppearance(current.appearance, next)
        ? current.appearance
        : next,
    });
  }
  return current.appearance;
}
