import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { ExperimentalBrowserRendererProps } from "@get-bb/plugin-sdk";
import type {
  BbDesktopBrowserApi,
  BbDesktopBrowserControl,
  BbDesktopBrowserState,
  BbDesktopBrowserTarget,
  BbDesktopBrowserViewportBounds,
  BbDesktopBrowserViewBounds,
} from "@bb/desktop-contract";
import {
  BB_DESKTOP_BROWSER_MAX_FIND_TEXT_LENGTH,
  clampBbDesktopBrowserViewBounds,
} from "@bb/desktop-contract";
import { COARSE_POINTER_TEXT_SM_CLASS } from "@bb/shared-ui/coarse-pointer-sizing";
import { Icon } from "@bb/shared-ui/icon";
import { getBbDesktopInfo, getDesktopBrowserApi } from "@/lib/bb-desktop";
import { observeSharedResize } from "@bb/shared-ui/lib/shared-resize-observer";
import { cn } from "@bb/shared-ui/lib/utils";
import { resolveBrowserAddressInput } from "@/lib/browser-url";
import { useBrowserHistory } from "@/lib/browser-history";
import { BROWSER_VIEW_BOUNDS_SYNC_EVENT } from "@/lib/browser-view-bounds-sync";
import { useIsBrowserDimmingModalOpen } from "@/hooks/useBrowserDimmingModal";
import { usePointerCoarse } from "@bb/shared-ui/hooks/use-pointer-coarse";
import type { BrowserFindMatches } from "./BrowserFindBar";
import {
  BrowserPageView,
  BrowserTabViewProvider,
  BrowserToolbarActions,
} from "./BrowserPageView";
import { BrowserView } from "./BrowserView";
import { useBrowserRendererReplacement } from "./browser-renderer";
import {
  registerBrowserView,
  takeBrowserViewRecreation,
  type BrowserViewVisibilityCoordinator,
} from "./browserViewVisibilityCoordinator";
import type { UpdateBrowserTabArgs } from "./useThreadFileTabs";
import {
  useAppCommandHandler,
  useAppCommandShortcut,
} from "@/components/commands/AppCommandProvider";
import { PluginReplacementSlot } from "@/components/plugin/PluginReplacementSlot";
import { sliceUtf16Head } from "@bb/text-utils";

const BROWSER_RENDERER_SLOT_KIND = "browserRenderer";

interface BrowserTabContentProps {
  tabId: string;
  desktopTarget?: BbDesktopBrowserTarget;
  existingOnly?: true;
  initialUrl: string;
  addressFocusRequest: BrowserAddressFocusRequest | null;
  onAddressFocusRequestConsumed?: (request: BrowserAddressFocusRequest) => void;
  canShowNativeBrowserView: boolean;
  canHandleBrowserCommands?: boolean;
  onNativeFocus?: () => void;
  visibilityCoordinator: BrowserViewVisibilityCoordinator | null;
  environmentId: string | null;
  threadId: string;
  onUpdate: (args: UpdateBrowserTabArgs) => void;
  onOpenInNewTab: ((url: string) => void) | null;
}

export interface BrowserAddressFocusRequest {
  requestId: number;
  tabId: string;
}

interface BrowserViewBoundsFromElementArgs {
  element: HTMLElement;
}

interface BrowserViewBoundsEqualArgs {
  a: BbDesktopBrowserViewBounds;
  b: BbDesktopBrowserViewBounds;
}

interface SyncBrowserViewPlacementArgs {
  force: boolean;
}

interface BrowserViewAttachIdentity {
  environmentId: string | null;
  tabId: string;
  threadId: string;
}

interface BrowserViewAttachStore {
  subscribe: (listener: () => void) => () => void;
  get: () => BrowserViewAttachIdentity | null;
  set: (identity: BrowserViewAttachIdentity) => void;
}

interface BrowserControlState {
  tabId: string;
  threadId: string;
  control: BbDesktopBrowserControl | null;
}

interface SeenBrowserState {
  state: BbDesktopBrowserState | null;
}

