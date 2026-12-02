import { IconButton } from "@astryxdesign/core/IconButton";
import { TextInput } from "@astryxdesign/core/TextInput";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useState,
} from "react";

import { SearchIcon, SquarePenIcon, XIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { listenForInboxSearch } from "./inboxSearch";

export interface SidebarThreadHeaderProps {
  searchFieldRef?: RefObject<HTMLDivElement | null>;
  /**
   * do-code: the list's own controls (the workspace filter, cards or single lines), drawn
   * before New session while the pointer is over the header, while one of them is open or set,
   * and always where there is no hover.
   */
  controls?: ReactNode;
  onNewThread: (event: ReactMouseEvent) => void;
  newThreadDisabled: boolean;
  newThreadShortcutLabel: string | null | undefined;
  searchInputRef: RefObject<HTMLInputElement | null>;
  searchQuery: string;
  onSearchQueryChange: (value: string) => void;
  onSearchKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>) => void;
  isSearching: boolean;
  searchResultCount: number;
  activeSearchResultIndex: number;
  onClearSearch: () => void;
}

/**
 * do-code: the head of the inbox: its name, and New session at its end. Search (its button, or
 * the platform rail's entry) turns the row into the search field until the search is cleared.
 */
export function SidebarThreadHeader({
  searchFieldRef,
  controls,
  onNewThread,
  newThreadDisabled,
  newThreadShortcutLabel,
  searchInputRef,
  searchQuery,
  onSearchQueryChange,
  onSearchKeyDown,
  isSearching,
  searchResultCount,
  activeSearchResultIndex,
  onClearSearch,
}: SidebarThreadHeaderProps) {
  const [searchOpen, setSearchOpen] = useState(false);
  useEffect(() => listenForInboxSearch(() => setSearchOpen(true)), []);
  const showSearch = searchOpen || isSearching;
  const resultsVisible = isSearching && searchResultCount > 0;
  // Results shrink as the query narrows, so the active index can outrun the
  // list; pointing aria-activedescendant at a removed option strands the
  // screen reader on nothing.
  const activeResultExists = resultsVisible && activeSearchResultIndex < searchResultCount;
  const closeSearch = () => {
    onClearSearch();
    setSearchOpen(false);
  };

  if (showSearch) {
    return (
      <div ref={searchFieldRef} className="flex min-w-0 flex-1 items-center gap-1">
        <div className="min-w-0 flex-1">
          <TextInput
            ref={searchInputRef}
            label="Search threads"
            isLabelHidden
            type="search"
            size="sm"
            width="100%"
            startIcon={<SearchIcon className="size-4" />}
            hasAutoFocus
            value={searchQuery}
            placeholder="Search"
            onChange={(value) => onSearchQueryChange(value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && searchQuery.trim().length === 0) {
                event.preventDefault();
                closeSearch();
                return;
              }
              onSearchKeyDown(event);
            }}
            onBlur={() => {
              if (searchQuery.trim().length === 0) setSearchOpen(false);
            }}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={resultsVisible}
            aria-controls={resultsVisible ? "sidebar-thread-search-results" : undefined}
            aria-activedescendant={
              activeResultExists
                ? `sidebar-thread-search-result-${activeSearchResultIndex}`
                : undefined
            }
          />
        </div>
        <IconButton
          label="Close thread search"
          variant="ghost"
          size="sm"
          icon={<XIcon className="size-4" />}
          // Before the input's blur, so the click is not lost to the field closing under it.
          onMouseDown={(event) => event.preventDefault()}
          onClick={closeSearch}
        />
      </div>
    );
  }

  const newThreadTooltip = newThreadShortcutLabel
    ? `New session (${newThreadShortcutLabel})`
    : "New session";
  return (
    <div className="group/sidebar-head flex min-w-0 flex-1 items-center gap-0.5 pl-2">
      <h2 className="min-w-0 flex-1 truncate text-base font-semibold tracking-tight text-foreground">
        Inbox
      </h2>
      {controls ? (
        <div
          data-sidebar-head-controls=""
          className={cn(
            "flex items-center gap-0.5 opacity-0 transition-opacity",
            "group-hover/sidebar-head:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100",
            "has-[[aria-expanded=true]]:opacity-100 has-[[data-filter-active]]:opacity-100",
          )}
        >
          {controls}
        </div>
      ) : null}
      <IconButton
        label="New session"
        tooltip={newThreadTooltip}
        variant="ghost"
        size="sm"
        icon={<SquarePenIcon className="size-4" />}
        isDisabled={newThreadDisabled}
        data-testid="sidebar-new-thread"
        onClick={onNewThread}
      />
    </div>
  );
}
