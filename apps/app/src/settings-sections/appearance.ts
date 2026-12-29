import type { SettingsSectionData } from "@/lib/settings-slots";

export const appearanceSection: SettingsSectionData = {
  label: "Appearance",
  icon: "Palette",
  ownedByOwner: "most",
  search: {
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
  },
};
