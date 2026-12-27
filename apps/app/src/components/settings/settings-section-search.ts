import { useLayoutEffect, type ComponentType } from "react";

interface SettingsSearchSetting {
  keywords: readonly string[];
  title: string;
}

export interface SettingsVisibilityProps {
  onHiddenChange: (titles: readonly string[]) => void;
}

export interface SettingsSectionSearch {
  keywords: readonly string[];
  settings: readonly SettingsSearchSetting[];
  visibility?: ComponentType<SettingsVisibilityProps>;
}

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
