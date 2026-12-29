import type {
  Commands,
  FooterItemChoice,
  LocalSettings,
  OpenTarget,
  OpenTargets,
  PluginChoice,
} from "@get-bb/plugin/bb-only";
import type { Client } from "@get-bb/plugin";
import { vi } from "vitest";
import { choiceOf } from "./choice";

export const vsCode: OpenTarget = {
  id: "vscode",
  label: "VS Code",
  icon: "Code",
  imageUrl: null,
};
const finder: OpenTarget = {
  id: "finder",
  label: "Finder",
  icon: "Folder",
  imageUrl: null,
};

export function fakeOpenTargets(targets: Partial<OpenTargets> = {}) {
  const current = choiceOf<OpenTargets>({
    access: "available",
    connected: true,
    directory: { options: [vsCode, finder], selected: finder },
    file: { options: [vsCode], selected: vsCode },
    ...targets,
  });
  return {
    observe: current.observe,
    choose: vi.fn((kind: "directory" | "file", id: string) => {
      const data = current.observe().getSnapshot().data;
      const { options } = data[kind];
      const selected = options.find((option) => option.id === id) ?? null;
      current.set({ ...data, [kind]: { options, selected } });
    }),
    requestAccess: vi.fn(async () => true),
  };
}

export function pluginChoice(choice: Partial<PluginChoice>): PluginChoice {
  return {
    id: "row",
    group: "fileOpeners",
    label: "Row",
    description: null,
    menuLabel: "Row plugin",
    options: [
      { key: "auto", title: "Automatic", description: "bb picks." },
      { key: "notes", title: "Notes", description: "From notes." },
    ],
    selected: "auto",
    ...choice,
  };
}

export function fakePluginChoices(choices: readonly PluginChoice[]) {
  const current = choiceOf(choices);
  return {
    observe: current.observe,
    choose: vi.fn((id: string, selected: string) =>
      current.set(
        current
          .observe()
          .getSnapshot()
          .data.map((choice) =>
            choice.id === id ? { ...choice, selected } : choice,
          ),
      ),
    ),
  };
}

const footerItems: readonly FooterItemChoice[] = [
  {
    id: "builtin:mobile",
    label: "Mobile apps",
    icon: "Smartphone",
    iconUrl: null,
    shown: true,
    canShow: true,
  },
  {
    id: "plugin:usage/usage",
    label: "Usage",
    icon: "Zap",
    iconUrl: "/usage.svg",
    shown: false,
    canShow: false,
  },
];

export function fakeSidebarFooter(items = footerItems) {
  return {
    observe: choiceOf(items).observe,
    setShown: vi.fn(),
    move: vi.fn(),
  };
}

export function fakeGeneral() {
  const links = choiceOf<readonly string[]>(["linear"]);
  return {
    isDesktop: false as boolean,
    hasAppBrowser: true as boolean,
    isMember: choiceOf(false),
    goToNewThread: choiceOf(false),
    openLinksInAppBrowser: choiceOf(false),
    rewriteLocalhostLinks: choiceOf(true),
    microphone: choiceOf<string | null>(null),
    appLinks: {
      observe: links.observe,
      revoke: vi.fn(async (scheme: string) =>
        links.set(
          links
            .observe()
            .getSnapshot()
            .data.filter((link) => link !== scheme),
        ),
      ),
    },
  } satisfies LocalSettingsFake;
}

export function fakeAppearance() {
  return {
    colorScheme: choiceOf<"light" | "dark" | "system">("system"),
    dimInactiveSplits: choiceOf(true),
    faviconUrl: "/favicon.png",
    isMember: choiceOf(false),
    palettePreview: { prepare: vi.fn(), show: vi.fn() },
    pluginChoices: fakePluginChoices([]),
    sidebarFooter: fakeSidebarFooter(),
  } satisfies LocalSettingsFake;
}

export const testCommands: Commands = {
  groups: [
    {
      label: "Threads",
      commands: [
        {
          command: "thread.new",
          label: "New thread",
          description: "Open the new thread page.",
        },
        {
          command: "thread.rename",
          label: "Rename thread",
          description: "Rename the open thread.",
        },
        {
          command: "thread.jump.1",
          label: "Open thread 1",
          description: "Open the first visible thread.",
        },
        {
          command: "thread.previous",
          label: "Previous thread",
          description: "Open the thread above in the sidebar.",
        },
      ],
    },
    {
      label: "Window and layout",
      commands: [
        {
          command: "app.back",
          label: "Back to app",
          description: "Leave settings.",
        },
        {
          command: "sidebar.toggle",
          label: "Toggle sidebar",
          description: "Show or hide it.",
        },
      ],
    },
  ],
  pluginDefaults: [],
  bundled: new Set(),
};

type LocalSettingsFake = Partial<Client<typeof LocalSettings, "app">>;
