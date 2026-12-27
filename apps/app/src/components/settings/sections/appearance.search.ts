import { hasKeyedChoices, usePluginChoices } from "../PluginChoiceSettings";
import {
  useReportVisibility,
  type SettingsSectionSearch,
  type SettingsVisibilityProps,
} from "../settings-section-search";

function AppearanceVisibility({ onHiddenChange }: SettingsVisibilityProps) {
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

export const appearanceSearch: SettingsSectionSearch = {
  keywords: ["look", "interface"],
  settings: [
    {
      title: "Theme",
      keywords: ["dark mode", "light mode", "system", "color scheme"],
    },
    {
      title: "Palette",
      keywords: ["colors", "theme", "syntax highlighting", "custom"],
    },
    { title: "Favicon color", keywords: ["icon", "tab"] },
    { title: "Fade inactive splits", keywords: ["dim", "panes", "focus"] },
    {
      title: "Navigation",
      keywords: ["sidebar", "rail", "top list", "layout", "labels", "plugin"],
    },
    {
      title: "Sidebar thread list",
      keywords: ["threads", "plugin"],
    },
    {
      title: "Source code",
      keywords: ["viewer", "renderer", "syntax highlighting", "files"],
    },
    {
      title: "Diffs",
      keywords: ["renderer", "split", "unified"],
    },
    {
      title: "Terminal",
      keywords: ["shell", "console", "renderer", "plugin"],
    },
    {
      title: "Composer",
      keywords: ["prompt box", "input", "editor", "renderer", "plugin"],
    },
    {
      title: "Thread header title",
      keywords: ["thread title", "header", "plugin"],
    },
    {
      title: "Thread outline",
      keywords: ["table of contents", "outline", "rail", "plugin"],
    },
    {
      title: "Sidebar footer",
      keywords: ["reorder", "buttons", "navigation"],
    },
    {
      title: "Markdown",
      keywords: [
        "code blocks",
        "code fences",
        "directives",
        "renderer",
        "plugin",
      ],
    },
  ],
  visibility: AppearanceVisibility,
};