function createBrowserViewAttachStore(): BrowserViewAttachStore {
  let identity: BrowserViewAttachIdentity | null = null;
  const listeners = new Set<() => void>();
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    get() {
      return identity;
    },
    set(next) {
      identity = next;
      for (const listener of listeners) {
        listener();
      }
    },
  };
}

const EMPTY_BROWSER_VIEW_BOUNDS: BbDesktopBrowserViewBounds = {
  x: 0,
  y: 0,
  width: 0,
  height: 0,
};

function roundedBoundsFromRect(rect: DOMRect): BbDesktopBrowserViewBounds {
  return {
    x: Math.round(rect.left),
    y: Math.round(rect.top),
    width: Math.round(rect.width),
    height: Math.round(rect.height),
  };
}

function browserViewportBounds(): BbDesktopBrowserViewportBounds {
  return {
    width: window.innerWidth,
    height: window.innerHeight,
  };
}

function browserViewBoundsFromElement(
  args: BrowserViewBoundsFromElementArgs,
): BbDesktopBrowserViewBounds {
  return clampBbDesktopBrowserViewBounds({
    bounds: roundedBoundsFromRect(args.element.getBoundingClientRect()),
    viewport: browserViewportBounds(),
  });
}

function isPanelLayoutTransition(propertyName: string): boolean {
  return propertyName === "flex-grow" || propertyName === "flex-basis";
}

function browserViewBoundsEqual(args: BrowserViewBoundsEqualArgs): boolean {
  return (
    args.a.x === args.b.x &&
    args.a.y === args.b.y &&
    args.a.width === args.b.width &&
    args.a.height === args.b.height
  );
}

function BrowserUnavailable() {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
      <span className="flex size-11 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground">
        <Icon name="Globe" className="size-6" aria-hidden />
      </span>
      <div className="text-sm font-medium text-foreground">
        Browser tabs need the desktop app
      </div>
      <p
        className={cn(
          "max-w-xs text-muted-foreground",
          COARSE_POINTER_TEXT_SM_CLASS,
        )}
      >
        The in-app web browser runs in the bb desktop app. Open this thread
        there to browse the web.
      </p>
    </div>
  );
}

