import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { buildDesktopContextMenuTemplate } from "./desktop-context-menu.js";
import { captureDesktopBrowserPage } from "./desktop-browser-capture.js";
import { setDesktopBrowserServerActive } from "./desktop-browser-throttling.js";
import {
  app,
  BaseWindow,
  BrowserWindow,
  Menu,
  WebContentsView,
  session,
  dialog,
  systemPreferences,
  type BrowserWindowConstructorOptions,
  type Event as ElectronEvent,
  type InputEvent,
  type NavigationEntry,
  type Session,
  type WebContents,
  type WebPreferences,
} from "electron";
import {
  BB_DESKTOP_BROWSER_MAX_TITLE_LENGTH,
  BB_DESKTOP_BROWSER_MAX_URL_LENGTH,
  bbDesktopBrowserEvaluateResultSchema,
  bbDesktopBrowserPageMessageSchema,
  clampBbDesktopBrowserViewBounds,
  type BbDesktopBrowserEvaluateRequest,
  type BbDesktopBrowserEvaluateResult,
  type BbDesktopBrowserPageMessage,
  type BbDesktopBrowserAttachRequest,
  type BbDesktopBrowserFindInPageRequest,
  type BbDesktopBrowserFindResult,
  type BbDesktopBrowserNavigateRequest,
  type BbDesktopBrowserOpenTabRequest,
  type BbDesktopBrowserScopedOpenTabRequest,
  type BbDesktopBrowserSetBoundsRequest,
  type BbDesktopBrowserSetThreadDiscardedRequest,
  type BbDesktopBrowserSetVisibleRequest,
  type BbDesktopBrowserSnapshot,
  type BbDesktopBrowserState,
  type BbDesktopBrowserControlState,
  type BbDesktopBrowserRevealRequest,
  type BbDesktopBrowserTabRef,
  type BbDesktopBrowserStopFindInPageRequest,
  type BbDesktopBrowserViewportBounds,
  type BbDesktopBrowserViewBounds,
} from "@bb/desktop-contract";
import {
  PANE_DIRECTION_APP_COMMAND_IDS,
  type AppCommandId,
  type AppShortcutInput,
} from "@bb/domain";
import {
  BB_DESKTOP_BROWSER_FIND_RESULT_CHANNEL,
  BB_DESKTOP_BROWSER_GUEST_MESSAGE_CHANNEL,
  BB_DESKTOP_BROWSER_PAGE_BRIDGE_KEY,
  BB_DESKTOP_BROWSER_PAGE_MESSAGE_CHANNEL,
  BB_DESKTOP_BROWSER_PAGE_WORLD_ID,
  BB_DESKTOP_BROWSER_OPEN_TAB_CHANNEL,
  BB_DESKTOP_BROWSER_FOCUSED_CHANNEL,
  BB_DESKTOP_BROWSER_SCOPED_OPEN_TAB_CHANNEL,
  BB_DESKTOP_BROWSER_SNAPSHOT_CHANNEL,
  BB_DESKTOP_BROWSER_STATE_CHANNEL,
} from "./desktop-browser-ipc.js";
import {
  evaluatePopupRate,
  isAllowedBrowserUrl,
} from "./desktop-browser-policy.js";
import { sliceUtf16Head } from "@bb/text-utils";

const HIDDEN_PAGE_LIMIT = 4;
const HIDDEN_PAGE_IDLE_MS = 5 * 60_000;
const HIDDEN_PAGE_SWEEP_MS = 30_000;

const POPUP_RATE_WINDOW_MS = 10_000;
const POPUP_RATE_MAX_IN_WINDOW = 3;
const POPUP_MAX_OPEN_PER_TAB = 3;
const POPUP_MAX_OPEN_GLOBAL = 8;
const POPUP_DEFAULT_WIDTH = 520;
const POPUP_DEFAULT_HEIGHT = 700;
const POPUP_MIN_WIDTH = 320;
const POPUP_MIN_HEIGHT = 240;
const POPUP_MAX_WIDTH = 960;
const POPUP_MAX_HEIGHT = 900;

const RESIZE_SNAPSHOT_HIDE_CAP_MS = 80;
const RESIZE_SNAPSHOT_JPEG_QUALITY = 70;
const RENDERER_RECOVERY_DELAY_MS = 250;
const RENDERER_RECOVERY_MAX_ATTEMPTS = 2;

function truncate(value: string, max: number): string {
  return sliceUtf16Head(value, max);
}

function clampPopupDimension(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === undefined || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.round(value)));
}

function isLoopbackHostname(hostname: string): boolean {
  return (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname === "[::1]" ||
    /^127(?:\.\d{1,3}){3}$/.test(hostname)
  );
}

