import {
  useId,
  useMemo,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { experimental_PluginIcon as PluginIcon } from "@get-bb/plugin-sdk/app";
import {
  splitPluginDisplayName,
  type PluginNameTag,
} from "@bb/domain/plugin-display-name";
import { Button } from "@bb/shared-ui/button";
import {
  COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS,
  COARSE_POINTER_ICON_SIZE_CLASS,
  COARSE_POINTER_ROW_HEIGHT_CLASS,
  COARSE_POINTER_TEXT_BASE_CLASS,
} from "@bb/shared-ui/coarse-pointer-sizing";
import { Icon } from "@bb/shared-ui/icon";
import { isImeComposing, isNonImeKey } from "@bb/shared-ui/lib/ime-keyboard";
import { cn } from "@bb/shared-ui/lib/utils";
import { ShortcutPill } from "@bb/shared-ui/shortcut-pill";
import {
  SIDEBAR_ROW_BASE_CLASS,
  SIDEBAR_ROW_INTERACTIVE_STATE_CLASS,
  SIDEBAR_STANDARD_ROW_PADDING_CLASS,
} from "@bb/shared-ui/sidebar-row-classes";
import {
  SettingsActionRow,
  SettingsLinkRow,
  SettingsRowGroup,
  SettingsRowIcon,
} from "./rows";
import {
  buildSettingsSearchItems,
  searchSettings,
  type HiddenSettings,
  type PluginSettingSearchEntry,
  type SettingsFramePlugin,
  type SettingsFrameSection,
  type SettingsSearchItem,
} from "./settings-search";

export interface SettingsFrameSearchField {
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly className?: string;
  readonly shortcut: Parameters<typeof ShortcutPill>[0]["shortcut"] | null;
  readonly onFocus: () => void;
}

export interface SettingsSidebarFrameProps {
  readonly activePluginId: string | null;
  readonly activeSection: string | null;
  readonly hiddenSettings: HiddenSettings;
  readonly layout: (parts: {
    header: ReactNode;
    children: ReactNode;
  }) => ReactNode;
  readonly onOpen: (to: string, anchor: string | null) => void;
  readonly onOpenDeviceSettings: (() => void) | null;
  readonly plugins: readonly SettingsFramePlugin[];
  readonly pluginSettings: {
    readonly entries: readonly PluginSettingSearchEntry[];
    readonly isLoading: boolean;
  };
  readonly searchField: SettingsFrameSearchField;
  readonly sections: readonly SettingsFrameSection[];
}

const NAME_TAG_TONE_CLASS: Record<PluginNameTag["tone"], string> = {
  attention: "border-attention/50 bg-surface-attention text-foreground",
  neutral: "border-border bg-surface-recessed text-muted-foreground",
};

interface SettingsSearchFieldProps {
  className: string | undefined;
  activeOptionId: string | undefined;
  inputRef: RefObject<HTMLInputElement | null>;
  listboxId: string | undefined;
  onClear: () => void;
  onFocus: () => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>) => void;
  onQueryChange: (query: string) => void;
  query: string;
  shortcut: SettingsFrameSearchField["shortcut"];
}

function SettingsSearchField({
  className,
  activeOptionId,
  inputRef,
  listboxId,
  onClear,
  onFocus,
  onKeyDown,
  onQueryChange,
  query,
  shortcut,
}: SettingsSearchFieldProps) {
  return (
    <label
      className={cn(
        SIDEBAR_ROW_BASE_CLASS,
        SIDEBAR_STANDARD_ROW_PADDING_CLASS,
        COARSE_POINTER_ROW_HEIGHT_CLASS,
        className,
        "min-w-0 flex-1 cursor-text pr-1 text-muted-foreground hover:bg-sidebar-accent focus-within:bg-sidebar-accent",
      )}
    >
      <Icon
        name="Search"
        aria-hidden
        className={cn("shrink-0", COARSE_POINTER_ICON_SIZE_CLASS)}
      />
      <input
        ref={inputRef}
        type="text"
        autoComplete="off"
        spellCheck={false}
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        onFocus={onFocus}
        onKeyDown={onKeyDown}
        placeholder="Search"
        aria-label="Search settings"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={listboxId !== undefined}
        aria-controls={listboxId}
        aria-activedescendant={activeOptionId}
        className={cn(
          COARSE_POINTER_TEXT_BASE_CLASS,
          "min-w-0 flex-1 bg-transparent text-sidebar-foreground outline-none placeholder:text-muted-foreground",
        )}
      />
      {query.length > 0 ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className={cn(
            COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS,
            "h-6 w-6 shrink-0 text-muted-foreground hover:text-sidebar-foreground",
          )}
          aria-label="Clear settings search"
          onClick={onClear}
        >
          <Icon name="X" aria-hidden />
        </Button>
      ) : shortcut === null ? null : (
        <ShortcutPill
          shortcut={shortcut}
          className="mr-1 max-md:pointer-coarse:hidden"
        />
      )}
    </label>
  );
}

