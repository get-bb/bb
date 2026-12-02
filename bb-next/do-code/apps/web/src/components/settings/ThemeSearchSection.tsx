import { RefreshIcon } from "~/components/common/RefreshIcon";
import { ExternalLinkIcon, PackagePlusIcon, PaletteIcon, SearchIcon } from "~/lib/icons";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import {
  importOpenVsxThemeExtension,
  searchOpenVsxThemes,
  type OpenVsxThemeExtension,
  type OpenVsxThemeSort,
} from "../../openVsxThemes";
import { useDebouncedValue } from "../../state/queries";
import {
  getCustomThemes,
  getStoredCustomThemeCollection,
  replaceCustomThemeCollection,
  type ThemeDefinition,
} from "../../themePalette";
import { GitHubIcon, GitLabIcon } from "../Icons";
import { AlertDialog } from "@astryxdesign/core/AlertDialog";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { OutlineHeading } from "../common/OutlineHeading";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Selector } from "@astryxdesign/core/Selector";
import { Spinner } from "@astryxdesign/core/Spinner";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";

const DOWNLOAD_FORMAT = new Intl.NumberFormat(undefined, {
  notation: "compact",
  maximumFractionDigits: 1,
});
const SUGGESTED_SEARCHES = ["Dracula", "Catppuccin", "Nord", "Tokyo Night"];
const SORT_OPTIONS: ReadonlyArray<{ value: OpenVsxThemeSort; label: string }> = [
  { value: "downloadCount", label: "Most downloaded" },
  { value: "rating", label: "Best rated" },
  { value: "timestamp", label: "Newest" },
  { value: "relevance", label: "Most relevant" },
];
const SEARCH_DEBOUNCE_MS = 350;

