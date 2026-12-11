import type { PluginBoundThreadAction } from "@get-bb/plugin-sdk";
import type {
  NativeChromeMenu,
  NativeChromeMenuEntry,
  NativeChromeMenuLeaf,
} from "@/lib/native-chrome";
import { resolveMenuSfSymbol } from "@/lib/native-chrome/sf-symbols";

export interface ThreadActionMenuEntry {
  key: string;
  group: string;
  action: PluginBoundThreadAction;
}

export interface ThreadActionMenuModel {
  target: string;
  sections: readonly (readonly ThreadActionMenuEntry[])[];
}

export function threadActionMenuTarget(threadId: string): string {
  return `thread:${threadId}`;
}

export function groupThreadActionMenuEntries(
  entries: readonly ThreadActionMenuEntry[],
  inline: readonly ThreadActionMenuEntry[],
): ThreadActionMenuEntry[][] {
  const groups = new Map<string, ThreadActionMenuEntry[]>();
  for (const entry of [...entries, ...inline]) {
    const group = groups.get(entry.group);
    if (group === undefined) groups.set(entry.group, [entry]);
    else group.push(entry);
  }
  return [...groups.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([, group]) => group);
}

function accessibleName(action: PluginBoundThreadAction): string {
  return action.detail === undefined
    ? action.label
    : `${action.label}, ${action.detail}`;
}

function nativeRow({
  key,
  action,
}: ThreadActionMenuEntry): NativeChromeMenuEntry {
  const symbol = resolveMenuSfSymbol(action.icon, action.experimental_sfSymbol);
  const label = action.experimental_shortLabel ?? action.label;
  const name = accessibleName(action);
  const base = {
    key,
    label,
    ...(name === label ? {} : { accessibilityLabel: name }),
    ...(symbol === undefined ? {} : { symbol }),
    ...(action.detail === undefined ? {} : { detail: action.detail }),
    ...(action.variant === "destructive" ? { destructive: true } : {}),
    ...(action.disabled ? { disabled: true } : {}),
  };
  const choices = action.choices;
  if (choices === undefined) {
    return { ...base, onPick: () => void action.run() };
  }
  return {
    ...base,
    ...(choices.heading === undefined ? {} : { heading: choices.heading }),
    ...(choices.hint === undefined ? {} : { hint: choices.hint }),
    onPick: () => undefined,
    children: choices.items.map((choice): NativeChromeMenuLeaf => {
      const choiceSymbol = resolveMenuSfSymbol(choice.icon, undefined);
      return {
        key: choice.id,
        label: choice.label,
        ...(choiceSymbol === undefined ? {} : { symbol: choiceSymbol }),
        ...(choice.disabled ? { disabled: true } : {}),
        ...(choice.selected ? { selected: true } : {}),
        onPick: () => void action.run(choice.id),
      };
    }),
  };
}

export function toNativeChromeMenu(
  model: ThreadActionMenuModel,
): NativeChromeMenu {
  return model.sections.map((section) => section.map(nativeRow));
}
