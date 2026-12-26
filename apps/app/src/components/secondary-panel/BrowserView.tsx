import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import type {
  ExperimentalBrowserPageState,
  ExperimentalBrowserRendererProps,
  ExperimentalShortcutPresentation,
} from "@get-bb/plugin-sdk";
import { BB_DESKTOP_BROWSER_MAX_FIND_TEXT_LENGTH } from "@bb/desktop-contract";
import { isMacKeyboardPlatform } from "@bb/domain";
import { ActivityMotion } from "@bb/shared-ui/activity-motion";
import {
  COARSE_POINTER_COMPACT_ICON_SIZE_SHRINK_CLASS,
  COARSE_POINTER_TEXT_SM_CLASS,
} from "@bb/shared-ui/coarse-pointer-sizing";
import { Icon } from "@bb/shared-ui/icon";
import { isImeComposing, isNonImeKey } from "@bb/shared-ui/lib/ime-keyboard";
import { cn } from "@bb/shared-ui/lib/utils";
import { sliceUtf16Head } from "@bb/text-utils";
import { browserPlatform } from "@/lib/app-keybindings";
import { getBrowserUrlHost, getBrowserUrlSecurity } from "@/lib/browser-url";
import { isLocalOnlyUrl } from "@/lib/loopback-hostname";
import { BrowserAddressInput } from "./BrowserAddressInput";
import { BrowserChromeIconButton, BrowserFindBar } from "./BrowserFindBar";
import { BrowserNewTabScreen } from "./BrowserNewTabScreen";
import { SECONDARY_PANEL_TOP_CHROME_BACKGROUND_CLASS } from "./panelChromeClasses";

interface BrowserChromeProps {
  addressDraft: string;
  isEditing: boolean;
  page: ExperimentalBrowserPageState;
  addressInputRef: RefObject<HTMLInputElement | null>;
  onAddressChange: (value: string) => void;
  onAddressFocus: () => void;
  onAddressBlur: () => void;
  onAddressKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onBack: () => void;
  onForward: () => void;
  onReloadOrStop: () => void;
  onOpenExternal: () => void;
  locationShortcut: ExperimentalShortcutPresentation | null;
  reloadShortcut: ExperimentalShortcutPresentation | null;
  pluginActions: ReactNode;
}

interface BrowserPageLoadErrorProps {
  errorText: string;
  onOpenExternal: () => void;
  onRetry: () => void;
  url: string;
}

function browserPageLoadErrorTitle(args: {
  errorText: string;
  url: string;
}): string {
  if (isLocalOnlyUrl(args.url)) {
    return "Server not reachable";
  }
  if (args.errorText.includes("ERR_BLOCKED_BY_CLIENT")) {
    return "Page blocked";
  }
  return "Page unavailable";
}