function sourceHost(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function SourceLinkIcon({ url }: { url: string }) {
  const host = sourceHost(url);
  if (host === "github.com" || host?.endsWith(".github.com"))
    return <GitHubIcon className="size-3.5" />;
  if (host === "gitlab.com" || host?.endsWith(".gitlab.com"))
    return <GitLabIcon className="size-3.5" monochrome />;
  return <ExternalLinkIcon className="size-3.5" />;
}

function ThemeExtensionIcon({ extension }: { extension: OpenVsxThemeExtension }) {
  const [failed, setFailed] = useState(false);

  return (
    <div className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted text-muted-foreground">
      {extension.iconUrl && !failed ? (
        <img
          alt=""
          className="size-full object-cover"
          loading="lazy"
          referrerPolicy="no-referrer"
          src={extension.iconUrl}
          onError={() => setFailed(true)}
        />
      ) : (
        <PaletteIcon className="size-4" />
      )}
    </div>
  );
}

export function ThemeSearchSection({
  open,
  onInstalled,
}: {
  open: boolean;
  onInstalled: (themes: ReadonlyArray<ThemeDefinition>, context: { updated: boolean }) => void;
}) {
  const [query, setQuery] = useState("");
  const [sortBy, setSortBy] = useState<OpenVsxThemeSort>("downloadCount");
  const [results, setResults] = useState<ReadonlyArray<OpenVsxThemeExtension> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isSearching, setIsSearching] = useState(false);
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [pendingUpdate, setPendingUpdate] = useState<OpenVsxThemeExtension | null>(null);
  const requestRef = useRef<AbortController | null>(null);
  // Recorded only once a search succeeds, so a finished install reruns the
  // search only when the query or sort changed while it was in flight, and the
  // install error the user needs to see survives.
  const [lastSearchKey, setLastSearchKey] = useState<string | null>(null);
  const [handledSearch, setHandledSearch] = useState<{
    key: string;
    query: string;
    fetch: boolean;
  } | null>(null);
  // An install aborts any search, so once it ends the current key is checked
  // again even though it has not changed.
  const [searchInterrupted, setSearchInterrupted] = useState(false);

  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setQuery("");
      setSortBy("downloadCount");
      setResults(null);
      setError(null);
      setIsSearching(false);
      setInstallingId(null);
      setPendingUpdate(null);
      setLastSearchKey(null);
      setHandledSearch(null);
      setSearchInterrupted(false);
    }
  }

  useEffect(() => {
    if (!open) return;
    return () => {
      requestRef.current?.abort();
      requestRef.current = null;
    };
  }, [open]);

  const queryCleared = !query.trim() && installingId === null;
  if (
    queryCleared &&
    (results !== null ||
      error !== null ||
      isSearching ||
      lastSearchKey !== null ||
      handledSearch !== null)
  ) {
    setResults(null);
    setError(null);
    setIsSearching(false);
    setLastSearchKey(null);
    setHandledSearch(null);
  }

  useEffect(() => {
    if (!queryCleared) return;
    requestRef.current?.abort();
    requestRef.current = null;
  }, [queryCleared]);

  const startRequest = () => {
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    return controller;
  };

  const fetchResults = (trimmed: string, controller: AbortController) => {
    const key = `${trimmed}\u0000${sortBy}`;
    void searchOpenVsxThemes(trimmed, { signal: controller.signal, sortBy })
      .then(
        (nextResults) => {
          if (controller.signal.aborted) return;
          setResults(nextResults);
          setLastSearchKey(key);
        },
        (cause: unknown) => {
          if (controller.signal.aborted) return;
          setResults(null);
          setLastSearchKey(null);
          setError(cause instanceof Error ? cause.message : "Open VSX search failed.");
        },
      )
      .then(() => {
        if (requestRef.current !== controller) return;
        requestRef.current = null;
        setIsSearching(false);
      });
  };

  const runSearch = (searchText: string) => {
    const trimmed = searchText.trim();
    if (!trimmed) return;
    setError(null);
    setIsSearching(true);
    fetchResults(trimmed, startRequest());
  };

  const debouncedQuery = useDebouncedValue(query.trim(), SEARCH_DEBOUNCE_MS);
  const searchKey = `${debouncedQuery}\u0000${sortBy}`;
  // An unsettled query would hit Open VSX for text that is no longer visible;
  // wait for the debounce to catch up to the current input instead.
  const searchSettled =
    open && installingId === null && debouncedQuery !== "" && debouncedQuery === query.trim();

  const keyChanged = handledSearch?.key !== searchKey;
  if (searchSettled && (keyChanged || searchInterrupted)) {
    // Typing and then undoing lands back on the key already shown; keep those
    // results instead of searching again.
    const fetch = lastSearchKey !== searchKey;
    setHandledSearch({ key: searchKey, query: debouncedQuery, fetch });
    setSearchInterrupted(false);
    // An install error on an unchanged, already-shown query stays visible.
    if (fetch || keyChanged) setError(null);
    setIsSearching(fetch);
  }

  const fetchHandledSearch = useEffectEvent((searchText: string) => {
    fetchResults(searchText, startRequest());
  });

  useEffect(() => {
    if (!handledSearch) return;
    if (handledSearch.fetch) {
      fetchHandledSearch(handledSearch.query);
      return;
    }
    // A request for a newer key may still be in flight; abort it so it cannot
    // overwrite the results being kept.
    requestRef.current?.abort();
    requestRef.current = null;
  }, [handledSearch]);

  const handleSortChange = (value: string) => {
    const nextSort = SORT_OPTIONS.find((option) => option.value === value)?.value;
    if (!nextSort) return;
    setSortBy(nextSort);
  };

  const handleInstall = async (extension: OpenVsxThemeExtension, allowUpdate: boolean) => {
    setError(null);
    let installedCollection: ReadonlyArray<ThemeDefinition>;
    try {
      installedCollection = getStoredCustomThemeCollection(extension.collectionId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Installed themes could not be read.");
      return;
    }
    const updated = installedCollection.length > 0;
    if (updated && !allowUpdate) {
      setPendingUpdate(extension);
      return;
    }

    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    setIsSearching(false);
    setSearchInterrupted(true);
    setInstallingId(extension.id);
    try {
      const themes = await importOpenVsxThemeExtension(extension, controller.signal);
      if (!controller.signal.aborted) {
        const imported = replaceCustomThemeCollection(extension.collectionId, themes, {
          expectedCollection: installedCollection,
        });
        onInstalled(imported, { updated });
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : "That theme could not be added.");
      }
    }
    if (requestRef.current === controller) {
      requestRef.current = null;
      setInstallingId(null);
    }
  };

  return (
    <section className="flex flex-col gap-3" aria-labelledby="theme-search-heading">
      <div className="flex flex-col gap-0.5">
        <OutlineHeading level={3} look={4} id="theme-search-heading">
          Search community themes
        </OutlineHeading>
        <Text type="supporting">Find open-source themes from Open VSX.</Text>
      </div>
      <TextInput
        type="search"
        label="Search Open VSX themes"
        isLabelHidden
        hasAutoFocus
        startIcon={SearchIcon}
        isLoading={isSearching}
        width="100%"
        value={query}
        onChange={setQuery}
        onEnter={() => {
          if (!isSearching && installingId === null) runSearch(query.trim());
        }}
        placeholder="Search themes..."
      />

      {!isSearching || results !== null ? (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <Text type="supporting">Popular</Text>
            {SUGGESTED_SEARCHES.map((suggestion) => (
              <Button
                key={suggestion}
                isDisabled={installingId !== null}
                size="sm"
                variant="ghost"
                label={suggestion}
                onClick={() => {
                  if (query.trim() === suggestion) {
                    runSearch(suggestion);
                  } else {
                    setQuery(suggestion);
                  }
                }}
              />
            ))}
          </div>
          {results && results.length > 0 ? (
            <div className="flex shrink-0 items-center justify-end gap-2">
              <Text type="supporting">Sort</Text>
              <Selector
                presentation="adaptive"
                size="sm"
                label="Sort themes"
                isLabelHidden
                width={160}
                isDisabled={installingId !== null}
                value={sortBy}
                options={SORT_OPTIONS.map((option) => ({ ...option }))}
                onChange={handleSortChange}
              />
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="sr-only" role="status">
        {isSearching
          ? "Searching themes..."
          : results
            ? `${results.length} supported ${results.length === 1 ? "theme" : "themes"} found.`
            : ""}
      </div>

      {error ? (
        <div role="status" aria-live="polite">
          <Banner status="error" title={error} />
        </div>
      ) : null}

      {isSearching && results === null ? (
        <div className="flex min-h-20 items-center justify-center">
          <Spinner label="Searching themes..." />
        </div>
      ) : null}

      {results ? (
        results.length === 0 ? (
          <div className="flex min-h-40 items-center justify-center rounded-xl border border-dashed border-border">
            <EmptyState
              isCompact
              title="No supported open-source themes found"
              description="Try a broader search."
            />
          </div>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2">
            {results.map((extension) => {
              const isInstalling = installingId === extension.id;
              const isInstalled = getCustomThemes().some(
                (theme) => theme.collection?.id === extension.collectionId,
              );
              const action = isInstalled ? "Update" : "Install";
              const progressAction = isInstalled ? "Updating" : "Installing";
              return (
                <Card key={extension.id} padding={3} className="flex min-w-0 flex-col gap-3">
                  <div className="flex min-w-0 gap-3">
                    <ThemeExtensionIcon key={extension.iconUrl} extension={extension} />
                    <div className="flex min-w-0 flex-1 flex-col">
                      <OutlineHeading level={4} look={5} maxLines={1}>
                        {extension.name}
                      </OutlineHeading>
                      <Text type="supporting" maxLines={1}>
                        {extension.publisher} · {DOWNLOAD_FORMAT.format(extension.downloadCount)}{" "}
                        downloads
                      </Text>
                    </div>
                  </div>
                  <Text type="supporting" maxLines={2} className="min-h-8">
                    {extension.description || "A community color theme for your editor."}
                  </Text>
                  <div className="mt-auto flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      {extension.sourceUrl ? (
                        <IconButton
                          size="sm"
                          variant="ghost"
                          label={`View source for ${extension.name}`}
                          href={extension.sourceUrl}
                          target="_blank"
                          rel="noreferrer"
                          icon={<SourceLinkIcon url={extension.sourceUrl} />}
                        />
                      ) : null}
                    </div>
                    <Button
                      aria-label={`${isInstalling ? progressAction : action} ${extension.name}`}
                      label={isInstalling ? `${progressAction}...` : action}
                      isDisabled={installingId !== null && !isInstalling}
                      isLoading={isInstalling}
                      size="sm"
                      icon={
                        isInstalled ? (
                          <RefreshIcon className="size-3.5" />
                        ) : (
                          <PackagePlusIcon className="size-3.5" />
                        )
                      }
                      onClick={() => void handleInstall(extension, false)}
                    />
                  </div>
                </Card>
              );
            })}
          </div>
        )
      ) : null}

      <AlertDialog
        isOpen={pendingUpdate !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setPendingUpdate(null);
        }}
        title={`Update “${pendingUpdate?.name ?? ""}”?`}
        description="This replaces its installed variants, including any local edits. Variants no longer in the extension will be removed."
        actionLabel="Update theme"
        actionVariant="primary"
        onAction={() => {
          const extension = pendingUpdate;
          setPendingUpdate(null);
          if (extension) void handleInstall(extension, true);
        }}
      />
    </section>
  );
}
