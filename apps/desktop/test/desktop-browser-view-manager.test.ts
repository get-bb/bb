import type {
  MenuItemConstructorOptions,
  RenderProcessGoneDetails,
  WebContentsView,
} from "electron";
import { app, clipboard, Menu, shell } from "electron";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, sep } from "node:path";
import { runInNewContext } from "node:vm";
import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";
import {
  DESKTOP_BROWSER_BROKER_DESCRIPTOR_FILE,
  desktopBrowserRegistrationSchema,
  desktopBrowserChangedSchema,
} from "@bb/host-daemon-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BbDesktopBrowserViewBounds } from "@bb/desktop-contract";
import { resolveDesktopBrowserAppCommand } from "../src/desktop-browser-shortcuts.js";
import { createDesktopBrowserCdpAdapter } from "../src/desktop-browser-cdp-adapter.js";
import { createDesktopBrowserBroker } from "../src/desktop-browser-broker.js";
import { createDesktopBrowserBrokerClient } from "../src/desktop-browser-broker-client.js";
import { captureDesktopBrowserPage } from "../src/desktop-browser-capture.js";
import { createServerTargetStore } from "../src/server-target.js";
import {
  applyServerMove,
  createServerMoveNoticeStore,
} from "../src/server-moved.js";
import type { DesktopBrowserCdpPage } from "../src/desktop-browser-cdp.js";
import {
  browserPageEvaluationSource,
  createDesktopBrowserViewManager as createProductionDesktopBrowserViewManager,
  type CreateDesktopBrowserViewManagerArgs,
  type DesktopBrowserViewManager,
  type DesktopBrowserHostContentBounds,
  type DesktopBrowserHostContentView,
  type DesktopBrowserHostWebContents,
  type DesktopBrowserHostWebContentsPayload,
  type DesktopBrowserHostWindow,
} from "../src/desktop-browser-view.js";
import {
  BB_DESKTOP_BROWSER_GUEST_MESSAGE_CHANNEL,
  BB_DESKTOP_BROWSER_PAGE_MESSAGE_CHANNEL,
  BB_DESKTOP_BROWSER_PAGE_WORLD_ID,
} from "../src/desktop-browser-ipc.js";

function createDesktopBrowserViewManager(
  args: Partial<CreateDesktopBrowserViewManagerArgs> = {},
): DesktopBrowserViewManager {
  return createProductionDesktopBrowserViewManager({
    dispatchAppCommand: () => undefined,
    focusHostWebContents: () => undefined,
    pagePreloadPath: null,
    resolveAppCommand: () => null,
    ...args,
  });
}

interface FakePreventableEvent {
  defaultPrevented: boolean;
  preventDefault(): void;
}

interface FakeWebContentsEvent {}

interface FakeNavigationEvent extends FakePreventableEvent {
  isMainFrame: boolean;
  url: string;
}

type FakeVoidWebContentsListener = () => void;

type FakeWillFrameNavigateListener = (event: FakeNavigationEvent) => void;

type FakeWillRedirectListener = (
  event: FakeNavigationEvent,
  url: string,
  isInPlace: boolean,
  isMainFrame: boolean,
) => void;

type FakeDidNavigateListener = (
  event: FakeWebContentsEvent,
  url: string,
) => void;

type FakeDidNavigateInPageListener = (
  event: FakeWebContentsEvent,
  url: string,
  isMainFrame: boolean,
) => void;

type FakePageTitleUpdatedListener = (
  event: FakePreventableEvent,
  title: string,
) => void;

type FakeDidFailLoadListener = (
  event: FakeWebContentsEvent,
  errorCode: number,
  errorDescription: string,
  validatedURL: string,
  isMainFrame: boolean,
) => void;

interface FakeContextMenuParams {
  linkURL: string;
  pageURL: string;
  srcURL: string;
  isEditable: boolean;
  misspelledWord: string;
  dictionarySuggestions: string[];
  mediaType: "image" | "none";
  hasImageContents: boolean;
  selectionText: string;
  x: number;
  y: number;
  editFlags: {
    canCopy: boolean;
    canCut: boolean;
    canPaste: boolean;
    canRedo: boolean;
    canSelectAll: boolean;
    canUndo: boolean;
  };
}

type FakeContextMenuListener = (
  event: FakeWebContentsEvent,
  params: FakeContextMenuParams,
) => void;

interface FakeInput {
  alt: boolean;
  control: boolean;
  isAutoRepeat: boolean;
  isComposing: boolean;
  key: string;
  meta: boolean;
  shift: boolean;
  type: string;
}

type FakeBeforeInputListener = (
  event: FakePreventableEvent,
  input: FakeInput,
) => void;

type FakeRenderProcessGoneDetails = Pick<
  RenderProcessGoneDetails,
  "exitCode" | "reason"
>;

type FakeRenderProcessGoneListener = (
  event: FakeWebContentsEvent,
  details: FakeRenderProcessGoneDetails,
) => void;

interface FakeFoundInPageResult {
  activeMatchOrdinal: number;
  finalUpdate: boolean;
  matches: number;
  requestId: number;
  selectionArea: { height: number; width: number; x: number; y: number };
}

type FakeFoundInPageListener = (
  event: FakeWebContentsEvent,
  result: FakeFoundInPageResult,
) => void;

interface FakeFindInPageCall {
  options: { findNext: boolean; forward: boolean };
  text: string;
}

interface FakeWebContentsEventMap {
  destroyed: FakeVoidWebContentsListener;
  focus: FakeVoidWebContentsListener;
  "before-input-event": FakeBeforeInputListener;
  "will-frame-navigate": FakeWillFrameNavigateListener;
  "will-redirect": FakeWillRedirectListener;
  "did-start-loading": FakeVoidWebContentsListener;
  "did-stop-loading": FakeVoidWebContentsListener;
  "did-finish-load": FakeVoidWebContentsListener;
  "media-started-playing": FakeVoidWebContentsListener;
  "did-navigate": FakeDidNavigateListener;
  "did-navigate-in-page": FakeDidNavigateInPageListener;
  "did-start-navigation": (event: {
    url: string;
    isMainFrame: boolean;
  }) => void;
  "did-redirect-navigation": (event: {
    url: string;
    isMainFrame: boolean;
  }) => void;
  "page-favicon-updated": (
    event: FakeWebContentsEvent,
    favicons: string[],
  ) => void;
  "page-title-updated": FakePageTitleUpdatedListener;
  "did-fail-load": FakeDidFailLoadListener;
  "context-menu": FakeContextMenuListener;
  "render-process-gone": FakeRenderProcessGoneListener;
  "found-in-page": FakeFoundInPageListener;
  "input-event": (event: FakeWebContentsEvent, input: { type: string }) => void;
  "before-mouse-event": (
    event: FakeWebContentsEvent,
    input: { type: string },
  ) => void;
}

interface FakeDebuggerEventMap {
  detach: () => void;
  message: (
    event: FakeWebContentsEvent,
    method: string,
    params: unknown,
    sessionId: string,
  ) => void;
}

interface FakeSessionEvent {
  preventDefault(): void;
}

type FakeSessionListener = (
  event: FakeSessionEvent,
  item: { once(event: "done", listener: () => void): void },
  contents: object | undefined,
) => void;

type FakePermissionRequestHandler = (
  webContents: unknown,
  permission: string,
  callback: (granted: boolean) => void,
  details?: {
    requestingUrl: string;
    isMainFrame: boolean;
    mediaTypes?: string[];
  },
) => void;

type FakePermissionCheckHandler = (
  webContents: unknown,
  permission: string,
  requestingOrigin?: string,
  details?: { isMainFrame: boolean; mediaType: string },
) => boolean;

interface FakeWindowOpenDetails {
  disposition: "foreground-tab" | "new-window";
  features: string;
  frameName: string;
  url: string;
}

interface FakeBrowserWindowOptions {
  alwaysOnTop?: boolean;
  center?: boolean;
  frame?: boolean;
  height?: number;
  show?: boolean;
  title?: string;
  transparent?: boolean;
  width?: number;
  webContents?: FakePopupWebContents;
  x?: number;
  y?: number;
  webPreferences?: {
    allowRunningInsecureContent?: boolean;
    contextIsolation?: boolean;
    nodeIntegration?: boolean;
    partition?: string;
    sandbox?: boolean;
    webSecurity?: boolean;
  };
}

interface FakePopupWebContents {
  audioMuted: boolean;
  getBackgroundThrottling(): boolean;
  emitWindowOpen(
    url: string,
    details?: Partial<Omit<FakeWindowOpenDetails, "url">>,
  ): FakeWindowOpenDecision;
}

interface FakeWindowOpenDecision {
  action: "allow" | "deny";
  createWindow?: (options: FakeBrowserWindowOptions) => FakePopupWebContents;
}

type FakeWindowOpenHandler = (
  details: FakeWindowOpenDetails,
) => FakeWindowOpenDecision;

const electronMock = vi.hoisted(() => {
  interface FakeNativeImage {
    isEmpty(): boolean;
    toJPEG(quality: number): Buffer;
    getSize(): { width: number; height: number };
    resize(size: { width: number; height: number }): FakeNativeImage;
  }

  interface FakeDidFailLoadArgs {
    errorCode: number;
    errorDescription: string;
    isMainFrame: boolean;
    validatedURL: string;
  }

  type FakeWebContentsListeners = {
    [TEventName in keyof FakeWebContentsEventMap]: Array<
      FakeWebContentsEventMap[TEventName]
    >;
  };

  class FakePreventableEventImpl implements FakePreventableEvent {
    public defaultPrevented = false;

    preventDefault(): void {
      this.defaultPrevented = true;
    }
  }

  class FakeNavigationEventImpl
    extends FakePreventableEventImpl
    implements FakeNavigationEvent
  {
    public readonly isMainFrame: boolean;
    public readonly url: string;

    constructor(args: { isMainFrame: boolean; url: string }) {
      super();
      this.isMainFrame = args.isMainFrame;
      this.url = args.url;
    }
  }

  const fakeWebContentsEvent: FakeWebContentsEvent = {};

  const fakeCapturedImage: FakeNativeImage = {
    isEmpty: () => false,
    toJPEG: () => Buffer.from("jpeg-bytes"),
    getSize: () => ({ width: 1280, height: 720 }),
    resize: (size) => ({ ...fakeCapturedImage, getSize: () => size }),
  };

  class FakeDebugger {
    private attached = false;
    private readonly listeners: {
      [TEventName in keyof FakeDebuggerEventMap]: Array<
        FakeDebuggerEventMap[TEventName]
      >;
    } = { detach: [], message: [] };
    public readonly attachCalls: string[] = [];
    public detachCalls = 0;
    public sendCommand = vi
      .fn<
        (
          method: string,
          params: Parameters<DesktopBrowserCdpPage["send"]>[1],
          sessionId?: string,
        ) => Promise<unknown>
      >()
      .mockResolvedValue({});

    isAttached(): boolean {
      return this.attached;
    }

    attach(protocolVersion: string): void {
      this.attachCalls.push(protocolVersion);
      this.attached = true;
    }

    detach(): void {
      this.detachCalls += 1;
      this.attached = false;
      for (const listener of [...this.listeners.detach]) listener();
    }

    on<TEventName extends keyof FakeDebuggerEventMap>(
      event: TEventName,
      listener: FakeDebuggerEventMap[TEventName],
    ): void {
      this.listeners[event].push(listener);
    }

    off<TEventName extends keyof FakeDebuggerEventMap>(
      event: TEventName,
      listener: FakeDebuggerEventMap[TEventName],
    ): void {
      const index = this.listeners[event].indexOf(listener);
      if (index !== -1) this.listeners[event].splice(index, 1);
    }

    emitMessage(method: string, params: unknown, sessionId: string): void {
      for (const listener of [...this.listeners.message]) {
        listener(fakeWebContentsEvent, method, params, sessionId);
      }
    }
  }

  class FakeWebContents {
    public readonly debugger = new FakeDebugger();
    public readonly downloadURL = vi.fn<(url: string) => void>();
    public readonly replaceMisspelling = vi.fn<(text: string) => void>();
    public readonly session = { addWordToSpellCheckerDictionary: vi.fn() };
    public readonly copyImageAt = vi.fn<(x: number, y: number) => void>();
    emitContextMenu(params: FakeContextMenuParams): void {
      for (const listener of this.listeners["context-menu"])
        listener({}, params);
    }
    public audioMuted = false;
    public readonly mainFrame = {
      framesInSubtree: [
        {
          detached: false,
          executeJavaScript: vi
            .fn<(code: string) => Promise<unknown>>()
            .mockResolvedValue(null),
        },
        {
          detached: false,
          executeJavaScript: vi
            .fn<(code: string) => Promise<unknown>>()
            .mockResolvedValue(null),
        },
      ],
    };

    setAudioMuted(muted: boolean): void {
      this.audioMuted = muted;
    }

    emitMediaStartedPlaying(): void {
      for (const listener of this.listeners["media-started-playing"])
        listener();
    }
    private backgroundThrottling = true;
    getBackgroundThrottling(): boolean {
      return this.backgroundThrottling;
    }
    setBackgroundThrottling(value: boolean): void {
      this.backgroundThrottling = value;
    }
    public canGoBackResult = false;
    public canGoForwardResult = false;
    public destroyed = false;
    public focusCalls = 0;
    public nativelyFocused = false;
    public readonly goBackCalls: string[] = [];
    public readonly goForwardCalls: string[] = [];
    public readonly id: number;
    public readonly loadURLCalls: string[] = [];
    public readonly findInPageCalls: FakeFindInPageCall[] = [];
    public readonly stopFindInPageCalls: string[] = [];
    public reloadCalls = 0;
    public readonly pendingCaptureResolvers: Array<
      (image: FakeNativeImage) => void
    > = [];
    private readonly listeners: FakeWebContentsListeners = {
      destroyed: [],
      focus: [],
      "before-input-event": [],
      "will-frame-navigate": [],
      "will-redirect": [],
      "did-start-loading": [],
      "did-stop-loading": [],
      "did-finish-load": [],
      "media-started-playing": [],
      "did-navigate": [],
      "did-navigate-in-page": [],
      "did-start-navigation": [],
      "did-redirect-navigation": [],
      "page-favicon-updated": [],
      "page-title-updated": [],
      "did-fail-load": [],
      "context-menu": [],
      "render-process-gone": [],
      "found-in-page": [],
      "input-event": [],
      "before-mouse-event": [],
    };
    private title = "";
    private url = "";
    private windowOpenHandler: FakeWindowOpenHandler | null = null;

    constructor(id: number) {
      this.id = id;
    }

    public historyCommitted = true;

    public readonly navigationHistory = {
      getAllEntries: () =>
        this.historyCommitted
          ? [{ url: this.getURL(), title: this.getTitle() }]
          : [],
      getActiveIndex: () => 0,
      length: () => 1,
      restore: vi.fn(
        ({ entries, index }: { entries: { url: string }[]; index: number }) => {
          const entry = entries[index];
          if (entry === undefined) throw new Error("Invalid index.");
          return this.loadURL(entry.url);
        },
      ),
      canGoBack: (): boolean => this.canGoBackResult,
      canGoForward: (): boolean => this.canGoForwardResult,
      goBack: (): void => {
        this.goBackCalls.push("goBack");
      },
      goForward: (): void => {
        this.goForwardCalls.push("goForward");
      },
    };

    capturePage(): Promise<FakeNativeImage> {
      return new Promise((resolve) => {
        this.pendingCaptureResolvers.push(resolve);
      });
    }

    close(): void {
      if (this.destroyed) return;
      this.destroyed = true;
      for (const listener of this.listeners.destroyed) listener();
    }

    focus(): void {
      this.focusCalls += 1;
      this.emitFocus();
    }

    isFocused(): boolean {
      return this.nativelyFocused;
    }

    findInPage(
      text: string,
      options: { findNext: boolean; forward: boolean },
    ): number {
      this.findInPageCalls.push({ text, options });
      return this.findInPageCalls.length;
    }

    stopFindInPage(action: string): void {
      this.stopFindInPageCalls.push(action);
    }

    emitFoundInPage(result: FakeFoundInPageResult): void {
      for (const listener of this.listeners["found-in-page"]) {
        listener(fakeWebContentsEvent, result);
      }
    }

    getTitle(): string {
      return this.title;
    }

    getURL(): string {
      return this.url;
    }

    isDestroyed(): boolean {
      return this.destroyed;
    }

    isLoadingMainFrame(): boolean {
      return false;
    }

    loadURL(url: string): Promise<void> {
      this.url = url;
      this.loadURLCalls.push(url);
      return Promise.resolve();
    }

    on<TEventName extends keyof FakeWebContentsEventMap>(
      eventName: TEventName,
      listener: FakeWebContentsEventMap[TEventName],
    ): void {
      this.listeners[eventName].push(listener);
    }

    off<TEventName extends keyof FakeWebContentsEventMap>(
      eventName: TEventName,
      listener: FakeWebContentsEventMap[TEventName],
    ): void {
      const index = this.listeners[eventName].indexOf(listener);
      if (index !== -1) this.listeners[eventName].splice(index, 1);
    }

    emitDidStartNavigation(url = this.url, isMainFrame = true): void {
      for (const listener of this.listeners["did-start-navigation"])
        listener({ url, isMainFrame });
    }

    emitDidRedirectNavigation(url: string, isMainFrame = true): void {
      for (const listener of this.listeners["did-redirect-navigation"])
        listener({ url, isMainFrame });
    }

    emitDidStartLoading(): void {
      for (const listener of this.listeners["did-start-loading"]) listener();
    }

    emitInputEvent(type: string): void {
      for (const listener of this.listeners["input-event"]) {
        listener(fakeWebContentsEvent, { type });
      }
    }

    emitBeforeMouseEvent(type: string): void {
      for (const listener of this.listeners["before-mouse-event"]) {
        listener(fakeWebContentsEvent, { type });
      }
    }

    listenerCount(event: keyof FakeWebContentsEventMap): number {
      return this.listeners[event].length;
    }

    emitDidStopLoading(): void {
      for (const listener of this.listeners["did-stop-loading"]) listener();
    }

    reload(): void {
      this.reloadCalls += 1;
    }

    setWindowOpenHandler(handler: FakeWindowOpenHandler): void {
      this.windowOpenHandler = handler;
    }

    stop(): void {}

    public readonly executeJavaScriptCalls: string[] = [];
    public readonly isolatedWorldCalls: Array<{
      code: string;
      worldId: number;
    }> = [];
    public executeJavaScriptResult: unknown = { ok: true, value: null };
    private readonly ipcListeners = new Map<
      string,
      Array<(event: FakeWebContentsEvent, payload: unknown) => void>
    >();
    public readonly ipc = {
      on: (
        channel: string,
        listener: (event: FakeWebContentsEvent, payload: unknown) => void,
      ): void => {
        this.ipcListeners.set(channel, [
          ...(this.ipcListeners.get(channel) ?? []),
          listener,
        ]);
      },
    };

    emitIpc(channel: string, payload: unknown): void {
      for (const listener of this.ipcListeners.get(channel) ?? []) {
        listener(fakeWebContentsEvent, payload);
      }
    }

    executeJavaScript(code: string): Promise<unknown> {
      this.executeJavaScriptCalls.push(code);
      return Promise.resolve(this.executeJavaScriptResult);
    }

    executeJavaScriptInIsolatedWorld(
      worldId: number,
      scripts: Array<{ code: string }>,
    ): Promise<unknown> {
      for (const script of scripts) {
        this.isolatedWorldCalls.push({ code: script.code, worldId });
      }
      return Promise.resolve(this.executeJavaScriptResult);
    }

    emitDidFailLoad(args: FakeDidFailLoadArgs): void {
      for (const listener of this.listeners["did-fail-load"]) {
        listener(
          fakeWebContentsEvent,
          args.errorCode,
          args.errorDescription,
          args.validatedURL,
          args.isMainFrame,
        );
      }
    }

    emitFocus(): void {
      for (const listener of this.listeners.focus) listener();
    }

    emitRenderProcessGone(details: FakeRenderProcessGoneDetails): void {
      for (const listener of this.listeners["render-process-gone"]) {
        listener(fakeWebContentsEvent, details);
      }
    }

    emitDidFinishLoad(): void {
      for (const listener of this.listeners["did-finish-load"]) {
        listener();
      }
    }

    emitBeforeInput(
      input: Partial<FakeInput> & Pick<FakeInput, "key">,
    ): boolean {
      const event = new FakePreventableEventImpl();
      const resolvedInput: FakeInput = {
        alt: false,
        control: false,
        isAutoRepeat: false,
        isComposing: false,
        meta: false,
        shift: false,
        type: "keyDown",
        ...input,
      };
      for (const listener of this.listeners["before-input-event"]) {
        listener(event, resolvedInput);
      }
      return event.defaultPrevented;
    }

    emitDidNavigate(url: string): void {
      this.url = url;
      for (const listener of this.listeners["did-navigate"]) {
        listener(fakeWebContentsEvent, url);
      }
    }

    emitDidNavigateInPage(url: string): void {
      this.url = url;
      for (const listener of this.listeners["did-navigate-in-page"]) {
        listener(fakeWebContentsEvent, url, true);
      }
    }

    emitPageFaviconUpdated(favicons: string[]): void {
      for (const listener of this.listeners["page-favicon-updated"]) {
        listener(fakeWebContentsEvent, favicons);
      }
    }

    emitPageTitleUpdated(title: string): boolean {
      this.title = title;
      const event = new FakePreventableEventImpl();
      for (const listener of this.listeners["page-title-updated"]) {
        listener(event, title);
      }
      return event.defaultPrevented;
    }

    emitWillFrameNavigate(url: string, isMainFrame: boolean): boolean {
      const event = new FakeNavigationEventImpl({ isMainFrame, url });
      for (const listener of this.listeners["will-frame-navigate"]) {
        listener(event);
      }
      return event.defaultPrevented;
    }

    emitWillRedirect(url: string, isMainFrame: boolean): boolean {
      const event = new FakeNavigationEventImpl({ isMainFrame, url });
      for (const listener of this.listeners["will-redirect"]) {
        listener(event, url, false, isMainFrame);
      }
      return event.defaultPrevented;
    }

    emitWindowOpen(
      url: string,
      details: Partial<Omit<FakeWindowOpenDetails, "url">> = {},
    ): FakeWindowOpenDecision {
      if (this.windowOpenHandler === null) {
        throw new Error("Expected a window open handler to be registered.");
      }
      return this.windowOpenHandler({
        disposition: "foreground-tab",
        features: "",
        frameName: "",
        ...details,
        url,
      });
    }
  }

  let nextWebContentsId = 1;

  class FakeWebContentsView {
    public readonly boundsCalls: BbDesktopBrowserViewBounds[] = [];
    public readonly webContents: FakeWebContents;
    public visible = false;

    constructor(
      public readonly options: {
        webContents?: FakeWebContents;
        webPreferences: {
          partition: string;
          preload?: string;
          backgroundThrottling?: boolean;
        };
      },
    ) {
      this.webContents =
        options.webContents ?? new FakeWebContents(nextWebContentsId);
      this.webContents.setBackgroundThrottling(
        options.webPreferences.backgroundThrottling ?? true,
      );
      nextWebContentsId += 1;
    }

    setBounds(bounds: BbDesktopBrowserViewBounds): void {
      this.boundsCalls.push(bounds);
    }

    setVisible(visible: boolean): void {
      this.visible = visible;
    }
  }

  class FakeBrowserWindow {
    public readonly options: FakeBrowserWindowOptions;
    public readonly webContents: FakePopupWebContents;
    public closeCalls = 0;
    public destroyCalls = 0;
    public visible = true;
    public readonly loadURLCalls: string[] = [];
    public readonly titleCalls: string[] = [];
    private closedListener: (() => void) | null = null;
    private destroyed = false;

    constructor(options: FakeBrowserWindowOptions) {
      this.options = options;
      if (options.webContents === undefined) {
        this.webContents = new FakeWebContents(nextWebContentsId);
        nextWebContentsId += 1;
      } else {
        this.webContents = options.webContents;
      }
    }

    close(): void {
      this.closeCalls += 1;
    }

    destroy(): void {
      this.destroyCalls += 1;
      this.destroyed = true;
      this.closedListener?.();
    }

    isDestroyed(): boolean {
      return this.destroyed;
    }

    hide(): void {
      this.visible = false;
    }

    showInactive(): void {
      this.visible = true;
    }

    loadURL(url: string): Promise<void> {
      this.loadURLCalls.push(url);
      return Promise.resolve();
    }

    once(_eventName: "closed", listener: () => void): void {
      this.closedListener = listener;
    }

    setTitle(title: string): void {
      this.titleCalls.push(title);
    }
  }

  class FakeSession {
    public readonly willDownloadListeners: FakeSessionListener[] = [];
    public permissionCheckHandler: FakePermissionCheckHandler | null = null;
    public permissionRequestHandler: FakePermissionRequestHandler | null = null;
    on(eventName: "will-download", listener: FakeSessionListener): void {
      this.willDownloadListeners.push(listener);
    }

    setPermissionCheckHandler(handler: FakePermissionCheckHandler): void {
      this.permissionCheckHandler = handler;
    }

    setPermissionRequestHandler(handler: FakePermissionRequestHandler): void {
      this.permissionRequestHandler = handler;
    }
  }

  class FakeBaseWindow {
    public readonly contentView = {
      children: new Array<WebContentsView>(),
      addChildView(view: WebContentsView): void {
        this.children.push(view);
      },
      removeChildView(view: WebContentsView): void {
        const index = this.children.indexOf(view);
        if (index !== -1) this.children.splice(index, 1);
      },
    };
    public excludedFromShownWindowsMenu = false;
    private destroyed = false;

    constructor(
      public readonly options: {
        show: boolean;
        focusable: boolean;
        skipTaskbar: boolean;
      },
    ) {}

    isDestroyed(): boolean {
      return this.destroyed;
    }

    destroy(): void {
      this.destroyed = true;
    }
  }

  const fakeSessions: FakeSession[] = [];
  const fakeViews: FakeWebContentsView[] = [];
  const fakeWindows: FakeBrowserWindow[] = [];
  const fakeParkingWindows: FakeBaseWindow[] = [];

  return {
    showMessageBox: vi.fn(),
    askForMediaAccess: vi.fn(),
    fakeCapturedImage,
    fakeSessions,
    fakeViews,
    fakeWindows,
    fakeParkingWindows,
    BaseWindow: class extends FakeBaseWindow {
      constructor(options: {
        show: boolean;
        focusable: boolean;
        skipTaskbar: boolean;
      }) {
        super(options);
        fakeParkingWindows.push(this);
      }
    },
    createFakeWebContents() {
      const contents = new FakeWebContents(nextWebContentsId);
      nextWebContentsId += 1;
      return contents;
    },
    FakeBrowserWindow: class extends FakeBrowserWindow {
      constructor(options: FakeBrowserWindowOptions) {
        super(options);
        fakeWindows.push(this);
      }
    },
    FakeWebContentsView: class extends FakeWebContentsView {
      constructor(options: {
        webPreferences: { partition: string; preload?: string };
      }) {
        super(options);
        fakeViews.push(this);
      }
    },
    session: {
      fromPartition() {
        const fakeSession = new FakeSession();
        fakeSessions.push(fakeSession);
        return fakeSession;
      },
    },
  };
});

