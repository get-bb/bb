import type {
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

export type LocalSettingsFake = Partial<Client<typeof LocalSettings, "app">>;