function BrowserChrome({
  addressDraft,
  isEditing,
  page,
  addressInputRef,
  onAddressChange,
  onAddressFocus,
  onAddressBlur,
  onAddressKeyDown,
  onSubmit,
  onBack,
  onForward,
  onReloadOrStop,
  onOpenExternal,
  locationShortcut,
  reloadShortcut,
  pluginActions,
}: BrowserChromeProps) {
  const { isLoading } = page;
  const security = getBrowserUrlSecurity(page.url);
  const addressValue = isEditing ? addressDraft : page.url;
  return (
    <div
      role="region"
      aria-label="Browser navigation"
      tabIndex={-1}
      className={cn(
        "relative h-11 shrink-0 overflow-hidden focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring max-md:pointer-coarse:h-[52px]",
        SECONDARY_PANEL_TOP_CHROME_BACKGROUND_CLASS,
      )}
    >
      <div
        className={cn(
          "absolute inset-x-0 top-0 flex h-11 translate-y-0 items-center gap-1 py-1.5 pl-2 pr-4 opacity-100 max-md:pointer-coarse:h-[52px]",
        )}
      >
        <BrowserChromeIconButton
          icon="ChevronLeft"
          label="Go back"
          disabled={!page.canGoBack}
          onClick={onBack}
        />
        <BrowserChromeIconButton
          icon="ChevronRight"
          label="Go forward"
          disabled={!page.canGoForward}
          onClick={onForward}
        />
        <BrowserChromeIconButton
          icon={isLoading ? "X" : "RotateCcw"}
          label={isLoading ? "Stop loading" : "Reload"}
          shortcut={isLoading ? null : reloadShortcut}
          onClick={onReloadOrStop}
        />
        <form onSubmit={onSubmit} className="min-w-0 flex-1">
          <div className="flex h-8 items-center gap-2 rounded-full border border-border/70 bg-background/70 px-3 max-md:pointer-coarse:h-10">
            {security === "secure" ? (
              <Icon
                name="Lock"
                className={cn(
                  COARSE_POINTER_COMPACT_ICON_SIZE_SHRINK_CLASS,
                  "text-success",
                )}
                aria-label="Secure connection"
              />
            ) : security === "insecure" ? (
              <Icon
                name="AlertTriangle"
                className={cn(
                  COARSE_POINTER_COMPACT_ICON_SIZE_SHRINK_CLASS,
                  "text-warning",
                )}
                aria-label="Connection not secure"
              />
            ) : (
              <Icon
                name="Search"
                className={cn(
                  COARSE_POINTER_COMPACT_ICON_SIZE_SHRINK_CLASS,
                  "text-muted-foreground",
                )}
                aria-hidden
              />
            )}
            <BrowserAddressInput
              ref={addressInputRef}
              value={addressValue}
              onChange={(event) => onAddressChange(event.target.value)}
              onFocus={onAddressFocus}
              onBlur={onAddressBlur}
              onKeyDown={onAddressKeyDown}
              aria-label={
                locationShortcut
                  ? `Address and search bar (${locationShortcut.label})`
                  : "Address and search bar"
              }
              aria-keyshortcuts={locationShortcut?.ariaKeyshortcuts}
              className={cn(
                "min-w-0 flex-1 bg-transparent font-mono text-foreground outline-none placeholder:font-sans placeholder:text-muted-foreground",
                COARSE_POINTER_TEXT_SM_CLASS,
              )}
            />
          </div>
        </form>
        {pluginActions}
        <BrowserChromeIconButton
          icon="ExternalLink"
          label="Open in external browser"
          disabled={page.url.length === 0}
          onClick={onOpenExternal}
        />
        {isLoading ? (
          <span className="absolute inset-x-0 bottom-0 h-0.5 overflow-hidden">
            <ActivityMotion
              motion="pulse"
              className="block h-full w-1/3 bg-ring/70"
            />
          </span>
        ) : null}
      </div>
    </div>
  );
}

function BrowserPageLoadError({
  errorText,
  onOpenExternal,
  onRetry,
  url,
}: BrowserPageLoadErrorProps) {
  const host = getBrowserUrlHost(url);
  const title = browserPageLoadErrorTitle({ errorText, url });
  const message = isLocalOnlyUrl(url)
    ? `The browser could not reach ${host || "this local server"}. Start the server, then reload.`
    : "The browser could not load this page. Try reloading or opening it externally.";

  return (
    <div className="flex h-full flex-col items-center justify-center px-6 text-center">
      <div className="flex w-full max-w-sm flex-col items-center gap-3">
        <span className="flex size-11 items-center justify-center rounded-lg border border-border bg-surface-recessed text-muted-foreground">
          <Icon name="Globe" className="size-6" aria-hidden />
        </span>
        <div>
          <p className="text-sm font-medium text-foreground">{title}</p>
          <p
            className={cn(
              "mt-1 text-muted-foreground",
              COARSE_POINTER_TEXT_SM_CLASS,
            )}
          >
            {message}
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-state-hover"
          >
            <Icon name="RotateCcw" className="size-3.5" aria-hidden />
            Reload
          </button>
          <button
            type="button"
            onClick={onOpenExternal}
            className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground"
          >
            <Icon name="ExternalLink" className="size-3.5" aria-hidden />
            Open externally
          </button>
        </div>
        <p className="max-w-full truncate pt-1 font-mono text-[11px] text-subtle-foreground">
          {errorText}
        </p>
      </div>
    </div>
  );
}