function SettingsSearchResultIcon({ item }: { item: SettingsSearchItem }) {
  return item.icon.kind === "section" ? (
    <SettingsRowIcon name={item.icon.name} />
  ) : (
    <PluginIcon
      pluginId={item.icon.pluginId}
      icon={item.icon.icon}
      className="size-4 shrink-0"
    />
  );
}

interface SettingsSearchResultsProps {
  activeIndex: number;
  isLoading: boolean;
  listboxId: string;
  onActiveIndexChange: (index: number) => void;
  onOpen: (item: SettingsSearchItem) => void;
  results: readonly SettingsSearchItem[];
}

function settingsSearchOptionId(listboxId: string, index: number): string {
  return `${listboxId}-option-${index}`;
}

function SettingsSearchResults({
  activeIndex,
  isLoading,
  listboxId,
  onActiveIndexChange,
  onOpen,
  results,
}: SettingsSearchResultsProps) {
  if (results.length === 0) {
    if (isLoading) return null;
    return (
      <p
        role="status"
        className="px-2 py-6 text-center text-xs text-subtle-foreground"
      >
        No settings found
      </p>
    );
  }

  return (
    <div
      id={listboxId}
      role="listbox"
      aria-label="Settings search results"
      className="mt-1 space-y-0.5"
    >
      {results.map((item, index) => (
        <Button
          key={item.id}
          id={settingsSearchOptionId(listboxId, index)}
          type="button"
          role="option"
          aria-selected={index === activeIndex}
          tabIndex={-1}
          size="sm"
          variant="ghost"
          className={cn(
            SIDEBAR_ROW_BASE_CLASS,
            SIDEBAR_STANDARD_ROW_PADDING_CLASS,
            SIDEBAR_ROW_INTERACTIVE_STATE_CLASS,
            "h-auto min-w-0 items-start justify-start overflow-hidden py-1.5 font-normal max-md:pointer-coarse:[&_[data-icon-root]]:size-5",
            index === activeIndex &&
              "bg-sidebar-accent text-sidebar-foreground",
          )}
          onPointerMove={() => onActiveIndexChange(index)}
          onClick={() => onOpen(item)}
        >
          <span className="flex h-5 shrink-0 items-center">
            <SettingsSearchResultIcon item={item} />
          </span>
          <span className="min-w-0 flex-1 text-left">
            <span className="block truncate leading-5">{item.title}</span>
            {item.context === null ? null : (
              <span className="block truncate text-xs text-subtle-foreground">
                {item.context}
              </span>
            )}
          </span>
        </Button>
      ))}
    </div>
  );
}

function SectionRow({
  active,
  section,
}: {
  active: boolean;
  section: SettingsFrameSection;
}) {
  return (
    <SettingsLinkRow
      active={active}
      icon={<SettingsRowIcon name={section.icon} />}
      label={section.label}
      to={section.to}
    />
  );
}

function PluginRow({
  active,
  plugin,
}: {
  active: boolean;
  plugin: SettingsFramePlugin;
}) {
  const { name, tag } = splitPluginDisplayName(plugin.label);
  return (
    <SettingsLinkRow
      active={active}
      icon={
        <PluginIcon
          pluginId={plugin.id}
          icon={plugin.icon}
          className="size-4 shrink-0"
        />
      }
      label={name}
      to={plugin.to}
      trailing={
        tag ? (
          <span className="flex min-w-0 flex-1 overflow-hidden">
            <span
              className={cn(
                "inline-flex shrink-0 items-center rounded border px-1.5 py-0.5 align-middle text-2xs font-medium leading-none",
                NAME_TAG_TONE_CLASS[tag.tone],
                "min-w-0 shrink",
              )}
            >
              <span className="truncate">{tag.label}</span>
            </span>
          </span>
        ) : undefined
      }
    />
  );
}