function isAllowedPopupNavigationUrl(url: string): boolean {
  if (url === "about:blank") {
    return true;
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return (
    parsed.protocol === "https:" ||
    (parsed.protocol === "http:" && isLoopbackHostname(parsed.hostname))
  );
}

function popupWindowTitle(url: string | null): string {
  if (url === null || url === "about:blank" || url.length === 0) {
    return "bb browser popup";
  }
  try {
    return `bb browser — ${new URL(url).origin}`;
  } catch {
    return "bb browser popup";
  }
}

type PopupCreateWindowOptions = BrowserWindowConstructorOptions & {
  webContents?: WebContents;
};

function guardMainFrameNavigation(
  webContents: WebContents,
  isAllowedUrl: (url: string) => boolean,
): void {
  webContents.on("will-frame-navigate", (event) => {
    if (event.isMainFrame && !isAllowedUrl(event.url)) {
      event.preventDefault();
    }
  });
  webContents.on("will-redirect", (event, url, _isInPlace, isMainFrame) => {
    if (isMainFrame && !isAllowedUrl(url)) {
      event.preventDefault();
    }
  });
}

export const BB_BROWSER_PARTITION = "persist:bb-browser";

const ERR_ABORTED = -3;

const POINTER_PRESS_INPUT_TYPES: ReadonlySet<InputEvent["type"]> = new Set([
  "mouseDown",
  "pointerDown",
  "touchStart",
  "gestureTapDown",
]);

type PointerFocusListener = (event: ElectronEvent, input: InputEvent) => void;

export interface DesktopBrowserNativeTab extends BbDesktopBrowserState {
  threadId: string;
  generation: string;
  presentation: "hidden" | "reveal";
}

interface NativeTabScope {
  hostWebContentsId: number;
  threadId: string | null;
}

interface NativeTabRef extends NativeTabScope {
  threadId: string;
  tabId: string;
  generation: string;
}

export interface OpenedChildTab extends NativeTabRef {
  openerTabId: string;
}

interface BrowserViewEntry {
  registry: Map<string, BrowserViewEntry>;
  webContents: WebContents;
  view: WebContentsView;
  hostWindow: DesktopBrowserHostWindow;
  threadId: string;
  generation: string;
  lastErrorText: string | null;
  pendingNavigationUrl: string | null;
  faviconUrl: string | null;
  faviconUrls: string[];
  desiredBounds: BbDesktopBrowserViewBounds;
  popupTimestamps: number[];
  popupWindows: Set<BrowserWindow>;
  rendererRecoveryAttempts: number;
  rendererRecoveryState: "healthy" | "pending" | "blocked";
  rendererRecoveryTimer: ReturnType<typeof setTimeout> | null;
  suppressNextFocusNotification: boolean;
  pointerFocusListener: PointerFocusListener | null;
  visible: boolean;
  activeFindRequestId: number | null;
  agentOwned: boolean;
  idleSince: number;
  pendingOperations: number;
  restoration: Promise<void> | null;
}

interface ColdBrowserTab {
  hostWindow: DesktopBrowserHostWindow;
  threadId: string;
  generation: string;
  desiredBounds: BbDesktopBrowserViewBounds;
  state: BbDesktopBrowserState;
  faviconUrl: string | null;
  faviconUrls: string[];
  history: NavigationEntry[];
  historyIndex: number;
  agentOwned: boolean;
}

export type DesktopBrowserHostWebContentsPayload =
  | BbDesktopBrowserControlState
  | BbDesktopBrowserRevealRequest
  | BbDesktopBrowserState
  | BbDesktopBrowserOpenTabRequest
  | BbDesktopBrowserScopedOpenTabRequest
  | BbDesktopBrowserSnapshot
  | BbDesktopBrowserTabRef
  | BbDesktopBrowserFindResult
  | BbDesktopBrowserPageMessage;

export interface DesktopBrowserHostContentBounds {
  height: number;
  width: number;
}

export interface DesktopBrowserHostContentView {
  addChildView(view: WebContentsView): void;
  removeChildView(view: WebContentsView): void;
}

export interface DesktopBrowserHostWebContents {
  id: number;
  isDestroyed(): boolean;
  send(channel: string, payload: DesktopBrowserHostWebContentsPayload): void;
}

export interface DesktopBrowserHostWindow {
  contentView: DesktopBrowserHostContentView;
  getContentBounds(): DesktopBrowserHostContentBounds;
  isDestroyed(): boolean;
  isFocused(): boolean;
  once(event: "focus", listener: () => void): unknown;
  webContents: DesktopBrowserHostWebContents;
}

interface DispatchDesktopBrowserAppCommandArgs {
  command: AppCommandId;
  hostWebContentsId: number;
}

export interface CreateDesktopBrowserViewManagerArgs {
  dispatchAppCommand: (args: DispatchDesktopBrowserAppCommandArgs) => void;
  focusHostWebContents: (hostWebContentsId: number) => void;
  pagePreloadPath: string | null;
  partition?: string;
  resolveAppCommand: (
    input: AppShortcutInput,
    hostWebContentsId: number,
  ) => AppCommandId | null;
}

interface HostScopedRequestArgs<TRequest> {
  hostWindow: DesktopBrowserHostWindow;
  request: TRequest;
}

interface HostScopedTabArgs {
  hostWindow: DesktopBrowserHostWindow;
  tabId: string;
}

interface CreateEntryArgs {
  view?: WebContentsView;
  desiredBounds: BbDesktopBrowserViewBounds;
  hostWindow: DesktopBrowserHostWindow;
  tabId: string;
  threadId: string;
}

interface HostWindowViewportBoundsArgs {
  hostWindow: DesktopBrowserHostWindow;
}

interface SetEntryDesiredBoundsArgs {
  bounds: BbDesktopBrowserViewBounds;
  entry: BrowserViewEntry;
  hostWindow: DesktopBrowserHostWindow;
}

export interface DesktopBrowserViewManager {
  setServerOrigin(serverOrigin: string): void;
  createTab(args: {
    hostWindow: DesktopBrowserHostWindow;
    tabId: string;
    threadId: string;
    url: string;
    viewport: BbDesktopBrowserViewportBounds;
  }): DesktopBrowserNativeTab;
  listTabs(args: NativeTabScope): DesktopBrowserNativeTab[];
  closeTab(args: NativeTabRef): void;
  captureTab(
    args: NativeTabRef & {
      maxWidth: number;
      maxHeight: number;
      quality: number;
    },
  ): Promise<{ data: Buffer; width: number; height: number }>;
  getAutomationTabs(args: {
    hostWebContentsId: number;
    threadId: string;
  }): Array<{ tabId: string; webContents: WebContents }>;
  subscribeAutomationTabs(
    listener: (opened?: OpenedChildTab) => void,
  ): () => void;
  setAutomationControlled(webContents: WebContents, controlled: boolean): void;
  setTabLeased(ref: NativeTabRef, leased: boolean): void;
  session(): Session;
  attach(args: HostScopedRequestArgs<BbDesktopBrowserAttachRequest>): void;
  detach(args: HostScopedTabArgs): void;
  setThreadDiscarded(
    args: HostScopedRequestArgs<BbDesktopBrowserSetThreadDiscardedRequest>,
  ): void;
  focus(args: HostScopedTabArgs): void;
  navigate(args: HostScopedRequestArgs<BbDesktopBrowserNavigateRequest>): void;
  goBack(args: HostScopedTabArgs): void;
  goForward(args: HostScopedTabArgs): void;
  reload(args: HostScopedTabArgs): void;
  stop(args: HostScopedTabArgs): void;
  setBounds(
    args: HostScopedRequestArgs<BbDesktopBrowserSetBoundsRequest>,
  ): void;
  setVisible(
    args: HostScopedRequestArgs<BbDesktopBrowserSetVisibleRequest>,
  ): void;
  setVisibleWithoutFocus(
    args: HostScopedRequestArgs<BbDesktopBrowserSetVisibleRequest>,
  ): void;
  findInPage(
    args: HostScopedRequestArgs<BbDesktopBrowserFindInPageRequest>,
  ): void;
  stopFindInPage(
    args: HostScopedRequestArgs<BbDesktopBrowserStopFindInPageRequest>,
  ): void;
  evaluate(
    args: HostScopedRequestArgs<BbDesktopBrowserEvaluateRequest>,
  ): Promise<BbDesktopBrowserEvaluateResult>;
  beginWindowResize(hostWindow: DesktopBrowserHostWindow): void;
  endWindowResize(hostWindow: DesktopBrowserHostWindow): void;
  prepareWindowReload(hostWindow: DesktopBrowserHostWindow): void;
  releaseWindow(hostWebContentsId: number): void;
  destroyAll(): void;
}

function browserViewKey(
  hostWindow: DesktopBrowserHostWindow,
  tabId: string,
): string {
  return `${hostWindow.webContents.id}:${tabId}`;
}

const BB_DESKTOP_BROWSER_MAX_PAGE_MESSAGE_LENGTH = 1_000_000;

const guestPageMessageSchema = bbDesktopBrowserPageMessageSchema.omit({
  tabId: true,
});

export function browserPageEvaluationSource(
  request: BbDesktopBrowserEvaluateRequest,
): string {
  const bridge =
    request.world === "isolated"
      ? `{ postMessage: (data) => globalThis[${JSON.stringify(BB_DESKTOP_BROWSER_PAGE_BRIDGE_KEY)}].postMessage(${JSON.stringify(request.channel)}, data) }`
      : "null";
  return [
    "(async (bb) => {",
    "  try {",
    `    const json = JSON.stringify(await (${request.expression}\n));`,
    "    return { ok: true, value: json === undefined ? null : JSON.parse(json) };",
    "  } catch (error) {",
    "    return { ok: false, error: error instanceof Error ? String(error.stack || error.message) : String(error) };",
    "  }",
    `})(${bridge})`,
  ].join("\n");
}

function send(
  hostWindow: DesktopBrowserHostWindow,
  channel: string,
  payload: DesktopBrowserHostWebContentsPayload,
): void {
  if (hostWindow.isDestroyed() || hostWindow.webContents.isDestroyed()) {
    return;
  }
  hostWindow.webContents.send(channel, payload);
}

function hostWindowViewportBounds(
  args: HostWindowViewportBoundsArgs,
): BbDesktopBrowserViewportBounds {
  const contentBounds = args.hostWindow.getContentBounds();
  return {
    width: contentBounds.width,
    height: contentBounds.height,
  };
}

function applyEntryDesiredBounds(
  entry: BrowserViewEntry,
  hostWindow: DesktopBrowserHostWindow,
): void {
  entry.view.setBounds(
    clampBbDesktopBrowserViewBounds({
      bounds: entry.desiredBounds,
      viewport: hostWindowViewportBounds({ hostWindow }),
    }),
  );
}

function setEntryDesiredBounds(args: SetEntryDesiredBoundsArgs): void {
  args.entry.desiredBounds = args.bounds;
  applyEntryDesiredBounds(args.entry, args.hostWindow);
}

function buildBrowserState(
  tabId: string,
  entry: BrowserViewEntry,
): BbDesktopBrowserState {
  const webContents = entry.webContents;
  const url = entry.pendingNavigationUrl ?? webContents.getURL();
  const rawTitle = webContents.getTitle();
  const title = rawTitle.length > 0 && rawTitle !== url ? rawTitle : null;
  return {
    tabId,
    url: truncate(url, BB_DESKTOP_BROWSER_MAX_URL_LENGTH),
    title:
      title === null
        ? null
        : truncate(title, BB_DESKTOP_BROWSER_MAX_TITLE_LENGTH),
    faviconUrl: entry.faviconUrl,
    faviconUrls: entry.faviconUrls,
    isLoading: webContents.isLoadingMainFrame(),
    canGoBack: webContents.navigationHistory.canGoBack(),
    canGoForward: webContents.navigationHistory.canGoForward(),
    errorText:
      entry.lastErrorText === null
        ? null
        : truncate(entry.lastErrorText, BB_DESKTOP_BROWSER_MAX_TITLE_LENGTH),
  };
}

function faviconOrigin(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:"
      ? parsed.origin
      : null;
  } catch {
    return null;
  }
}

function microphoneOrigin(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" ||
      (parsed.protocol === "http:" && isLoopbackHostname(parsed.hostname))
      ? parsed.origin
      : null;
  } catch {
    return null;
  }
}