vi.mock("electron", () => ({
  app: { getPath: vi.fn() },
  clipboard: { writeText: vi.fn() },
  shell: { openExternal: vi.fn() },
  Menu: {
    buildFromTemplate: vi.fn<
      (template: MenuItemConstructorOptions[]) => { popup(): void }
    >(() => ({ popup() {} })),
  },
  BaseWindow: electronMock.BaseWindow,
  BrowserWindow: electronMock.FakeBrowserWindow,
  WebContentsView: electronMock.FakeWebContentsView,
  session: electronMock.session,
  dialog: { showMessageBox: electronMock.showMessageBox },
  systemPreferences: { askForMediaAccess: electronMock.askForMediaAccess },
  nativeImage: { createFromBuffer: () => electronMock.fakeCapturedImage },
}));

interface FakeHostWindowArgs {
  contentBounds: DesktopBrowserHostContentBounds;
  webContentsId: number;
}

class FakeHostWebContents implements DesktopBrowserHostWebContents {
  public destroyed = false;
  public readonly sentPayloads: DesktopBrowserHostWebContentsPayload[] = [];
  public readonly sentChannels: string[] = [];
  public readonly id: number;

  constructor(id: number) {
    this.id = id;
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }

  send(channel: string, payload: DesktopBrowserHostWebContentsPayload): void {
    this.sentChannels.push(channel);
    this.sentPayloads.push(payload);
  }
}

class FakeContentView implements DesktopBrowserHostContentView {
  public readonly addedViews: WebContentsView[] = [];
  public readonly removedViews: WebContentsView[] = [];

  addChildView(view: WebContentsView): void {
    this.addedViews.push(view);
  }

  removeChildView(view: WebContentsView): void {
    this.removedViews.push(view);
  }
}

class FakeHostWindow implements DesktopBrowserHostWindow {
  public contentBounds: DesktopBrowserHostContentBounds;
  public destroyed = false;
  public readonly contentView = new FakeContentView();
  public readonly webContents: FakeHostWebContents;

  constructor({ contentBounds, webContentsId }: FakeHostWindowArgs) {
    this.contentBounds = contentBounds;
    this.webContents = new FakeHostWebContents(webContentsId);
  }

  public focused = true;
  private readonly focusListeners: Array<() => void> = [];

  getContentBounds(): DesktopBrowserHostContentBounds {
    return this.contentBounds;
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }

  isFocused(): boolean {
    return this.focused;
  }

  once(_event: "focus", listener: () => void): void {
    this.focusListeners.push(listener);
  }

  emitFocus(): void {
    this.focused = true;
    for (const listener of this.focusListeners.splice(0)) listener();
  }
}

beforeEach(() => {
  vi.useRealTimers();
  vi.mocked(Menu.buildFromTemplate).mockClear();
  electronMock.showMessageBox.mockReset().mockResolvedValue({ response: 1 });
  electronMock.askForMediaAccess.mockReset().mockResolvedValue(true);
  electronMock.fakeSessions.length = 0;
  electronMock.fakeViews.length = 0;
  electronMock.fakeWindows.length = 0;
  electronMock.fakeParkingWindows.length = 0;
});