export function BrowserTabContent({
  tabId,
  desktopTarget,
  existingOnly,
  initialUrl,
  addressFocusRequest,
  onAddressFocusRequestConsumed,
  canShowNativeBrowserView,
  canHandleBrowserCommands = canShowNativeBrowserView,
  onNativeFocus,
  visibilityCoordinator,
  environmentId,
  threadId,
  onUpdate,
  onOpenInNewTab,
}: BrowserTabContentProps) {
  const locationShortcut = useAppCommandShortcut("browser.focusLocation");
  const reloadShortcut = useAppCommandShortcut("browser.reload");
  const findShortcut = useAppCommandShortcut("browser.find");
  const desktopBrowser = useMemo<BbDesktopBrowserApi | null>(
    () => getDesktopBrowserApi(),
    [],
  );
  const replacement = useBrowserRendererReplacement();
  const contentRef = useRef<HTMLDivElement | null>(null);
  const [pageElement, setPageElementState] = useState<HTMLDivElement | null>(
    null,
  );
  const setPageElement = useCallback((element: HTMLDivElement | null) => {
    contentRef.current = element;
    setPageElementState(element);
  }, []);
  const isPointerCoarse = usePointerCoarse();
  const {
    entries: recent,
    recordVisit,
    clear: clearRecent,
  } = useBrowserHistory(threadId);

  const [state, setState] = useState<BbDesktopBrowserState | null>(null);
  const [controlState, setControlState] = useState<BrowserControlState>({
    tabId,
    threadId,
    control: null,
  });
  let control = controlState.control;
  if (controlState.tabId !== tabId || controlState.threadId !== threadId) {
    control = null;
    setControlState({ tabId, threadId, control: null });
  }
  useEffect(() => {
    let current = true;
    let receivedEvent = false;
    const accept = (next: BrowserControlState) => {
      if (current && next.tabId === tabId && next.threadId === threadId)
        setControlState({
          tabId: next.tabId,
          threadId: next.threadId,
          control: next.control,
        });
    };
    const unsubscribe = desktopBrowser?.onControl?.((next) => {
      if (next.tabId !== tabId || next.threadId !== threadId) return;
      receivedEvent = true;
      accept(next);
    });
    void desktopBrowser
      ?.getControl?.(tabId)
      .then((next) => {
        if (next !== null && !receivedEvent) accept(next);
      })
      .catch(() => undefined);
    return () => {
      current = false;
      unsubscribe?.();
    };
  }, [desktopBrowser, tabId, threadId]);
  const [currentUrl, setCurrentUrl] = useState(initialUrl);
  const [isAddressCommandPending, setIsAddressCommandPending] = useState(false);
  const [pageFocusRequest, setPageFocusRequest] = useState(0);
  const handledPageFocusRequestRef = useRef(0);
  const [findRequest, setFindRequest] = useState(0);
  const findTextRef = useRef<string | null>(null);
  const [findMatches, setFindMatches] = useState<BrowserFindMatches | null>(
    null,
  );
  const [resizeSnapshotUrl, setResizeSnapshotUrl] = useState<string | null>(
    null,
  );

  const onUpdateRef = useRef(onUpdate);
  const recordVisitRef = useRef(recordVisit);
  useLayoutEffect(() => {
    onUpdateRef.current = onUpdate;
    recordVisitRef.current = recordVisit;
  });
  const initialUrlRef = useRef(initialUrl);
  const existingOnlyRef = useRef(existingOnly);
  const desktopTargetRef = useRef(desktopTarget);
  const [browserViewAttachStore] = useState(createBrowserViewAttachStore);
  const attachedBrowserViewIdentity = useSyncExternalStore(
    browserViewAttachStore.subscribe,
    browserViewAttachStore.get,
  );
  const isBrowserViewAttached =
    attachedBrowserViewIdentity !== null &&
    attachedBrowserViewIdentity.environmentId === environmentId &&
    attachedBrowserViewIdentity.tabId === tabId &&
    attachedBrowserViewIdentity.threadId === threadId;

  const hasPage = currentUrl.length > 0;
  const supportsNativePaneFocus =
    desktopBrowser?.focus !== undefined &&
    desktopBrowser.onFocus !== undefined &&
    desktopBrowser.setVisibleWithoutFocus !== undefined;
  const pageLoadErrorText = state?.errorText ?? null;
  const hasPageLoadError = pageLoadErrorText !== null && hasPage;
  const isBrowserDimmingModalOpen = useIsBrowserDimmingModalOpen();
  const lastSentBoundsRef = useRef<BbDesktopBrowserViewBounds | null>(null);

  const readBounds = useCallback(() => {
    const element = contentRef.current;
    if (element === null) {
      return null;
    }
    return browserViewBoundsFromElement({ element });
  }, []);

  const sendBounds = useCallback(
    (bounds: BbDesktopBrowserViewBounds) => {
      if (desktopBrowser === null) {
        return;
      }
      lastSentBoundsRef.current = bounds;
      desktopBrowser.setBounds({ tabId, bounds });
    },
    [desktopBrowser, tabId],
  );

  const syncPlacement = useCallback(
    ({ force }: SyncBrowserViewPlacementArgs) => {
      const bounds = readBounds();
      if (bounds === null) {
        return;
      }
      const lastSentBounds = lastSentBoundsRef.current;
      if (
        !force &&
        lastSentBounds !== null &&
        browserViewBoundsEqual({ a: lastSentBounds, b: bounds })
      ) {
        return;
      }
      sendBounds(bounds);
    },
    [readBounds, sendBounds],
  );

  const syncBounds = useCallback(() => {
    syncPlacement({ force: true });
  }, [syncPlacement]);

  const syncBoundsIfChanged = useCallback(() => {
    syncPlacement({ force: false });
  }, [syncPlacement]);

  const syncInitialBounds = useCallback(() => {
    const bounds = readBounds();
    lastSentBoundsRef.current = bounds;
    return bounds ?? EMPTY_BROWSER_VIEW_BOUNDS;
  }, [readBounds]);

  useEffect(() => {
    if (desktopBrowser === null) {
      return;
    }
    const initialBounds = syncInitialBounds();
    const mountUrl = initialUrlRef.current;
    registerBrowserView({ environmentId, tabId, threadId });
    const target = desktopTargetRef.current;
    const attachExistingOnly =
      existingOnlyRef.current === true &&
      (target === undefined || !takeBrowserViewRecreation(tabId, target));
    desktopBrowser.attach({
      tabId,
      threadId,
      ...(attachExistingOnly ? { existingOnly: true } : {}),
      url: mountUrl,
      bounds: initialBounds,
      visible: false,
    });
    browserViewAttachStore.set({ environmentId, tabId, threadId });

    const seen: SeenBrowserState = { state: null };
    const unsubscribe = desktopBrowser.onState((nextState) => {
      if (nextState.tabId !== tabId) {
        return;
      }
      const lastSeenState = seen.state;
      if (
        lastSeenState !== null &&
        (lastSeenState.url !== nextState.url ||
          (nextState.isLoading && !lastSeenState.isLoading))
      ) {
        setFindMatches(null);
      }
      seen.state = nextState;
      setState(nextState);
      setCurrentUrl(nextState.url);
      onUpdateRef.current({
        tabId,
        url: nextState.url,
        title: nextState.title,
      });
      if (!nextState.isLoading && nextState.url.length > 0) {
        recordVisitRef.current({
          url: nextState.url,
          title: nextState.title,
        });
      }
    });

    const unsubscribeSnapshot = desktopBrowser.onSnapshot?.((snapshot) => {
      if (snapshot.tabId !== tabId) {
        return;
      }
      setResizeSnapshotUrl(snapshot.dataUrl);
    });

    const unsubscribeFindResult = desktopBrowser.onFindResult?.((result) => {
      if (result.tabId !== tabId) {
        return;
      }
      setFindMatches({
        activeMatchOrdinal: result.activeMatchOrdinal,
        matches: result.matches,
      });
    });

    return () => {
      unsubscribe();
      unsubscribeSnapshot?.();
      unsubscribeFindResult?.();
      if (findTextRef.current !== null) {
        findTextRef.current = null;
        desktopBrowser.stopFindInPage?.({ tabId, action: "clearSelection" });
      }
      visibilityCoordinator?.release(tabId);
    };
  }, [
    browserViewAttachStore,
    desktopBrowser,
    environmentId,
    syncInitialBounds,
    visibilityCoordinator,
    tabId,
    threadId,
  ]);

  useEffect(() => {
    if (pageElement === null || desktopBrowser === null) {
      return;
    }
    return observeSharedResize(pageElement, {
      read: () => undefined,
      write: syncBoundsIfChanged,
    });
  }, [desktopBrowser, pageElement, syncBoundsIfChanged]);

  useEffect(() => {
    if (desktopBrowser === null) {
      return;
    }

    const syncAfterPanelLayoutTransition = (event: TransitionEvent) => {
      if (isPanelLayoutTransition(event.propertyName)) {
        syncBoundsIfChanged();
      }
    };

    window.addEventListener(
      BROWSER_VIEW_BOUNDS_SYNC_EVENT,
      syncBoundsIfChanged,
    );
    window.addEventListener("resize", syncBoundsIfChanged);
    document.addEventListener(
      "transitionend",
      syncAfterPanelLayoutTransition,
      true,
    );
    document.addEventListener(
      "transitioncancel",
      syncAfterPanelLayoutTransition,
      true,
    );

    return () => {
      window.removeEventListener(
        BROWSER_VIEW_BOUNDS_SYNC_EVENT,
        syncBoundsIfChanged,
      );
      window.removeEventListener("resize", syncBoundsIfChanged);
      document.removeEventListener(
        "transitionend",
        syncAfterPanelLayoutTransition,
        true,
      );
      document.removeEventListener(
        "transitioncancel",
        syncAfterPanelLayoutTransition,
        true,
      );
    };
  }, [desktopBrowser, syncBoundsIfChanged]);

  const isViewVisible =
    pageElement !== null &&
    canShowNativeBrowserView &&
    (canHandleBrowserCommands || supportsNativePaneFocus) &&
    hasPage &&
    !hasPageLoadError &&
    isBrowserViewAttached &&
    !isBrowserDimmingModalOpen;
  useLayoutEffect(() => {
    if (visibilityCoordinator === null) {
      return;
    }
    if (isViewVisible) {
      visibilityCoordinator.show(tabId, syncBounds, {
        focus: false,
      });
      return () => {
        visibilityCoordinator.hide(tabId);
      };
    }
    visibilityCoordinator.hide(tabId);
  }, [visibilityCoordinator, tabId, isViewVisible, syncBounds]);

  useLayoutEffect(() => {
    if (pageFocusRequest === handledPageFocusRequestRef.current) return;
    if (
      !canShowNativeBrowserView ||
      !canHandleBrowserCommands ||
      hasPageLoadError ||
      isBrowserDimmingModalOpen
    ) {
      handledPageFocusRequestRef.current = pageFocusRequest;
      return;
    }
    if (!isViewVisible) return;
    handledPageFocusRequestRef.current = pageFocusRequest;
    desktopBrowser?.focus?.(tabId);
  }, [
    pageFocusRequest,
    canShowNativeBrowserView,
    canHandleBrowserCommands,
    hasPageLoadError,
    isBrowserDimmingModalOpen,
    isViewVisible,
    desktopBrowser,
    tabId,
  ]);

  useEffect(() => {
    if (desktopBrowser?.onFocus === undefined || onNativeFocus === undefined) {
      return;
    }
    return desktopBrowser.onFocus((focusedTabId) => {
      if (focusedTabId === tabId) onNativeFocus();
    });
  }, [desktopBrowser, onNativeFocus, tabId]);

  const pendingAddressFocus =
    addressFocusRequest?.tabId === tabId ? addressFocusRequest : null;
  const onAutoFocusAddressHandled = useCallback(() => {
    setIsAddressCommandPending(false);
    if (pendingAddressFocus !== null) {
      onAddressFocusRequestConsumed?.(pendingAddressFocus);
    }
  }, [onAddressFocusRequestConsumed, pendingAddressFocus]);
  useEffect(() => {
    if (pendingAddressFocus !== null && isPointerCoarse) {
      onAddressFocusRequestConsumed?.(pendingAddressFocus);
    }
  }, [isPointerCoarse, onAddressFocusRequestConsumed, pendingAddressFocus]);

  const navigate = (input: string): boolean => {
    const url = resolveBrowserAddressInput(input);
    if (url === null) return false;
    setCurrentUrl(url);
    desktopBrowser?.navigate({ tabId, url });
    setPageFocusRequest((request) => request + 1);
    return true;
  };
  const openInNewTab = (input: string): boolean => {
    const url = resolveBrowserAddressInput(input);
    if (url === null || onOpenInNewTab === null) return false;
    onOpenInNewTab(url);
    return true;
  };

  useAppCommandHandler(
    "browser.focusLocation",
    () => {
      if (!canHandleBrowserCommands || desktopBrowser === null) return false;
      setIsAddressCommandPending(true);
      return true;
    },
    100,
  );

  const canFindInPage =
    canShowNativeBrowserView &&
    desktopBrowser !== null &&
    desktopBrowser.findInPage !== undefined &&
    hasPage;
  const clearFind = useCallback(() => {
    findTextRef.current = null;
    desktopBrowser?.stopFindInPage?.({ tabId, action: "clearSelection" });
    setFindMatches(null);
  }, [desktopBrowser, tabId]);
  const find = useMemo<ExperimentalBrowserRendererProps["find"]>(() => {
    if (!canFindInPage) return null;
    const step = (forward: boolean) => {
      const text = findTextRef.current;
      if (text === null) return;
      desktopBrowser?.findInPage?.({ tabId, text, forward, newSession: false });
    };
    return {
      matches: findMatches,
      search(input) {
        const text = sliceUtf16Head(
          input,
          BB_DESKTOP_BROWSER_MAX_FIND_TEXT_LENGTH,
        );
        if (text.length === 0) {
          clearFind();
          return;
        }
        findTextRef.current = text;
        desktopBrowser?.findInPage?.({
          tabId,
          text,
          forward: true,
          newSession: true,
        });
      },
      next: () => step(true),
      previous: () => step(false),
      clear: clearFind,
    };
  }, [canFindInPage, clearFind, desktopBrowser, findMatches, tabId]);
  if (!canFindInPage && findMatches !== null) setFindMatches(null);
  useEffect(() => {
    if (canFindInPage || findTextRef.current === null) return;
    findTextRef.current = null;
    desktopBrowser?.stopFindInPage?.({ tabId, action: "clearSelection" });
  }, [canFindInPage, desktopBrowser, tabId]);
  useAppCommandHandler(
    "browser.find",
    () => {
      if (!canFindInPage) return false;
      setFindRequest((request) => request + 1);
      return true;
    },
    100,
  );

  useAppCommandHandler(
    "browser.reload",
    () => {
      if (!canHandleBrowserCommands || desktopBrowser === null || !hasPage) {
        return false;
      }
      desktopBrowser.reload(tabId);
      return true;
    },
    100,
  );

  if (desktopBrowser === null) {
    return <BrowserUnavailable />;
  }

  const rendererProps: ExperimentalBrowserRendererProps = {
    threadId,
    tabId,
    page: {
      url: currentUrl,
      title: state?.title ?? null,
      isLoading: state?.isLoading ?? false,
      canGoBack: state?.canGoBack ?? false,
      canGoForward: state?.canGoForward ?? false,
      error: hasPage ? pageLoadErrorText : null,
    },
    PageView: BrowserPageView,
    ToolbarActions: BrowserToolbarActions,
    autoFocusAddress:
      isAddressCommandPending ||
      (pendingAddressFocus !== null && !isPointerCoarse),
    onAutoFocusAddressHandled,
    findRequest,
    find,
    recentPages: recent,
    clearRecentPages: clearRecent,
    shortcuts: {
      focusAddress: locationShortcut,
      find: findShortcut,
      reload: reloadShortcut,
    },
    navigate,
    openInNewTab: onOpenInNewTab === null ? null : openInNewTab,
    goBack: () => desktopBrowser.goBack(tabId),
    goForward: () => desktopBrowser.goForward(tabId),
    reload: () => desktopBrowser.reload(tabId),
    stop: () => desktopBrowser.stop(tabId),
    openExternal: () => getBbDesktopInfo()?.openExternalUrl(currentUrl),
  };

  return (
    <BrowserTabViewProvider
      value={{
        tabId,
        threadId,
        url: currentUrl,
        controllerLabel: control?.controllerLabel ?? null,
        onStopControl: () => desktopBrowser.releaseControl?.(tabId),
        onTakeOver: () => {
          desktopBrowser.releaseControl?.(tabId);
          desktopBrowser.focus?.(tabId);
        },
        isPageDrawn: hasPage && !hasPageLoadError && !isBrowserDimmingModalOpen,
        snapshotUrl: hasPage ? resizeSnapshotUrl : null,
        setPageElement,
      }}
    >
      <div data-app-browser className="h-full min-h-0">
        <PluginReplacementSlot
          slotKind={BROWSER_RENDERER_SLOT_KIND}
          replacement={replacement}
          original={<BrowserView {...rendererProps} />}
        >
          {({ component: Renderer }) => <Renderer {...rendererProps} />}
        </PluginReplacementSlot>
      </div>
    </BrowserTabViewProvider>
  );
}