function automationDownloadPath(filename: string): string {
  if (
    !filename ||
    filename === "." ||
    filename === ".." ||
    /[\\/:]/.test(filename) ||
    filename.includes("\0")
  ) {
    throw new Error("Invalid browser download filename");
  }
  return join(
    app.getPath("downloads"),
    "bb-automation",
    randomUUID(),
    filename,
  );
}

function isAllowedBrowserPermission(permission: string): boolean {
  return permission === "clipboard-sanitized-write";
}

export function createDesktopBrowserViewManager(
  args: CreateDesktopBrowserViewManagerArgs,
): DesktopBrowserViewManager {
  const partition = args.partition ?? BB_BROWSER_PARTITION;
  const pagePreloadPath = args.pagePreloadPath;
  let entries = new Map<string, BrowserViewEntry>();
  const serverEntries = new Map<string, Map<string, BrowserViewEntry>>();
  const faviconCaches = new WeakMap<
    Map<string, BrowserViewEntry>,
    Map<string, string[]>
  >();
  let serverOrigin: string | null = null;
  let parkingWindow: BaseWindow | null = null;
  const automationTabListeners = new Set<(opened?: OpenedChildTab) => void>();
  const popupWindows = new Set<BrowserWindow>();
  const resizingHostIds = new Set<number>();
  let hardenedSession: Session | null = null;
  const automationControlled = new WeakSet<WebContents>();
  const leasedPages = new WeakSet<WebContents>();
  const downloadingPages = new WeakMap<WebContents, number>();
  const coldTabs = new WeakMap<
    Map<string, BrowserViewEntry>,
    Map<string, ColdBrowserTab>
  >();
  let sweepTimer: ReturnType<typeof setInterval> | null = null;
  const discardedThreads = new Set<string>();
  const pendingHostFocusReturns = new WeakSet<DesktopBrowserHostWindow>();

  function coldTabsFor(
    registry: Map<string, BrowserViewEntry>,
  ): Map<string, ColdBrowserTab> {
    let tabs = coldTabs.get(registry);
    if (tabs === undefined) {
      tabs = new Map();
      coldTabs.set(registry, tabs);
    }
    return tabs;
  }

  function isThreadDiscarded(entry: BrowserViewEntry): boolean {
    return discardedThreads.has(
      `${entry.hostWindow.webContents.id}:${entry.threadId}`,
    );
  }

  function setEntryVisible(entry: BrowserViewEntry, visible: boolean): void {
    if (entry.visible && !visible) entry.idleSince = Date.now();
    entry.visible = visible;
    if (visible) return;
    scheduleSweep();
    if (isThreadDiscarded(entry)) queueMicrotask(evictIdleEntries);
  }

  function scheduleSweep(): void {
    if (sweepTimer !== null) return;
    sweepTimer = setInterval(() => {
      evictIdleEntries();
      const hasHiddenUserPage = [
        ...new Set([entries, ...serverEntries.values()]),
      ].some((registry) =>
        [...registry.values()].some(
          (entry) =>
            !entry.visible && (!entry.agentOwned || isThreadDiscarded(entry)),
        ),
      );
      if (!hasHiddenUserPage && sweepTimer !== null) {
        clearInterval(sweepTimer);
        sweepTimer = null;
      }
    }, HIDDEN_PAGE_SWEEP_MS);
    sweepTimer.unref();
  }

  function isEvictable(entry: BrowserViewEntry): boolean {
    const webContents = entry.webContents;
    const discarded = isThreadDiscarded(entry);
    return (
      !entry.visible &&
      (!entry.agentOwned || discarded) &&
      entry.pendingOperations === 0 &&
      entry.popupWindows.size === 0 &&
      !webContents.isDestroyed() &&
      !automationControlled.has(webContents) &&
      !leasedPages.has(webContents) &&
      (!downloadingPages.has(webContents) || discarded) &&
      !webContents.debugger.isAttached() &&
      webContents.navigationHistory.getAllEntries().length > 0
    );
  }

  function evictEntry(key: string, entry: BrowserViewEntry): void {
    const tabId = key.slice(key.indexOf(":") + 1);
    coldTabsFor(entry.registry).set(key, {
      hostWindow: entry.hostWindow,
      threadId: entry.threadId,
      generation: entry.generation,
      desiredBounds: entry.desiredBounds,
      state: { ...buildBrowserState(tabId, entry), isLoading: false },
      faviconUrl: entry.faviconUrl,
      faviconUrls: entry.faviconUrls,
      history: entry.webContents.navigationHistory.getAllEntries(),
      historyIndex: entry.webContents.navigationHistory.getActiveIndex(),
      agentOwned: entry.agentOwned,
    });
    destroyEntry(entry.hostWindow, key, entry);
  }

  function evictIdleEntries(): void {
    const now = Date.now();
    const candidates = [...new Set([entries, ...serverEntries.values()])]
      .flatMap((registry) => [...registry])
      .filter(([, entry]) => isEvictable(entry))
      .sort(([, a], [, b]) => b.idleSince - a.idleSince);
    let retained = 0;
    for (const [key, entry] of candidates) {
      if (
        !isThreadDiscarded(entry) &&
        retained < HIDDEN_PAGE_LIMIT &&
        now - entry.idleSince < HIDDEN_PAGE_IDLE_MS
      ) {
        retained += 1;
        continue;
      }
      evictEntry(key, entry);
    }
  }

  function warmEntry(key: string): BrowserViewEntry | undefined {
    const live = entries.get(key);
    if (live !== undefined) return live;
    const cold = coldTabsFor(entries).get(key);
    if (cold === undefined) return undefined;
    coldTabsFor(entries).delete(key);
    const entry = createEntry({
      desiredBounds: cold.desiredBounds,
      hostWindow: cold.hostWindow,
      tabId: cold.state.tabId,
      threadId: cold.threadId,
    });
    entry.agentOwned = cold.agentOwned;
    entry.generation = cold.generation;
    entry.faviconUrl = cold.faviconUrl;
    entry.faviconUrls = cold.faviconUrls;
    applyEntryDesiredBounds(entry, cold.hostWindow);
    applyEntryVisibility(entry, cold.hostWindow);
    entry.restoration = entry.webContents.navigationHistory
      .restore({ entries: cold.history, index: cold.historyIndex })
      .catch(() => {})
      .finally(() => {
        entry.restoration = null;
      });
    scheduleSweep();
    notifyAutomationTabs();
    return entry;
  }

  async function withPageOperation<T>(
    entry: BrowserViewEntry,
    operation: () => Promise<T>,
  ): Promise<T> {
    entry.pendingOperations += 1;
    try {
      if (entry.restoration !== null) await entry.restoration;
      return await operation();
    } finally {
      entry.pendingOperations -= 1;
      entry.idleSince = Date.now();
    }
  }

  function notifyAutomationTabs(opened?: OpenedChildTab): void {
    for (const listener of automationTabListeners) {
      listener(opened);
    }
  }

  function removeParkedView(view: WebContentsView): void {
    if (parkingWindow === null || parkingWindow.isDestroyed()) return;
    parkingWindow.contentView.removeChildView(view);
    if (parkingWindow.contentView.children.length === 0) {
      const emptyWindow = parkingWindow;
      parkingWindow = null;
      emptyWindow.destroy();
    }
  }

  function isHostResizing(hostWindow: DesktopBrowserHostWindow): boolean {
    return resizingHostIds.has(hostWindow.webContents.id);
  }

  function pauseHiddenMedia(entry: BrowserViewEntry): void {
    if (
      entry.visible ||
      entry.webContents.isDestroyed() ||
      entry.rendererRecoveryState !== "healthy"
    ) {
      return;
    }
    for (const frame of entry.webContents.mainFrame.framesInSubtree) {
      if (frame.detached) continue;
      frame
        .executeJavaScript(
          `(() => {
            const roots = [document];
            for (const root of roots) {
              root.querySelectorAll("video, audio").forEach((media) => media.pause());
              for (const element of root.querySelectorAll("*")) {
                if (element.shadowRoot) roots.push(element.shadowRoot);
              }
            }
          })()`,
        )
        .catch(() => {});
    }
  }

  function applyEntryVisibility(
    entry: BrowserViewEntry,
    hostWindow: DesktopBrowserHostWindow,
  ): void {
    if (entry.webContents.isDestroyed()) {
      return;
    }
    entry.webContents.setAudioMuted(!entry.visible);
    pauseHiddenMedia(entry);
    entry.view.setVisible(
      entry.visible &&
        entry.rendererRecoveryState === "healthy" &&
        !isHostResizing(hostWindow),
    );
  }

  function clearEntryRendererRecoveryTimer(entry: BrowserViewEntry): void {
    if (entry.rendererRecoveryTimer !== null) {
      clearTimeout(entry.rendererRecoveryTimer);
      entry.rendererRecoveryTimer = null;
    }
  }

  function resetEntryRendererRecovery(entry: BrowserViewEntry): void {
    clearEntryRendererRecoveryTimer(entry);
    entry.rendererRecoveryAttempts = 0;
    entry.rendererRecoveryState = "healthy";
  }

  function scheduleEntryRendererRecovery(
    entry: BrowserViewEntry,
    hostWindow: DesktopBrowserHostWindow,
    tabId: string,
  ): void {
    if (
      entry.rendererRecoveryState !== "pending" ||
      !entry.visible ||
      entry.rendererRecoveryTimer !== null
    ) {
      return;
    }
    if (entry.rendererRecoveryAttempts >= RENDERER_RECOVERY_MAX_ATTEMPTS) {
      entry.rendererRecoveryState = "blocked";
      entry.lastErrorText = "The page renderer stopped repeatedly";
      pushState(hostWindow, tabId, entry);
      return;
    }
    entry.rendererRecoveryTimer = setTimeout(() => {
      entry.rendererRecoveryTimer = null;
      const webContents = entry.webContents;
      if (
        webContents.isDestroyed() ||
        entry.rendererRecoveryState !== "pending" ||
        !entry.visible
      ) {
        return;
      }
      entry.rendererRecoveryAttempts += 1;
      entry.rendererRecoveryState = "healthy";
      entry.lastErrorText = null;
      webContents.reload();
      applyEntryVisibility(entry, hostWindow);
    }, RENDERER_RECOVERY_DELAY_MS);
  }

  function startResizeSnapshot(
    hostWindow: DesktopBrowserHostWindow,
    tabId: string,
    entry: BrowserViewEntry,
  ): void {
    const hideCap = setTimeout(() => {
      applyEntryVisibility(entry, hostWindow);
    }, RESIZE_SNAPSHOT_HIDE_CAP_MS);
    entry.webContents
      .capturePage()
      .then((image) => {
        if (
          entry.registry !== entries ||
          !isHostResizing(hostWindow) ||
          image.isEmpty()
        ) {
          return;
        }
        const dataUrl = `data:image/jpeg;base64,${image
          .toJPEG(RESIZE_SNAPSHOT_JPEG_QUALITY)
          .toString("base64")}`;
        send(hostWindow, BB_DESKTOP_BROWSER_SNAPSHOT_CHANNEL, {
          tabId,
          dataUrl,
        });
      })
      .catch(() => {})
      .finally(() => {
        clearTimeout(hideCap);
        applyEntryVisibility(entry, hostWindow);
      });
  }

  function ensureHardenedSession(): Session {
    if (hardenedSession !== null) {
      return hardenedSession;
    }
    const browserSession = session.fromPartition(partition);
    browserSession.on("will-download", (event, item, contents) => {
      if (automationControlled.has(contents) || leasedPages.has(contents)) {
        try {
          item.setSavePath(automationDownloadPath(item.getFilename()));
        } catch {
          event.preventDefault();
          return;
        }
      }
      downloadingPages.set(contents, (downloadingPages.get(contents) ?? 0) + 1);
      item.once("done", () => {
        const remaining = (downloadingPages.get(contents) ?? 1) - 1;
        if (remaining > 0) downloadingPages.set(contents, remaining);
        else downloadingPages.delete(contents);
      });
    });
    const microphoneGrants = new WeakMap<WebContents, string>();
    browserSession.setPermissionRequestHandler(
      (wc, permission, callback, details) => {
        if (permission !== "media") {
          callback(isAllowedBrowserPermission(permission));
          return;
        }
        const origin = microphoneOrigin(details.requestingUrl);
        if (
          wc.isDestroyed() ||
          !details.isMainFrame ||
          origin === null ||
          microphoneOrigin(wc.getURL()) !== origin ||
          !("mediaTypes" in details) ||
          details.mediaTypes?.length !== 1 ||
          details.mediaTypes[0] !== "audio"
        ) {
          callback(false);
          return;
        }
        const requestingUrl = wc.getURL();
        const requestMicrophone = async (): Promise<boolean> => {
          if (microphoneGrants.get(wc) !== origin) {
            const result = await dialog.showMessageBox({
              type: "question",
              title: "Microphone access",
              message: "Allow this site to use your microphone?",
              detail: `${origin} can use your microphone in this browser tab until you close it.`,
              buttons: ["Don’t allow", "Allow"],
              defaultId: 0,
              cancelId: 0,
              noLink: true,
            });
            if (result.response !== 1) return false;
          }
          if (wc.isDestroyed() || wc.getURL() !== requestingUrl) return false;
          if (
            process.platform === "darwin" &&
            !(await systemPreferences.askForMediaAccess("microphone"))
          )
            return false;
          if (wc.isDestroyed() || wc.getURL() !== requestingUrl) return false;
          microphoneGrants.set(wc, origin);
          return true;
        };
        void requestMicrophone().then(callback, () => callback(false));
      },
    );
    browserSession.setPermissionCheckHandler(
      (wc, permission, requestingOrigin, details) =>
        isAllowedBrowserPermission(permission) ||
        (permission === "media" &&
          wc !== null &&
          !wc.isDestroyed() &&
          details.isMainFrame &&
          details.mediaType === "audio" &&
          microphoneOrigin(requestingOrigin) !== null &&
          microphoneOrigin(wc.getURL()) ===
            microphoneOrigin(requestingOrigin) &&
          microphoneGrants.get(wc) === microphoneOrigin(requestingOrigin)),
    );
    hardenedSession = browserSession;
    return browserSession;
  }

  function pushState(
    hostWindow: DesktopBrowserHostWindow,
    tabId: string,
    entry: BrowserViewEntry,
  ): void {
    if (entry.registry !== entries || entry.webContents.isDestroyed()) {
      return;
    }
    send(
      hostWindow,
      BB_DESKTOP_BROWSER_STATE_CHANNEL,
      buildBrowserState(tabId, entry),
    );
  }

  function hardenedWebPreferences(): WebPreferences {
    return {
      partition,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
    };
  }

  function createPopupWindow(
    options: PopupCreateWindowOptions,
    url: string,
    entry: BrowserViewEntry,
  ): WebContents {
    const popupOptions: PopupCreateWindowOptions = {
      center: true,
      frame: true,
      height: clampPopupDimension(
        options.height,
        POPUP_DEFAULT_HEIGHT,
        POPUP_MIN_HEIGHT,
        POPUP_MAX_HEIGHT,
      ),
      show: true,
      transparent: false,
      webContents: options.webContents,
      webPreferences: hardenedWebPreferences(),
      width: clampPopupDimension(
        options.width,
        POPUP_DEFAULT_WIDTH,
        POPUP_MIN_WIDTH,
        POPUP_MAX_WIDTH,
      ),
    };
    const popupWindow = new BrowserWindow(popupOptions);
    popupWindows.add(popupWindow);
    entry.popupWindows.add(popupWindow);
    popupWindow.once("closed", () => {
      popupWindows.delete(popupWindow);
      entry.popupWindows.delete(popupWindow);
    });
    const popupContents = popupWindow.webContents;
    const updatePopupTitle = (currentUrl: string | null): void => {
      if (!popupWindow.isDestroyed()) {
        popupWindow.setTitle(popupWindowTitle(currentUrl));
      }
    };
    updatePopupTitle(popupContents.getURL());
    guardMainFrameNavigation(popupContents, isAllowedPopupNavigationUrl);
    popupContents.on("did-navigate", (_event, currentUrl) => {
      updatePopupTitle(currentUrl);
    });
    popupContents.on("page-title-updated", (event) => {
      event.preventDefault();
      updatePopupTitle(popupContents.getURL());
    });
    popupContents.setWindowOpenHandler(() => ({ action: "deny" }));
    if (options.webContents === undefined) {
      void popupWindow.loadURL(url);
    }
    return popupContents;
  }

  function wireWebContents(
    hostWindow: DesktopBrowserHostWindow,
    tabId: string,
    entry: BrowserViewEntry,
  ): void {
    const webContents = entry.webContents;
    const key = browserViewKey(hostWindow, tabId);

    webContents.on("destroyed", () => {
      if (entry.registry.get(key) === entry) {
        destroyEntry(hostWindow, key, entry);
      }
    });
    const notify = () => {
      if (entry.registry === entries) notifyAutomationTabs();
    };
    webContents.on("did-navigate", notify);
    webContents.on("did-navigate-in-page", notify);
    webContents.on("page-title-updated", notify);

    if (pagePreloadPath !== null) {
      webContents.ipc.on(
        BB_DESKTOP_BROWSER_GUEST_MESSAGE_CHANNEL,
        (_event, payload: unknown) => {
          if (entry.registry !== entries) return;
          const parsed = guestPageMessageSchema.safeParse(payload);
          if (
            !parsed.success ||
            JSON.stringify(parsed.data.data).length >
              BB_DESKTOP_BROWSER_MAX_PAGE_MESSAGE_LENGTH
          ) {
            return;
          }
          send(hostWindow, BB_DESKTOP_BROWSER_PAGE_MESSAGE_CHANNEL, {
            tabId,
            channel: parsed.data.channel,
            data: parsed.data.data,
          });
        },
      );
    }

    webContents.on("did-start-loading", () => awaitPointerFocus(entry));

    webContents.on("focus", () => {
      if (entry.suppressNextFocusNotification) {
        entry.suppressNextFocusNotification = false;
        return;
      }
      if (!rejectsNativeFocus(entry)) {
        send(hostWindow, BB_DESKTOP_BROWSER_FOCUSED_CHANNEL, { tabId });
        return;
      }
      setTimeout(() => {
        if (rejectsNativeFocus(entry)) {
          returnFocusToHost(hostWindow);
          return;
        }
        if (!webContents.isDestroyed() && webContents.isFocused()) {
          send(hostWindow, BB_DESKTOP_BROWSER_FOCUSED_CHANNEL, { tabId });
        }
      }, 0);
    });

    webContents.on("before-input-event", (event, input) => {
      if (entry.registry !== entries) {
        event.preventDefault();
        return;
      }
      if (input.type !== "keyDown" || input.isAutoRepeat || input.isComposing) {
        return;
      }
      const command = args.resolveAppCommand(
        {
          altKey: input.alt,
          code: input.code,
          ctrlKey: input.control,
          key: input.key,
          metaKey: input.meta,
          shiftKey: input.shift,
        },
        hostWindow.webContents.id,
      );
      if (command === null) return;
      event.preventDefault();
      if (
        command === "browser.focusLocation" ||
        command === "browser.find" ||
        command === "panel.previousTab" ||
        command === "panel.nextTab" ||
        PANE_DIRECTION_APP_COMMAND_IDS.some((id) => id === command) ||
        command === "pane.focus.previous" ||
        command === "pane.focus.next"
      ) {
        args.focusHostWebContents(hostWindow.webContents.id);
      }
      args.dispatchAppCommand({
        command,
        hostWebContentsId: hostWindow.webContents.id,
      });
    });

    guardMainFrameNavigation(webContents, isAllowedBrowserUrl);

    webContents.setWindowOpenHandler((details) => {
      if (entry.registry !== entries) return { action: "deny" };
      const opensPopup = details.disposition === "new-window";
      const allowedUrl = opensPopup
        ? isAllowedPopupNavigationUrl(details.url)
        : isAllowedBrowserUrl(details.url);
      const popupCapReached =
        opensPopup &&
        (entry.popupWindows.size >= POPUP_MAX_OPEN_PER_TAB ||
          popupWindows.size >= POPUP_MAX_OPEN_GLOBAL);
      if (!allowedUrl || popupCapReached) {
        return { action: "deny" };
      }
      const decision = evaluatePopupRate({
        timestamps: entry.popupTimestamps,
        now: Date.now(),
        windowMs: POPUP_RATE_WINDOW_MS,
        maxInWindow: POPUP_RATE_MAX_IN_WINDOW,
      });
      entry.popupTimestamps = decision.timestamps;
      if (!decision.allowed) {
        return { action: "deny" };
      }
      if (opensPopup) {
        return {
          action: "allow",
          createWindow: (options) =>
            createPopupWindow(options, details.url, entry),
        };
      }
      if (
        details.disposition === "foreground-tab" &&
        (entry.agentOwned || leasedPages.has(webContents))
      ) {
        return {
          action: "allow",
          overrideBrowserWindowOptions: { webPreferences: tabWebPreferences() },
          createWindow: (options: PopupCreateWindowOptions) => {
            const view = createTabView(options.webContents);
            if (
              entries.get(key) !== entry ||
              hostWindow.isDestroyed() ||
              hostWindow.webContents.isDestroyed()
            ) {
              queueMicrotask(() => {
                if (!view.webContents.isDestroyed()) view.webContents.close();
              });
              return view.webContents;
            }
            const childId = `browser:${randomUUID()}:none`;
            const child = createEntry({
              hostWindow,
              threadId: entry.threadId,
              tabId: childId,
              desiredBounds: entry.desiredBounds,
              view,
            });
            child.agentOwned = entry.agentOwned;
            applyEntryDesiredBounds(child, hostWindow);
            applyEntryVisibility(child, hostWindow);
            if (!options.webContents) loadBrowserUrl(child, details.url);
            notifyAutomationTabs({
              hostWebContentsId: hostWindow.webContents.id,
              threadId: entry.threadId,
              tabId: childId,
              generation: child.generation,
              openerTabId: tabId,
            });
            return child.webContents;
          },
        };
      }
      send(hostWindow, BB_DESKTOP_BROWSER_OPEN_TAB_CHANNEL, {
        url: details.url,
      });
      send(hostWindow, BB_DESKTOP_BROWSER_SCOPED_OPEN_TAB_CHANNEL, {
        tabId,
        url: details.url,
      });
      return { action: "deny" };
    });

    webContents.on("context-menu", (_event, params) => {
      if (entry.registry !== entries || webContents.isDestroyed()) {
        return;
      }
      const template = buildDesktopContextMenuTemplate({
        params,
        webContents,
        allowSameOriginLinks: true,
      });
      if (template.length === 0) return;
      for (const item of template) {
        const click = item.click;
        if (click) {
          item.click = (...args) => {
            if (entry.registry !== entries || webContents.isDestroyed()) return;
            click(...args);
          };
        }
      }
      Menu.buildFromTemplate(template).popup();
    });

    webContents.on("found-in-page", (_event, result) => {
      if (
        entry.registry !== entries ||
        result.requestId !== entry.activeFindRequestId
      ) {
        return;
      }
      send(hostWindow, BB_DESKTOP_BROWSER_FIND_RESULT_CHANNEL, {
        tabId,
        requestId: result.requestId,
        activeMatchOrdinal: result.activeMatchOrdinal,
        matches: result.matches,
        finalUpdate: result.finalUpdate,
      });
    });

    webContents.on("render-process-gone", (_event, details) => {
      if (webContents.isDestroyed() || webContents.getURL().length === 0) {
        return;
      }
      clearEntryRendererRecoveryTimer(entry);
      entry.rendererRecoveryState = "blocked";
      if (
        details.reason === "launch-failed" ||
        details.reason === "integrity-failure"
      ) {
        entry.lastErrorText = "The page renderer could not start";
        applyEntryVisibility(entry, hostWindow);
        pushState(hostWindow, tabId, entry);
        return;
      }
      entry.rendererRecoveryState = "pending";
      entry.lastErrorText = null;
      applyEntryVisibility(entry, hostWindow);
      scheduleEntryRendererRecovery(entry, hostWindow, tabId);
    });

    webContents.on("media-started-playing", () => pauseHiddenMedia(entry));

    const refresh = () => pushState(hostWindow, tabId, entry);
    webContents.on("did-finish-load", () => {
      resetEntryRendererRecovery(entry);
      applyEntryVisibility(entry, hostWindow);
      refresh();
    });
    webContents.on("did-start-loading", refresh);
    webContents.on("did-stop-loading", () => {
      if (entry.lastErrorText === null) entry.pendingNavigationUrl = null;
      refresh();
    });
    let pageFaviconOrigin: string | null = null;
    let faviconCache = faviconCaches.get(entry.registry);
    if (faviconCache === undefined) {
      faviconCache = new Map<string, string[]>();
      faviconCaches.set(entry.registry, faviconCache);
    }
    const originFavicons = faviconCache;
    webContents.on("did-navigate", () => {
      entry.pendingNavigationUrl = null;
      const origin = faviconOrigin(webContents.getURL());
      if (origin === null || origin !== pageFaviconOrigin) {
        entry.faviconUrls =
          origin === null ? [] : (originFavicons.get(origin) ?? []);
        entry.faviconUrl = entry.faviconUrls[0] ?? null;
        if (origin !== null && entry.faviconUrls.length > 0) {
          originFavicons.delete(origin);
          originFavicons.set(origin, entry.faviconUrls);
        }
      }
      pageFaviconOrigin = origin;
      entry.lastErrorText = null;
      refresh();
    });
    webContents.on("did-navigate-in-page", (_event, _url, isMainFrame) => {
      if (isMainFrame) entry.pendingNavigationUrl = null;
      refresh();
    });
    webContents.on("did-start-navigation", (event) => {
      if (!event.isMainFrame) return;
      entry.pendingNavigationUrl = event.url;
      entry.lastErrorText = null;
      refresh();
    });
    webContents.on("did-redirect-navigation", (event) => {
      if (!event.isMainFrame) return;
      entry.pendingNavigationUrl = event.url;
      refresh();
    });
    webContents.on("page-favicon-updated", (_event, favicons) => {
      if (favicons.length === 0) return;
      const origin = faviconOrigin(webContents.getURL());
      const previousUrls =
        origin !== null && origin === pageFaviconOrigin
          ? entry.faviconUrls
          : [];
      pageFaviconOrigin = origin;
      entry.faviconUrls = [...new Set(favicons.slice(0, 64))]
        .filter((url) => {
          if (url.length > BB_DESKTOP_BROWSER_MAX_URL_LENGTH) return false;
          try {
            const protocol = new URL(url).protocol;
            return (
              protocol === "https:" ||
              protocol === "http:" ||
              protocol === "data:"
            );
          } catch {
            return false;
          }
        })
        .slice(0, 8);
      if (entry.faviconUrls.length > 0) {
        entry.faviconUrls = [
          ...new Set([...entry.faviconUrls, ...previousUrls]),
        ].slice(0, 8);
      }
      entry.faviconUrl = entry.faviconUrls[0] ?? null;
      if (pageFaviconOrigin !== null) {
        originFavicons.delete(pageFaviconOrigin);
        if (entry.faviconUrls.length > 0)
          originFavicons.set(pageFaviconOrigin, entry.faviconUrls);
        if (originFavicons.size > 40) {
          const oldest = originFavicons.keys().next().value;
          if (oldest !== undefined) originFavicons.delete(oldest);
        }
      }
      refresh();
    });
    webContents.on("page-title-updated", refresh);
    webContents.on(
      "did-fail-load",
      (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
        if (!isMainFrame || errorCode === ERR_ABORTED) {
          return;
        }
        entry.pendingNavigationUrl = validatedURL;
        entry.lastErrorText =
          errorDescription.length > 0
            ? errorDescription
            : "Failed to load page";
        refresh();
      },
    );
  }

  function tabWebPreferences(): WebPreferences {
    return {
      ...hardenedWebPreferences(),
      backgroundThrottling: true,
      ...(pagePreloadPath === null ? {} : { preload: pagePreloadPath }),
    };
  }

  function createTabView(webContents?: WebContents): WebContentsView {
    return new WebContentsView({
      webPreferences: tabWebPreferences(),
      ...(webContents ? { webContents } : {}),
    });
  }

  function createEntry(args: CreateEntryArgs): BrowserViewEntry {
    ensureHardenedSession();
    const view = args.view ?? createTabView();
    const entry: BrowserViewEntry = {
      registry: entries,
      view,
      webContents: view.webContents,
      hostWindow: args.hostWindow,
      threadId: args.threadId,
      generation: randomUUID(),
      lastErrorText: null,
      pendingNavigationUrl: null,
      faviconUrl: null,
      faviconUrls: [],
      desiredBounds: args.desiredBounds,
      popupTimestamps: [],
      popupWindows: new Set(),
      rendererRecoveryAttempts: 0,
      rendererRecoveryState: "healthy",
      rendererRecoveryTimer: null,
      suppressNextFocusNotification: false,
      pointerFocusListener: null,
      visible: false,
      activeFindRequestId: null,
      agentOwned: false,
      idleSince: Date.now(),
      pendingOperations: 0,
      restoration: null,
    };
    wireWebContents(args.hostWindow, args.tabId, entry);
    args.hostWindow.contentView.addChildView(view);
    entries.set(browserViewKey(args.hostWindow, args.tabId), entry);
    return entry;
  }

  function loadBrowserUrl(entry: BrowserViewEntry, url: string): void {
    if (url.length === 0) {
      return;
    }
    if (!isAllowedBrowserUrl(url)) {
      return;
    }
    entry.lastErrorText = null;
    entry.webContents.loadURL(url).catch(() => {});
  }

  function disposeEntry(key: string, entry: BrowserViewEntry): void {
    entry.registry.delete(key);
    removeParkedView(entry.view);
    clearEntryRendererRecoveryTimer(entry);
    for (const popupWindow of [...entry.popupWindows]) {
      if (!popupWindow.isDestroyed()) popupWindow.destroy();
    }
    entry.popupWindows.clear();
    if (!entry.webContents.isDestroyed()) {
      entry.webContents.close();
    }
    if (entry.registry === entries) notifyAutomationTabs();
  }

  function destroyEntry(
    hostWindow: DesktopBrowserHostWindow,
    key: string,
    entry = entries.get(key),
  ): void {
    if (!entry) {
      return;
    }
    if (!hostWindow.isDestroyed()) {
      hostWindow.contentView.removeChildView(entry.view);
    }
    disposeEntry(key, entry);
  }

  function withEntry(
    args: HostScopedTabArgs,
    fn: (entry: BrowserViewEntry) => void,
  ): void {
    const entry = entries.get(browserViewKey(args.hostWindow, args.tabId));
    if (!entry || entry.webContents.isDestroyed()) {
      return;
    }
    fn(entry);
  }

  function requireColdTab(ref: NativeTabRef): ColdBrowserTab | undefined {
    const cold = coldTabsFor(entries).get(
      `${ref.hostWebContentsId}:${ref.tabId}`,
    );
    if (
      cold !== undefined &&
      (cold.threadId !== ref.threadId || cold.generation !== ref.generation)
    ) {
      throw new Error("Native browser tab is unavailable or has been replaced");
    }
    return cold;
  }

  function requireNativeEntry(ref: NativeTabRef): BrowserViewEntry {
    requireColdTab(ref);
    const entry = warmEntry(`${ref.hostWebContentsId}:${ref.tabId}`);
    if (
      entry === undefined ||
      entry.threadId !== ref.threadId ||
      entry.generation !== ref.generation ||
      entry.webContents.isDestroyed()
    ) {
      throw new Error("Native browser tab is unavailable or has been replaced");
    }
    return entry;
  }

  function nativeTab(
    tabId: string,
    entry: BrowserViewEntry,
  ): DesktopBrowserNativeTab {
    return {
      ...buildBrowserState(tabId, entry),
      threadId: entry.threadId,
      generation: entry.generation,
      presentation: entry.visible ? "reveal" : "hidden",
    };
  }

  function hasOtherVisibleEntry(
    hostWindow: DesktopBrowserHostWindow,
    tabId: string,
  ): boolean {
    const hostPrefix = `${hostWindow.webContents.id}:`;
    const currentKey = browserViewKey(hostWindow, tabId);
    for (const [key, entry] of entries) {
      if (key !== currentKey && key.startsWith(hostPrefix) && entry.visible) {
        return true;
      }
    }
    return false;
  }

  function controlledViewHasFocus(
    hostWindow: DesktopBrowserHostWindow,
  ): boolean {
    const hostPrefix = `${hostWindow.webContents.id}:`;
    for (const [key, entry] of entries) {
      if (
        key.startsWith(hostPrefix) &&
        rejectsNativeFocus(entry) &&
        !entry.webContents.isDestroyed() &&
        entry.webContents.isFocused()
      ) {
        return true;
      }
    }
    return false;
  }

  function rejectsNativeFocus(entry: BrowserViewEntry): boolean {
    return (
      automationControlled.has(entry.webContents) ||
      !entry.visible ||
      entry.pointerFocusListener !== null
    );
  }

  function awaitPointerFocus(entry: BrowserViewEntry): void {
    if (entry.pointerFocusListener !== null || entry.webContents.isFocused()) {
      return;
    }
    const listener: PointerFocusListener = (_event, input) => {
      if (POINTER_PRESS_INPUT_TYPES.has(input.type)) {
        stopAwaitingPointerFocus(entry);
      }
    };
    entry.pointerFocusListener = listener;
    entry.webContents.on("before-mouse-event", listener);
    entry.webContents.on("input-event", listener);
  }

  function stopAwaitingPointerFocus(entry: BrowserViewEntry): void {
    if (entry.pointerFocusListener === null) return;
    entry.webContents.off("before-mouse-event", entry.pointerFocusListener);
    entry.webContents.off("input-event", entry.pointerFocusListener);
    entry.pointerFocusListener = null;
  }

  function returnFocusToHost(hostWindow: DesktopBrowserHostWindow): void {
    if (hostWindow.isDestroyed() || hostWindow.webContents.isDestroyed()) {
      return;
    }
    if (!hostWindow.isFocused()) {
      if (pendingHostFocusReturns.has(hostWindow)) return;
      pendingHostFocusReturns.add(hostWindow);
      hostWindow.once("focus", () => {
        pendingHostFocusReturns.delete(hostWindow);
        returnFocusToHost(hostWindow);
      });
      return;
    }
    if (controlledViewHasFocus(hostWindow)) {
      args.focusHostWebContents(hostWindow.webContents.id);
    }
  }

  function focusEntryWithoutNotifying(entry: BrowserViewEntry): void {
    stopAwaitingPointerFocus(entry);
    entry.suppressNextFocusNotification = true;
    entry.webContents.focus();
    setTimeout(() => {
      entry.suppressNextFocusNotification = false;
    }, 0);
  }

  function setEntryVisibility(
    {
      hostWindow,
      request,
    }: HostScopedRequestArgs<BbDesktopBrowserSetVisibleRequest>,
    focusOnShow: boolean,
  ): void {
    if (request.visible) warmEntry(browserViewKey(hostWindow, request.tabId));
    withEntry({ hostWindow, tabId: request.tabId }, (entry) => {
      const wasVisible = entry.visible;
      setEntryVisible(entry, request.visible);
      applyEntryVisibility(entry, hostWindow);
      scheduleEntryRendererRecovery(entry, hostWindow, request.tabId);
      if (
        focusOnShow &&
        request.visible &&
        !wasVisible &&
        !hasOtherVisibleEntry(hostWindow, request.tabId) &&
        !entry.webContents.isDestroyed()
      ) {
        focusEntryWithoutNotifying(entry);
      }
    });
  }

  return {
    setServerOrigin(value) {
      if (serverOrigin === value) return;
      if (serverOrigin === null) {
        serverOrigin = value;
        serverEntries.set(value, entries);
        return;
      }
      resizingHostIds.clear();
      for (const entry of entries.values()) {
        setEntryVisible(entry, false);
        setDesktopBrowserServerActive(entry.webContents, false);
        applyEntryVisibility(entry, entry.hostWindow);
        if (!entry.hostWindow.isDestroyed())
          entry.hostWindow.contentView.removeChildView(entry.view);
        if (parkingWindow === null || parkingWindow.isDestroyed()) {
          parkingWindow = new BaseWindow({
            show: false,
            focusable: false,
            skipTaskbar: true,
          });
          parkingWindow.excludedFromShownWindowsMenu = true;
        }
        parkingWindow.contentView.addChildView(entry.view);
        for (const popup of entry.popupWindows) {
          if (popup.isDestroyed()) continue;
          popup.webContents.setAudioMuted(true);
          setDesktopBrowserServerActive(popup.webContents, false);
          popup.hide();
        }
      }
      serverOrigin = value;
      entries = serverEntries.get(value) ?? new Map();
      serverEntries.set(value, entries);
      for (const entry of entries.values()) {
        removeParkedView(entry.view);
        if (!entry.hostWindow.isDestroyed())
          entry.hostWindow.contentView.addChildView(entry.view);
        setDesktopBrowserServerActive(entry.webContents, true);
        for (const popup of entry.popupWindows) {
          if (popup.isDestroyed()) continue;
          setDesktopBrowserServerActive(popup.webContents, true);
          popup.webContents.setAudioMuted(false);
          popup.showInactive();
        }
      }
      notifyAutomationTabs();
    },
    createTab(request) {
      if (!isAllowedBrowserUrl(request.url))
        throw new Error("Unsupported browser URL");
      if (
        request.hostWindow.isDestroyed() ||
        request.hostWindow.webContents.isDestroyed()
      ) {
        throw new Error("Desktop window is unavailable");
      }
      const key = browserViewKey(request.hostWindow, request.tabId);
      if (entries.has(key) || coldTabsFor(entries).has(key))
        throw new Error("Native browser tab already exists");
      const entry = createEntry({
        ...request,
        desiredBounds: { x: 0, y: 0, ...request.viewport },
      });
      entry.agentOwned = true;
      applyEntryDesiredBounds(entry, request.hostWindow);
      applyEntryVisibility(entry, request.hostWindow);
      loadBrowserUrl(entry, request.url);
      notifyAutomationTabs();
      pushState(request.hostWindow, request.tabId, entry);
      return nativeTab(request.tabId, entry);
    },
    listTabs({ hostWebContentsId, threadId }) {
      const prefix = `${hostWebContentsId}:`;
      const tabs: DesktopBrowserNativeTab[] = [];
      for (const [key, entry] of entries) {
        if (
          key.startsWith(prefix) &&
          (threadId === null || entry.threadId === threadId) &&
          !entry.webContents.isDestroyed()
        ) {
          tabs.push(nativeTab(key.slice(prefix.length), entry));
        }
      }
      for (const [key, cold] of coldTabsFor(entries)) {
        if (
          key.startsWith(prefix) &&
          (threadId === null || cold.threadId === threadId)
        ) {
          tabs.push({
            ...cold.state,
            threadId: cold.threadId,
            generation: cold.generation,
            presentation: "hidden",
          });
        }
      }
      return tabs;
    },
    closeTab(ref) {
      if (requireColdTab(ref) !== undefined) {
        coldTabsFor(entries).delete(`${ref.hostWebContentsId}:${ref.tabId}`);
        notifyAutomationTabs();
        return;
      }
      const entry = requireNativeEntry(ref);
      destroyEntry(
        entry.hostWindow,
        browserViewKey(entry.hostWindow, ref.tabId),
      );
    },
    session() {
      return ensureHardenedSession();
    },
    async captureTab(request) {
      const entry = requireNativeEntry(request);
      if (
        ![request.maxWidth, request.maxHeight].every(
          (size) => Number.isInteger(size) && size > 0 && size <= 4096,
        ) ||
        !Number.isInteger(request.quality) ||
        request.quality < 1 ||
        request.quality > 100
      ) {
        throw new Error("Invalid browser capture dimensions or quality");
      }
      const image = await withPageOperation(entry, () =>
        captureDesktopBrowserPage(entry.webContents),
      );
      requireNativeEntry(request);
      if (image.isEmpty()) throw new Error("Native browser capture is empty");
      const size = image.getSize();
      const scale = Math.min(
        1,
        request.maxWidth / size.width,
        request.maxHeight / size.height,
      );
      const resized =
        scale < 1
          ? image.resize({
              width: Math.max(1, Math.round(size.width * scale)),
              height: Math.max(1, Math.round(size.height * scale)),
            })
          : image;
      const data = resized.toJPEG(request.quality);
      if (data.byteLength > 8 * 1024 * 1024)
        throw new Error("Native browser capture exceeds the size limit");
      return { data, ...resized.getSize() };
    },
    getAutomationTabs({ hostWebContentsId, threadId }) {
      const prefix = `${hostWebContentsId}:`;
      const tabs: Array<{ tabId: string; webContents: WebContents }> = [];
      for (const [key, entry] of entries) {
        if (
          key.startsWith(prefix) &&
          entry.threadId === threadId &&
          !entry.webContents.isDestroyed()
        ) {
          tabs.push({
            tabId: key.slice(prefix.length),
            webContents: entry.webContents,
          });
        }
      }
      return tabs;
    },
    subscribeAutomationTabs(listener) {
      automationTabListeners.add(listener);
      return () => {
        automationTabListeners.delete(listener);
      };
    },
    setAutomationControlled(webContents, controlled) {
      if (controlled) automationControlled.add(webContents);
      else automationControlled.delete(webContents);
    },
    setTabLeased(ref, leased) {
      if (!leased && requireColdTab(ref) !== undefined) return;
      const entry = requireNativeEntry(ref);
      if (leased) leasedPages.add(entry.webContents);
      else leasedPages.delete(entry.webContents);
    },
    attach({ hostWindow, request }) {
      const key = browserViewKey(hostWindow, request.tabId);
      const cold = coldTabsFor(entries).get(key);
      if (cold !== undefined && cold.threadId !== request.threadId) return;
      if (cold !== undefined && !request.visible) {
        cold.desiredBounds = request.bounds;
        send(hostWindow, BB_DESKTOP_BROWSER_STATE_CHANNEL, cold.state);
        return;
      }
      const existing = warmEntry(key) ?? null;
      if (existing === null && request.existingOnly === true) return;
      if (existing !== null && existing.threadId !== request.threadId) {
        return;
      }
      const wasVisible = existing?.visible ?? false;
      const entry =
        existing ??
        createEntry({
          desiredBounds: request.bounds,
          hostWindow,
          tabId: request.tabId,
          threadId: request.threadId,
        });
      setEntryDesiredBounds({ bounds: request.bounds, entry, hostWindow });
      setEntryVisible(entry, request.visible);
      applyEntryVisibility(entry, hostWindow);
      if (
        request.visible &&
        !wasVisible &&
        !hasOtherVisibleEntry(hostWindow, request.tabId) &&
        !entry.webContents.isDestroyed()
      ) {
        focusEntryWithoutNotifying(entry);
      }
      if (existing === null) {
        loadBrowserUrl(entry, request.url);
        notifyAutomationTabs();
      }
      pushState(hostWindow, request.tabId, entry);
    },
    setThreadDiscarded({ hostWindow, request }) {
      const key = `${hostWindow.webContents.id}:${request.threadId}`;
      if (!request.discarded) {
        discardedThreads.delete(key);
        return;
      }
      discardedThreads.add(key);
      scheduleSweep();
      evictIdleEntries();
    },
    detach({ hostWindow, tabId }) {
      coldTabsFor(entries).delete(browserViewKey(hostWindow, tabId));
      destroyEntry(hostWindow, browserViewKey(hostWindow, tabId));
    },
    focus({ hostWindow, tabId }) {
      withEntry({ hostWindow, tabId }, focusEntryWithoutNotifying);
    },
    async evaluate({ hostWindow, request }) {
      const entry = warmEntry(browserViewKey(hostWindow, request.tabId));
      if (!entry || entry.webContents.isDestroyed()) {
        return { ok: false, error: "Browser tab is not available" };
      }
      if (request.world === "isolated" && pagePreloadPath === null) {
        return { ok: false, error: "Browser page scripts are not available" };
      }
      const source = browserPageEvaluationSource(request);
      try {
        const result: unknown = await withPageOperation(entry, () =>
          request.world === "main"
            ? entry.webContents.executeJavaScript(source)
            : entry.webContents.executeJavaScriptInIsolatedWorld(
                BB_DESKTOP_BROWSER_PAGE_WORLD_ID,
                [{ code: source }],
              ),
        );
        const parsed = bbDesktopBrowserEvaluateResultSchema.safeParse(result);
        return parsed.success
          ? parsed.data
          : { ok: false, error: "Browser page script returned no result" };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },
    navigate({ hostWindow, request }) {
      warmEntry(browserViewKey(hostWindow, request.tabId));
      withEntry({ hostWindow, tabId: request.tabId }, (entry) => {
        resetEntryRendererRecovery(entry);
        applyEntryVisibility(entry, hostWindow);
        loadBrowserUrl(entry, request.url);
      });
    },
    goBack({ hostWindow, tabId }) {
      withEntry({ hostWindow, tabId }, (entry) => {
        if (entry.webContents.navigationHistory.canGoBack()) {
          resetEntryRendererRecovery(entry);
          applyEntryVisibility(entry, hostWindow);
          entry.webContents.navigationHistory.goBack();
        }
      });
    },
    goForward({ hostWindow, tabId }) {
      withEntry({ hostWindow, tabId }, (entry) => {
        if (entry.webContents.navigationHistory.canGoForward()) {
          resetEntryRendererRecovery(entry);
          applyEntryVisibility(entry, hostWindow);
          entry.webContents.navigationHistory.goForward();
        }
      });
    },
    reload({ hostWindow, tabId }) {
      withEntry({ hostWindow, tabId }, (entry) => {
        resetEntryRendererRecovery(entry);
        entry.webContents.reload();
        applyEntryVisibility(entry, hostWindow);
      });
    },
    stop({ hostWindow, tabId }) {
      withEntry({ hostWindow, tabId }, (entry) => {
        entry.webContents.stop();
      });
    },
    setBounds({ hostWindow, request }) {
      const cold = coldTabsFor(entries).get(
        browserViewKey(hostWindow, request.tabId),
      );
      if (cold !== undefined) cold.desiredBounds = request.bounds;
      withEntry({ hostWindow, tabId: request.tabId }, (entry) => {
        setEntryDesiredBounds({ bounds: request.bounds, entry, hostWindow });
      });
    },
    findInPage({ hostWindow, request }) {
      withEntry({ hostWindow, tabId: request.tabId }, (entry) => {
        entry.activeFindRequestId = entry.webContents.findInPage(request.text, {
          forward: request.forward,
          findNext: request.newSession,
        });
      });
    },
    stopFindInPage({ hostWindow, request }) {
      withEntry({ hostWindow, tabId: request.tabId }, (entry) => {
        entry.activeFindRequestId = null;
        entry.webContents.stopFindInPage(request.action);
      });
    },
    setVisible({ hostWindow, request }) {
      setEntryVisibility({ hostWindow, request }, true);
    },
    setVisibleWithoutFocus({ hostWindow, request }) {
      setEntryVisibility({ hostWindow, request }, false);
    },
    beginWindowResize(hostWindow) {
      if (isHostResizing(hostWindow)) {
        return;
      }
      resizingHostIds.add(hostWindow.webContents.id);
      const prefix = `${hostWindow.webContents.id}:`;
      for (const [key, entry] of entries.entries()) {
        if (!key.startsWith(prefix) || entry.webContents.isDestroyed()) {
          continue;
        }
        if (entry.visible) {
          startResizeSnapshot(hostWindow, key.slice(prefix.length), entry);
        }
      }
    },
    endWindowResize(hostWindow) {
      if (!isHostResizing(hostWindow)) {
        return;
      }
      resizingHostIds.delete(hostWindow.webContents.id);
      const prefix = `${hostWindow.webContents.id}:`;
      for (const [key, entry] of entries.entries()) {
        if (!key.startsWith(prefix) || entry.webContents.isDestroyed()) {
          continue;
        }
        if (entry.visible) {
          applyEntryDesiredBounds(entry, hostWindow);
        }
        applyEntryVisibility(entry, hostWindow);
        send(hostWindow, BB_DESKTOP_BROWSER_SNAPSHOT_CHANNEL, {
          tabId: key.slice(prefix.length),
          dataUrl: null,
        });
      }
    },
    prepareWindowReload(hostWindow) {
      resizingHostIds.delete(hostWindow.webContents.id);
      const prefix = `${hostWindow.webContents.id}:`;
      for (const [key, entry] of entries.entries()) {
        if (!key.startsWith(prefix) || entry.webContents.isDestroyed()) {
          continue;
        }
        setEntryVisible(entry, false);
        applyEntryVisibility(entry, hostWindow);
      }
    },
    releaseWindow(hostWebContentsId) {
      resizingHostIds.delete(hostWebContentsId);
      const prefix = `${hostWebContentsId}:`;
      for (const key of [...discardedThreads]) {
        if (key.startsWith(prefix)) discardedThreads.delete(key);
      }
      for (const registry of new Set([entries, ...serverEntries.values()])) {
        for (const key of [...coldTabsFor(registry).keys()]) {
          if (key.startsWith(prefix)) coldTabsFor(registry).delete(key);
        }
        for (const [key, entry] of [...registry]) {
          if (!key.startsWith(prefix)) continue;
          disposeEntry(key, entry);
        }
      }
    },
    destroyAll() {
      if (sweepTimer !== null) clearInterval(sweepTimer);
      sweepTimer = null;
      discardedThreads.clear();
      resizingHostIds.clear();
      for (const popupWindow of [...popupWindows]) {
        if (!popupWindow.isDestroyed()) {
          popupWindow.destroy();
        }
      }
      popupWindows.clear();
      for (const registry of new Set([entries, ...serverEntries.values()])) {
        for (const [key, entry] of [...registry]) disposeEntry(key, entry);
        faviconCaches.delete(registry);
        coldTabs.delete(registry);
      }
      serverEntries.clear();
    },
  };
}
