import { hasKeyedChoices, usePluginChoices } from "../PluginChoiceSettings";
import type { SettingsVisibilityProps } from "@/lib/settings-slots";
import { useReportVisibility } from "../useReportVisibility";

export function AppearanceVisibility({
  onHiddenChange,
}: SettingsVisibilityProps) {
  const choices = usePluginChoices();
  const labels = new Set(choices.slots.map((choice) => choice.label));
  useReportVisibility(
    {
      Navigation: labels.has("Navigation"),
      "Sidebar thread list": labels.has("Sidebar thread list"),
      "Source code": labels.has("Source code"),
      Diffs: labels.has("Diffs"),
      Terminal: labels.has("Terminal"),
      Composer: labels.has("Composer"),
      "Thread header title": labels.has("Thread header title"),
      "Thread outline": labels.has("Thread outline"),
      Markdown:
        hasKeyedChoices(choices.codeFences) ||
        hasKeyedChoices(choices.directives),
    },
    onHiddenChange,
  );
  return null;
}