export function SettingsSidebarFrame({
  activePluginId,
  activeSection,
  hiddenSettings,
  layout,
  onOpen,
  onOpenDeviceSettings,
  plugins,
  pluginSettings,
  searchField,
  sections,
}: SettingsSidebarFrameProps) {
  const searchListboxId = useId();
  const [query, setQuery] = useState("");
  const [activeResultIndex, setActiveResultIndex] = useState(0);
  const searchItems = useMemo(
    () =>
      buildSettingsSearchItems({
        hiddenSettings,
        pluginEntries: plugins,
        pluginSettings: pluginSettings.entries,
        sections,
      }),
    [hiddenSettings, plugins, pluginSettings.entries, sections],
  );
  const results = useMemo(
    () => searchSettings(query, searchItems),
    [query, searchItems],
  );
  const isSearching = query.trim().length > 0;
  const activeIndex = Math.min(activeResultIndex, results.length - 1);
  const listedSections = sections.filter(({ id }) => id !== "archived");
  const archivedSections = sections.filter(({ id }) => id === "archived");

  const changeQuery = (nextQuery: string) => {
    setQuery(nextQuery);
    setActiveResultIndex(0);
  };

  const openResult = (item: SettingsSearchItem) => {
    changeQuery("");
    onOpen(item.to, item.anchor);
  };

  const moveActiveResult = (offset: -1 | 1) => {
    const nextIndex = (activeIndex + offset + results.length) % results.length;
    setActiveResultIndex(nextIndex);
    document
      .getElementById(settingsSearchOptionId(searchListboxId, nextIndex))
      ?.scrollIntoView({ block: "nearest" });
  };

  const handleSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(event)) return;
    if (isNonImeKey(event, "Escape")) {
      if (query.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      changeQuery("");
      return;
    }
    const activeResult = results[activeIndex];
    if (activeResult === undefined) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveActiveResult(1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      moveActiveResult(-1);
    } else if (isNonImeKey(event, "Enter")) {
      event.preventDefault();
      openResult(activeResult);
    }
  };

  const sectionRows = (rows: readonly SettingsFrameSection[]) =>
    rows.map((section) => (
      <SectionRow
        key={section.id}
        active={activeSection === section.id}
        section={section}
      />
    ));

  return layout({
    header: (
      <SettingsSearchField
        className={searchField.className}
        inputRef={searchField.inputRef}
        query={query}
        shortcut={searchField.shortcut}
        onQueryChange={changeQuery}
        onFocus={searchField.onFocus}
        onKeyDown={handleSearchKeyDown}
        onClear={() => {
          changeQuery("");
          searchField.inputRef.current?.focus();
        }}
        listboxId={
          isSearching && results.length > 0 ? searchListboxId : undefined
        }
        activeOptionId={
          isSearching && results.length > 0
            ? settingsSearchOptionId(searchListboxId, activeIndex)
            : undefined
        }
      />
    ),
    children: isSearching ? (
      <SettingsSearchResults
        activeIndex={activeIndex}
        isLoading={pluginSettings.isLoading}
        listboxId={searchListboxId}
        onActiveIndexChange={setActiveResultIndex}
        onOpen={openResult}
        results={results}
      />
    ) : (
      <>
        <SettingsRowGroup>{sectionRows(listedSections)}</SettingsRowGroup>
        {plugins.length === 0 ? null : (
          <SettingsRowGroup label="Plugins">
            {plugins.map((plugin) => (
              <PluginRow
                key={plugin.id}
                active={activePluginId === plugin.id}
                plugin={plugin}
              />
            ))}
          </SettingsRowGroup>
        )}
        {onOpenDeviceSettings === null ? null : (
          <SettingsRowGroup label="This phone">
            <SettingsActionRow
              icon={<SettingsRowIcon name="Smartphone" />}
              label="This device"
              testId="settings-nav-native-device"
              onClick={onOpenDeviceSettings}
            />
          </SettingsRowGroup>
        )}
        {archivedSections.length === 0 ? null : (
          <SettingsRowGroup label="Archived">
            {sectionRows(archivedSections)}
          </SettingsRowGroup>
        )}
      </>
    ),
  });
}
