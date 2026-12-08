import { Theme } from "@astryxdesign/core/theme";
import type { ReactNode } from "react";
import { bbTheme } from "./theme/built/bb.js";
import "./styles.css";

/**
 * bb box's look around a page: Astryx with bb box's theme (BB's colors, type, radii and
 * controls, `theme/bbTheme.ts`), Inter, and the base styles and pieces of this package. `mode`
 * is light or dark as the shell says (an app's page: app-kit's `useTheme()`), or `system` for
 * the shell itself, which follows the browser.
 */
export function UiProvider({
  mode = "system",
  children,
}: {
  readonly mode?: "light" | "dark" | "system";
  readonly children: ReactNode;
}) {
  return (
    <Theme theme={bbTheme} mode={mode}>
      {children}
    </Theme>
  );
}
