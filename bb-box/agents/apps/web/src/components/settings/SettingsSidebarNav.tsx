import {
  useEffect,
  useRef,
  useState,
  type ComponentType,
  type KeyboardEvent,
} from "react";
import {
  ArchiveIcon,
  KeyboardIcon,
  PaletteIcon,
  SearchIcon,
  Settings2Icon,
} from "~/lib/icons";
import { useLocation, useNavigate } from "@tanstack/react-router";

import { Text } from "@astryxdesign/core/Text";
import { SidebarLink } from "@bb-box/ui";
import { TextInput } from "@astryxdesign/core/TextInput";

import { cn } from "../../lib/utils";
import { useAppSidebar } from "../shell/appSidebar";
import { scrollToSettingsTarget } from "./settingsLayout";
import {
  searchSettings,
  SETTINGS_SECTION_LABELS,
  type SettingsPath,
  type SettingsSearchItem,
} from "./settingsSearch";
import { useAvailableSettingsSearchItems } from "./useAvailableSettingsSearchItems";
// agents: Agents' own pages, listed under "You" and "Workspace" below the general sections.
import { AgentsModelsNavItem, AgentsSettingsNav } from "../agents/settingsNav";

const SETTINGS_SECTION_ICONS: Readonly<
  Record<SettingsPath, ComponentType<{ className?: string }>>
> = {
  "/settings/general": Settings2Icon,
  "/settings/appearance": PaletteIcon,
  "/settings/keybindings": KeyboardIcon,
  "/settings/archived": ArchiveIcon,
};

const SETTINGS_NAV_ITEMS: ReadonlyArray<{
  label: string;
  to: SettingsPath;
  icon: ComponentType<{ className?: string }>;
}> = (Object.keys(SETTINGS_SECTION_LABELS) as SettingsPath[]).map((to) => ({
  to,
  label: SETTINGS_SECTION_LABELS[to],
  icon: SETTINGS_SECTION_ICONS[to],
}));

function SettingsSectionIcon({ to }: { to: SettingsPath }) {
  const Icon = SETTINGS_SECTION_ICONS[to];
  return <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />;
}