export function BrowserView({
  page,
  PageView,
  ToolbarActions,
  autoFocusAddress,
  onAutoFocusAddressHandled,
  findRequest,
  find,
  recentPages,
  clearRecentPages,
  shortcuts,
  navigate,
  openInNewTab,
  goBack,
  goForward,
  reload,
  stop,
  openExternal,
}: ExperimentalBrowserRendererProps) {
  const addressInputRef = useRef<HTMLInputElement>(null);
  const findInputRef = useRef<HTMLInputElement>(null);
  const [addressDraft, setAddressDraft] = useState(page.url);
  const [isEditing, setIsEditing] = useState(false);
  const [wasAutoFocusing, setWasAutoFocusing] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [closedFindRequest, setClosedFindRequest] = useState(findRequest);
  const handledFindRequestRef = useRef(findRequest);
  const isFindOpen = find !== null && findRequest > closedFindRequest;

  if (wasAutoFocusing !== autoFocusAddress) {
    setWasAutoFocusing(autoFocusAddress);
    if (autoFocusAddress) {
      setAddressDraft(page.url);
      setIsEditing(true);
    }
  }
  if (find === null && findRequest > closedFindRequest) {
    setClosedFindRequest(findRequest);
  }

  useEffect(() => {
    if (!autoFocusAddress) return;
    const focusAddress = () => {
      const input = addressInputRef.current;
      input?.focus({ preventScroll: true });
      if (input?.value === page.url) input.select();
    };
    focusAddress();
    const frame = requestAnimationFrame(() => {
      focusAddress();
      onAutoFocusAddressHandled();
    });
    return () => cancelAnimationFrame(frame);
  }, [autoFocusAddress, onAutoFocusAddressHandled, page.url]);

  useEffect(() => {
    if (handledFindRequestRef.current === findRequest) return;
    handledFindRequestRef.current = findRequest;
    if (findQuery.length > 0) find?.search(findQuery);
    findInputRef.current?.focus({ preventScroll: true });
    requestAnimationFrame(() => {
      findInputRef.current?.focus({ preventScroll: true });
      findInputRef.current?.select();
    });
  }, [find, findQuery, findRequest]);

  const leaveAddress = () => {
    setIsEditing(false);
    addressInputRef.current?.blur();
  };
  const navigateTo = (input: string) => {
    if (navigate(input)) leaveAddress();
  };
  const reloadOrStop = page.isLoading ? stop : reload;

  const handleAddressKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(event)) return;
    if (isNonImeKey(event, "Escape")) {
      event.preventDefault();
      event.stopPropagation();
      setAddressDraft(page.url);
      const input = event.currentTarget;
      window.requestAnimationFrame(() => {
        if (document.activeElement === input) input.select();
      });
      return;
    }
    if (
      openInNewTab === null ||
      !isNonImeKey(event, "Enter") ||
      event.shiftKey ||
      event.ctrlKey
    ) {
      return;
    }
    const isMac = isMacKeyboardPlatform(browserPlatform());
    const opensNewTab = isMac
      ? event.metaKey && !event.altKey
      : event.altKey && !event.metaKey;
    if (!opensNewTab) return;
    event.preventDefault();
    if (!openInNewTab(addressDraft)) return;
    setAddressDraft(page.url);
    leaveAddress();
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <BrowserChrome
        addressDraft={addressDraft}
        isEditing={isEditing}
        page={page}
        addressInputRef={addressInputRef}
        onAddressChange={setAddressDraft}
        onAddressFocus={() => {
          setAddressDraft(page.url);
          setIsEditing(true);
        }}
        onAddressBlur={() => setIsEditing(false)}
        onAddressKeyDown={handleAddressKeyDown}
        onSubmit={(event) => {
          event.preventDefault();
          navigateTo(addressDraft);
        }}
        onBack={goBack}
        onForward={goForward}
        onReloadOrStop={reloadOrStop}
        onOpenExternal={openExternal}
        locationShortcut={shortcuts.focusAddress}
        reloadShortcut={shortcuts.reload}
        pluginActions={<ToolbarActions />}
      />
      {isFindOpen ? (
        <BrowserFindBar
          inputRef={findInputRef}
          query={findQuery}
          matches={find.matches}
          onQueryChange={(value) => {
            const query = sliceUtf16Head(
              value,
              BB_DESKTOP_BROWSER_MAX_FIND_TEXT_LENGTH,
            );
            setFindQuery(query);
            if (query.length === 0) find.clear();
            else find.search(query);
          }}
          onFindNext={find.next}
          onFindPrevious={find.previous}
          onClose={() => {
            setClosedFindRequest(findRequest);
            find.clear();
          }}
          shortcut={shortcuts.find}
        />
      ) : null}
      <PageView>
        {page.error !== null ? (
          <BrowserPageLoadError
            errorText={page.error}
            onOpenExternal={openExternal}
            onRetry={reloadOrStop}
            url={page.url}
          />
        ) : (
          <BrowserNewTabScreen
            onNavigateInput={navigateTo}
            recent={recentPages}
            onClearRecent={clearRecentPages}
          />
        )}
      </PageView>
    </div>
  );
}