async function settlePendingCaptures(
  view: (typeof electronMock.fakeViews)[number],
): Promise<void> {
  for (const resolve of view.webContents.pendingCaptureResolvers.splice(0)) {
    resolve(electronMock.fakeCapturedImage);
  }
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function snapshotPushesOf(
  hostWindow: FakeHostWindow,
): Array<{ tabId: string; dataUrl: string | null }> {
  const pushes: Array<{ tabId: string; dataUrl: string | null }> = [];
  for (const payload of hostWindow.webContents.sentPayloads) {
    if ("dataUrl" in payload) {
      pushes.push(payload);
    }
  }
  return pushes;
}

function findResultPushesOf(
  hostWindow: FakeHostWindow,
): Array<{ tabId: string; requestId: number }> {
  const pushes: Array<{ tabId: string; requestId: number }> = [];
  for (const payload of hostWindow.webContents.sentPayloads) {
    if ("requestId" in payload) {
      pushes.push(payload);
    }
  }
  return pushes;
}

interface AttachBrowserTabArgs {
  hostWindow: FakeHostWindow;
  manager: DesktopBrowserViewManager;
  tabId: string;
  threadId?: string;
  url: string;
}

function attachBrowserTab(args: AttachBrowserTabArgs): void {
  args.manager.attach({
    hostWindow: args.hostWindow,
    request: {
      threadId: args.threadId ?? "thread-1",
      tabId: args.tabId,
      url: args.url,
      bounds: { x: 100, y: 50, width: 500, height: 350 },
      visible: true,
    },
  });
}

function requireFakeView(
  index: number,
): (typeof electronMock.fakeViews)[number] {
  const view = electronMock.fakeViews[index];
  expect(view).toBeDefined();
  if (view === undefined) {
    throw new Error("Expected the browser view to be created.");
  }
  return view;
}

describe("browser page scripts", () => {
  it("awaits JSON values and binds the isolated bridge to the request channel", async () => {
    const posted: Array<{ channel: string; data: unknown }> = [];
    const isolated = await runInNewContext(
      browserPageEvaluationSource({
        tabId: "browser:a",
        world: "isolated",
        channel: "agent-annotations",
        expression:
          "(bb.postMessage({ step: 1 }), Promise.resolve({ title: 'ok', skipped: undefined })) // trailing comment",
      }),
      {
        __bbBrowserPage: {
          postMessage: (channel: string, data: unknown) => {
            posted.push({ channel, data });
          },
        },
      },
    );
    expect(isolated).toEqual({ ok: true, value: { title: "ok" } });
    expect(posted).toEqual([
      { channel: "agent-annotations", data: { step: 1 } },
    ]);

    const main = await runInNewContext(
      browserPageEvaluationSource({
        tabId: "browser:a",
        world: "main",
        channel: "agent-annotations",
        expression: "bb === null ? missingPageValue.read : 1",
      }),
      {},
    );
    expect(main.ok).toBe(false);
    expect(String(main.error)).toContain("missingPageValue is not defined");
  });

  it("routes evaluation to the requested world and rejects malformed results", async () => {
    const manager = createDesktopBrowserViewManager({
      pagePreloadPath: "/app/dist/browser-page-preload.cjs",
    });
    const hostWindow = new FakeHostWindow({
      contentBounds: { width: 700, height: 450 },
      webContentsId: 91,
    });
    attachBrowserTab({
      manager,
      hostWindow,
      tabId: "browser:a",
      url: "https://example.com/",
    });
    const view = requireFakeView(0);
    expect(view.options.webPreferences.preload).toBe(
      "/app/dist/browser-page-preload.cjs",
    );

    view.webContents.executeJavaScriptResult = { ok: true, value: 3 };
    await expect(
      manager.evaluate({
        hostWindow,
        request: {
          tabId: "browser:a",
          expression: "1 + 2",
          world: "main",
          channel: "agent-annotations",
        },
      }),
    ).resolves.toEqual({ ok: true, value: 3 });
    expect(view.webContents.executeJavaScriptCalls).toHaveLength(1);
    expect(view.webContents.isolatedWorldCalls).toEqual([]);

    view.webContents.executeJavaScriptResult = undefined;
    await expect(
      manager.evaluate({
        hostWindow,
        request: {
          tabId: "browser:a",
          expression: "document.title",
          world: "isolated",
          channel: "agent-annotations",
        },
      }),
    ).resolves.toEqual({
      ok: false,
      error: "Browser page script returned no result",
    });
    expect(
      view.webContents.isolatedWorldCalls.map((call) => call.worldId),
    ).toEqual([BB_DESKTOP_BROWSER_PAGE_WORLD_ID]);

    await expect(
      manager.evaluate({
        hostWindow,
        request: {
          tabId: "browser:missing",
          expression: "1",
          world: "main",
          channel: "agent-annotations",
        },
      }),
    ).resolves.toEqual({ ok: false, error: "Browser tab is not available" });
  });

  it("forwards only well-formed guest messages to the owning host window", () => {
    const manager = createDesktopBrowserViewManager({
      pagePreloadPath: "/app/dist/browser-page-preload.cjs",
    });
    const hostWindow = new FakeHostWindow({
      contentBounds: { width: 700, height: 450 },
      webContentsId: 92,
    });
    attachBrowserTab({
      manager,
      hostWindow,
      tabId: "browser:a",
      url: "https://example.com/",
    });
    const view = requireFakeView(0);

    view.webContents.emitIpc(BB_DESKTOP_BROWSER_GUEST_MESSAGE_CHANNEL, {
      channel: "agent-annotations",
      data: { type: "state", active: true },
    });
    view.webContents.emitIpc(BB_DESKTOP_BROWSER_GUEST_MESSAGE_CHANNEL, {
      channel: "",
      data: 1,
    });
    view.webContents.emitIpc(BB_DESKTOP_BROWSER_GUEST_MESSAGE_CHANNEL, {
      channel: "agent-annotations",
      data: { text: "a".repeat(1_000_001) },
    });

    const pushes = hostWindow.webContents.sentChannels.flatMap(
      (channel, index) =>
        channel === BB_DESKTOP_BROWSER_PAGE_MESSAGE_CHANNEL
          ? [hostWindow.webContents.sentPayloads[index]]
          : [],
    );
    expect(pushes).toEqual([
      {
        tabId: "browser:a",
        channel: "agent-annotations",
        data: { type: "state", active: true },
      },
    ]);
  });

  it("keeps isolated page scripts unavailable without the page preload", async () => {
    const manager = createDesktopBrowserViewManager();
    const hostWindow = new FakeHostWindow({
      contentBounds: { width: 700, height: 450 },
      webContentsId: 93,
    });
    attachBrowserTab({
      manager,
      hostWindow,
      tabId: "browser:a",
      url: "https://example.com/",
    });
    const view = requireFakeView(0);
    expect(view.options.webPreferences.preload).toBeUndefined();
    await expect(
      manager.evaluate({
        hostWindow,
        request: {
          tabId: "browser:a",
          expression: "1",
          world: "isolated",
          channel: "agent-annotations",
        },
      }),
    ).resolves.toEqual({
      ok: false,
      error: "Browser page scripts are not available",
    });
    expect(view.webContents.isolatedWorldCalls).toEqual([]);
  });
});

function createRendererRecoveryFixture(
  webContentsId: number,
  threadId = "thread-1",
) {
  const manager = createDesktopBrowserViewManager({
    partition: "persist:test",
  });
  const hostWindow = new FakeHostWindow({
    contentBounds: { width: 700, height: 450 },
    webContentsId,
  });
  attachBrowserTab({
    manager,
    hostWindow,
    threadId,
    tabId: "browser:a",
    url: "https://example.com/original",
  });
  return { manager, hostWindow, view: requireFakeView(0) };
}

function openTabPushesOf(hostWindow: FakeHostWindow): string[] {
  const pushes: string[] = [];
  for (const payload of hostWindow.webContents.sentPayloads) {
    if ("url" in payload && !("tabId" in payload)) {
      pushes.push(payload.url);
    }
  }
  return pushes;
}

function scopedOpenTabPushesOf(
  hostWindow: FakeHostWindow,
): Array<{ tabId: string; url: string }> {
  const pushes: Array<{ tabId: string; url: string }> = [];
  for (const payload of hostWindow.webContents.sentPayloads) {
    if ("url" in payload && "tabId" in payload && !("title" in payload)) {
      pushes.push(payload);
    }
  }
  return pushes;
}

function createCdpAdapterFixture() {
  const fixture = createRendererRecoveryFixture(91);
  const createTab = vi.fn(async () => "browser:a");
  const activateTab = vi.fn(async () => undefined);
  const closeTab = vi.fn(async () => undefined);
  const adapter = createDesktopBrowserCdpAdapter({
    manager: fixture.manager,
    createTab,
    activateTab,
    closeTab,
  });
  const scope = { hostWebContentsId: 91, threadId: "thread-1" };
  const page = adapter.listTabs(scope)[0];
  if (page === undefined) throw new Error("Expected a native CDP page");
  return { ...fixture, adapter, scope, page, createTab, activateTab, closeTab };
}

describe("DesktopBrowserCdpAdapter", () => {
  it("selects distinct download paths only during active desktop automation", async () => {
    const { manager, page, view, scope } = createCdpAdapterFixture();
    const root = await mkdtemp(join(tmpdir(), "bb-download-"));
    vi.mocked(app.getPath).mockReturnValue(root);
    const download = () => {
      const item = {
        once: vi.fn(),
        getFilename: () => "notes.csv",
        setSavePath: vi.fn<(path: string) => void>(),
      };
      const preventDefault = vi.fn();
      electronMock.fakeSessions[0]!.willDownloadListeners[0]!(
        { preventDefault },
        item,
        view.webContents,
      );
      expect(preventDefault).not.toHaveBeenCalled();
      return item.setSavePath.mock.calls.map(([path]) => path);
    };
    try {
      expect(download()).toEqual([]);
      page.attach();
      const first = download();
      const second = download();
      expect(first).toHaveLength(1);
      expect(second).toHaveLength(1);
      expect(second).not.toEqual(first);
      for (const path of [...first, ...second]) {
        expect(path.startsWith(join(root, "bb-automation") + sep)).toBe(true);
        expect(basename(path)).toBe("notes.csv");
      }
      page.detach();
      expect(download()).toEqual([]);

      const [tab] = manager.listTabs(scope);
      const ref = { ...scope, ...tab! };
      manager.setTabLeased(ref, true);
      expect(download()).toHaveLength(1);
      manager.setTabLeased(ref, false);
      expect(download()).toEqual([]);
    } finally {
      page.detach();
      manager.destroyAll();
      vi.mocked(app.getPath).mockReset();
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each(["../escape", "..\\escape", "..", "unavailable"])(
    "cancels rather than prompting for an invalid automation destination: %s",
    (filename) => {
      const { manager, page, view } = createCdpAdapterFixture();
      const preventDefault = vi.fn();
      const item = {
        once: vi.fn(),
        getFilename: () => filename,
        setSavePath: vi.fn(),
      };
      vi.mocked(app.getPath).mockImplementation(() => {
        if (filename === "unavailable") throw new Error("No downloads folder");
        return tmpdir();
      });
      try {
        page.attach();
        electronMock.fakeSessions[0]!.willDownloadListeners[0]!(
          { preventDefault },
          item,
          view.webContents,
        );
        expect(preventDefault).toHaveBeenCalledOnce();
        expect(item.setSavePath).not.toHaveBeenCalled();
        expect(item.once).not.toHaveBeenCalled();
      } finally {
        page.detach();
        manager.destroyAll();
        vi.mocked(app.getPath).mockReset();
      }
    },
  );

  it.each(["complete", "timeout"])(
    "requests frames only while a native screenshot is pending: %s",
    async (outcome) => {
      vi.useFakeTimers();
      const { page, view } = createCdpAdapterFixture();
      try {
        page.attach();
        await Promise.resolve();
        let complete: (value: { data: string }) => void = () => {
          throw new Error("Screenshot not started");
        };
        const screenshot = new Promise<{ data: string }>((resolve) => {
          complete = resolve;
        });
        view.webContents.debugger.sendCommand.mockReturnValueOnce(screenshot);
        const frames = vi
          .spyOn(view.webContents, "capturePage")
          .mockResolvedValue(electronMock.fakeCapturedImage);
        const params = {
          format: "jpeg",
          quality: 63,
          clip: { x: 2, y: 3, width: 400, height: 200, scale: 0.5 },
          captureBeyondViewport: true,
        };
        const pending = page.send("Page.captureScreenshot", params, "child");
        const assertion =
          outcome === "timeout"
            ? expect(pending).rejects.toThrow(
                "Native browser screenshot timed out",
              )
            : expect(pending).resolves.toEqual({ data: "encoded-image" });
        await vi.advanceTimersByTimeAsync(48);
        expect(frames.mock.calls.length).toBeGreaterThan(1);
        expect(frames).toHaveBeenLastCalledWith(undefined, {
          stayHidden: true,
          stayAwake: true,
        });
        expect(view.webContents.debugger.sendCommand).toHaveBeenLastCalledWith(
          "Page.captureScreenshot",
          params,
          "child",
        );
        if (outcome === "complete") complete({ data: "encoded-image" });
        else await vi.advanceTimersByTimeAsync(5000);
        await assertion;
        const frameCount = frames.mock.calls.length;
        await vi.advanceTimersByTimeAsync(1000);
        expect(frames).toHaveBeenCalledTimes(frameCount);
        expect(view.webContents.focusCalls).toBe(1);
        expect(vi.getTimerCount()).toBe(0);
        complete({ data: "late-image" });
      } finally {
        page.detach();
        vi.useRealTimers();
      }
    },
  );
  it.each(["failure", "cancel", "reattach"])(
    "blocks commands when initialization encounters %s",
    async (mode) => {
      const { page, view } = createCdpAdapterFixture();
      let complete: () => void = () => {
        throw new Error("Expected pending preparation");
      };
      const prepared = new Promise<Record<string, never>>((resolve, reject) => {
        complete = () =>
          mode === "failure"
            ? reject(new Error("Preparation failed"))
            : resolve({});
      });
      const nativeSend = view.webContents.debugger.sendCommand;
      nativeSend.mockReturnValueOnce(prepared);
      page.attach();
      const controller = new AbortController();
      const pending = page.send(
        "Input.dispatchMouseEvent",
        { type: "mousePressed" },
        "child",
        controller.signal,
      );
      const rejected = expect(pending).rejects.toThrow(
        mode === "failure"
          ? /Preparation failed/
          : mode === "cancel"
            ? /abort/i
            : /attachment changed/,
      );
      if (mode === "cancel") controller.abort();
      if (mode === "reattach") {
        page.detach();
        page.attach();
      }
      complete();
      await rejected;
      expect(
        nativeSend.mock.calls.every(
          ([method]) => method === "Emulation.setFocusEmulationEnabled",
        ),
      ).toBe(true);
      if (mode === "cancel") {
        await page.send(
          "Runtime.enable",
          {},
          "other",
          new AbortController().signal,
        );
        expect(nativeSend).toHaveBeenLastCalledWith(
          "Runtime.enable",
          {},
          "other",
        );
      }
      page.detach();
    },
  );

  it("retains live wrappers while hidden and stops exposing removed targets", async () => {
    const { manager, hostWindow, view, adapter, scope, page } =
      createCdpAdapterFixture();
    expect(adapter.listTabs({ ...scope, threadId: "other" })).toEqual([]);
    expect(adapter.listTabs({ ...scope, hostWebContentsId: 910 })).toEqual([]);
    manager.setVisible({
      hostWindow,
      request: { tabId: "browser:a", visible: false },
    });
    view.webContents.emitDidNavigate("https://example.com/next");
    view.webContents.emitPageTitleUpdated("Next");
    expect(adapter.listTabs(scope)[0]).toBe(page);
    expect(page.url).toBe("https://example.com/next");
    expect(page.title).toBe("Next");
    page.attach();
    await Promise.resolve();
    page.attach();
    await Promise.resolve();
    expect(view.webContents.debugger.attachCalls).toEqual(["1.3"]);
    manager.detach({ hostWindow, tabId: "browser:a" });
    expect(adapter.listTabs(scope)).toEqual([]);
    await expect(page.send("Runtime.enable", {})).rejects.toThrow(
      "no longer available",
    );
    expect(
      view.webContents.debugger.sendCommand,
    ).toHaveBeenCalledExactlyOnceWith("Emulation.setFocusEmulationEnabled", {
      enabled: true,
    });
  });

  it("validates debugger JSON and forwards native child session IDs", async () => {
    const { page, view } = createCdpAdapterFixture();
    const nativeDebugger = view.webContents.debugger;
    page.attach();
    await Promise.resolve();
    nativeDebugger.sendCommand.mockResolvedValueOnce({
      result: { value: [1, null, "ok"] },
    });
    await expect(
      page.send("Runtime.evaluate", { expression: "value" }, "child-1"),
    ).resolves.toEqual({
      result: { value: [1, null, "ok"] },
    });
    expect(nativeDebugger.sendCommand).toHaveBeenCalledWith(
      "Runtime.evaluate",
      { expression: "value" },
      "child-1",
    );
    nativeDebugger.sendCommand.mockResolvedValueOnce({
      value: () => undefined,
    });
    await expect(page.send("Runtime.evaluate", {})).rejects.toThrow();
    nativeDebugger.sendCommand.mockResolvedValueOnce([]);
    await expect(page.send("Runtime.evaluate", {})).rejects.toThrow();

    const listener = vi.fn();
    const unsubscribe = page.onMessage(listener);
    nativeDebugger.emitMessage(
      "Runtime.consoleAPICalled",
      { args: [{ value: "ok" }] },
      "child-1",
    );
    nativeDebugger.emitMessage(
      "Runtime.consoleAPICalled",
      { value: () => undefined },
      "child-1",
    );
    nativeDebugger.emitMessage("Runtime.consoleAPICalled", [], "child-1");
    expect(listener).toHaveBeenCalledExactlyOnceWith(
      "Runtime.consoleAPICalled",
      { args: [{ value: "ok" }] },
      "child-1",
    );
    unsubscribe();
    nativeDebugger.emitMessage("Runtime.consoleAPICalled", {}, "");
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("rejects another debugger controller and invalidates commands across detach and reattach", async () => {
    const { page, view } = createCdpAdapterFixture();
    const nativeDebugger = view.webContents.debugger;
    nativeDebugger.attach("external");
    expect(() => page.attach()).toThrow("already has a controller");
    page.detach();
    expect(nativeDebugger.isAttached()).toBe(true);
    expect(nativeDebugger.detachCalls).toBe(0);
    nativeDebugger.detach();
    page.attach();
    await Promise.resolve();
    expect(view.webContents.getBackgroundThrottling()).toBe(false);
    const listener = vi.fn();
    const offDetach = page.onDetach(listener);
    let completeResponse: () => void = () => {
      throw new Error("Expected a pending debugger response");
    };
    const response = new Promise<Record<string, never>>((resolve) => {
      completeResponse = () => resolve({});
    });
    nativeDebugger.sendCommand.mockReturnValueOnce(response);
    const pending = page.send("Runtime.enable", {});
    nativeDebugger.detach();
    expect(listener).toHaveBeenCalledTimes(1);
    await expect(page.send("Runtime.enable", {})).rejects.toThrow(
      "not attached",
    );
    page.attach();
    await Promise.resolve();
    completeResponse();
    await expect(pending).rejects.toThrow("attachment changed");
    offDetach();
    page.detach();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(view.webContents.getBackgroundThrottling()).toBe(true);
  });

  function holdCdpCaptures(view: (typeof electronMock.fakeViews)[number]) {
    const captures: Array<() => void> = [];
    view.webContents.debugger.sendCommand.mockImplementation((method) => {
      if (method !== "Page.captureScreenshot") return Promise.resolve({});
      return new Promise((resolve) =>
        captures.push(() => resolve({ data: "png" })),
      );
    });
    return () => {
      const complete = captures.shift();
      if (complete === undefined)
        throw new Error("Expected pending render capture");
      complete();
    };
  }

  it("shares the initial render barrier without reordering pointer commands", async () => {
    const { page, view } = createCdpAdapterFixture();
    const completeCapture = holdCdpCaptures(view);
    page.attach();
    await Promise.resolve();
    const nativeSend = view.webContents.debugger.sendCommand;
    const down = page.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: 20,
      y: 20,
    });
    const up = page.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: 20,
      y: 20,
    });
    expect(nativeSend).toHaveBeenNthCalledWith(
      2,
      "Page.captureScreenshot",
      {
        format: "png",
        captureBeyondViewport: false,
        optimizeForSpeed: true,
      },
      undefined,
    );
    completeCapture();
    await Promise.all([down, up]);
    expect(nativeSend.mock.calls.slice(2).map((call) => call[1])).toEqual([
      { type: "mousePressed", x: 20, y: 20 },
      { type: "mouseReleased", x: 20, y: 20 },
    ]);
    await page.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    expect(
      nativeSend.mock.calls.filter(
        (call) => call[0] === "Page.captureScreenshot",
      ),
    ).toHaveLength(1);
    view.webContents.emitDidStartNavigation();
    const next = page.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: 30,
      y: 30,
    });
    expect(
      nativeSend.mock.calls.filter(
        (call) => call[0] === "Page.captureScreenshot",
      ),
    ).toHaveLength(2);
    completeCapture();
    await next;
    page.detach();
  });

  it.each(["navigation", "reattach"])(
    "rejects buffered input after %s changes the page",
    async (change) => {
      const { page, view } = createCdpAdapterFixture();
      const completeCapture = holdCdpCaptures(view);
      page.attach();
      await Promise.resolve();
      const pending = page.send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: 20,
        y: 20,
      });
      const rejected = expect(pending).rejects.toThrow("changed before input");
      if (change === "navigation") view.webContents.emitDidStartNavigation();
      else {
        page.detach();
        page.attach();
        await Promise.resolve();
      }
      completeCapture();
      await rejected;
      expect(
        view.webContents.debugger.sendCommand.mock.calls
          .map((call) => call[0])
          .filter((method) => method !== "Emulation.setFocusEmulationEnabled"),
      ).toEqual(["Page.captureScreenshot"]);
      const next = page.send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: 30,
        y: 30,
      });
      completeCapture();
      await next;
      expect(
        view.webContents.debugger.sendCommand.mock.calls
          .map((call) => call[0])
          .filter((method) => method !== "Emulation.setFocusEmulationEnabled"),
      ).toEqual([
        "Page.captureScreenshot",
        "Page.captureScreenshot",
        "Input.dispatchMouseEvent",
      ]);
      page.detach();
    },
  );

  it("retries a failed render capture before dispatching later input", async () => {
    const { page, view } = createCdpAdapterFixture();
    page.attach();
    await Promise.resolve();
    const nativeSend = view.webContents.debugger.sendCommand;
    nativeSend.mockRejectedValueOnce(new Error("Temporary capture failure"));
    await expect(
      page.send("Input.dispatchMouseEvent", { type: "mousePressed" }),
    ).rejects.toThrow("Temporary capture failure");
    nativeSend.mockResolvedValueOnce({ data: "png" });
    await page.send("Input.dispatchMouseEvent", { type: "mouseMoved" });
    expect(
      nativeSend.mock.calls
        .map((call) => call[0])
        .filter((method) => method !== "Emulation.setFocusEmulationEnabled"),
    ).toEqual([
      "Page.captureScreenshot",
      "Page.captureScreenshot",
      "Input.dispatchMouseEvent",
    ]);
    page.detach();
  });

  it("cancels one session's buffered pointer without cancelling another session's input", async () => {
    const { page, view } = createCdpAdapterFixture();
    const completeCapture = holdCdpCaptures(view);
    page.attach();
    await Promise.resolve();
    const controller = new AbortController();
    const cancelled = page.send(
      "Input.dispatchMouseEvent",
      { type: "mousePressed" },
      "child",
      controller.signal,
    );
    const rejected = expect(cancelled).rejects.toThrow(/abort/i);
    const surviving = page.send(
      "Input.dispatchMouseEvent",
      { type: "mouseMoved" },
      "child",
      new AbortController().signal,
    );
    controller.abort();
    completeCapture();
    await rejected;
    await surviving;
    expect(view.webContents.debugger.sendCommand.mock.calls).toEqual([
      ["Emulation.setFocusEmulationEnabled", { enabled: true }],
      [
        "Page.captureScreenshot",
        { format: "png", captureBeyondViewport: false, optimizeForSpeed: true },
        undefined,
      ],
      ["Input.dispatchMouseEvent", { type: "mouseMoved" }, "child"],
    ]);
    page.detach();
  });

  it.each(["", "https://example.com/original"])(
    "reports the destination before navigation commits from %s",
    (initialUrl) => {
      const { hostWindow, view } = createRendererRecoveryFixture(91);
      void view.webContents.loadURL(initialUrl);
      const expectUrl = (url: string) =>
        expect(hostWindow.webContents.sentPayloads.at(-1)).toMatchObject({
          url,
        });

      view.webContents.emitDidStartNavigation("https://example.com/next");
      expectUrl("https://example.com/next");
      view.webContents.emitDidStartNavigation("https://frame.example", false);
      expectUrl("https://example.com/next");
      view.webContents.emitDidRedirectNavigation(
        "https://example.com/redirect",
      );
      expectUrl("https://example.com/redirect");
      view.webContents.emitDidRedirectNavigation(
        "https://frame.example/redirect",
        false,
      );
      expectUrl("https://example.com/redirect");
      view.webContents.emitDidNavigate("https://example.com/final");
      expectUrl("https://example.com/final");
      view.webContents.emitDidStartNavigation("https://example.com/cancelled");
      expectUrl("https://example.com/cancelled");
      view.webContents.emitDidStopLoading();
      expectUrl("https://example.com/final");
      view.webContents.emitDidStartNavigation("https://unreachable.example");
      view.webContents.emitDidFailLoad({
        errorCode: -105,
        errorDescription: "ERR_NAME_NOT_RESOLVED",
        validatedURL: "https://unreachable.example",
        isMainFrame: true,
      });
      view.webContents.emitDidStopLoading();
      expectUrl("https://unreachable.example");
      view.webContents.emitDidStartNavigation("https://example.com/recovered");
      view.webContents.emitDidNavigate("https://example.com/recovered");
      expect(hostWindow.webContents.sentPayloads.at(-1)).toMatchObject({
        url: "https://example.com/recovered",
        errorText: null,
      });
    },
  );

  it("routes lifecycle callbacks only for registered scoped tabs and forwards manager notifications", async () => {
    const { manager, adapter, scope, view, createTab, activateTab, closeTab } =
      createCdpAdapterFixture();
    const { signal } = new AbortController();
    await expect(
      adapter.createTab(scope, "https://example.com", signal),
    ).resolves.toBe("browser:a");
    expect(createTab).toHaveBeenCalledWith(
      scope,
      "https://example.com",
      signal,
    );
    createTab.mockResolvedValueOnce("outside");
    await expect(
      adapter.createTab(scope, "https://example.com", signal),
    ).rejects.toThrow("outside the requested scope");
    await expect(
      adapter.activateTab({ ...scope, threadId: "other" }, "browser:a", signal),
    ).rejects.toThrow("outside the requested scope");
    await expect(adapter.closeTab(scope, "outside", signal)).rejects.toThrow(
      "outside the requested scope",
    );
    expect(activateTab).not.toHaveBeenCalled();
    expect(closeTab).not.toHaveBeenCalled();
    await adapter.activateTab(scope, "browser:a", signal);
    await adapter.closeTab(scope, "browser:a", signal);
    expect(activateTab).toHaveBeenCalledExactlyOnceWith(
      scope,
      "browser:a",
      signal,
    );
    expect(closeTab).toHaveBeenCalledExactlyOnceWith(
      scope,
      "browser:a",
      signal,
    );

    const listener = vi.fn();
    const unsubscribe = adapter.subscribe(listener);
    view.webContents.emitDidNavigate("https://example.com/next");
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    manager.destroyAll();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("returns native focus to the host while a controller owns the tab", async () => {
    vi.useFakeTimers();
    const focusHostWebContents = vi.fn();
    const manager = createDesktopBrowserViewManager({
      partition: "persist:test",
      focusHostWebContents,
    });
    const hostWindow = new FakeHostWindow({
      contentBounds: { width: 700, height: 450 },
      webContentsId: 92,
    });
    attachBrowserTab({
      manager,
      hostWindow,
      threadId: "thread-1",
      tabId: "browser:a",
      url: "https://example.com",
    });
    const view = requireFakeView(0);
    const page = createDesktopBrowserCdpAdapter({
      manager,
      createTab: async () => "browser:a",
      activateTab: async () => undefined,
      closeTab: async () => undefined,
    }).listTabs({ hostWebContentsId: 92, threadId: "thread-1" })[0];
    if (page === undefined) throw new Error("Expected a native CDP page");
    const focusedPushes = () =>
      hostWindow.webContents.sentChannels.filter(
        (channel) => channel === "bb-desktop:browser:focused",
      ).length;
    try {
      page.attach();
      view.webContents.nativelyFocused = true;
      view.webContents.emitFocus();
      expect(focusedPushes()).toBe(0);
      expect(focusHostWebContents).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(0);
      expect(focusHostWebContents).toHaveBeenCalledExactlyOnceWith(92);

      hostWindow.focused = false;
      view.webContents.emitFocus();
      await vi.advanceTimersByTimeAsync(0);
      expect(focusHostWebContents).toHaveBeenCalledTimes(1);
      hostWindow.emitFocus();
      expect(focusHostWebContents).toHaveBeenCalledTimes(2);

      view.webContents.nativelyFocused = false;
      view.webContents.emitFocus();
      await vi.advanceTimersByTimeAsync(0);
      expect(focusHostWebContents).toHaveBeenCalledTimes(2);

      manager.focus({ hostWindow, tabId: "browser:a" });
      await vi.advanceTimersByTimeAsync(0);
      expect(focusHostWebContents).toHaveBeenCalledTimes(2);

      page.detach();
      view.webContents.nativelyFocused = true;
      view.webContents.emitFocus();
      await vi.advanceTimersByTimeAsync(0);
      expect(focusHostWebContents).toHaveBeenCalledTimes(2);
      expect(focusedPushes()).toBe(1);
    } finally {
      page.detach();
      manager.destroyAll();
      vi.useRealTimers();
    }
  });

  it("returns focus a visible tab takes while its page loads on its own", async () => {
    vi.useFakeTimers();
    const focusHostWebContents = vi.fn();
    const manager = createDesktopBrowserViewManager({
      partition: "persist:test",
      focusHostWebContents,
    });
    const hostWindow = new FakeHostWindow({
      contentBounds: { width: 700, height: 450 },
      webContentsId: 92,
    });
    attachBrowserTab({
      manager,
      hostWindow,
      tabId: "browser:a",
      url: "https://example.com",
    });
    const view = requireFakeView(0);
    const focusedPushes = () =>
      hostWindow.webContents.sentChannels.filter(
        (channel) => channel === "bb-desktop:browser:focused",
      ).length;
    try {
      view.webContents.emitDidStartLoading();
      view.webContents.nativelyFocused = true;
      view.webContents.emitFocus();
      await vi.advanceTimersByTimeAsync(0);
      expect(focusHostWebContents).toHaveBeenCalledExactlyOnceWith(92);
      expect(focusedPushes()).toBe(0);

      view.webContents.nativelyFocused = false;
      view.webContents.emitDidStartLoading();
      view.webContents.nativelyFocused = true;
      view.webContents.emitFocus();
      await vi.advanceTimersByTimeAsync(0);
      expect(focusHostWebContents).toHaveBeenCalledTimes(2);
      expect(focusedPushes()).toBe(0);
    } finally {
      manager.destroyAll();
      vi.useRealTimers();
    }
  });

  it.each([
    {
      name: "a press that lands before the focus",
      grant: "pressFirst",
    },
    { name: "a press that follows the focus", grant: "focusFirst" },
    {
      name: "a child-frame mouse press before focus",
      grant: "childPressFirst",
    },
    { name: "a child-frame mouse press after focus", grant: "childFocusFirst" },
    { name: "a touch press", grant: "touchFirst" },
    { name: "a gesture press", grant: "gestureFirst" },
    { name: "an explicit focus", grant: "explicit" },
  ] as const)(
    "lets a reloaded visible tab keep focus from $name",
    async ({ grant }) => {
      vi.useFakeTimers();
      const focusHostWebContents = vi.fn();
      const manager = createDesktopBrowserViewManager({
        partition: "persist:test",
        focusHostWebContents,
      });
      const hostWindow = new FakeHostWindow({
        contentBounds: { width: 700, height: 450 },
        webContentsId: 92,
      });
      attachBrowserTab({
        manager,
        hostWindow,
        tabId: "browser:a",
        url: "https://example.com",
      });
      const view = requireFakeView(0);
      const focusedPushes = () =>
        hostWindow.webContents.sentChannels.filter(
          (channel) => channel === "bb-desktop:browser:focused",
        ).length;
      try {
        view.webContents.emitDidStartLoading();
        view.webContents.emitInputEvent("mouseMove");
        if (grant === "explicit") {
          manager.focus({ hostWindow, tabId: "browser:a" });
          await vi.advanceTimersByTimeAsync(0);
        } else {
          if (grant === "pressFirst")
            view.webContents.emitInputEvent("mouseDown");
          if (grant === "childPressFirst")
            view.webContents.emitBeforeMouseEvent("mouseDown");
          if (grant === "touchFirst")
            view.webContents.emitInputEvent("touchStart");
          if (grant === "gestureFirst")
            view.webContents.emitInputEvent("gestureTapDown");
          view.webContents.nativelyFocused = true;
          view.webContents.emitFocus();
          if (grant === "focusFirst")
            view.webContents.emitInputEvent("mouseDown");
          if (grant === "childFocusFirst")
            view.webContents.emitBeforeMouseEvent("mouseDown");
          await vi.advanceTimersByTimeAsync(0);
          expect(focusedPushes()).toBe(1);
        }
        view.webContents.nativelyFocused = true;
        view.webContents.emitFocus();
        await vi.advanceTimersByTimeAsync(0);
        expect(focusHostWebContents).not.toHaveBeenCalled();
        expect(focusedPushes()).toBe(grant === "explicit" ? 1 : 2);
        expect(view.webContents.listenerCount("before-mouse-event")).toBe(0);
        expect(view.webContents.listenerCount("input-event")).toBe(0);
      } finally {
        manager.destroyAll();
        vi.useRealTimers();
      }
    },
  );

  it("returns native focus to the host from a hidden tab", async () => {
    vi.useFakeTimers();
    const focusHostWebContents = vi.fn();
    const manager = createDesktopBrowserViewManager({
      partition: "persist:test",
      focusHostWebContents,
    });
    const hostWindow = new FakeHostWindow({
      contentBounds: { width: 700, height: 450 },
      webContentsId: 92,
    });
    attachBrowserTab({
      manager,
      hostWindow,
      tabId: "browser:a",
      url: "https://example.com",
    });
    manager.setVisible({
      hostWindow,
      request: { tabId: "browser:a", visible: false },
    });
    const view = requireFakeView(0);
    try {
      view.webContents.nativelyFocused = true;
      view.webContents.emitFocus();
      await vi.advanceTimersByTimeAsync(0);
      expect(focusHostWebContents).toHaveBeenCalledExactlyOnceWith(92);
      expect(hostWindow.webContents.sentChannels).not.toContain(
        "bb-desktop:browser:focused",
      );
    } finally {
      manager.destroyAll();
      vi.useRealTimers();
    }
  });
});