export function SettingsSidebarNav({ pathname }: { pathname: string }) {
  const navigate = useNavigate();
  const currentHash = useLocation({ select: (location) => location.hash });
  const navItems = SETTINGS_NAV_ITEMS;
  const { isMobile, setOpenMobile, open, setOpen } = useAppSidebar();
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  // agents: the search field is shown by its shortcut (/ or Mod+F), as BB's sidebar has none.
  const [searchOpen, setSearchOpen] = useState(false);
  const [activeResultIndex, setActiveResultIndex] = useState(0);
  const searchableItems = useAvailableSettingsSearchItems();
  const results = searchSettings(query, searchableItems);
  const isSearching = query.trim().length > 0;
  const hasResults = results.length > 0;
  const maxResultIndex = Math.max(results.length - 1, 0);
  // Persist the clamp so a shrink-then-recover of results keeps the clamped highlight.
  if (activeResultIndex > maxResultIndex) {
    setActiveResultIndex(maxResultIndex);
  }

  useEffect(() => {
    const result = results[activeResultIndex];
    if (!result) return;
    document
      .getElementById(`settings-search-result-${result.id}`)
      ?.scrollIntoView({ block: "nearest" });
  }, [activeResultIndex, results]);

  useEffect(() => {
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const isFindShortcut =
        event.key.toLowerCase() === "f" &&
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey;
      const isSlashShortcut =
        event.key === "/" && !event.metaKey && !event.ctrlKey && !event.altKey;
      if (!isFindShortcut && !isSlashShortcut) return;

      const target = event.target;
      if (
        target instanceof HTMLElement &&
        ((isSlashShortcut &&
          (target.tagName === "INPUT" ||
            target.tagName === "TEXTAREA" ||
            target.isContentEditable)) ||
          target.closest(
            '[role="dialog"], [aria-modal="true"], [data-slot$="popup"], [data-keybinding-capture]',
          ) !== null)
      ) {
        return;
      }

      event.preventDefault();
      if (isMobile) {
        setOpenMobile(true);
      } else if (!open) {
        setOpen(true);
      }
      setSearchOpen(true);
      requestAnimationFrame(() => {
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      });
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isMobile, open, setOpen, setOpenMobile]);

  const handleSectionClick = (to: SettingsPath) => {
    if (isMobile) {
      setOpenMobile(false);
    }
    void navigate({
      to,
      hash: "",
      replace: true,
      hashScrollIntoView: false,
    });
  };

  const clearSearch = () => {
    setQuery("");
    setActiveResultIndex(0);
    setSearchOpen(false);
  };
  const handleSearchResultClick = (item: SettingsSearchItem) => {
    clearSearch();
    if (isMobile) {
      setOpenMobile(false);
    }
    const targetId = item.targetId ?? item.id;
    if (pathname === item.to && currentHash.replace(/^#/, "") === targetId) {
      scrollToSettingsTarget(targetId);
      return;
    }
    void navigate({
      to: item.to,
      hash: targetId,
      replace: true,
      hashScrollIntoView: false,
      state: { settingsTargetHighlight: true },
    });
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape" && isSearching) {
      event.preventDefault();
      event.stopPropagation();
      clearSearch();
      return;
    }
    if (results.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveResultIndex((activeResultIndex + 1) % results.length);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveResultIndex(
        (activeResultIndex - 1 + results.length) % results.length,
      );
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const result = results[activeResultIndex];
      if (result) handleSearchResultClick(result);
    }
  };

  return (
    <>
      <div
        data-slot="sidebar-content"
        className="flex min-h-0 w-full min-w-0 flex-1 flex-col gap-0.5 overflow-y-auto overflow-x-hidden px-2 pt-1 pb-2"
      >
        {searchOpen || isSearching ? (
          <TextInput
            ref={searchInputRef}
            type="search"
            size="sm"
            label="Search settings"
            isLabelHidden
            startIcon={SearchIcon}
            hasClear
            width="100%"
            value={query}
            onChange={(next) => {
              setQuery(next);
              setActiveResultIndex(0);
            }}
            onKeyDown={handleSearchKeyDown}
            onBlur={() => {
              if (query.trim().length === 0) setSearchOpen(false);
            }}
            placeholder="Search"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={isSearching && hasResults}
            aria-controls={
              isSearching && hasResults ? "settings-search-results" : undefined
            }
            aria-activedescendant={
              isSearching && results[activeResultIndex]
                ? `settings-search-result-${results[activeResultIndex].id}`
                : undefined
            }
          />
        ) : null}
        {isSearching && results.length === 0 ? (
          <div role="status" className="px-2 py-6 text-center">
            <Text type="supporting">No settings found</Text>
          </div>
        ) : null}
        {isSearching ? (
          hasResults ? (
            <ul
              id="settings-search-results"
              role="listbox"
              aria-label="Settings search results"
              className="flex flex-col gap-0.5"
            >
              {results.map((item, index) => (
                <li
                  key={item.id}
                  id={`settings-search-result-${item.id}`}
                  role="option"
                  aria-selected={index === activeResultIndex}
                  tabIndex={-1}
                  className={cn(
                    "flex cursor-pointer items-start gap-2 rounded-md px-2 py-1.5",
                    index === activeResultIndex && "bg-accent",
                  )}
                  onMouseMove={() => setActiveResultIndex(index)}
                  onClick={() => handleSearchResultClick(item)}
                >
                  <SettingsSectionIcon to={item.to} />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <Text weight="medium" maxLines={1}>
                      {item.title}
                    </Text>
                    <Text type="supporting" maxLines={1}>
                      {SETTINGS_SECTION_LABELS[item.to]}
                    </Text>
                  </span>
                </li>
              ))}
            </ul>
          ) : null
        ) : (
          <ul data-slot="sidebar-menu" className="flex flex-col gap-0.5">
            {/* agents: Agents' models and sign-ins first, as BB's Settings opens on its own. */}
            <AgentsModelsNavItem
              pathname={pathname}
              onNavigate={(to) => {
                if (isMobile) setOpenMobile(false);
                void navigate({
                  to,
                  hash: "",
                  replace: true,
                  hashScrollIntoView: false,
                });
              }}
            />
            {navItems.map((item) => {
              const isGeneralDetailPage =
                item.to === "/settings/general" &&
                pathname === "/settings/open-source-licenses";
              const isActive =
                isGeneralDetailPage ||
                pathname === item.to ||
                pathname.startsWith(`${item.to}/`);
              return (
                <li key={item.to}>
                  <SidebarLink
                    label={item.label}
                    icon={<item.icon aria-hidden className="bbx-icon size-4" />}
                    current={isActive}
                    onClick={() => handleSectionClick(item.to)}
                  />
                </li>
              );
            })}
          </ul>
        )}
        {/* agents: Agents' own pages. */}
        {isSearching ? null : (
          <AgentsSettingsNav
            pathname={pathname}
            onNavigate={(to) => {
              if (isMobile) setOpenMobile(false);
              void navigate({
                to,
                hash: "",
                replace: true,
                hashScrollIntoView: false,
              });
            }}
          />
        )}
      </div>
    </>
  );
}
