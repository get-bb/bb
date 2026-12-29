import type { SettingsSectionData } from "./contract";

export const generalSection: SettingsSectionData = {
  label: "General",
  icon: "Settings",
  ownedByOwner: "most",
  search: {
    keywords: ["preferences"],
    settings: [
      {
        title: "Navigate to threads on creation",
        keywords: ["new thread", "open", "background"],
      },
      {
        title: "Default thread followup behavior",
        keywords: ["enter", "steer", "queue", "follow-up"],
      },
      {
        title: "Ask before quitting",
        keywords: ["quit", "agents", "confirmation", "desktop"],
      },
      {
        title: "Thread archive confirmation",
        keywords: ["confirm", "child threads"],
      },
      {
        title: "Show messages from before a context clear",
        keywords: ["history", "clear context"],
      },
      {
        title: "App links",
        keywords: [
          "always allow",
          "native apps",
          "linear",
          "reflect",
          "slack",
          "application links",
          "deep links",
          "URL schemes",
          "approvals",
          "permissions",
        ],
      },
      {
        title: "Open links in the in-app browser",
        keywords: ["url", "web"],
      },
      {
        title: "Rewrite localhost links",
        keywords: ["url", "port", "remote"],
      },
      {
        title: "New branch prefix",
        keywords: ["git", "worktree", "branch name"],
      },
      {
        title: "bb CLI",
        keywords: ["command line", "terminal", "path", "install"],
      },
      { title: "bb CLI skills", keywords: ["agents", "install"] },
      {
        title: "Microphone",
        keywords: ["voice input", "audio", "dictation", "speech"],
      },
      {
        title: "Streamer mode",
        keywords: ["privacy", "screen share", "hide models"],
      },
      {
        title: "Share anonymous usage data",
        keywords: ["privacy", "telemetry", "analytics"],
      },
      {
        title: "Show diagnostic events",
        keywords: ["debug", "troubleshooting", "logs"],
      },
    ],
  },
};

export const providersSection: SettingsSectionData = {
  label: "Providers",
  icon: "Bot",
  ownedByOwner: "all",
  search: {
    keywords: ["agents", "models"],
    settings: [
      {
        title: "Allow faster service tiers",
        keywords: ["fast mode", "priority", "speed"],
      },
      {
        title: "Release idle agent sessions",
        keywords: ["memory", "RAM", "timeout", "retention", "cleanup"],
      },
    ],
  },
};

export const aiServicesSection: SettingsSectionData = {
  label: "AI services",
  icon: "AiBrain01",
  ownedByOwner: "all",
  description:
    "Choose services for thread titles, commit messages, and voice input. Automatic prefers bb cloud, then other available services. A service you choose stays selected.",
  search: {
    keywords: ["bb cloud", "llm"],
    settings: [
      {
        title: "Thread titles",
        keywords: ["naming", "branch names", "generate"],
      },
      { title: "Commit messages", keywords: ["git", "generate"] },
      {
        title: "Voice input",
        keywords: ["transcription", "dictation", "microphone", "speech"],
      },
    ],
  },
};

export const filesSection: SettingsSectionData = {
  label: "Files",
  icon: "File",
  search: {
    keywords: ["editor", "open with"],
    settings: [
      {
        title: "Default apps",
        keywords: [
          "editor",
          "directory default",
          "file default",
          "open with",
          "file preferences",
        ],
      },
      {
        title: "File openers",
        keywords: ["extensions", "file types", "viewer", "plugins"],
      },
    ],
  },
};

export const experimentsSection: SettingsSectionData = {
  label: "Experiments",
  icon: "Beaker",
  ownedByOwner: "all",
  search: {
    keywords: ["beta", "preview", "labs", "feature flags"],
    settings: [
      { title: "Early adopter", keywords: ["beta", "opt in", "preview"] },
      {
        title: "Sidebar pagination",
        keywords: ["custom", "thread list", "desktop", "mobile", "load more"],
      },
      {
        title: "Faster timelines",
        keywords: ["speed", "slow", "long thread", "cache"],
      },
      {
        title: "Server performance diagnostics",
        keywords: ["cpu profile", "logs"],
      },
      {
        title: "Server move",
        keywords: ["migrate", "export", "import", "machine"],
      },
    ],
  },
};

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

export const keyboardSection: SettingsSectionData = {
  label: "Keyboard",
  icon: "SlidersHorizontal",
  ownedByOwner: "most",
  search: {
    keywords: ["shortcuts", "keybindings", "hotkeys", "keys"],
    settings: [
      {
        title: "Show keyboard hints when holding CMD / Control",
        keywords: ["badges", "shortcut hints"],
      },
    ],
  },
};

export const browserSection: SettingsSectionData = {
  label: "Browser",
  icon: "Browser",
  search: {
    keywords: ["cookies", "sessions", "import", "sign in", "login"],
    settings: [],
  },
};

export const projectsSection: SettingsSectionData = {
  label: "Projects",
  icon: "FolderGit",
  layout: "own-header",
  search: {
    keywords: ["repositories", "folders", "workspaces"],
    settings: [],
  },
};

export const machinesSection: SettingsSectionData = {
  label: "Machines",
  icon: "Laptop",
  layout: "own-header",
  search: {
    keywords: [
      "hosts",
      "computers",
      "remote",
      "connection method",
      "server address",
    ],
    settings: [],
  },
};

export const mobileSection: SettingsSectionData = {
  label: "Mobile",
  icon: "Smartphone",
  search: {
    keywords: ["phone", "ios", "iphone", "android", "testflight", "apk"],
    settings: [],
  },
};

export const devicesSection: SettingsSectionData = {
  label: "Devices",
  icon: "SquareUnlock02",
  description: "Sign in other browsers, phones and computers to this bb.",
  experiments: ["serverRoutes", "sharing"],
  search: {
    keywords: [
      "sign in",
      "sign out",
      "pairing code",
      "access",
      "revoke",
      "browsers",
      "lan",
      "tailscale",
    ],
    settings: [
      {
        title: "Sign in another device",
        keywords: ["pair", "qr code", "pairing code"],
      },
      { title: "Signed-in devices", keywords: ["revoke", "sign out"] },
    ],
  },
};

export const peopleSection: SettingsSectionData = {
  label: "People",
  icon: "UserRound",
  description: "Invite people to this bb and choose what they can do.",
  experiments: ["sharing"],
  search: {
    keywords: [
      "share",
      "sharing",
      "invite",
      "members",
      "team",
      "roles",
      "multiplayer",
      "access",
    ],
    settings: [],
  },
};

export const environmentVariablesSection: SettingsSectionData = {
  label: "Environment variables",
  icon: "Lock",
  ownedByOwner: "all",
  search: {
    keywords: ["env", "secrets", "tokens", "gh_token"],
    settings: [],
  },
};

export const communitySection: SettingsSectionData = {
  label: "Help & community",
  icon: "MessageSquare",
  search: {
    keywords: ["help", "support", "feedback"],
    settings: [
      {
        title: "Setup guide",
        keywords: ["onboarding", "getting started", "welcome"],
      },
      {
        title: "Report a bug",
        keywords: ["issue", "feedback", "github", "problem"],
      },
      { title: "Discord", keywords: ["chat", "support"] },
      {
        title: "GitHub",
        keywords: ["issues", "source code", "bug report", "releases"],
      },
    ],
  },
};

export const archivedSection: SettingsSectionData = {
  label: "Archived threads",
  icon: "Archive",
  search: {
    keywords: ["archive", "restore", "unarchive"],
    settings: [],
  },
};
