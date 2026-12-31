import { atom, type WritableAtom } from "jotai";
import type { SetStateAction } from "react";
import {
  AUTOMATIC_REPLACEMENT_PROVIDER,
  createPickMapPreferenceAtom,
} from "@/lib/plugin-replacement-preference";

export const FILE_OPENERS_TITLE = "File openers";

export const MARKDOWN_SETTINGS_TITLE = "Markdown";

export const codeFencePicksAtom = createPickMapPreferenceAtom(
  "codeFence.byLanguage",
);

export const messageDirectivePicksAtom = createPickMapPreferenceAtom(
  "messageDirective.byName",
);

export const pluginPartPicksAtom =
  createPickMapPreferenceAtom("pluginPart.byName");

type PluginPartPickAtom = WritableAtom<string, [SetStateAction<string>], void>;

const pluginPartPickAtoms = new Map<string, PluginPartPickAtom>();

export function pluginPartPickAtom(part: string): PluginPartPickAtom {
  const existing = pluginPartPickAtoms.get(part);
  if (existing !== undefined) return existing;
  const created: PluginPartPickAtom = atom(
    (get) => get(pluginPartPicksAtom)[part] ?? AUTOMATIC_REPLACEMENT_PROVIDER,
    (_get, set, update) =>
      set(pluginPartPicksAtom, (previous) => {
        const { [part]: current = AUTOMATIC_REPLACEMENT_PROVIDER, ...others } =
          previous;
        const next = typeof update === "function" ? update(current) : update;
        return next === AUTOMATIC_REPLACEMENT_PROVIDER
          ? others
          : { ...others, [part]: next };
      }),
  );
  pluginPartPickAtoms.set(part, created);
  return created;
}
