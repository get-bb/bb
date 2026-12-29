import { useObserve, useService } from "@get-bb/plugin/app";
import { LocalSettings } from "@get-bb/plugin/bb-only";
import type { SettingsVisibilityProps } from "../contract";
import { usePluginChoices } from "../shared/plugin-choices";
import { useReportVisibility } from "../shared/visibility";

function useOpenTargets() {
  return useObserve(useService(LocalSettings).openTargets.observe()).data;
}

export function FilesVisibility({ onHiddenChange }: SettingsVisibilityProps) {
  const targets = useOpenTargets();
  const choices = usePluginChoices();
  useReportVisibility(
    {
      "Default apps": targets !== undefined && targets.access !== "unavailable",
      "File openers": choices.some(({ group }) => group === "fileOpeners"),
    },
    onHiddenChange,
  );
  return null;
}

export function KeepOpenTargetsLoaded() {
  useOpenTargets();
  return null;
}
