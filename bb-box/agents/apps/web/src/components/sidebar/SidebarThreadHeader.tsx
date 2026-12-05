import { IconButton } from "@astryxdesign/core/IconButton";
import { TextInput } from "@astryxdesign/core/TextInput";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
  useState,
} from "react";

import {
  BackIcon,
  ForwardIcon,
  NewThreadIcon,
  SearchIcon,
  XIcon,
} from "~/lib/icons";

export interface SidebarThreadHeaderProps {
  searchFieldRef?: RefObject<HTMLDivElement | null>;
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
 * agents: the sidebar's top row, as BB's: New thread, then back and forward through what was
 * open. Searching (its shortcut) turns the row into the search field until it is cleared.
 */
export function SidebarThreadHeader({
  searchFieldRef,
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
  const showSearch = searchOpen || isSearching;
  const resultsVisible = isSearching && searchResultCount > 0;
  // Results shrink as the query narrows, so the active index can outrun the
  // list; pointing aria-activedescendant at a removed option strands the
  // screen reader on nothing.
  const activeResultExists =
    resultsVisible && activeSearchResultIndex < searchResultCount;
  const closeSearch = () => {
    onClearSearch();
    setSearchOpen(false);
  };

  if (showSearch) {
    return (
      <div
        ref={searchFieldRef}
        className="flex min-w-0 flex-1 items-center gap-1"
      >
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
            aria-controls={
              resultsVisible ? "sidebar-thread-search-results" : undefined
            }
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

  return (
    <div className="flex min-w-0 flex-1 items-center gap-0.5">
      <button
        type="button"
        className="bbx-nav-row min-w-0 flex-1 disabled:cursor-default disabled:opacity-50"
        title={
          newThreadShortcutLabel
            ? `New thread (${newThreadShortcutLabel})`
            : undefined
        }
        disabled={newThreadDisabled}
        data-testid="sidebar-new-thread"
        onClick={onNewThread}
      >
        <NewThreadIcon aria-hidden className="bbx-icon size-4" />
        <span className="bbx-nav-text">New thread</span>
      </button>
      <IconButton
        label="Back"
        variant="ghost"
        size="sm"
        icon={<BackIcon className="size-4" />}
        onClick={() => window.history.back()}
      />
      <IconButton
        label="Forward"
        variant="ghost"
        size="sm"
        icon={<ForwardIcon className="size-4" />}
        onClick={() => window.history.forward()}
      />
    </div>
  );
}
