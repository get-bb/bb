import type { IconName } from "@bb/shared-ui/icon";

export interface SettingsFrameSection {
  readonly id: string;
  readonly label: string;
  readonly icon: IconName;
  readonly to: string;
  readonly search: {
    readonly keywords: readonly string[];
    readonly settings: readonly {
      readonly keywords: readonly string[];
      readonly title: string;
    }[];
  };
}

export interface SettingsFramePlugin {
  readonly id: string;
  readonly label: string;
  readonly icon: string | null;
  readonly to: string;
}

export type HiddenSettings = Readonly<Record<string, readonly string[]>>;

type SettingsSearchItemIcon =
  | { kind: "section"; name: IconName }
  | { kind: "plugin"; icon: string | null; pluginId: string };

export interface SettingsSearchItem {
  anchor: string | null;
  context: string | null;
  icon: SettingsSearchItemIcon;
  id: string;
  keywords: readonly string[];
  title: string;
  to: string;
}

export interface PluginSettingSearchEntry {
  description: string | null;
  key: string;
  label: string;
  pluginId: string;
}

interface BuildSettingsSearchItemsArgs {
  hiddenSettings: HiddenSettings;
  pluginEntries: readonly SettingsFramePlugin[];
  pluginSettings: readonly PluginSettingSearchEntry[];
  sections: readonly SettingsFrameSection[];
}

export function buildSettingsSearchItems(
  args: BuildSettingsSearchItemsArgs,
): SettingsSearchItem[] {
  return [
    ...args.sections.flatMap((section) => {
      const { search, to } = section;
      const hidden = args.hiddenSettings[section.id];
      const icon = { kind: "section" as const, name: section.icon };
      return [
        {
          anchor: null,
          context: null,
          icon,
          id: `section:${section.id}`,
          keywords: search.keywords,
          title: section.label,
          to,
        },
        ...search.settings
          .filter((setting) => !hidden?.includes(setting.title))
          .map((setting) => ({
            anchor: setting.title,
            context: section.label,
            icon,
            id: `setting:${section.id}:${setting.title}`,
            keywords: setting.keywords,
            title: setting.title,
            to,
          })),
      ];
    }),
    ...args.pluginEntries.flatMap((plugin) => {
      const icon = {
        kind: "plugin" as const,
        icon: plugin.icon,
        pluginId: plugin.id,
      };
      const { to } = plugin;
      return [
        {
          anchor: null,
          context: "Plugin settings",
          icon,
          id: `plugin:${plugin.id}`,
          keywords: [plugin.id],
          title: plugin.label,
          to,
        },
        ...args.pluginSettings
          .filter((setting) => setting.pluginId === plugin.id)
          .map((setting) => ({
            anchor: setting.label,
            context: plugin.label,
            icon,
            id: `plugin-setting:${plugin.id}:${setting.key}`,
            keywords:
              setting.description === null
                ? [setting.key]
                : [setting.key, setting.description],
            title: setting.label,
            to,
          })),
      ];
    }),
  ];
}

const TITLE_PREFIX_RANK = 0;
const TITLE_WORD_RANK = 1;
const TITLE_SUBSTRING_RANK = 2;
const TITLE_TOKENS_RANK = 3;
const KEYWORD_RANK = 4;

function normalizeSearchText(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/gu, " ");
}

function rankSettingsSearchItem(
  item: SettingsSearchItem,
  query: string,
  tokens: readonly string[],
): number | null {
  const title = normalizeSearchText(item.title);
  if (title.startsWith(query)) return TITLE_PREFIX_RANK;
  if (title.includes(` ${query}`)) return TITLE_WORD_RANK;
  if (title.includes(query)) return TITLE_SUBSTRING_RANK;
  if (tokens.every((token) => title.includes(token))) return TITLE_TOKENS_RANK;
  const haystack = normalizeSearchText(
    [item.title, item.context ?? "", ...item.keywords].join(" "),
  );
  return tokens.every((token) => haystack.includes(token))
    ? KEYWORD_RANK
    : null;
}

export function searchSettings(
  query: string,
  items: readonly SettingsSearchItem[],
): SettingsSearchItem[] {
  const normalizedQuery = normalizeSearchText(query);
  if (normalizedQuery.length === 0) return [];
  const tokens = normalizedQuery.split(" ");
  return items
    .flatMap((item, index) => {
      const rank = rankSettingsSearchItem(item, normalizedQuery, tokens);
      return rank === null ? [] : [{ index, item, rank }];
    })
    .sort(
      (left, right) =>
        left.rank - right.rank ||
        Number(left.item.anchor !== null) -
          Number(right.item.anchor !== null) ||
        left.index - right.index,
    )
    .map((match) => match.item);
}
