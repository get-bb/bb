import { Theme } from "@astryxdesign/core/theme";
import { neutralTheme } from "@astryxdesign/theme-neutral/built";
import type { ReactNode } from "react";
import "./styles.css";

/**
 * bb box's look around a page: Astryx with its neutral theme, Inter, and the shell's adjustments
 * and base styles. `mode` is light or dark as the shell says (an app's page: app-kit's
 * `useTheme()`), or `system` for the shell itself, which follows the browser.
 */
export function UiProvider({
  mode = "system",
  children,
}: {
  readonly mode?: "light" | "dark" | "system";
  readonly children: ReactNode;
}) {
  return (
    <Theme theme={neutralTheme} mode={mode}>
      {children}
    </Theme>
  );
}