describe("DesktopBrowserViewManager", () => {
  it.each([
    { mediaType: "image", hasImageContents: true, offersCopy: true },
    { mediaType: "image", hasImageContents: false, offersCopy: true },
    { mediaType: "none", hasImageContents: false, offersCopy: false },
  ] as const)(
    "offers shared browser actions for $mediaType with contents=$hasImageContents",
    ({ mediaType, hasImageContents, offersCopy }) => {
      const hostWindow = new FakeHostWindow({
        webContentsId: 1,
        contentBounds: { width: 1000, height: 800 },
      });
      const manager = createDesktopBrowserViewManager();
      attachBrowserTab({
        hostWindow,
        manager,
        tabId: "browser:image",
        url: "https://example.com/image.png",
      });
      const contents = requireFakeView(0).webContents;
      contents.emitContextMenu({
        linkURL: "https://example.com/full.png",
        pageURL: "https://example.com/",
        srcURL: "https://example.com/thumb.png",
        isEditable: true,
        misspelledWord: "teh",
        dictionarySuggestions: ["the"],
        mediaType,
        hasImageContents,
        x: 42,
        y: 63,
        selectionText: "",
        editFlags: {
          canCopy: false,
          canCut: false,
          canPaste: false,
          canRedo: false,
          canSelectAll: true,
          canUndo: false,
        },
      });
      const template = vi.mocked(Menu.buildFromTemplate).mock.calls.at(-1)?.[0];
      const item = template?.find((entry) => entry.label === "Copy Image");
      expect(Boolean(item)).toBe(offersCopy);
      if (offersCopy) {
        expect(item?.enabled).toBe(hasImageContents);
        if (hasImageContents) {
          if (!item?.click) throw new Error("Missing image copy action");
          Reflect.apply(item.click, undefined, []);
          expect(contents.copyImageAt).toHaveBeenCalledWith(42, 63);
        }
      }
      for (const [label, action, value] of [
        ["Open in Browser", shell.openExternal, "https://example.com/full.png"],
        ["Copy Link", clipboard.writeText, "https://example.com/full.png"],
        ["the", contents.replaceMisspelling, "the"],
        ...(offersCopy
          ? ([
              [
                "Save Image As…",
                contents.downloadURL,
                "https://example.com/thumb.png",
              ],
            ] as const)
          : []),
      ] as const) {
        const actionItem = template?.find((entry) => entry.label === label);
        expect(actionItem, label).toBeDefined();
        if (!actionItem?.click) throw new Error(`Missing ${label}`);
        vi.mocked(action).mockClear();
        Reflect.apply(actionItem.click, undefined, []);
        expect(action).toHaveBeenCalledWith(value);
        vi.mocked(action).mockClear();
      }
      manager.destroyAll();
      for (const entry of template ?? []) {
        if (entry.click) Reflect.apply(entry.click, undefined, []);
      }
      expect(contents.downloadURL).not.toHaveBeenCalled();
      expect(contents.replaceMisspelling).not.toHaveBeenCalled();
    },
  );

  it("pauses media inside nested open shadow roots when hidden", async () => {
    const hostWindow = new FakeHostWindow({
      webContentsId: 1,
      contentBounds: { width: 1000, height: 800 },
    });
    const manager = createDesktopBrowserViewManager();
    attachBrowserTab({
      hostWindow,
      manager,
      tabId: "browser:shadow-media",
      url: "https://example.com/video",
    });
    manager.setVisible({
      hostWindow,
      request: { tabId: "browser:shadow-media", visible: false },
    });
    const contents = requireFakeView(0).webContents;
    const code =
      contents.mainFrame.framesInSubtree[0]?.executeJavaScript.mock.calls.at(
        -1,
      )?.[0];
    expect(code).toBeDefined();
    const pause = vi.fn();
    const nestedHost = {
      shadowRoot: { querySelectorAll: () => [{ pause }] },
    };
    const host = {
      shadowRoot: {
        querySelectorAll: (selector: string) =>
          selector === "*" ? [nestedHost] : [],
      },
    };
    await runInNewContext(code ?? "", {
      document: {
        querySelectorAll: (selector: string) =>
          selector === "*" ? [host] : [],
      },
    });
    expect(pause).toHaveBeenCalledOnce();
  });

  it("keeps newly created hidden tabs silent, including autoplay after loading", () => {
    const hostWindow = new FakeHostWindow({
      webContentsId: 1,
      contentBounds: { width: 1000, height: 800 },
    });
    const manager = createDesktopBrowserViewManager();
    manager.createTab({
      hostWindow,
      tabId: "browser:media",
      threadId: "thread-1",
      url: "https://example.com/video",
      viewport: { width: 800, height: 600 },
    });
    const contents = requireFakeView(0).webContents;
    expect(contents.audioMuted).toBe(true);
    for (const frame of contents.mainFrame.framesInSubtree)
      frame.executeJavaScript.mockClear();
    contents.emitDidFinishLoad();
    contents.emitMediaStartedPlaying();
    for (const frame of contents.mainFrame.framesInSubtree) {
      expect(frame.executeJavaScript).toHaveBeenCalled();
    }
    expect(contents.audioMuted).toBe(true);
  });

  it.each(["setVisible", "setVisibleWithoutFocus"] as const)(
    "%s pauses hidden media in every frame without resuming it on reveal",
    async (method) => {
      const hostWindow = new FakeHostWindow({
        webContentsId: 1,
        contentBounds: { width: 1000, height: 800 },
      });
      const manager = createDesktopBrowserViewManager();
      attachBrowserTab({
        hostWindow,
        manager,
        tabId: "browser:media",
        url: "https://example.com/video",
      });
      const contents = requireFakeView(0).webContents;
      expect(contents.audioMuted).toBe(false);
      for (const frame of contents.mainFrame.framesInSubtree)
        frame.executeJavaScript.mockClear();
      manager[method]({
        hostWindow,
        request: { tabId: "browser:media", visible: false },
      });
      expect(contents.audioMuted).toBe(true);
      for (const frame of contents.mainFrame.framesInSubtree) {
        const code = frame.executeJavaScript.mock.calls.at(-1)?.[0];
        expect(code).toBeDefined();
        const pause = vi.fn();
        await runInNewContext(code ?? "", {
          document: { querySelectorAll: () => [{ pause }] },
        });
        expect(pause).toHaveBeenCalledOnce();
        frame.executeJavaScript.mockClear();
      }
      manager[method]({
        hostWindow,
        request: { tabId: "browser:media", visible: true },
      });
      expect(contents.audioMuted).toBe(false);
      contents.emitMediaStartedPlaying();
      for (const frame of contents.mainFrame.framesInSubtree) {
        expect(frame.executeJavaScript).not.toHaveBeenCalled();
      }
      manager.beginWindowResize(hostWindow);
      await settlePendingCaptures(requireFakeView(0));
      expect(contents.audioMuted).toBe(false);
      for (const frame of contents.mainFrame.framesInSubtree) {
        expect(frame.executeJavaScript).not.toHaveBeenCalled();
      }
      manager.endWindowResize(hostWindow);
    },
  );

  it.each(["local", "enrolled"])(
    "preserves native pages across server switches without publishing them to another server (%s daemon)",
    async (daemon) => {
      const threadId = "thr_23456789ab";
      const newServerThreadId = "thr_3456789abc";
      const { manager, hostWindow, view } = createRendererRecoveryFixture(
        91,
        threadId,
      );
      const broker = createDesktopBrowserBroker({
        manager,
        product: "Chrome/test",
      });
      broker.registerWindow(
        Object.assign(hostWindow, {
          focus() {},
          show() {},
          restore() {},
          isMinimized: () => false,
        }),
      );
      const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
      await once(server, "listening");
      const address = server.address();
      if (typeof address === "string" || address === null)
        throw new Error("Expected TCP address");
      const dataDir = await mkdtemp(join(tmpdir(), "bb-native-origin-"));
      const frameSchema = z.union([
        desktopBrowserRegistrationSchema,
        desktopBrowserChangedSchema,
      ]);
      const messages: Array<{
        peer: number;
        frame: z.infer<typeof frameSchema>;
      }> = [];
      let peers = 0;
      server.on("connection", (socket) => {
        const peer = ++peers;
        socket.on("message", (data) =>
          messages.push({
            peer,
            frame: frameSchema.parse(JSON.parse(data.toString())),
          }),
        );
      });
      const targetStore = createServerTargetStore({
        storagePath: join(dataDir, "server-target.json"),
      });
      const getServerUrl = () => {
        const target = targetStore.getTarget();
        return target.kind === "custom" ? target.url : "https://first.example";
      };
      if (daemon === "enrolled") {
        await writeFile(
          join(dataDir, DESKTOP_BROWSER_BROKER_DESCRIPTOR_FILE),
          JSON.stringify({
            version: 1,
            hostId: "local-host",
            serverUrl: "http://127.0.0.1:38886",
            url: `ws://127.0.0.1:${address.port}/desktop-browser`,
            token: "b".repeat(64),
          }),
          { mode: 0o600 },
        );
      }
      const writeDescriptor = async () => {
        const serverUrl = getServerUrl();
        const directory =
          daemon === "local"
            ? dataDir
            : join(dataDir, ".bb-machines", new URL(serverUrl).host);
        await mkdir(directory, { recursive: true });
        await writeFile(
          join(directory, DESKTOP_BROWSER_BROKER_DESCRIPTOR_FILE),
          JSON.stringify({
            version: 1,
            hostId: "host-1",
            serverUrl,
            url: `ws://127.0.0.1:${address.port}/desktop-browser`,
            token: "a".repeat(64),
          }),
          { mode: 0o600 },
        );
      };
      await writeDescriptor();
      const client = createDesktopBrowserBrokerClient({
        broker,
        dataDir,
        homeDir: dataDir,
        getServerUrl,
      });
      const hasOriginalTab = (peer: number) =>
        messages.some(
          (message) =>
            message.peer === peer &&
            message.frame.type === "desktop-browser.changed" &&
            message.frame.tabs.some((tab) => tab.tabId === "browser:a"),
        );
      try {
        await vi.waitFor(() => expect(hasOriginalTab(1)).toBe(true));
        client.reconnect();
        await vi.waitFor(() => expect(hasOriginalTab(2)).toBe(true));
        expect(
          manager.listTabs({ hostWebContentsId: 91, threadId }),
        ).toHaveLength(1);
        const target = broker.getTarget(91);
        if (!target) throw new Error("Expected connected desktop");
        await broker.execute({
          type: "desktop.browser.acquire_control",
          instanceId: target.instanceId,
          generation: target.generation,
          threadId,
          leaseId: "origin-lease",
          tabIds: ["browser:a"],
          controllerLabel: "Test",
          expiresAt: Date.now() + 60_000,
        });
        client.suspend();
        expect(broker.getControl(91, "browser:a")).toMatchObject({
          control: null,
        });
        expect(broker.getTarget(91)).toBeNull();
        expect(view.webContents.isDestroyed()).toBe(false);
        await applyServerMove({
          move: {
            moveId: "move-browser-server",
            oldCopyKept: true,
            target: { kind: "custom", url: "https://second.example" },
            toHostName: "Second machine",
          },
          targetStore,
          noticeStore: createServerMoveNoticeStore({
            storagePath: join(dataDir, "move-notice.json"),
          }),
          showNotice: () => undefined,
        });
        expect(peers).toBe(2);
        await writeDescriptor();
        client.reconnect();
        expect(
          manager.listTabs({ hostWebContentsId: 91, threadId: null }),
        ).toEqual([]);
        expect(broker.getControl(91, "browser:a")).toBeNull();
        await vi.waitFor(() =>
          expect(
            messages.some(
              ({ peer, frame }) =>
                peer === 3 &&
                frame.type === "register" &&
                frame.serverUrl === getServerUrl(),
            ),
          ).toBe(true),
        );
        manager.attach({
          hostWindow,
          request: {
            tabId: "new-server-tab",
            threadId: newServerThreadId,
            url: "about:blank",
            bounds: { x: 0, y: 0, width: 640, height: 400 },
            visible: false,
          },
        });
        await vi.waitFor(() =>
          expect(
            messages.some(
              ({ peer, frame }) =>
                peer === 3 &&
                frame.type === "desktop-browser.changed" &&
                frame.threadId === newServerThreadId,
            ),
          ).toBe(true),
        );
        expect(
          messages
            .filter(({ peer }) => peer === 3)
            .every(
              ({ frame }) =>
                frame.type === "register" ||
                frame.threadId === newServerThreadId,
            ),
        ).toBe(true);
        expect(hasOriginalTab(3)).toBe(false);
        expect(view.webContents.isDestroyed()).toBe(false);
        expect(view.visible).toBe(false);
        expect(view.webContents.audioMuted).toBe(true);
        await targetStore.setCustomServerUrl("https://first.example");
        await writeDescriptor();
        client.reconnect();
        await vi.waitFor(() => expect(hasOriginalTab(4)).toBe(true));
        expect(
          manager.getAutomationTabs({ hostWebContentsId: 91, threadId }),
        ).toEqual([{ tabId: "browser:a", webContents: view.webContents }]);
        manager.attach({
          hostWindow,
          request: {
            tabId: "browser:a",
            threadId,
            url: "https://stale.example",
            bounds: { x: 0, y: 0, width: 640, height: 400 },
            visible: true,
            existingOnly: true,
          },
        });
        expect(view.visible).toBe(true);
        expect(view.webContents.loadURLCalls).toEqual([
          "https://example.com/original",
        ]);
        expect(
          manager.listTabs({ hostWebContentsId: 91, threadId: null }),
        ).toHaveLength(1);
      } finally {
        client.stop();
        broker.dispose();
        manager.destroyAll();
        for (const socket of server.clients) socket.terminate();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await rm(dataDir, { recursive: true, force: true });
      }
    },
  );

  it.each(["releaseWindow", "destroyAll"] as const)(
    "isolates colliding server tabs and background events, then cleans up every server through %s",
    (cleanup) => {
      const manager = createDesktopBrowserViewManager({
        pagePreloadPath: "/browser-preload.js",
      });
      const hostWindow = new FakeHostWindow({
        contentBounds: { width: 700, height: 450 },
        webContentsId: 91,
      });
      const attach = (url: string) =>
        attachBrowserTab({ manager, hostWindow, tabId: "browser:a", url });
      manager.setServerOrigin("https://first.example");
      attach("https://example.com/first");
      const first = requireFakeView(0);
      const popup = first.webContents.emitWindowOpen(
        "https://example.com/login",
        {
          disposition: "new-window",
        },
      );
      popup.createWindow?.({});
      const popupWindow = electronMock.fakeWindows[0]!;
      manager.setServerOrigin("https://second.example");
      expect(popupWindow.visible).toBe(false);
      expect(popupWindow.webContents.audioMuted).toBe(true);
      expect(popupWindow.webContents.getBackgroundThrottling()).toBe(true);
      attach("https://example.com/second");
      const second = requireFakeView(1);
      const notify = vi.fn();
      manager.subscribeAutomationTabs(notify);
      const pushes = hostWindow.webContents.sentPayloads.length;
      first.webContents.emitDidNavigate("https://example.com/redirected");
      first.webContents.emitIpc(BB_DESKTOP_BROWSER_GUEST_MESSAGE_CHANNEL, {
        channel: "background",
        data: { secret: "first server" },
      });
      expect(
        first.webContents.emitWindowOpen("https://example.com/new"),
      ).toEqual({
        action: "deny",
      });
      expect(hostWindow.webContents.sentPayloads).toHaveLength(pushes);
      expect(notify).not.toHaveBeenCalled();
      expect(
        manager.getAutomationTabs({
          hostWebContentsId: 91,
          threadId: "thread-1",
        }),
      ).toEqual([{ tabId: "browser:a", webContents: second.webContents }]);
      manager.setServerOrigin("https://first.example");
      attach("https://stale.example");
      expect(first.visible).toBe(true);
      expect(popupWindow.visible).toBe(true);
      expect(popupWindow.webContents.audioMuted).toBe(false);
      expect(second.visible).toBe(false);
      expect(first.webContents.getURL()).toBe("https://example.com/redirected");
      second.webContents.close();
      expect(
        manager.getAutomationTabs({
          hostWebContentsId: 91,
          threadId: "thread-1",
        }),
      ).toEqual([{ tabId: "browser:a", webContents: first.webContents }]);
      manager.setServerOrigin("https://second.example");
      attach("https://example.com/reopened");
      manager[cleanup](91);
      expect(first.webContents.isDestroyed()).toBe(true);
      expect(requireFakeView(2).webContents.isDestroyed()).toBe(true);
      expect(popupWindow.isDestroyed()).toBe(true);
      expect(
        electronMock.fakeParkingWindows.every((window) => window.isDestroyed()),
      ).toBe(true);
    },
  );

  it.each(["automation", "capture"])(
    "keeps an inactive server throttled when %s releases the page",
    async (owner) => {
      const { manager, hostWindow } = createRendererRecoveryFixture(91);
      manager.setServerOrigin("https://first.example");
      manager.createTab({
        hostWindow,
        tabId: "browser:automated",
        threadId: "thread-1",
        url: "https://example.com/animated",
        viewport: { width: 640, height: 400 },
      });
      const view = requireFakeView(1);
      const adapter = createDesktopBrowserCdpAdapter({
        manager,
        createTab: async () => "browser:automated",
        activateTab: async () => undefined,
        closeTab: async () => undefined,
      });
      const page = adapter
        .listTabs({ hostWebContentsId: 91, threadId: "thread-1" })
        .find((tab) => tab.tabId === "browser:automated");
      const contents = manager
        .getAutomationTabs({ hostWebContentsId: 91, threadId: "thread-1" })
        .find((tab) => tab.tabId === "browser:automated")?.webContents;
      if (!page || !contents) throw new Error("Expected automation page");
      const debuggerApi = view.webContents.debugger;
      let completeCapture: () => void = () => undefined;
      const captureResult = new Promise<{ data: string }>((resolve) => {
        completeCapture = () =>
          resolve({ data: Buffer.from("jpeg").toString("base64") });
      });
      const capture = vi.spyOn(view.webContents, "capturePage");
      let pendingCapture: ReturnType<typeof captureDesktopBrowserPage> | null =
        null;
      try {
        if (owner === "automation") {
          page.attach();
        } else {
          capture.mockRejectedValue(new Error("No display surface"));
          debuggerApi.sendCommand.mockImplementation((method) =>
            method === "Page.captureScreenshot"
              ? captureResult
              : Promise.resolve({}),
          );
          pendingCapture = captureDesktopBrowserPage(contents);
          await vi.waitFor(() => expect(debuggerApi.isAttached()).toBe(true));
        }
        expect(view.webContents.getBackgroundThrottling()).toBe(false);
        const attached = hostWindow.contentView.addedViews.slice();
        manager.setServerOrigin("https://second.example");
        expect(hostWindow.contentView.removedViews).toEqual(attached);
        const parkingWindow = electronMock.fakeParkingWindows[0]!;
        expect(parkingWindow.contentView.children).toEqual(attached);
        expect(parkingWindow.options).toEqual({
          show: false,
          focusable: false,
          skipTaskbar: true,
        });
        expect(parkingWindow.excludedFromShownWindowsMenu).toBe(true);
        expect(view.webContents.getBackgroundThrottling()).toBe(true);
        if (owner === "automation") page.detach();
        else {
          completeCapture();
          await pendingCapture;
        }
        expect(view.webContents.getBackgroundThrottling()).toBe(true);
        expect(view.webContents.isDestroyed()).toBe(false);
        manager.setServerOrigin("https://first.example");
        expect(hostWindow.contentView.addedViews).toEqual([
          ...attached,
          ...attached,
        ]);
        expect(parkingWindow.isDestroyed()).toBe(true);
        expect(view.webContents.getBackgroundThrottling()).toBe(true);
        expect(requireFakeView(0).webContents.getBackgroundThrottling()).toBe(
          true,
        );
        expect(view.webContents.getURL()).toBe("https://example.com/animated");
        page.attach();
        await expect(page.send("Runtime.enable", {})).resolves.toEqual({});
        page.detach();
      } finally {
        completeCapture();
        await pendingCapture;
        capture.mockRestore();
        manager.destroyAll();
      }
    },
  );

  it("captures an unpainted hidden page without detaching another controller", async () => {
    const { manager, view } = createRendererRecoveryFixture(91);
    const [tab] = manager.getAutomationTabs({
      hostWebContentsId: 91,
      threadId: "thread-1",
    });
    if (!tab) throw new Error("Expected native tab");
    const capture = vi
      .spyOn(view.webContents, "capturePage")
      .mockRejectedValue(
        new Error("Current display surface not available for capture"),
      );
    const debuggerApi = view.webContents.debugger;
    debuggerApi.sendCommand.mockResolvedValue({
      data: Buffer.from("jpeg").toString("base64"),
    });
    try {
      await captureDesktopBrowserPage(tab.webContents);
      expect(debuggerApi.isAttached()).toBe(false);
      expect(debuggerApi.detachCalls).toBe(1);
      expect(view.webContents.getBackgroundThrottling()).toBe(true);
      debuggerApi.attach("1.3");
      await captureDesktopBrowserPage(tab.webContents);
      expect(debuggerApi.isAttached()).toBe(true);
      expect(debuggerApi.detachCalls).toBe(1);
      expect(debuggerApi.sendCommand).toHaveBeenCalledWith(
        "Page.captureScreenshot",
        { format: "jpeg", quality: 80, captureBeyondViewport: false },
        undefined,
      );
    } finally {
      capture.mockRestore();
      manager.destroyAll();
    }
  });

  it("requests reveal without activating the window for pages created through a controlled CDP connection", async () => {
    const { manager, hostWindow } = createRendererRecoveryFixture(91);
    const focus = vi.fn();
    const show = vi.fn();
    const restore = vi.fn();
    const broker = createDesktopBrowserBroker({
      manager,
      product: "Chrome/test",
    });
    broker.registerWindow(
      Object.assign(hostWindow, {
        focus,
        show,
        restore,
        isMinimized: () => true,
      }),
    );
    broker.setHostId("host-1");
    const instance = broker.listInstances()[0]!;
    const scope = {
      instanceId: instance.instanceId,
      generation: instance.generation,
      threadId: "thread-1",
    };
    let socket: WebSocket | null = null;
    try {
      await broker.execute({
        type: "desktop.browser.create_tab",
        ...scope,
        tabId: "automation",
        url: "about:blank",
        presentation: "hidden",
      });
      await broker.execute({
        type: "desktop.browser.acquire_control",
        ...scope,
        leaseId: "lease",
        tabIds: ["automation"],
        controllerLabel: "Agent",
        expiresAt: Date.now() + 60000,
      });
      const connection = await broker.execute({
        type: "desktop.browser.open_connection",
        ...scope,
        leaseId: "lease",
        tabIds: ["automation"],
      });
      if (!("wsEndpoint" in connection)) throw new Error("Expected connection");
      socket = new WebSocket(connection.wsEndpoint);
      await once(socket, "open");
      socket.send(
        JSON.stringify({
          id: 1,
          method: "Target.createTarget",
          params: { url: "https://example.com/new" },
        }),
      );
      await vi.waitFor(() =>
        expect(hostWindow.webContents.sentPayloads).toContainEqual(
          expect.objectContaining({
            threadId: "thread-1",
            desktopTarget: {
              hostId: "host-1",
              instanceId: scope.instanceId,
              generation: scope.generation,
            },
          }),
        ),
      );
      expect(focus).not.toHaveBeenCalled();
      expect(show).not.toHaveBeenCalled();
      expect(restore).not.toHaveBeenCalled();
      const created = manager
        .listTabs({ hostWebContentsId: 91, threadId: "thread-1" })
        .find((tab) => tab.url === "https://example.com/new");
      expect(created).toBeDefined();
      expect(hostWindow.webContents.sentPayloads).toContainEqual({
        tabId: created!.tabId,
        threadId: "thread-1",
        desktopTarget: {
          hostId: "host-1",
          instanceId: scope.instanceId,
          generation: scope.generation,
        },
      });
      expect(broker.getControl(91, created!.tabId)?.control?.leaseId).toBe(
        "lease",
      );
    } finally {
      socket?.terminate();
      broker.dispose();
      manager.destroyAll();
    }
  });

  it("adds a tab a controlled page opens to its lease and keeps the lease when that tab closes itself", async () => {
    const { manager, hostWindow, view } = createRendererRecoveryFixture(91);
    const broker = createDesktopBrowserBroker({
      manager,
      product: "Chrome/test",
    });
    broker.registerWindow(
      Object.assign(hostWindow, {
        focus() {},
        show() {},
        restore() {},
        isMinimized: () => false,
      }),
    );
    broker.setHostId("host-1");
    const instance = broker.listInstances()[0]!;
    const scope = {
      instanceId: instance.instanceId,
      generation: instance.generation,
      threadId: "thread-1",
    };
    let socket: WebSocket | null = null;
    try {
      await broker.execute({
        type: "desktop.browser.acquire_control",
        ...scope,
        leaseId: "lease",
        tabIds: ["browser:a"],
        controllerLabel: "Agent",
        expiresAt: Date.now() + 60_000,
      });
      const connection = await broker.execute({
        type: "desktop.browser.open_connection",
        ...scope,
        leaseId: "lease",
        tabIds: ["browser:a"],
      });
      if (!("wsEndpoint" in connection)) throw new Error("Expected connection");
      socket = new WebSocket(connection.wsEndpoint);
      await once(socket, "open");
      const events: Array<{ method?: string; params?: unknown }> = [];
      socket.on("message", (data) => events.push(JSON.parse(String(data))));
      socket.send(
        JSON.stringify({
          id: 1,
          method: "Target.setDiscoverTargets",
          params: { discover: true, filter: [{ type: "page" }] },
        }),
      );
      const created = () =>
        events.filter((event) => event.method === "Target.targetCreated");
      await vi.waitFor(() => expect(created()).toHaveLength(1));
      const childContents = electronMock.createFakeWebContents();
      view.webContents
        .emitWindowOpen("https://example.com/confirm", {
          frameName: "confirm",
        })
        .createWindow?.({ webContents: childContents });
      const child = manager
        .listTabs({ hostWebContentsId: 91, threadId: "thread-1" })
        .find((tab) => tab.tabId !== "browser:a");
      if (!child) throw new Error("Missing child");
      expect(broker.getControl(91, child.tabId)?.control?.leaseId).toBe(
        "lease",
      );
      await vi.waitFor(() => expect(created()).toHaveLength(2));

      childContents.close();
      await vi.waitFor(() =>
        expect(events).toContainEqual(
          expect.objectContaining({ method: "Target.targetDestroyed" }),
        ),
      );
      expect(broker.getControl(91, "browser:a")?.control?.leaseId).toBe(
        "lease",
      );
      expect(socket.readyState).toBe(WebSocket.OPEN);

      const closed = once(socket, "close");
      view.webContents.close();
      await closed;
    } finally {
      socket?.terminate();
      broker.dispose();
      manager.destroyAll();
    }
  });

  it("revokes native debugger control synchronously on takeover and fences reconnect generations", async () => {
    const { manager, hostWindow, view } = createRendererRecoveryFixture(91);
    const broker = createDesktopBrowserBroker({
      manager,
      product: "Chrome/test",
    });
    broker.registerWindow(
      Object.assign(hostWindow, {
        focus() {},
        show() {},
        restore() {},
        isMinimized: () => false,
      }),
    );
    broker.setHostId("host-1");
    const instance = broker.listInstances()[0];
    if (!instance) throw new Error("Expected registered instance");
    const scope = {
      instanceId: instance.instanceId,
      generation: instance.generation,
      threadId: "thread-1",
    };
    const acquire = (leaseId: string) =>
      broker.execute({
        type: "desktop.browser.acquire_control",
        ...scope,
        leaseId,
        tabIds: ["browser:a"],
        controllerLabel: "Test",
        expiresAt: Date.now() + 60_000,
      });
    let socket: WebSocket | null = null;
    try {
      await acquire("first");
      await expect(acquire("conflict")).rejects.toThrow(
        "already has a controller",
      );
      const connection = await broker.execute({
        type: "desktop.browser.open_connection",
        ...scope,
        leaseId: "first",
        tabIds: ["browser:a"],
      });
      if (!("wsEndpoint" in connection)) throw new Error("Expected connection");
      socket = new WebSocket(connection.wsEndpoint);
      await once(socket, "open");
      socket.send(
        JSON.stringify({
          id: 1,
          method: "Target.setAutoAttach",
          params: {
            autoAttach: true,
            flatten: true,
            waitForDebuggerOnStart: false,
          },
        }),
      );
      await vi.waitFor(() =>
        expect(view.webContents.debugger.isAttached()).toBe(true),
      );
      const closed = once(socket, "close");
      broker.takeOver(91, "browser:a");
      expect(view.webContents.debugger.isAttached()).toBe(false);
      expect(broker.getControl(91, "browser:a")?.control).toBeNull();
      await acquire("replacement");
      expect(broker.getControl(91, "browser:a")?.control?.leaseId).toBe(
        "replacement",
      );
      await closed;
      broker.setHostId(null);
      expect(broker.getControl(91, "browser:a")?.control).toBeNull();
      broker.setHostId("host-1");
      await expect(
        broker.execute({ type: "desktop.browser.list_tabs", ...scope }),
      ).rejects.toThrow("reconnected");
      expect(
        manager.listTabs({ hostWebContentsId: 91, threadId: "thread-1" }),
      ).toHaveLength(1);
    } finally {
      socket?.terminate();
      broker.dispose();
      manager.destroyAll();
    }
  });

  it("creates hidden automation tabs in the hardened browser session and preserves them on presentation attach", () => {
    const { manager, hostWindow } = createRendererRecoveryFixture(91);
    const create = (tabId: string) =>
      manager.createTab({
        hostWindow,
        tabId,
        threadId: "thread-1",
        url: "about:blank",
        viewport: { width: 640, height: 400 },
      });
    const first = create("automation:first");
    create("automation:second");
    const userTab = requireFakeView(0);
    const automated = requireFakeView(1);
    expect(automated.visible).toBe(false);
    expect(automated.webContents.focusCalls).toBe(0);
    for (const view of [automated, requireFakeView(2)]) {
      expect(view.options.webPreferences.partition).toBe(
        userTab.options.webPreferences.partition,
      );
      expect(view.options.webPreferences.backgroundThrottling).toBe(true);
    }
    expect(userTab.options.webPreferences.backgroundThrottling).toBe(true);
    expect(electronMock.fakeSessions).toHaveLength(1);
    expect(electronMock.fakeSessions[0]?.permissionCheckHandler).not.toBeNull();
    attachBrowserTab({
      manager,
      hostWindow,
      tabId: first.tabId,
      url: "https://stale.example",
    });
    expect(
      manager
        .listTabs({ hostWebContentsId: 91, threadId: "thread-1" })
        .find((tab) => tab.tabId === first.tabId)?.generation,
    ).toBe(first.generation);
    expect(automated.webContents.loadURLCalls).toEqual(["about:blank"]);
    manager.closeTab({
      hostWebContentsId: 91,
      threadId: "thread-1",
      tabId: first.tabId,
      generation: first.generation,
    });
    const replacement = create(first.tabId);
    expect(replacement.generation).not.toBe(first.generation);
    expect(() =>
      manager.closeTab({
        hostWebContentsId: 91,
        threadId: "thread-1",
        tabId: first.tabId,
        generation: first.generation,
      }),
    ).toThrow("replaced");
    manager.closeTab({
      hostWebContentsId: 91,
      threadId: "thread-1",
      tabId: replacement.tabId,
      generation: replacement.generation,
    });
    manager.attach({
      hostWindow,
      request: {
        tabId: first.tabId,
        threadId: "thread-1",
        url: "https://stale.example",
        bounds: { x: 0, y: 0, width: 640, height: 400 },
        visible: true,
        existingOnly: true,
      },
    });
    expect(
      manager
        .listTabs({ hostWebContentsId: 91, threadId: "thread-1" })
        .some((tab) => tab.tabId === first.tabId),
    ).toBe(false);
  });

  it("captures bounded hidden pages without focus and rejects a removed target during capture", async () => {
    const { manager, hostWindow, view } = createRendererRecoveryFixture(91);
    manager.setVisible({
      hostWindow,
      request: { tabId: "browser:a", visible: false },
    });
    const tab = manager.listTabs({
      hostWebContentsId: 91,
      threadId: "thread-1",
    })[0];
    if (tab === undefined) throw new Error("Expected native tab");
    const request = {
      hostWebContentsId: 91,
      threadId: tab.threadId,
      tabId: tab.tabId,
      generation: tab.generation,
      maxWidth: 640,
      maxHeight: 640,
      quality: 70,
    };
    const focusCalls = view.webContents.focusCalls;
    const capture = manager.captureTab(request);
    await settlePendingCaptures(view);
    await expect(capture).resolves.toEqual({
      data: Buffer.from("jpeg-bytes"),
      width: 640,
      height: 360,
    });
    expect(view.visible).toBe(false);
    expect(view.webContents.focusCalls).toBe(focusCalls);
    const staleCapture = manager.captureTab(request);
    const rejected = expect(staleCapture).rejects.toThrow("unavailable");
    manager.closeTab(request);
    await settlePendingCaptures(view);
    await rejected;
  });

  it("initiates a new blank page load before announcing the automation target", () => {
    const manager = createDesktopBrowserViewManager();
    const hostWindow = new FakeHostWindow({
      contentBounds: { width: 700, height: 450 },
      webContentsId: 91,
    });
    const observedLoads: string[][] = [];
    manager.subscribeAutomationTabs(() => {
      expect(
        manager.getAutomationTabs({
          hostWebContentsId: 91,
          threadId: "thread-1",
        }),
      ).toHaveLength(1);
      observedLoads.push([...requireFakeView(0).webContents.loadURLCalls]);
    });
    attachBrowserTab({
      manager,
      hostWindow,
      tabId: "browser:blank",
      url: "about:blank",
    });
    expect(observedLoads).toEqual([["about:blank"]]);
  });

  it("preserves navigation when revealing a tab but loads every explicit navigation", () => {
    const { manager, hostWindow, view } = createRendererRecoveryFixture(91);
    manager.setVisible({
      hostWindow,
      request: { tabId: "browser:a", visible: false },
    });
    view.webContents.emitDidNavigate("https://example.com/agent-navigation");

    attachBrowserTab({
      manager,
      hostWindow,
      tabId: "browser:a",
      url: "https://example.com/original",
    });

    expect(electronMock.fakeViews).toHaveLength(1);
    expect(view.visible).toBe(true);
    expect(view.webContents.loadURLCalls).toEqual([
      "https://example.com/original",
    ]);
    expect(view.webContents.getURL()).toBe(
      "https://example.com/agent-navigation",
    );
    expect(hostWindow.webContents.sentPayloads.at(-1)).toMatchObject({
      tabId: "browser:a",
      url: "https://example.com/agent-navigation",
    });

    manager.navigate({
      hostWindow,
      request: { tabId: "browser:a", url: "https://example.com/explicit" },
    });
    expect(view.webContents.loadURLCalls).toEqual([
      "https://example.com/original",
      "https://example.com/explicit",
    ]);

    manager.navigate({
      hostWindow,
      request: { tabId: "browser:a", url: "https://example.com/explicit" },
    });
    expect(view.webContents.loadURLCalls).toEqual([
      "https://example.com/original",
      "https://example.com/explicit",
      "https://example.com/explicit",
    ]);
  });

  it("rejects a different thread reattaching the same native tab without mutating it", () => {
    const { manager, hostWindow, view } = createRendererRecoveryFixture(91);
    const listener = vi.fn();
    manager.subscribeAutomationTabs(listener);
    const originalBounds = [...view.boundsCalls];
    const originalFocusCalls = view.webContents.focusCalls;

    manager.attach({
      hostWindow,
      request: {
        tabId: "browser:a",
        threadId: "thread-other",
        url: "https://example.com/replaced",
        bounds: { x: 0, y: 0, width: 100, height: 100 },
        visible: false,
      },
    });

    expect(view.boundsCalls).toEqual(originalBounds);
    expect(view.visible).toBe(true);
    expect(view.webContents.focusCalls).toBe(originalFocusCalls);
    expect(view.webContents.loadURLCalls).toEqual([
      "https://example.com/original",
    ]);
    expect(electronMock.fakeViews).toHaveLength(1);
    expect(
      manager.getAutomationTabs({
        hostWebContentsId: 91,
        threadId: "thread-other",
      }),
    ).toEqual([]);
    expect(
      manager.getAutomationTabs({
        hostWebContentsId: 91,
        threadId: "thread-1",
      }),
    ).toEqual([{ tabId: "browser:a", webContents: view.webContents }]);
    expect(listener).not.toHaveBeenCalled();
  });

  it("discovers hidden live tabs only in the requested window and thread", () => {
    const { manager, hostWindow, view } = createRendererRecoveryFixture(91);
    manager.setVisible({
      hostWindow,
      request: { tabId: "browser:a", visible: false },
    });
    manager.attach({
      hostWindow,
      request: {
        tabId: "browser:other-thread",
        threadId: "thread-other",
        url: "https://example.com/other",
        bounds: { x: 0, y: 0, width: 100, height: 100 },
        visible: false,
      },
    });
    const otherWindow = new FakeHostWindow({
      contentBounds: { width: 700, height: 450 },
      webContentsId: 910,
    });
    attachBrowserTab({
      manager,
      hostWindow: otherWindow,
      tabId: "browser:a",
      url: "https://example.com",
    });

    expect(
      manager.getAutomationTabs({
        hostWebContentsId: 91,
        threadId: "thread-1",
      }),
    ).toEqual([{ tabId: "browser:a", webContents: view.webContents }]);
    expect(
      manager.getAutomationTabs({
        hostWebContentsId: 910,
        threadId: "thread-1",
      }),
    ).toEqual([
      { tabId: "browser:a", webContents: requireFakeView(2).webContents },
    ]);
    view.webContents.destroyed = true;
    expect(
      manager.getAutomationTabs({
        hostWebContentsId: 91,
        threadId: "thread-1",
      }),
    ).toEqual([]);
  });

  it("publishes favicons, retains them within an origin, and restores cached icons when returning", () => {
    const manager = createDesktopBrowserViewManager();
    const hostWindow = new FakeHostWindow({
      contentBounds: { width: 700, height: 450 },
      webContentsId: 91,
    });
    attachBrowserTab({
      manager,
      hostWindow,
      tabId: "browser:a",
      url: "https://example.com",
    });
    const view = requireFakeView(0);
    const favicon = () =>
      hostWindow.webContents.sentPayloads
        .slice()
        .reverse()
        .find((payload) => "faviconUrl" in payload);
    view.webContents.emitPageFaviconUpdated([
      "file:///private/icon.png",
      "https://example.com/icon.png",
      "https://example.com/icon-large.png",
    ]);
    expect(favicon()).toMatchObject({
      tabId: "browser:a",
      faviconUrl: "https://example.com/icon.png",
      faviconUrls: [
        "https://example.com/icon.png",
        "https://example.com/icon-large.png",
      ],
    });
    view.webContents.emitDidNavigate("https://example.com");
    expect(favicon()).toMatchObject({
      faviconUrl: "https://example.com/icon.png",
    });
    view.webContents.emitDidNavigateInPage("https://example.com/#section");
    expect(favicon()).toMatchObject({
      faviconUrl: "https://example.com/icon.png",
    });
    view.webContents.emitDidNavigate("https://example.com/another-page");
    expect(favicon()).toMatchObject({
      faviconUrl: "https://example.com/icon.png",
    });
    view.webContents.emitPageFaviconUpdated([]);
    expect(favicon()).toMatchObject({
      faviconUrl: "https://example.com/icon.png",
    });
    view.webContents.emitPageFaviconUpdated([
      "https://example.com/favicon.ico",
    ]);
    expect(favicon()).toMatchObject({
      faviconUrls: [
        "https://example.com/favicon.ico",
        "https://example.com/icon.png",
        "https://example.com/icon-large.png",
      ],
    });
    view.webContents.emitPageFaviconUpdated(["https://example.com/icon.png"]);
    view.webContents.emitDidNavigate("https://other.example");
    expect(favicon()).toMatchObject({ faviconUrl: null });
    view.webContents.emitDidNavigate("https://example.com/return");
    expect(favicon()).toMatchObject({
      faviconUrl: "https://example.com/icon.png",
    });
    attachBrowserTab({
      manager,
      hostWindow,
      tabId: "browser:reopened",
      url: "https://example.com/reopened",
    });
    requireFakeView(1).webContents.emitDidNavigate(
      "https://example.com/reopened",
    );
    expect(favicon()).toMatchObject({
      tabId: "browser:reopened",
      faviconUrl: "https://example.com/icon.png",
    });

    view.webContents.emitPageFaviconUpdated(["javascript:alert(1)"]);
    expect(favicon()).toMatchObject({ faviconUrl: null });
  });

  it("bounds cached favicon origins and isolates them between servers", () => {
    const manager = createDesktopBrowserViewManager();
    manager.setServerOrigin("https://server-a.example");
    const hostWindow = new FakeHostWindow({
      contentBounds: { width: 700, height: 450 },
      webContentsId: 91,
    });
    attachBrowserTab({
      manager,
      hostWindow,
      tabId: "browser:cache",
      url: "https://site-0.example",
    });
    const view = requireFakeView(0);
    for (let index = 0; index <= 40; index++) {
      view.webContents.emitDidNavigate(`https://site-${index}.example`);
      view.webContents.emitPageFaviconUpdated([
        `https://site-${index}.example/icon.png`,
      ]);
    }
    const latest = () =>
      hostWindow.webContents.sentPayloads
        .slice()
        .reverse()
        .find((payload) => "faviconUrl" in payload);
    view.webContents.emitDidNavigate("https://site-0.example");
    expect(latest()).toMatchObject({ faviconUrl: null, faviconUrls: [] });
    view.webContents.emitDidNavigate("https://site-40.example");
    expect(latest()).toMatchObject({
      faviconUrl: "https://site-40.example/icon.png",
    });
    manager.setServerOrigin("https://server-b.example");
    attachBrowserTab({
      manager,
      hostWindow,
      tabId: "browser:cache",
      url: "https://site-40.example",
    });
    requireFakeView(1).webContents.emitDidNavigate("https://site-40.example");
    expect(latest()).toMatchObject({ faviconUrl: null, faviconUrls: [] });
    manager.setServerOrigin("https://server-a.example");
    view.webContents.emitDidNavigate("https://site-39.example");
    expect(latest()).toMatchObject({
      faviconUrl: "https://site-39.example/icon.png",
    });
    manager.destroyAll();
  });

  it("notifies subscribers of native creation and hidden navigation until unsubscribed", () => {
    const manager = createDesktopBrowserViewManager();
    const hostWindow = new FakeHostWindow({
      contentBounds: { width: 700, height: 450 },
      webContentsId: 91,
    });
    const snapshots: Array<
      Array<{ tabId: string; url: string; title: string }>
    > = [];
    const unsubscribe = manager.subscribeAutomationTabs(() => {
      snapshots.push(
        manager
          .getAutomationTabs({ hostWebContentsId: 91, threadId: "thread-1" })
          .map(({ tabId, webContents }) => ({
            tabId,
            url: webContents.getURL(),
            title: webContents.getTitle(),
          })),
      );
    });
    attachBrowserTab({
      manager,
      hostWindow,
      tabId: "browser:a",
      url: "https://example.com",
    });
    expect(snapshots).toEqual([
      [{ tabId: "browser:a", url: "https://example.com", title: "" }],
    ]);
    manager.setVisible({
      hostWindow,
      request: { tabId: "browser:a", visible: false },
    });
    const view = requireFakeView(0);
    view.webContents.emitDidNavigate("https://example.com/next");
    view.webContents.emitDidNavigateInPage("https://example.com/next#section");
    view.webContents.emitPageTitleUpdated("Next");
    expect(snapshots.slice(1)).toEqual([
      [{ tabId: "browser:a", url: "https://example.com/next", title: "" }],
      [
        {
          tabId: "browser:a",
          url: "https://example.com/next#section",
          title: "",
        },
      ],
      [
        {
          tabId: "browser:a",
          url: "https://example.com/next#section",
          title: "Next",
        },
      ],
    ]);
    unsubscribe();
    view.webContents.emitDidNavigate("https://example.com/ignored");
    expect(snapshots).toHaveLength(4);
  });

  it.each(["visibility", "destroyed", "detach"] as const)(
    "tolerates a missing guest during %s",
    (operation) => {
      const { manager, hostWindow, view } = createRendererRecoveryFixture(94);
      const guest = view.webContents;
      if (operation !== "destroyed") guest.destroyed = true;
      Object.defineProperty(view, "webContents", { get: () => undefined });
      expect(() => {
        if (operation === "visibility") {
          manager.setVisible({
            hostWindow,
            request: { tabId: "browser:a", visible: false },
          });
        } else if (operation === "destroyed") {
          guest.close();
        } else {
          manager.detach({ hostWindow, tabId: "browser:a" });
        }
      }).not.toThrow();
      manager.destroyAll();
    },
  );

  it.each(["guest", "releaseWindow", "destroyAll"] as const)(
    "cleans up through %s after the host is destroyed",
    (operation) => {
      const { manager, hostWindow, view } = createRendererRecoveryFixture(91);
      const onTabsChanged = vi.fn();
      manager.subscribeAutomationTabs(onTabsChanged);
      hostWindow.destroyed = true;
      hostWindow.webContents.destroyed = true;
      Object.defineProperty(hostWindow.webContents, "id", {
        get: () => {
          throw new TypeError("Object has been destroyed");
        },
      });

      expect(() => {
        if (operation === "guest") view.webContents.close();
        if (operation === "releaseWindow") manager.releaseWindow(91);
        if (operation === "destroyAll") manager.destroyAll();
      }).not.toThrow();
      expect(
        manager.getAutomationTabs({
          hostWebContentsId: 91,
          threadId: "thread-1",
        }),
      ).toEqual([]);
      expect(view.webContents.isDestroyed()).toBe(true);
      expect(onTabsChanged).toHaveBeenCalledTimes(1);
      expect(hostWindow.contentView.removedViews).toEqual([]);
      manager.destroyAll();
      expect(onTabsChanged).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["detach", "releaseWindow", "destroyAll", "destroyed"] as const)(
    "notifies once after removing a native target through %s",
    (operation) => {
      const { manager, hostWindow, view } = createRendererRecoveryFixture(91);
      const snapshots: number[] = [];
      manager.subscribeAutomationTabs(() => {
        snapshots.push(
          manager.getAutomationTabs({
            hostWebContentsId: 91,
            threadId: "thread-1",
          }).length,
        );
      });
      if (operation === "detach")
        manager.detach({ hostWindow, tabId: "browser:a" });
      if (operation === "releaseWindow") manager.releaseWindow(91);
      if (operation === "destroyAll") manager.destroyAll();
      if (operation === "destroyed") view.webContents.close();
      expect(snapshots).toEqual([0]);
      expect(view.webContents.isDestroyed()).toBe(true);
      manager.destroyAll();
      expect(snapshots).toEqual([0]);
    },
  );

  it("forwards resolved browser shortcuts and suppresses the untrusted page", () => {
    const dispatchAppCommand = vi.fn();
    const focusHostWebContents = vi.fn();
    const resolveAppCommand = vi.fn(
      (input: { key: string; metaKey: boolean }) =>
        input.key === "l" && input.metaKey
          ? ("browser.focusLocation" as const)
          : null,
    );
    const manager = createDesktopBrowserViewManager({
      dispatchAppCommand,
      focusHostWebContents,
      partition: "persist:test",
      resolveAppCommand,
    });
    const hostWindow = new FakeHostWindow({
      contentBounds: { width: 700, height: 450 },
      webContentsId: 50,
    });

    attachBrowserTab({
      manager,
      hostWindow,
      tabId: "browser:a",
      url: "https://example.com",
    });
    const webContents = requireFakeView(0).webContents;

    expect(webContents.emitBeforeInput({ key: "l", meta: true })).toBe(true);
    expect(focusHostWebContents).toHaveBeenCalledWith(50);
    expect(dispatchAppCommand).toHaveBeenCalledWith({
      command: "browser.focusLocation",
      hostWebContentsId: 50,
    });
    expect(
      webContents.emitBeforeInput({
        isAutoRepeat: true,
        key: "l",
        meta: true,
      }),
    ).toBe(false);
    expect(dispatchAppCommand).toHaveBeenCalledTimes(1);
  });

  it.each([
    "browser.find",
    "panel.previousTab",
    "panel.nextTab",
    "pane.focus.previous",
    "pane.focus.next",
  ] as const)(
    "takes host focus for %s so the selected target can receive typing",
    (command) => {
      const dispatchAppCommand = vi.fn();
      const focusHostWebContents = vi.fn();
      const manager = createDesktopBrowserViewManager({
        dispatchAppCommand,
        focusHostWebContents,
        partition: "persist:test",
        resolveAppCommand: (input) =>
          input.key === "f" && input.metaKey ? command : null,
      });
      const hostWindow = new FakeHostWindow({
        contentBounds: { width: 700, height: 450 },
        webContentsId: 51,
      });

      attachBrowserTab({
        manager,
        hostWindow,
        tabId: "browser:a",
        url: "https://example.com",
      });
      const webContents = requireFakeView(0).webContents;

      expect(webContents.emitBeforeInput({ key: "f", meta: true })).toBe(true);
      expect(focusHostWebContents).toHaveBeenCalledWith(51);
      expect(dispatchAppCommand).toHaveBeenCalledWith({
        command,
        hostWebContentsId: 51,
      });
    },
  );

  it.each(["pane.focus.previous", "pane.focus.next"] as const)(
    "leaves native page focus and input untouched when %s is unavailable",
    (command) => {
      let splitNavigationEnabled = false;
      const dispatchAppCommand = vi.fn();
      const focusHostWebContents = vi.fn();
      const manager = createDesktopBrowserViewManager({
        dispatchAppCommand,
        focusHostWebContents,
        partition: "persist:test",
        resolveAppCommand: (input, hostWebContentsId) =>
          resolveDesktopBrowserAppCommand({
            input,
            platform: "darwin",
            splitNavigationEnabled:
              splitNavigationEnabled && hostWebContentsId === 51,
            keybindings: [
              {
                command,
                desktopOnly: false,
                shortcut: {
                  key: "ArrowRight",
                  mod: true,
                  control: true,
                  meta: false,
                  alt: false,
                  shift: false,
                },
                when: {
                  all: ["mainSurface", "splitActive"],
                  none: ["modalOpen"],
                },
              },
            ],
          }),
      });
      const hostWindow = new FakeHostWindow({
        contentBounds: { width: 700, height: 450 },
        webContentsId: 51,
      });
      attachBrowserTab({
        manager,
        hostWindow,
        tabId: "browser:a",
        url: "https://example.com",
      });
      const webContents = requireFakeView(0).webContents;

      expect(
        webContents.emitBeforeInput({
          key: "ArrowRight",
          meta: true,
          control: true,
        }),
      ).toBe(false);
      expect(focusHostWebContents).not.toHaveBeenCalled();
      expect(dispatchAppCommand).not.toHaveBeenCalled();

      splitNavigationEnabled = true;
      expect(
        webContents.emitBeforeInput({
          key: "ArrowRight",
          meta: true,
          control: true,
        }),
      ).toBe(true);
      expect(focusHostWebContents).toHaveBeenCalledWith(51);
      expect(dispatchAppCommand).toHaveBeenCalledWith({
        command,
        hostWebContentsId: 51,
      });

      splitNavigationEnabled = false;
      expect(
        webContents.emitBeforeInput({
          key: "ArrowRight",
          meta: true,
          control: true,
        }),
      ).toBe(false);
      expect(focusHostWebContents).toHaveBeenCalledTimes(1);
      expect(dispatchAppCommand).toHaveBeenCalledTimes(1);
    },
  );

  it("drives webContents find-in-page and relays results to the host renderer", () => {
    const manager = createDesktopBrowserViewManager({
      partition: "persist:test",
    });
    const hostWindow = new FakeHostWindow({
      contentBounds: { width: 700, height: 450 },
      webContentsId: 52,
    });
    attachBrowserTab({
      manager,
      hostWindow,
      tabId: "browser:a",
      url: "https://example.com",
    });
    const webContents = requireFakeView(0).webContents;

    manager.findInPage({
      hostWindow,
      request: {
        tabId: "browser:a",
        text: "needle",
        forward: true,
        newSession: true,
      },
    });
    manager.findInPage({
      hostWindow,
      request: {
        tabId: "browser:a",
        text: "needle",
        forward: false,
        newSession: false,
      },
    });
    manager.findInPage({
      hostWindow,
      request: {
        tabId: "browser:missing",
        text: "needle",
        forward: true,
        newSession: true,
      },
    });
    manager.stopFindInPage({
      hostWindow,
      request: { tabId: "browser:a", action: "clearSelection" },
    });

    expect(webContents.findInPageCalls).toEqual([
      { text: "needle", options: { forward: true, findNext: true } },
      { text: "needle", options: { forward: false, findNext: false } },
    ]);
    expect(webContents.stopFindInPageCalls).toEqual(["clearSelection"]);

    webContents.emitFoundInPage({
      requestId: 7,
      activeMatchOrdinal: 2,
      matches: 9,
      finalUpdate: true,
      selectionArea: { x: 0, y: 0, width: 10, height: 10 },
    });
    expect(findResultPushesOf(hostWindow)).toEqual([]);
  });

  it("relays only results of the latest find request and none after stop", () => {
    const manager = createDesktopBrowserViewManager({
      partition: "persist:test",
    });
    const hostWindow = new FakeHostWindow({
      contentBounds: { width: 700, height: 450 },
      webContentsId: 53,
    });
    attachBrowserTab({
      manager,
      hostWindow,
      tabId: "browser:a",
      url: "https://example.com",
    });
    const webContents = requireFakeView(0).webContents;
    const findRequest = {
      tabId: "browser:a",
      text: "needle",
      forward: true,
      newSession: true,
    };
    const resultArea = { x: 0, y: 0, width: 10, height: 10 };

    manager.findInPage({ hostWindow, request: findRequest });
    manager.findInPage({
      hostWindow,
      request: { ...findRequest, text: "nee" },
    });
    webContents.emitFoundInPage({
      requestId: 1,
      activeMatchOrdinal: 1,
      matches: 3,
      finalUpdate: true,
      selectionArea: resultArea,
    });
    webContents.emitFoundInPage({
      requestId: 2,
      activeMatchOrdinal: 1,
      matches: 12,
      finalUpdate: false,
      selectionArea: resultArea,
    });
    expect(findResultPushesOf(hostWindow)).toEqual([
      {
        tabId: "browser:a",
        requestId: 2,
        activeMatchOrdinal: 1,
        matches: 12,
        finalUpdate: false,
      },
    ]);

    manager.stopFindInPage({
      hostWindow,
      request: { tabId: "browser:a", action: "clearSelection" },
    });
    webContents.emitFoundInPage({
      requestId: 2,
      activeMatchOrdinal: 1,
      matches: 12,
      finalUpdate: true,
      selectionArea: resultArea,
    });
    expect(findResultPushesOf(hostWindow)).toHaveLength(1);
  });

  it.each([
    {
      name: "a loopback popup",
      tabUrl: "http://localhost:5173/",
      popupUrl: "http://localhost:38886/",
      details: { frameName: "_blank" },
    },
    {
      name: "a public popup",
      tabUrl: "https://example.com/",
      popupUrl: "https://example.com/docs",
      details: { frameName: "_blank" },
    },
    {
      name: "a noopener blank link",
      tabUrl: "https://example.com/",
      popupUrl: "https://example.com/docs",
      details: { features: "noopener,noreferrer", frameName: "_blank" },
    },
  ])(
    "surfaces $name as an in-panel tab with its source tab id, never a native window",
    ({ tabUrl, popupUrl, details }) => {
      const manager = createDesktopBrowserViewManager({
        partition: "persist:test",
      });
      const hostWindow = new FakeHostWindow({
        contentBounds: { width: 700, height: 450 },
        webContentsId: 58,
      });

      attachBrowserTab({
        manager,
        hostWindow,
        tabId: "browser:a",
        url: tabUrl,
      });
      const view = requireFakeView(0);

      expect(
        view.webContents.emitWindowOpen(popupUrl, {
          disposition: "foreground-tab",
          ...details,
        }),
      ).toEqual({ action: "deny" });
      expect(electronMock.fakeWindows).toEqual([]);
      expect(openTabPushesOf(hostWindow)).toEqual([popupUrl]);
      expect(scopedOpenTabPushesOf(hostWindow)).toEqual([
        { tabId: "browser:a", url: popupUrl },
      ]);
    },
  );

  it("adopts a Chromium child tab of a controlled page without replaying its URL", () => {
    const { manager, hostWindow, view } = createRendererRecoveryFixture(91);
    const scope = { hostWebContentsId: 91, threadId: "thread-1" };
    const [source] = manager.listTabs(scope);
    if (!source) throw new Error("Missing source");
    manager.setTabLeased(
      { ...scope, tabId: source.tabId, generation: source.generation },
      true,
    );
    const observed = vi.fn();
    manager.subscribeAutomationTabs(observed);
    const decision = view.webContents.emitWindowOpen(
      "https://example.com/confirm",
      { frameName: "confirm" },
    );
    expect(decision.action).toBe("allow");
    const contents = electronMock.createFakeWebContents();
    expect(decision.createWindow?.({ webContents: contents })).toBe(contents);
    const [child] = manager
      .listTabs(scope)
      .filter((tab) => tab.tabId !== source.tabId);
    if (!child) throw new Error("Missing child");
    expect(observed).toHaveBeenCalledWith({
      ...scope,
      tabId: child.tabId,
      generation: child.generation,
      openerTabId: source.tabId,
    });
    expect(contents.loadURLCalls).toEqual([]);
    expect(openTabPushesOf(hostWindow)).toEqual([]);
    expect(manager.listTabs({ ...scope, threadId: "another-thread" })).toEqual(
      [],
    );
  });

  it("keeps a hidden child of an agent tab resident and adopts the tabs it opens", () => {
    vi.useFakeTimers();
    try {
      const manager = createDesktopBrowserViewManager();
      const hostWindow = new FakeHostWindow({
        webContentsId: 92,
        contentBounds: { width: 1000, height: 800 },
      });
      manager.createTab({
        hostWindow,
        tabId: "browser:agent",
        threadId: "thread-1",
        url: "https://example.com/start",
        viewport: { width: 800, height: 600 },
      });
      const scope = { hostWebContentsId: 92, threadId: "thread-1" };
      const childContents = electronMock.createFakeWebContents();
      requireFakeView(0)
        .webContents.emitWindowOpen("https://example.com/confirm", {
          frameName: "confirm",
        })
        .createWindow?.({ webContents: childContents });
      const child = manager
        .listTabs(scope)
        .find((tab) => tab.tabId !== "browser:agent");
      if (!child) throw new Error("Missing child");
      manager.setVisible({
        hostWindow,
        request: { tabId: child.tabId, visible: true },
      });
      manager.setVisible({
        hostWindow,
        request: { tabId: child.tabId, visible: false },
      });
      vi.advanceTimersByTime(6 * 60_000);
      expect(childContents.isDestroyed()).toBe(false);
      const nested = childContents.emitWindowOpen(
        "https://example.com/nested",
        { frameName: "nested" },
      );
      expect(nested.action).toBe("allow");
      expect(openTabPushesOf(hostWindow)).toEqual([]);
      manager.destroyAll();
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens popup dispositions in a hardened native window", () => {
    const manager = createDesktopBrowserViewManager({
      partition: "persist:test",
    });
    const hostWindow = new FakeHostWindow({
      contentBounds: { width: 700, height: 450 },
      webContentsId: 62,
    });

    attachBrowserTab({
      manager,
      hostWindow,
      tabId: "browser:a",
      url: "https://www.notion.so/",
    });
    const view = requireFakeView(0);
    const decision = view.webContents.emitWindowOpen(
      "https://accounts.google.com/o/oauth2/auth",
      {
        disposition: "new-window",
        features: "width=520,height=700",
        frameName: "oauth",
      },
    );

    expect(decision.action).toBe("allow");
    expect(openTabPushesOf(hostWindow)).toEqual([]);
    expect(scopedOpenTabPushesOf(hostWindow)).toEqual([]);
    if (decision.createWindow === undefined) {
      throw new Error("Expected the popup decision to create a window.");
    }

    const childContents = electronMock.createFakeWebContents();
    const popupContents = decision.createWindow({
      alwaysOnTop: true,
      frame: false,
      height: 4_000,
      show: false,
      title: "bb sign in",
      transparent: true,
      width: 10,
      webContents: childContents,
      x: 0,
      y: 0,
      webPreferences: {
        contextIsolation: false,
        nodeIntegration: true,
        partition: "persist:untrusted",
        sandbox: false,
        webSecurity: false,
      },
    });
    const popupWindow = electronMock.fakeWindows[0];
    if (popupWindow === undefined) {
      throw new Error("Expected a popup window to be created.");
    }

    expect(popupContents).toBe(childContents);
    expect(popupWindow.loadURLCalls).toEqual([]);
    expect(popupWindow.options).toEqual({
      center: true,
      frame: true,
      height: 900,
      show: true,
      transparent: false,
      width: 320,
      webContents: childContents,
      webPreferences: {
        allowRunningInsecureContent: false,
        contextIsolation: true,
        nodeIntegration: false,
        partition: "persist:test",
        sandbox: true,
        webSecurity: true,
      },
    });
    expect(popupWindow.titleCalls).toEqual(["bb browser popup"]);
    childContents.emitDidNavigate("https://accounts.google.com/oauth2/auth");
    expect(popupWindow.titleCalls.at(-1)).toBe(
      "bb browser — https://accounts.google.com",
    );
    expect(childContents.emitPageTitleUpdated("Google Sign In")).toBe(true);
    expect(popupWindow.titleCalls.at(-1)).toBe(
      "bb browser — https://accounts.google.com",
    );
    expect(popupContents.emitWindowOpen("https://example.com/nested")).toEqual({
      action: "deny",
    });
    manager.destroyAll();
    expect(popupWindow.closeCalls).toBe(0);
    expect(popupWindow.destroyCalls).toBe(1);
  });

  it("loads the URL itself when Electron supplies no child webContents", () => {
    const manager = createDesktopBrowserViewManager({
      partition: "persist:test",
    });
    const hostWindow = new FakeHostWindow({
      contentBounds: { width: 700, height: 450 },
      webContentsId: 66,
    });

    attachBrowserTab({
      manager,
      hostWindow,
      tabId: "browser:a",
      url: "https://example.com/",
    });
    const view = requireFakeView(0);
    const decision = view.webContents.emitWindowOpen(
      "https://example.com/docs",
      { disposition: "new-window" },
    );

    expect(decision.action).toBe("allow");
    if (decision.createWindow === undefined) {
      throw new Error("Expected the popup decision to create a window.");
    }
    decision.createWindow({});
    expect(electronMock.fakeWindows[0]?.loadURLCalls).toEqual([
      "https://example.com/docs",
    ]);
  });

  it("supports blank-first OAuth navigation with secure remote URLs", () => {
    const manager = createDesktopBrowserViewManager({
      partition: "persist:test",
    });
    const hostWindow = new FakeHostWindow({
      contentBounds: { width: 700, height: 450 },
      webContentsId: 64,
    });

    attachBrowserTab({
      manager,
      hostWindow,
      tabId: "browser:a",
      url: "https://example.com/",
    });
    const view = requireFakeView(0);
    const decision = view.webContents.emitWindowOpen("about:blank", {
      disposition: "new-window",
      features: "width=520,height=700",
      frameName: "oauth",
    });

    expect(decision.action).toBe("allow");
    if (decision.createWindow === undefined) {
      throw new Error("Expected the blank OAuth popup to create a window.");
    }
    const childContents = electronMock.createFakeWebContents();
    decision.createWindow({ webContents: childContents });

    expect(
      childContents.emitWillFrameNavigate(
        "https://accounts.google.com/o/oauth2/auth",
        true,
      ),
    ).toBe(false);
    expect(
      childContents.emitWillFrameNavigate(
        "http://accounts.google.com/oauth2/auth",
        true,
      ),
    ).toBe(true);
    expect(
      childContents.emitWillRedirect("http://evil.example/steal", true),
    ).toBe(true);
    expect(
      childContents.emitWillFrameNavigate(
        "http://127.0.0.1:38886/callback",
        true,
      ),
    ).toBe(false);
  });

  it("caps live native popups across successive rate windows", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-03T12:00:00Z"));
    const manager = createDesktopBrowserViewManager({
      partition: "persist:test",
    });
    const hostWindow = new FakeHostWindow({
      contentBounds: { width: 700, height: 450 },
      webContentsId: 65,
    });

    attachBrowserTab({
      manager,
      hostWindow,
      tabId: "browser:a",
      url: "https://example.com/",
    });
    const view = requireFakeView(0);
    const openPopup = (): FakeWindowOpenDecision => {
      const decision = view.webContents.emitWindowOpen(
        "https://accounts.google.com/o/oauth2/auth",
        {
          disposition: "new-window",
          features: "width=520,height=700",
          frameName: "oauth",
        },
      );
      if (decision.createWindow !== undefined) {
        decision.createWindow({
          webContents: electronMock.createFakeWebContents(),
        });
      }
      return decision;
    };

    expect(openPopup().action).toBe("allow");
    expect(openPopup().action).toBe("allow");
    expect(openPopup().action).toBe("allow");
    vi.advanceTimersByTime(10_001);
    expect(openPopup()).toEqual({ action: "deny" });

    electronMock.fakeWindows[0]?.destroy();
    expect(openPopup().action).toBe("allow");
    manager.destroyAll();
  });

  it("snapshots then hides visible views on resize, revealing them clamped to the shrunken window", async () => {
    const manager = createDesktopBrowserViewManager({
      partition: "persist:test",
    });
    const hostWindow = new FakeHostWindow({
      contentBounds: { width: 700, height: 450 },
      webContentsId: 41,
    });

    manager.attach({
      hostWindow,
      request: {
        threadId: "thread-1",
        tabId: "browser:a",
        url: "",
        bounds: { x: 100, y: 50, width: 500, height: 350 },
        visible: true,
      },
    });

    const view = electronMock.fakeViews[0];
    expect(view).toBeDefined();
    if (view === undefined) {
      throw new Error("Expected the browser view to be created.");
    }
    expect(view.boundsCalls[0]).toEqual({
      x: 100,
      y: 50,
      width: 500,
      height: 350,
    });
    expect(view.visible).toBe(true);

    manager.beginWindowResize(hostWindow);
    await settlePendingCaptures(view);
    expect(view.visible).toBe(false);
    expect(snapshotPushesOf(hostWindow)).toEqual([
      {
        tabId: "browser:a",
        dataUrl: `data:image/jpeg;base64,${Buffer.from("jpeg-bytes").toString("base64")}`,
      },
    ]);

    hostWindow.contentBounds = { width: 400, height: 300 };
    manager.endWindowResize(hostWindow);

    expect(view.boundsCalls[1]).toEqual({
      x: 100,
      y: 50,
      width: 300,
      height: 250,
    });
    expect(view.visible).toBe(true);
    expect(snapshotPushesOf(hostWindow).at(-1)).toEqual({
      tabId: "browser:a",
      dataUrl: null,
    });

    manager.beginWindowResize(hostWindow);
    await settlePendingCaptures(view);
    hostWindow.contentBounds = { width: 700, height: 450 };
    manager.endWindowResize(hostWindow);

    expect(view.boundsCalls[2]).toEqual({
      x: 100,
      y: 50,
      width: 500,
      height: 350,
    });
    expect(view.visible).toBe(true);
  });

  it("drops a capture that resolves after the resize burst already ended", async () => {
    const manager = createDesktopBrowserViewManager({
      partition: "persist:test",
    });
    const hostWindow = new FakeHostWindow({
      contentBounds: { width: 700, height: 450 },
      webContentsId: 46,
    });

    manager.attach({
      hostWindow,
      request: {
        threadId: "thread-1",
        tabId: "browser:a",
        url: "",
        bounds: { x: 100, y: 50, width: 500, height: 350 },
        visible: true,
      },
    });

    const view = electronMock.fakeViews[0];
    expect(view).toBeDefined();
    if (view === undefined) {
      throw new Error("Expected the browser view to be created.");
    }

    manager.beginWindowResize(hostWindow);
    manager.endWindowResize(hostWindow);
    await settlePendingCaptures(view);

    const bitmapPushes = snapshotPushesOf(hostWindow).filter(
      (push) => push.dataUrl !== null,
    );
    expect(bitmapPushes).toHaveLength(0);
    expect(view.visible).toBe(true);
  });

  it("applies renderer pushes that land mid-resize on the reveal", async () => {
    const manager = createDesktopBrowserViewManager({
      partition: "persist:test",
    });
    const hostWindow = new FakeHostWindow({
      contentBounds: { width: 700, height: 450 },
      webContentsId: 44,
    });

    manager.attach({
      hostWindow,
      request: {
        threadId: "thread-1",
        tabId: "browser:a",
        url: "",
        bounds: { x: 100, y: 50, width: 500, height: 350 },
        visible: true,
      },
    });

    const view = electronMock.fakeViews[0];
    expect(view).toBeDefined();
    if (view === undefined) {
      throw new Error("Expected the browser view to be created.");
    }

    manager.beginWindowResize(hostWindow);
    await settlePendingCaptures(view);
    hostWindow.contentBounds = { width: 500, height: 300 };
    manager.setBounds({
      hostWindow,
      request: {
        tabId: "browser:a",
        bounds: { x: 200, y: 90, width: 400, height: 300 },
      },
    });
    manager.endWindowResize(hostWindow);

    expect(view.boundsCalls.at(-1)).toEqual({
      x: 200,
      y: 90,
      width: 300,
      height: 210,
    });
    expect(view.visible).toBe(true);
  });

  it("defers renderer visibility changes made during a resize burst to the reveal", () => {
    const manager = createDesktopBrowserViewManager({
      partition: "persist:test",
    });
    const hostWindow = new FakeHostWindow({
      contentBounds: { width: 700, height: 450 },
      webContentsId: 45,
    });

    manager.attach({
      hostWindow,
      request: {
        threadId: "thread-1",
        tabId: "browser:a",
        url: "",
        bounds: { x: 100, y: 50, width: 500, height: 350 },
        visible: false,
      },
    });

    const view = electronMock.fakeViews[0];
    expect(view).toBeDefined();
    if (view === undefined) {
      throw new Error("Expected the browser view to be created.");
    }

    manager.beginWindowResize(hostWindow);
    manager.setVisible({
      hostWindow,
      request: { tabId: "browser:a", visible: true },
    });
    expect(view.visible).toBe(false);

    manager.endWindowResize(hostWindow);
    expect(view.visible).toBe(true);
  });

  it("keeps hidden views hidden and untouched across a resize burst", () => {
    const manager = createDesktopBrowserViewManager({
      partition: "persist:test",
    });
    const hostWindow = new FakeHostWindow({
      contentBounds: { width: 700, height: 450 },
      webContentsId: 42,
    });

    manager.attach({
      hostWindow,
      request: {
        threadId: "thread-1",
        tabId: "browser:a",
        url: "",
        bounds: { x: 100, y: 50, width: 500, height: 350 },
        visible: false,
      },
    });

    const view = electronMock.fakeViews[0];
    expect(view).toBeDefined();
    if (view === undefined) {
      throw new Error("Expected the browser view to be created.");
    }

    manager.beginWindowResize(hostWindow);
    hostWindow.contentBounds = { width: 400, height: 300 };
    manager.endWindowResize(hostWindow);

    expect(view.boundsCalls).toHaveLength(1);
    expect(view.visible).toBe(false);
  });

  it("reports user focus but suppresses programmatic focus used for restoration", () => {
    const manager = createDesktopBrowserViewManager({
      partition: "persist:test",
    });
    const hostWindow = new FakeHostWindow({
      contentBounds: { width: 700, height: 450 },
      webContentsId: 79,
    });

    manager.attach({
      hostWindow,
      request: {
        threadId: "thread-1",
        tabId: "browser:a",
        url: "https://example.com",
        bounds: { x: 100, y: 50, width: 500, height: 350 },
        visible: true,
      },
    });
    const view = requireFakeView(0);
    expect(hostWindow.webContents.sentChannels).not.toContain(
      "bb-desktop:browser:focused",
    );

    manager.focus({ hostWindow, tabId: "browser:a" });
    expect(hostWindow.webContents.sentChannels).not.toContain(
      "bb-desktop:browser:focused",
    );

    view.webContents.emitFocus();
    expect(hostWindow.webContents.sentChannels).toContain(
      "bb-desktop:browser:focused",
    );
    expect(hostWindow.webContents.sentPayloads.at(-1)).toEqual({
      tabId: "browser:a",
    });
  });

  it("defers hidden memory-eviction recovery until the panel shows the current page", () => {
    vi.useFakeTimers();
    const { hostWindow, manager, view } = createRendererRecoveryFixture(75);
    view.webContents.emitDidNavigate("https://example.com/current");
    manager.setVisible({
      hostWindow,
      request: { tabId: "browser:a", visible: false },
    });

    view.webContents.emitRenderProcessGone({
      exitCode: 0,
      reason: "memory-eviction",
    });

    expect(view.webContents.reloadCalls).toBe(0);
    expect(view.visible).toBe(false);

    manager.setVisible({
      hostWindow,
      request: { tabId: "browser:a", visible: true },
    });
    expect(view.visible).toBe(false);
    vi.runOnlyPendingTimers();

    expect(view.webContents.reloadCalls).toBe(1);
    expect(view.webContents.getURL()).toBe("https://example.com/current");
    expect(electronMock.fakeViews).toHaveLength(1);
    expect(view.visible).toBe(true);
  });

  it("stops automatic recovery after two repeated renderer crashes", () => {
    vi.useFakeTimers();
    const { hostWindow, view } = createRendererRecoveryFixture(76);

    for (let attempt = 1; attempt <= 2; attempt += 1) {
      view.webContents.emitRenderProcessGone({
        exitCode: 1,
        reason: "crashed",
      });
      expect(view.visible).toBe(false);
      vi.runOnlyPendingTimers();
      expect(view.webContents.reloadCalls).toBe(attempt);
      expect(view.visible).toBe(true);
    }

    view.webContents.emitRenderProcessGone({
      exitCode: 1,
      reason: "crashed",
    });
    vi.runOnlyPendingTimers();

    expect(view.webContents.reloadCalls).toBe(2);
    expect(view.visible).toBe(false);
    expect(hostWindow.webContents.sentPayloads.at(-1)).toMatchObject({
      tabId: "browser:a",
      errorText: "The page renderer stopped repeatedly",
    });
  });

  it.each(["launch-failed", "integrity-failure"] as const)(
    "does not automatically retry a %s renderer failure",
    (reason) => {
      vi.useFakeTimers();
      const { hostWindow, view } = createRendererRecoveryFixture(77);

      view.webContents.emitRenderProcessGone({ exitCode: 1, reason });
      vi.runOnlyPendingTimers();

      expect(view.webContents.reloadCalls).toBe(0);
      expect(view.visible).toBe(false);
      expect(hostWindow.webContents.sentPayloads.at(-1)).toMatchObject({
        tabId: "browser:a",
        errorText: "The page renderer could not start",
      });
    },
  );

  it("resets the renderer recovery limit after a page finishes loading", () => {
    vi.useFakeTimers();
    const { view } = createRendererRecoveryFixture(78);

    view.webContents.emitRenderProcessGone({
      exitCode: 1,
      reason: "crashed",
    });
    vi.runOnlyPendingTimers();
    view.webContents.emitDidFinishLoad();
    view.webContents.emitRenderProcessGone({
      exitCode: 1,
      reason: "crashed",
    });
    vi.runOnlyPendingTimers();

    expect(view.webContents.reloadCalls).toBe(2);
    expect(view.visible).toBe(true);
  });

  it("focuses on a real hidden → visible setVisible transition only once", () => {
    const manager = createDesktopBrowserViewManager({
      partition: "persist:test",
    });
    const hostWindow = new FakeHostWindow({
      contentBounds: { width: 700, height: 450 },
      webContentsId: 72,
    });

    manager.attach({
      hostWindow,
      request: {
        threadId: "thread-1",
        tabId: "browser:a",
        url: "",
        bounds: { x: 100, y: 50, width: 500, height: 350 },
        visible: false,
      },
    });

    const view = requireFakeView(0);
    expect(view.webContents.focusCalls).toBe(0);

    manager.setVisible({
      hostWindow,
      request: { tabId: "browser:a", visible: true },
    });
    expect(view.webContents.focusCalls).toBe(1);

    manager.setVisible({
      hostWindow,
      request: { tabId: "browser:a", visible: true },
    });
    expect(view.webContents.focusCalls).toBe(1);
  });

  it("re-focuses after a hide → show cycle", () => {
    const manager = createDesktopBrowserViewManager({
      partition: "persist:test",
    });
    const hostWindow = new FakeHostWindow({
      contentBounds: { width: 700, height: 450 },
      webContentsId: 73,
    });

    manager.attach({
      hostWindow,
      request: {
        threadId: "thread-1",
        tabId: "browser:a",
        url: "",
        bounds: { x: 100, y: 50, width: 500, height: 350 },
        visible: true,
      },
    });

    const view = requireFakeView(0);
    expect(view.webContents.focusCalls).toBe(1);

    manager.setVisible({
      hostWindow,
      request: { tabId: "browser:a", visible: false },
    });
    expect(view.webContents.focusCalls).toBe(1);

    manager.setVisible({
      hostWindow,
      request: { tabId: "browser:a", visible: true },
    });
    expect(view.webContents.focusCalls).toBe(2);
  });

  it("does not let an unfocused split view steal focus on mount or restore", () => {
    const manager = createDesktopBrowserViewManager({
      partition: "persist:test",
    });
    const hostWindow = new FakeHostWindow({
      contentBounds: { width: 900, height: 600 },
      webContentsId: 80,
    });

    for (const [tabId, x] of [
      ["browser:focused", 0],
      ["browser:sibling", 450],
    ] as const) {
      manager.attach({
        hostWindow,
        request: {
          threadId: "thread-1",
          tabId,
          url: `https://example.com/${tabId}`,
          bounds: { x, y: 0, width: 450, height: 600 },
          visible: true,
        },
      });
    }
    const focusedView = requireFakeView(0);
    const siblingView = requireFakeView(1);
    expect(focusedView.webContents.focusCalls).toBe(1);
    expect(siblingView.webContents.focusCalls).toBe(0);

    manager.setVisible({
      hostWindow,
      request: { tabId: "browser:sibling", visible: false },
    });
    manager.setVisible({
      hostWindow,
      request: { tabId: "browser:sibling", visible: true },
    });

    expect(focusedView.webContents.focusCalls).toBe(1);
    expect(siblingView.webContents.focusCalls).toBe(0);
  });

  it("shows a browser beside a focused non-browser pane without stealing focus", () => {
    const manager = createDesktopBrowserViewManager({
      partition: "persist:test",
    });
    const hostWindow = new FakeHostWindow({
      contentBounds: { width: 900, height: 600 },
      webContentsId: 82,
    });

    manager.attach({
      hostWindow,
      request: {
        threadId: "thread-1",
        tabId: "browser:sibling",
        url: "https://example.com/browser",
        bounds: { x: 450, y: 0, width: 450, height: 600 },
        visible: false,
      },
    });
    const browserView = requireFakeView(0);

    manager.setVisibleWithoutFocus({
      hostWindow,
      request: { tabId: "browser:sibling", visible: true },
    });
    expect(browserView.visible).toBe(true);
    expect(browserView.webContents.focusCalls).toBe(0);

    manager.setVisibleWithoutFocus({
      hostWindow,
      request: { tabId: "browser:sibling", visible: false },
    });
    manager.setVisibleWithoutFocus({
      hostWindow,
      request: { tabId: "browser:sibling", visible: true },
    });
    expect(browserView.visible).toBe(true);
    expect(browserView.webContents.focusCalls).toBe(0);
  });

  it("lets logical focus override first-visible mount order", () => {
    const manager = createDesktopBrowserViewManager({
      partition: "persist:test",
    });
    const hostWindow = new FakeHostWindow({
      contentBounds: { width: 900, height: 600 },
      webContentsId: 81,
    });

    for (const [tabId, x] of [
      ["browser:sibling", 0],
      ["browser:focused", 450],
    ] as const) {
      manager.attach({
        hostWindow,
        request: {
          threadId: "thread-1",
          tabId,
          url: `https://example.com/${tabId}`,
          bounds: { x, y: 0, width: 450, height: 600 },
          visible: true,
        },
      });
    }
    const siblingView = requireFakeView(0);
    const focusedView = requireFakeView(1);
    expect(siblingView.webContents.focusCalls).toBe(1);
    expect(focusedView.webContents.focusCalls).toBe(0);

    manager.focus({ hostWindow, tabId: "browser:focused" });

    expect(focusedView.webContents.focusCalls).toBe(1);
  });

  it("hides only the reloading window's browser views until they reattach", () => {
    const manager = createDesktopBrowserViewManager({
      partition: "persist:test",
    });
    const reloadingWindow = new FakeHostWindow({
      contentBounds: { width: 900, height: 600 },
      webContentsId: 83,
    });
    const otherWindow = new FakeHostWindow({
      contentBounds: { width: 900, height: 600 },
      webContentsId: 84,
    });
    attachBrowserTab({
      manager,
      hostWindow: reloadingWindow,
      tabId: "browser:reloading",
      url: "https://example.com/reloading",
    });
    attachBrowserTab({
      manager,
      hostWindow: otherWindow,
      tabId: "browser:other",
      url: "https://example.com/other",
    });
    const reloadingView = requireFakeView(0);
    const otherView = requireFakeView(1);

    manager.prepareWindowReload(reloadingWindow);

    expect(reloadingView.visible).toBe(false);
    expect(otherView.visible).toBe(true);
    manager.attach({
      hostWindow: reloadingWindow,
      request: {
        threadId: "thread-1",
        tabId: "browser:reloading",
        url: "https://example.com/reloading",
        bounds: { x: 100, y: 50, width: 500, height: 350 },
        visible: true,
      },
    });
    expect(electronMock.fakeViews).toHaveLength(2);
    expect(reloadingView.visible).toBe(true);
  });

  it.each(["allow", "deny", "navigate", "system-deny", "dialog-error"])(
    "handles microphone consent: %s",
    async (outcome) => {
      const { view } = createRendererRecoveryFixture(74);
      const browserSession = electronMock.fakeSessions.at(-1)!;
      const request = browserSession.permissionRequestHandler!;
      const check = browserSession.permissionCheckHandler!;
      const url = view.webContents.getURL();
      const origin = new URL(url).origin;
      const details = {
        requestingUrl: url,
        isMainFrame: true,
        mediaTypes: ["audio"],
      };
      const checkDetails = { isMainFrame: true, mediaType: "audio" };
      expect(check(view.webContents, "media", origin, checkDetails)).toBe(
        false,
      );
      electronMock.showMessageBox.mockImplementation(async () => {
        if (outcome === "navigate")
          await view.webContents.loadURL("https://other.example/");
        if (outcome === "dialog-error") throw new Error("Dialog unavailable");
        return { response: outcome === "deny" ? 0 : 1 };
      });
      electronMock.askForMediaAccess.mockResolvedValue(
        outcome !== "system-deny",
      );
      const granted = await new Promise<boolean>((resolve) =>
        request(view.webContents, "media", resolve, details),
      );
      const expected =
        outcome === "allow" ||
        (outcome === "system-deny" && process.platform !== "darwin");
      expect(granted).toBe(expected);
      expect(electronMock.showMessageBox).toHaveBeenCalledWith(
        expect.objectContaining({ detail: expect.stringContaining(origin) }),
      );
      expect(check(view.webContents, "media", origin, checkDetails)).toBe(
        expected,
      );
      expect(
        check(view.webContents, "media", "https://other.example", checkDetails),
      ).toBe(false);
      expect(
        check(view.webContents, "media", origin, {
          ...checkDetails,
          mediaType: "video",
        }),
      ).toBe(false);
      for (const deniedDetails of [
        { ...details, mediaTypes: ["video"] },
        { ...details, mediaTypes: ["audio", "video"] },
        { ...details, mediaTypes: [] },
        { ...details, isMainFrame: false },
      ]) {
        expect(
          await new Promise<boolean>((resolve) =>
            request(view.webContents, "media", resolve, deniedDetails),
          ),
        ).toBe(false);
      }
    },
  );

  it("allows clipboard-sanitized-write but denies clipboard-read and device permissions", () => {
    const manager = createDesktopBrowserViewManager({
      partition: "persist:test",
    });
    const hostWindow = new FakeHostWindow({
      contentBounds: { width: 700, height: 450 },
      webContentsId: 74,
    });
    attachBrowserTab({
      manager,
      hostWindow,
      tabId: "browser:a",
      url: "https://example.com/",
    });

    const fakeSession = electronMock.fakeSessions.at(-1);
    expect(fakeSession).toBeDefined();
    if (fakeSession === undefined) {
      throw new Error("Expected a browser session to be created.");
    }
    const checkHandler = fakeSession.permissionCheckHandler;
    const requestHandler = fakeSession.permissionRequestHandler;
    expect(checkHandler).not.toBeNull();
    expect(requestHandler).not.toBeNull();
    if (checkHandler === null || requestHandler === null) {
      throw new Error("Expected permission handlers to be registered.");
    }

    const permissions = [
      "clipboard-sanitized-write",
      "clipboard-read",
      "media",
      "notifications",
      "geolocation",
    ];
    expect(
      permissions.map((permission) => checkHandler(null, permission)),
    ).toEqual([true, false, false, false, false]);

    const requestGrants: boolean[] = [];
    for (const permission of permissions) {
      requestHandler(
        requireFakeView(0).webContents,
        permission,
        (granted) => {
          requestGrants.push(granted);
        },
        { requestingUrl: "https://example.com/", isMainFrame: true },
      );
    }
    expect(requestGrants).toEqual([true, false, false, false, false]);
  });
});
describe("hidden browser retention", () => {
  const SWEEP_MS = 30_000;

  function hideTab(
    manager: DesktopBrowserViewManager,
    hostWindow: FakeHostWindow,
    tabId: string,
  ): void {
    manager.setVisible({ hostWindow, request: { tabId, visible: false } });
  }

  function liveViewCount(): number {
    return electronMock.fakeViews.filter(
      (view) => !view.webContents.isDestroyed(),
    ).length;
  }

  function evictedFixture() {
    vi.useFakeTimers();
    const fixture = createRendererRecoveryFixture(91);
    hideTab(fixture.manager, fixture.hostWindow, "browser:a");
    vi.advanceTimersByTime(6 * 60_000);
    expect(fixture.view.webContents.isDestroyed()).toBe(true);
    const tab = fixture.manager.listTabs({
      hostWebContentsId: 91,
      threadId: null,
    })[0]!;
    return { ...fixture, tab };
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  it("evicts the oldest hidden renderers, restores navigation on reveal, and forgets closed cold tabs", () => {
    vi.useFakeTimers();
    const manager = createDesktopBrowserViewManager();
    const hostWindow = new FakeHostWindow({
      webContentsId: 1,
      contentBounds: { width: 1000, height: 800 },
    });
    for (let index = 0; index < 7; index++) {
      attachBrowserTab({
        hostWindow,
        manager,
        tabId: `browser:${index}`,
        url: `https://example.com/${index}`,
      });
      if (index < 6) hideTab(manager, hostWindow, `browser:${index}`);
      vi.advanceTimersByTime(10);
    }
    vi.advanceTimersByTime(SWEEP_MS);
    expect(liveViewCount()).toBe(5);
    expect(requireFakeView(0).webContents.isDestroyed()).toBe(true);
    expect(requireFakeView(1).webContents.isDestroyed()).toBe(true);
    expect(requireFakeView(6).webContents.isDestroyed()).toBe(false);
    const tabs = manager.listTabs({ hostWebContentsId: 1, threadId: null });
    expect(tabs).toHaveLength(7);
    const bounds = { x: 10, y: 20, width: 400, height: 300 };
    manager.setBounds({ hostWindow, request: { tabId: "browser:0", bounds } });
    manager.stop({ hostWindow, tabId: "browser:0" });
    manager.focus({ hostWindow, tabId: "browser:0" });
    expect(electronMock.fakeViews).toHaveLength(7);
    manager.setVisibleWithoutFocus({
      hostWindow,
      request: { tabId: "browser:0", visible: true },
    });
    const restored = requireFakeView(7);
    expect(restored.visible).toBe(true);
    expect(restored.boundsCalls.at(-1)).toEqual(bounds);
    expect(restored.webContents.navigationHistory.restore).toHaveBeenCalledWith(
      { entries: [{ url: "https://example.com/0", title: "" }], index: 0 },
    );
    expect(
      manager
        .listTabs({ hostWebContentsId: 1, threadId: null })
        .find((tab) => tab.tabId === "browser:0")?.generation,
    ).toBe(tabs.find((tab) => tab.tabId === "browser:0")?.generation);
    manager.detach({ hostWindow, tabId: "browser:1" });
    manager.attach({
      hostWindow,
      request: {
        tabId: "browser:1",
        threadId: "thread-1",
        url: "https://example.com/1",
        bounds: { x: 0, y: 0, width: 500, height: 400 },
        visible: true,
        existingOnly: true,
      },
    });
    expect(electronMock.fakeViews).toHaveLength(8);
    manager.destroyAll();
  });

  it("keeps a hidden page with no committed navigation alive so revealing it cannot fail", () => {
    vi.useFakeTimers();
    const { manager, hostWindow, view } = createRendererRecoveryFixture(92);
    view.webContents.historyCommitted = false;
    hideTab(manager, hostWindow, "browser:a");
    vi.advanceTimersByTime(6 * 60_000);
    expect(view.webContents.isDestroyed()).toBe(false);
    manager.setVisibleWithoutFocus({
      hostWindow,
      request: { tabId: "browser:a", visible: true },
    });
    expect(electronMock.fakeViews).toHaveLength(1);
    expect(view.visible).toBe(true);
    manager.destroyAll();
  });

  it("keeps a page restored for an agent hidden and muted", async () => {
    const { manager, tab } = evictedFixture();
    const capture = manager.captureTab({
      hostWebContentsId: 91,
      ...tab,
      maxWidth: 640,
      maxHeight: 640,
      quality: 70,
    });
    const restored = requireFakeView(1);
    expect(restored.visible).toBe(false);
    expect(restored.webContents.audioMuted).toBe(true);
    await vi.waitFor(() =>
      expect(restored.webContents.pendingCaptureResolvers).toHaveLength(1),
    );
    restored.webContents.pendingCaptureResolvers.shift()!(
      electronMock.fakeCapturedImage,
    );
    await capture;
    manager.destroyAll();
  });

  it("reattaches a hidden cold tab without recreating its page", () => {
    const { manager, hostWindow } = evictedFixture();
    const sent = hostWindow.webContents.sentPayloads.length;
    manager.attach({
      hostWindow,
      request: {
        tabId: "browser:a",
        threadId: "thread-1",
        url: "https://example.com/original",
        bounds: { x: 0, y: 0, width: 300, height: 200 },
        visible: false,
      },
    });
    expect(electronMock.fakeViews).toHaveLength(1);
    expect(hostWindow.webContents.sentPayloads.slice(sent)).toEqual([
      expect.objectContaining({
        tabId: "browser:a",
        url: "https://example.com/original",
        isLoading: false,
      }),
    ]);
    manager.destroyAll();
  });

  it("closes a cold tab without recreating its page", () => {
    const { manager, tab } = evictedFixture();
    manager.closeTab({ hostWebContentsId: 91, ...tab });
    expect(electronMock.fakeViews).toHaveLength(1);
    expect(
      manager.listTabs({ hostWebContentsId: 91, threadId: null }),
    ).toHaveLength(0);
    manager.destroyAll();
  });

  it("pins a user page from lease acquisition until release even before a CDP connection opens", async () => {
    vi.useFakeTimers();
    const { manager, hostWindow, view } = createRendererRecoveryFixture(91);
    const broker = createDesktopBrowserBroker({
      manager,
      product: "Chrome/test",
    });
    broker.registerWindow(hostWindow);
    broker.setHostId("host-1");
    const instance = broker.listInstances()[0]!;
    const scope = {
      instanceId: instance.instanceId,
      generation: instance.generation,
      threadId: "thread-1",
    };
    try {
      await broker.execute({
        type: "desktop.browser.acquire_control",
        ...scope,
        leaseId: "retention",
        tabIds: ["browser:a"],
        controllerLabel: "Agent",
        expiresAt: Date.now() + 10 * 60_000,
      });
      hideTab(manager, hostWindow, "browser:a");
      vi.advanceTimersByTime(6 * 60_000);
      expect(view.webContents.isDestroyed()).toBe(false);
      expect(view.webContents.debugger.isAttached()).toBe(false);
      await broker.execute({
        type: "desktop.browser.release_control",
        ...scope,
        leaseId: "retention",
      });
      vi.advanceTimersByTime(SWEEP_MS);
      expect(view.webContents.isDestroyed()).toBe(true);
    } finally {
      broker.dispose();
      manager.destroyAll();
    }
  });

  it("keeps downloads, control leases, debugger sessions, and agent-created pages alive beyond the idle deadline", () => {
    vi.useFakeTimers();
    const manager = createDesktopBrowserViewManager();
    const hostWindow = new FakeHostWindow({
      webContentsId: 1,
      contentBounds: { width: 1000, height: 800 },
    });
    for (const tabId of [
      "download",
      "lease",
      "automation",
      "debugger",
      "ordinary",
    ]) {
      attachBrowserTab({
        hostWindow,
        manager,
        tabId,
        url: `https://example.com/${tabId}`,
      });
      hideTab(manager, hostWindow, tabId);
    }
    const download = requireFakeView(0).webContents;
    const completions: Array<() => void> = [];
    for (let index = 0; index < 2; index++) {
      electronMock.fakeSessions[0]!.willDownloadListeners[0]!(
        { preventDefault() {} },
        {
          once(_event, listener) {
            completions.push(listener);
          },
        },
        download,
      );
    }
    const lease = manager
      .listTabs({ hostWebContentsId: 1, threadId: null })
      .find((tab) => tab.tabId === "lease")!;
    manager.setTabLeased({ hostWebContentsId: 1, ...lease }, true);
    const automation = manager
      .getAutomationTabs({ hostWebContentsId: 1, threadId: "thread-1" })
      .find((tab) => tab.tabId === "automation")!;
    manager.setAutomationControlled(automation.webContents, true);
    requireFakeView(3).webContents.debugger.attach("1.3");
    manager.createTab({
      hostWindow,
      tabId: "agent",
      threadId: "thread-1",
      url: "https://example.com/agent",
      viewport: { width: 800, height: 600 },
    });
    vi.advanceTimersByTime(6 * 60_000);
    expect(requireFakeView(4).webContents.isDestroyed()).toBe(true);
    for (const index of [0, 1, 2, 3, 5])
      expect(requireFakeView(index).webContents.isDestroyed()).toBe(false);
    completions[0]!();
    vi.advanceTimersByTime(SWEEP_MS);
    expect(download.isDestroyed()).toBe(false);
    completions[1]!();
    manager.setTabLeased({ hostWebContentsId: 1, ...lease }, false);
    manager.setAutomationControlled(automation.webContents, false);
    requireFakeView(3).webContents.debugger.detach();
    vi.advanceTimersByTime(SWEEP_MS);
    for (const index of [0, 1, 2, 3])
      expect(requireFakeView(index).webContents.isDestroyed()).toBe(true);
    expect(requireFakeView(5).webContents.isDestroyed()).toBe(false);
    manager.destroyAll();
  });

  it.each(["capture", "evaluate"] as const)(
    "keeps a page alive through an in-flight %s and counts it as use",
    async (operation) => {
      vi.useFakeTimers();
      const { manager, hostWindow, view } = createRendererRecoveryFixture(91);
      hideTab(manager, hostWindow, "browser:a");
      vi.advanceTimersByTime(SWEEP_MS - 1000);
      const tab = manager.listTabs({
        hostWebContentsId: 91,
        threadId: null,
      })[0]!;
      let release = () => {};
      const evaluation = new Promise<unknown>((resolve) => {
        release = () => resolve({ ok: true, value: null });
      });
      const evaluate = vi
        .spyOn(view.webContents, "executeJavaScript")
        .mockReturnValue(evaluation);
      const pending =
        operation === "capture"
          ? manager.captureTab({
              hostWebContentsId: 91,
              ...tab,
              maxWidth: 640,
              maxHeight: 640,
              quality: 70,
            })
          : manager.evaluate({
              hostWindow,
              request: {
                tabId: tab.tabId,
                expression: "null",
                world: "main",
                channel: "test",
              },
            });
      for (let index = 0; index < 5; index++) {
        const tabId = `pressure:${index}`;
        attachBrowserTab({
          hostWindow,
          manager,
          tabId,
          url: `https://example.com/${index}`,
        });
        hideTab(manager, hostWindow, tabId);
        vi.advanceTimersByTime(10);
      }
      try {
        vi.advanceTimersByTime(1000);
        expect(view.webContents.isDestroyed()).toBe(false);
        expect(requireFakeView(1).webContents.isDestroyed()).toBe(true);
        if (operation === "capture") {
          await vi.waitFor(() =>
            expect(view.webContents.pendingCaptureResolvers).toHaveLength(1),
          );
          view.webContents.pendingCaptureResolvers.shift()!(
            electronMock.fakeCapturedImage,
          );
        } else release();
        await pending;
        vi.advanceTimersByTime(SWEEP_MS);
        expect(view.webContents.isDestroyed()).toBe(false);
        expect(requireFakeView(2).webContents.isDestroyed()).toBe(true);
      } finally {
        evaluate.mockRestore();
        manager.destroyAll();
      }
    },
  );

  it("still sweeps while another page is used more often than the sweep interval", async () => {
    vi.useFakeTimers();
    const manager = createDesktopBrowserViewManager();
    const hostWindow = new FakeHostWindow({
      webContentsId: 1,
      contentBounds: { width: 1000, height: 800 },
    });
    attachBrowserTab({
      hostWindow,
      manager,
      tabId: "busy",
      url: "https://example.com/busy",
    });
    attachBrowserTab({
      hostWindow,
      manager,
      tabId: "idle",
      url: "https://example.com/idle",
    });
    hideTab(manager, hostWindow, "idle");
    const busy = requireFakeView(0).webContents;
    const evaluate = vi
      .spyOn(busy, "executeJavaScript")
      .mockResolvedValue({ ok: true, value: null });
    try {
      for (let elapsed = 0; elapsed < 6 * 60_000; elapsed += 500) {
        await manager.evaluate({
          hostWindow,
          request: {
            tabId: "busy",
            expression: "null",
            world: "main",
            channel: "test",
          },
        });
        vi.advanceTimersByTime(500);
      }
      expect(requireFakeView(1).webContents.isDestroyed()).toBe(true);
    } finally {
      evaluate.mockRestore();
      manager.destroyAll();
    }
  });

  it("evicts parked server pages and discards cold entries when their window closes", () => {
    vi.useFakeTimers();
    const manager = createDesktopBrowserViewManager();
    const hostWindow = new FakeHostWindow({
      webContentsId: 1,
      contentBounds: { width: 1000, height: 800 },
    });
    manager.setServerOrigin("https://first.example");
    attachBrowserTab({
      hostWindow,
      manager,
      tabId: "parked",
      url: "https://example.com/parked",
    });
    manager.setServerOrigin("https://second.example");
    vi.advanceTimersByTime(6 * 60_000);
    expect(requireFakeView(0).webContents.isDestroyed()).toBe(true);
    manager.setServerOrigin("https://first.example");
    expect(
      manager.listTabs({ hostWebContentsId: 1, threadId: null }),
    ).toHaveLength(1);
    manager.releaseWindow(1);
    expect(
      manager.listTabs({ hostWebContentsId: 1, threadId: null }),
    ).toHaveLength(0);
    manager.destroyAll();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("archived thread discarding", () => {
  const SWEEP_MS = 30_000;

  afterEach(() => {
    vi.useRealTimers();
  });

  function setDiscarded(
    manager: DesktopBrowserViewManager,
    hostWindow: FakeHostWindow,
    discarded: boolean,
  ): void {
    manager.setThreadDiscarded({
      hostWindow,
      request: { threadId: "thread-1", discarded },
    });
  }

  function hideTab(
    manager: DesktopBrowserViewManager,
    hostWindow: FakeHostWindow,
    tabId: string,
  ): void {
    manager.setVisible({ hostWindow, request: { tabId, visible: false } });
  }

  it("evicts the thread's hidden pages at once, including agent tabs and downloads, and keeps leased pages until the lease ends", () => {
    vi.useFakeTimers();
    const manager = createDesktopBrowserViewManager();
    const hostWindow = new FakeHostWindow({
      webContentsId: 1,
      contentBounds: { width: 1000, height: 800 },
    });
    for (const [tabId, threadId] of [
      ["ordinary", "thread-1"],
      ["download", "thread-1"],
      ["leased", "thread-1"],
      ["other", "thread-other"],
    ] as const) {
      attachBrowserTab({
        hostWindow,
        manager,
        tabId,
        threadId,
        url: `https://example.com/${tabId}`,
      });
      hideTab(manager, hostWindow, tabId);
    }
    manager.createTab({
      hostWindow,
      tabId: "agent",
      threadId: "thread-1",
      url: "https://example.com/agent",
      viewport: { width: 800, height: 600 },
    });
    electronMock.fakeSessions[0]!.willDownloadListeners[0]!(
      { preventDefault() {} },
      { once() {} },
      requireFakeView(1).webContents,
    );
    const leased = manager
      .listTabs({ hostWebContentsId: 1, threadId: "thread-1" })
      .find((tab) => tab.tabId === "leased")!;
    manager.setTabLeased({ hostWebContentsId: 1, ...leased }, true);

    setDiscarded(manager, hostWindow, true);

    for (const index of [0, 1, 4])
      expect(requireFakeView(index).webContents.isDestroyed()).toBe(true);
    for (const index of [2, 3])
      expect(requireFakeView(index).webContents.isDestroyed()).toBe(false);
    expect(
      manager
        .listTabs({ hostWebContentsId: 1, threadId: "thread-1" })
        .map((tab) => tab.tabId)
        .sort(),
    ).toEqual(["agent", "download", "leased", "ordinary"]);

    manager.setTabLeased({ hostWebContentsId: 1, ...leased }, false);
    vi.advanceTimersByTime(SWEEP_MS);
    expect(requireFakeView(2).webContents.isDestroyed()).toBe(true);
    expect(requireFakeView(3).webContents.isDestroyed()).toBe(false);
    manager.destroyAll();
  });

  it("evicts a visible page once it is hidden, and leaves pages to the idle rule after unarchiving", async () => {
    vi.useFakeTimers();
    const { manager, hostWindow, view } = createRendererRecoveryFixture(91);

    setDiscarded(manager, hostWindow, true);
    expect(view.webContents.isDestroyed()).toBe(false);
    hideTab(manager, hostWindow, "browser:a");
    await Promise.resolve();
    expect(view.webContents.isDestroyed()).toBe(true);

    manager.setVisible({
      hostWindow,
      request: { tabId: "browser:a", visible: true },
    });
    const restored = requireFakeView(1);
    expect(restored.webContents.navigationHistory.restore).toHaveBeenCalled();
    setDiscarded(manager, hostWindow, false);
    hideTab(manager, hostWindow, "browser:a");
    await Promise.resolve();
    expect(restored.webContents.isDestroyed()).toBe(false);
    vi.advanceTimersByTime(6 * 60_000);
    expect(restored.webContents.isDestroyed()).toBe(true);
    manager.destroyAll();
  });

  it.each([false, true])(
    "resumes throttling after automation ends and retains agent ownership (restored: %s)",
    async (restored) => {
      vi.useFakeTimers();
      const manager = createDesktopBrowserViewManager();
      const hostWindow = new FakeHostWindow({
        webContentsId: 1,
        contentBounds: { width: 1000, height: 800 },
      });
      manager.createTab({
        hostWindow,
        tabId: "agent",
        threadId: "thread-1",
        url: "https://example.com/agent",
        viewport: { width: 800, height: 600 },
      });
      if (restored) {
        setDiscarded(manager, hostWindow, true);
        expect(requireFakeView(0).webContents.isDestroyed()).toBe(true);
        setDiscarded(manager, hostWindow, false);
      }

      await manager.evaluate({
        hostWindow,
        request: {
          tabId: "agent",
          expression: "null",
          world: "main",
          channel: "test",
        },
      });
      const view = requireFakeView(restored ? 1 : 0);
      const adapter = createDesktopBrowserCdpAdapter({
        manager,
        createTab: async () => "agent",
        activateTab: async () => undefined,
        closeTab: async () => undefined,
      });
      const [page] = adapter.listTabs({
        hostWebContentsId: 1,
        threadId: "thread-1",
      });
      if (!page) throw new Error("Expected the agent page");
      try {
        page.attach();
        expect(view.webContents.getBackgroundThrottling()).toBe(false);
        await expect(page.send("Runtime.enable", {})).resolves.toEqual({});
        page.detach();
        expect(view.visible).toBe(false);
        expect(view.webContents.getBackgroundThrottling()).toBe(true);
        vi.advanceTimersByTime(6 * 60_000);
        expect(view.webContents.isDestroyed()).toBe(false);
      } finally {
        page.detach();
        manager.destroyAll();
      }
    },
  );
});
