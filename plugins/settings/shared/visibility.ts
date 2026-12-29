import { useLayoutEffect } from "react";
import type { SettingsVisibilityProps } from "../contract";

const TITLE_SEPARATOR = "\n";

export function useReportVisibility(
  shownByTitle: Readonly<Record<string, boolean>>,
  onHiddenChange: SettingsVisibilityProps["onHiddenChange"],
): void {
  const hidden = Object.keys(shownByTitle)
    .filter((title) => !shownByTitle[title])
    .join(TITLE_SEPARATOR);
  useLayoutEffect(() => {
    onHiddenChange(hidden === "" ? [] : hidden.split(TITLE_SEPARATOR));
  }, [hidden, onHiddenChange]);
}
