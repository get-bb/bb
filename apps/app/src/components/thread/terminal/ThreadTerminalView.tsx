import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type TouchEvent as ReactTouchEvent,
} from "react";
import "@xterm/xterm/css/xterm.css";
import type {
  IDisposable,
  ITerminalAddon,
  Terminal as XTermTerminal,
} from "@xterm/xterm";
import type { FitAddon } from "@xterm/addon-fit";
import type { SearchAddon } from "@xterm/addon-search";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@bb/shared-ui/context-menu";
import type {
  ExperimentalTerminalConnection,
  ExperimentalTerminalRendererProps,
} from "@get-bb/plugin-sdk";
import { useMediaQuery } from "@bb/shared-ui/hooks/use-media-query";
import { appToast } from "@/components/ui/app-toast";
import { observeSharedResize } from "@bb/shared-ui/lib/shared-resize-observer";
import { copyToClipboardWithToast } from "@/lib/clipboard";
import {
  anchorPointFromMouseEvent,
  selectionAnchorFromPointerRelease,
  type MessageProseSelection,
  type SelectionAnchor,
  type SelectionAnchorPoint,
} from "@/components/thread/timeline/SelectableMessageProse.js";
import { TimelineSelectionMenu } from "@/components/thread/timeline/TimelineSelectionMenu.js";
import {
  importTerminalModules,
  importTerminalWebglAddon,
} from "./terminal-modules";
import { createTerminalAppCommandKeyHandler } from "./terminal-app-command-keys";
import { TerminalFindBar } from "./TerminalFindBar";
import {
  createTerminalFileLinkProvider,
  parseTerminalReportedCwd,
} from "./terminal-file-links";
import { TerminalLinkOpenDialog } from "./TerminalLinkOpenDialog";
import { TerminalMobileControls } from "./TerminalMobileControls";
import {
  createTerminalClipboardKeyHandler,
  createTerminalSelectionClipboardHandler,
  pasteTerminalClipboard,
} from "./terminal-clipboard";
import {
  applyTerminalControl,
  encodeTerminalArrow,
} from "./terminal-mobile-input";
import { forwardLateImeInput } from "./terminal-late-ime-input";
import {
  createTerminalOsc8LinkHandler,
  isTerminalLinkActivation,
  requestTerminalLinkOpen,
  type TerminalLinkTarget,
} from "./terminal-links";

const TERMINAL_UNICODE_VERSION = "11";
export const TERMINAL_ALLOW_PROPOSED_API = true;
const TERMINAL_TOUCH_FOCUS_MAX_DURATION_MS = 700;
const TERMINAL_TOUCH_FOCUS_MOVEMENT_THRESHOLD_PX = 10;

type TerminalFitScheduler = () => void;

interface ShouldFocusTerminalAfterAsyncMountArgs {
  currentFocusIsAvailable: boolean;
  hasExplicitFocusRequest: boolean;
  focusMovedDuringMount: boolean;
  isPanelOpen: boolean;
}

export function shouldFocusTerminalAfterAsyncMount({
  currentFocusIsAvailable,
  hasExplicitFocusRequest,
  focusMovedDuringMount,
  isPanelOpen,
}: ShouldFocusTerminalAfterAsyncMountArgs): boolean {
  if (!isPanelOpen) {
    return false;
  }
  if (focusMovedDuringMount && currentFocusIsAvailable) {
    return false;
  }
  return hasExplicitFocusRequest || !currentFocusIsAvailable;
}

interface WebglRendererAddon extends ITerminalAddon {
  onContextLoss: (listener: () => void) => IDisposable;
}

type TerminalAddonLoader = Pick<XTermTerminal, "loadAddon">;
interface TerminalWebglAddonModule {
  WebglAddon: new () => WebglRendererAddon;
}
type TerminalWebglAddonImporter = () => Promise<TerminalWebglAddonModule>;

export async function loadOptionalTerminalWebglAddon(
  importAddon: TerminalWebglAddonImporter,
): Promise<TerminalWebglAddonModule | null> {
  try {
    return await importAddon();
  } catch {
    return null;
  }
}

export function loadTerminalWebglRenderer(
  terminal: TerminalAddonLoader,
  createAddon: () => WebglRendererAddon,
): boolean {
  let addon: WebglRendererAddon | null = null;
  let contextLossDisposable: IDisposable | null = null;
  try {
    addon = createAddon();
    contextLossDisposable = addon.onContextLoss(() => {
      contextLossDisposable?.dispose();
      addon?.dispose();
    });
    terminal.loadAddon(addon);
    return true;
  } catch {
    contextLossDisposable?.dispose();
    addon?.dispose();
    return false;
  }
}

interface TerminalTouchPoint extends SelectionAnchorPoint {
  identifier: number;
}

interface TerminalTouchFocusGesture {
  identifier: number;
  maximumMovementPx: number;
  startedAt: number;
  startPoint: SelectionAnchorPoint;
}

interface FocusTerminalFromTouchReleaseArgs {
  changedTouches: readonly TerminalTouchPoint[];
  focus: () => void;
  gesture: TerminalTouchFocusGesture | null;
  releasedAt: number;
  remainingTouchCount: number;
}

function terminalTouchMovement(
  startPoint: SelectionAnchorPoint,
  currentPoint: SelectionAnchorPoint,
): number {
  return Math.hypot(
    currentPoint.x - startPoint.x,
    currentPoint.y - startPoint.y,
  );
}

export function startTerminalTouchFocusGesture(
  touches: readonly TerminalTouchPoint[],
  startedAt: number,
): TerminalTouchFocusGesture | null {
  const touch = touches.length === 1 ? touches[0] : undefined;
  if (touch === undefined) {
    return null;
  }
  return {
    identifier: touch.identifier,
    maximumMovementPx: 0,
    startedAt,
    startPoint: { x: touch.x, y: touch.y },
  };
}

export function updateTerminalTouchFocusGesture(
  gesture: TerminalTouchFocusGesture | null,
  touches: readonly TerminalTouchPoint[],
): TerminalTouchFocusGesture | null {
  const touch = touches.length === 1 ? touches[0] : undefined;
  if (
    gesture === null ||
    touch === undefined ||
    touch.identifier !== gesture.identifier
  ) {
    return null;
  }
  return {
    ...gesture,
    maximumMovementPx: Math.max(
      gesture.maximumMovementPx,
      terminalTouchMovement(gesture.startPoint, touch),
    ),
  };
}

export function focusTerminalFromTouchRelease({
  changedTouches,
  focus,
  gesture,
  releasedAt,
  remainingTouchCount,
}: FocusTerminalFromTouchReleaseArgs): boolean {
  if (remainingTouchCount !== 0) {
    return false;
  }
  const completedGesture = updateTerminalTouchFocusGesture(
    gesture,
    changedTouches,
  );
  if (completedGesture === null) {
    return false;
  }
  const duration = releasedAt - completedGesture.startedAt;
  if (
    duration < 0 ||
    duration >= TERMINAL_TOUCH_FOCUS_MAX_DURATION_MS ||
    completedGesture.maximumMovementPx >
      TERMINAL_TOUCH_FOCUS_MOVEMENT_THRESHOLD_PX
  ) {
    return false;
  }
  focus();
  return true;
}

function terminalTouchPoints(
  touches: ReactTouchEvent<HTMLDivElement>["touches"],
): TerminalTouchPoint[] {
  return Array.from(touches, (touch) => ({
    identifier: touch.identifier,
    x: touch.clientX,
    y: touch.clientY,
  }));
}

interface HasVisibleTerminalSizeArgs {
  containerElement: HTMLElement;
  entries?: readonly ResizeObserverEntry[];
}

export function fitTerminalPreservingScrollback(
  terminal: XTermTerminal,
  fitAddon: Pick<FitAddon, "fit">,
): void {
  const buffer = terminal.buffer.active;
  const { viewportY: previousTop, baseY, cursorY } = buffer;
  if (buffer.type !== "normal" || previousTop === baseY) {
    fitAddon.fit();
    return;
  }

  let logicalStart = previousTop;
  while (logicalStart > 0 && buffer.getLine(logicalStart)?.isWrapped) {
    logicalStart--;
  }
  const marker = terminal.registerMarker(logicalStart - baseY - cursorY);
  const cols = terminal.cols;
  try {
    fitAddon.fit();
    if (terminal.cols === cols || marker.isDisposed) return;

    let target = marker.line;
    const wrappedRows = previousTop - logicalStart;
    while (
      target < marker.line + wrappedRows &&
      buffer.getLine(target + 1)?.isWrapped
    ) {
      target++;
    }

    if (target !== previousTop) terminal.scrollLines(target - previousTop);
    if (buffer.viewportY !== target) terminal.scrollToLine(target);
  } finally {
    marker.dispose();
  }
}

export function applyTerminalFontFamily(
  terminal: Pick<XTermTerminal, "options">,
  fontFamily: string,
  scheduleFit: TerminalFitScheduler,
): boolean {
  if (terminal.options.fontFamily === fontFamily) {
    return false;
  }
  terminal.options.fontFamily = fontFamily;
  scheduleFit();
  return true;
}

export function forceTerminalFontMeasurement(
  terminal: Pick<
    XTermTerminal,
    "options" | "clearTextureAtlas" | "refresh" | "rows"
  >,
): void {
  const fontFamily = terminal.options.fontFamily;
  terminal.options.fontFamily = `${fontFamily} `;
  terminal.options.fontFamily = fontFamily;
  terminal.clearTextureAtlas();
  terminal.refresh(0, terminal.rows - 1);
}

export function observeTerminalFontLoading(
  fontSet: Pick<
    FontFaceSet,
    "ready" | "addEventListener" | "removeEventListener"
  >,
  onFontsLoaded: () => void,
): () => void {
  let disposed = false;
  const refresh = () => {
    if (!disposed) {
      onFontsLoaded();
    }
  };
  fontSet.addEventListener("loadingdone", refresh);
  void fontSet.ready.then(refresh);
  return () => {
    disposed = true;
    fontSet.removeEventListener("loadingdone", refresh);
  };
}

type TerminalConnectionNotice = "reconnecting" | "reconnected";

const TERMINAL_RECONNECTING_NOTICE_DELAY_MS = 1_000;
const TERMINAL_RECONNECTED_NOTICE_DURATION_MS = 1_500;

interface TerminalContextMenuState {
  link: TerminalLinkTarget | null;
  selectionText: string;
}

interface CaptureTerminalContextMenuStateArgs {
  link: TerminalLinkTarget | null;
  terminal: Pick<XTermTerminal, "getSelection"> | null;
}

function hasVisibleTerminalSize({
  containerElement,
  entries,
}: HasVisibleTerminalSizeArgs): boolean {
  const entry = entries?.[0];
  const width = entry?.contentRect.width ?? containerElement.clientWidth;
  const height = entry?.contentRect.height ?? containerElement.clientHeight;
  return width > 0 && height > 0;
}

function buildTerminalSelection({
  anchor,
  containerElement,
  text,
}: {
  anchor: SelectionAnchor | null;
  containerElement: HTMLElement;
  text: string;
}): MessageProseSelection | null {
  const trimmedText = text.trim();
  if (trimmedText.length === 0) {
    return null;
  }

  const selection: MessageProseSelection = {
    text: trimmedText,
    rect:
      anchor === null
        ? containerElement.getBoundingClientRect()
        : new DOMRect(anchor.point.x, anchor.point.y, 0, 0),
  };
  if (anchor !== null) {
    selection.anchorPoint = anchor.point;
    selection.anchorSide = anchor.side;
  }
  return selection;
}

export function captureTerminalContextMenuState({
  link,
  terminal,
}: CaptureTerminalContextMenuStateArgs): TerminalContextMenuState {
  return {
    link,
    selectionText: terminal?.getSelection() ?? "",
  };
}

interface MountThreadTerminalOptions {
  container: HTMLDivElement;
  controlActiveRef: RefObject<boolean>;
  copyTerminalContextValue: (text: string, successMessage: string) => void;
  lastPointerReleaseAnchorRef: RefObject<SelectionAnchor | null>;
  pasteFromClipboard: () => void;
  pointerIsDownRef: RefObject<boolean>;
  propsRef: RefObject<ExperimentalTerminalRendererProps>;
  reportTerminalSelection: (anchor: SelectionAnchor | null) => void;
  requestOpenTerminalLink: (target: TerminalLinkTarget) => void;
  scheduleFitRef: RefObject<TerminalFitScheduler | null>;
  setConnectionNotice: (notice: TerminalConnectionNotice | null) => void;
  setControlActive: (active: boolean) => void;
  setSearchAddon: (addon: SearchAddon | null) => void;
  setTerminalReady: (ready: boolean) => void;
  terminalRef: RefObject<XTermTerminal | null>;
  updateHoveredTerminalLink: (target: TerminalLinkTarget | null) => void;
}

function mountThreadTerminal({
  container,
  controlActiveRef,
  copyTerminalContextValue,
  lastPointerReleaseAnchorRef,
  pasteFromClipboard,
  pointerIsDownRef,
  propsRef,
  reportTerminalSelection,
  requestOpenTerminalLink,
  scheduleFitRef,
  setConnectionNotice,
  setControlActive,
  setSearchAddon,
  setTerminalReady,
  terminalRef,
  updateHoveredTerminalLink,
}: MountThreadTerminalOptions): () => void {
  const activeElementAtMount = document.activeElement;

  let disposed = false;
  let connection: ExperimentalTerminalConnection | null = null;
  let terminal: XTermTerminal | null = null;
  let fitAddon: FitAddon | null = null;
  let resizeAnimationFrame: number | null = null;
  let connectionNoticeTimeout: ReturnType<typeof setTimeout> | null = null;
  let selectionAnimationFrame: number | null = null;
  let unobserveResize: (() => void) | null = null;
  let selectionChangeDisposable: { dispose: () => void } | null = null;
  let lateImeInputDisposable: { dispose: () => void } | null = null;
  let stopObservingFonts: (() => void) | null = null;

  async function mountTerminal(
    containerElement: HTMLDivElement,
  ): Promise<void> {
    const requiredModulesPromise = importTerminalModules();
    const webglAddonModulePromise = loadOptionalTerminalWebglAddon(
      importTerminalWebglAddon,
    );
    const [
      { Terminal },
      { FitAddon: LoadedFitAddon },
      { WebLinksAddon },
      { Unicode11Addon },
      { SearchAddon: LoadedSearchAddon },
    ] = await requiredModulesPromise;
    const webglAddonModule = await webglAddonModulePromise;
    if (disposed) {
      return;
    }

    const osc8LinkHandler = createTerminalOsc8LinkHandler({
      onActivate: requestOpenTerminalLink,
      onHover: (target) => {
        if (!disposed) {
          updateHoveredTerminalLink(target);
        }
      },
    });

    terminal = new Terminal({
      allowProposedApi: TERMINAL_ALLOW_PROPOSED_API,
      convertEol: true,
      cursorBlink: true,
      fontFamily: propsRef.current.appearance.fontFamily,
      fontSize: 12,
      linkHandler: osc8LinkHandler,
      scrollback: 10_000,
      theme: propsRef.current.appearance.colors,
    });
    terminalRef.current = terminal;
    const handleClipboardKey = createTerminalClipboardKeyHandler({
      terminal,
      copy: (text) => copyTerminalContextValue(text, "Selection copied"),
      paste: pasteFromClipboard,
    });
    const handleAppCommandKey = createTerminalAppCommandKeyHandler((event) =>
      propsRef.current.dispatchAppCommandKey(event),
    );
    terminal.attachCustomKeyEventHandler(
      (event) => handleClipboardKey(event) && handleAppCommandKey(event),
    );
    const loadedSearchAddon = new LoadedSearchAddon();
    terminal.loadAddon(loadedSearchAddon);
    setSearchAddon(loadedSearchAddon);
    let reportedCwd: string | null = null;
    terminal.parser.registerOscHandler(7, (data) => {
      reportedCwd = parseTerminalReportedCwd(data) ?? reportedCwd;
      return false;
    });
    terminal.registerLinkProvider(
      createTerminalFileLinkProvider({
        terminal,
        getCwd: () => reportedCwd,
        openFile: (file) => propsRef.current.openFile(file),
      }),
    );
    fitAddon = new LoadedFitAddon();
    terminal.loadAddon(fitAddon);
    terminal.loadAddon(new Unicode11Addon());
    terminal.unicode.activeVersion = TERMINAL_UNICODE_VERSION;
    terminal.loadAddon(
      new WebLinksAddon(
        (event, uri) => {
          if (!isTerminalLinkActivation(event)) {
            return;
          }
          requestOpenTerminalLink({ source: "detected-url", uri });
        },
        {
          hover: (_event, uri) => {
            updateHoveredTerminalLink({ source: "detected-url", uri });
          },
          leave: () => {
            updateHoveredTerminalLink(null);
          },
        },
      ),
    );
    if (webglAddonModule !== null) {
      loadTerminalWebglRenderer(
        terminal,
        () => new webglAddonModule.WebglAddon(),
      );
    }
    terminal.open(containerElement);
    lateImeInputDisposable = forwardLateImeInput(terminal);
    const fitTerminal = () => {
      if (!fitAddon || !terminal) {
        return;
      }
      if (!hasVisibleTerminalSize({ containerElement })) {
        return;
      }
      fitTerminalPreservingScrollback(terminal, fitAddon);
      connection?.resize(terminal);
    };
    const scheduleFit: TerminalFitScheduler = () => {
      if (resizeAnimationFrame !== null) {
        return;
      }
      resizeAnimationFrame = window.requestAnimationFrame(() => {
        resizeAnimationFrame = null;
        fitTerminal();
      });
    };
    fitTerminal();
    const fontSet = document.fonts;
    if (fontSet !== undefined) {
      stopObservingFonts = observeTerminalFontLoading(fontSet, () => {
        if (terminal === null) {
          return;
        }
        forceTerminalFontMeasurement(terminal);
        scheduleFit();
      });
    }
    scheduleFitRef.current = scheduleFit;
    const currentActiveElement = document.activeElement;
    if (
      shouldFocusTerminalAfterAsyncMount({
        currentFocusIsAvailable:
          currentActiveElement !== null &&
          currentActiveElement !== document.body &&
          currentActiveElement.isConnected,
        hasExplicitFocusRequest: propsRef.current.autoFocus,
        focusMovedDuringMount: currentActiveElement !== activeElementAtMount,
        isPanelOpen: propsRef.current.isOpen,
      })
    ) {
      terminal.focus();
      propsRef.current.onAutoFocusHandled();
    }

    const activeTerminal = terminal;
    let reconnecting = false;
    let reconnectingNoticeVisible = false;
    const clearConnectionNoticeTimeout = () => {
      if (connectionNoticeTimeout !== null) {
        clearTimeout(connectionNoticeTimeout);
        connectionNoticeTimeout = null;
      }
    };
    const activeConnection = propsRef.current.connect({
      cols: activeTerminal.cols,
      rows: activeTerminal.rows,
      onOutput: (data, drawn) => activeTerminal.write(data, drawn),
      onReset: () => activeTerminal.reset(),
      onNotice: (text) => activeTerminal.write(`\r\n\x1b[2m${text}\x1b[0m\r\n`),
      onStateChange: (state) => {
        if (state === "reconnecting") {
          if (reconnecting) {
            return;
          }
          reconnecting = true;
          clearConnectionNoticeTimeout();
          setConnectionNotice(null);
          connectionNoticeTimeout = setTimeout(() => {
            connectionNoticeTimeout = null;
            reconnectingNoticeVisible = true;
            setConnectionNotice("reconnecting");
          }, TERMINAL_RECONNECTING_NOTICE_DELAY_MS);
          return;
        }
        reconnecting = false;
        clearConnectionNoticeTimeout();
        if (state === "attached" && reconnectingNoticeVisible) {
          setConnectionNotice("reconnected");
          connectionNoticeTimeout = setTimeout(() => {
            connectionNoticeTimeout = null;
            setConnectionNotice(null);
          }, TERMINAL_RECONNECTED_NOTICE_DURATION_MS);
        } else {
          setConnectionNotice(null);
        }
        reconnectingNoticeVisible = false;
      },
    });
    connection = activeConnection;
    activeTerminal.onData((data) => {
      if (controlActiveRef.current) {
        data = applyTerminalControl(data);
        controlActiveRef.current = false;
        setControlActive(false);
      }
      activeConnection.send(data);
    });
    setTerminalReady(true);
    activeTerminal.onTitleChange((title) =>
      propsRef.current.onTitleChange(title),
    );
    const scheduleSelectionReport = () => {
      if (pointerIsDownRef.current || selectionAnimationFrame !== null) {
        return;
      }
      selectionAnimationFrame = window.requestAnimationFrame(() => {
        selectionAnimationFrame = null;
        reportTerminalSelection(lastPointerReleaseAnchorRef.current);
      });
    };
    selectionChangeDisposable = activeTerminal.onSelectionChange(
      scheduleSelectionReport,
    );

    unobserveResize = observeSharedResize(containerElement, {
      read: (entry) =>
        hasVisibleTerminalSize({
          containerElement,
          entries: entry === undefined ? undefined : [entry],
        }),
      write: (visible) => {
        if (visible) scheduleFit();
      },
    });
  }

  void mountTerminal(container).catch((error) => {
    if (!disposed) {
      container.textContent =
        error instanceof Error ? error.message : String(error);
    }
  });

  return () => {
    disposed = true;
    controlActiveRef.current = false;
    setControlActive(false);
    setTerminalReady(false);
    stopObservingFonts?.();
    if (resizeAnimationFrame !== null) {
      window.cancelAnimationFrame(resizeAnimationFrame);
    }
    if (selectionAnimationFrame !== null) {
      window.cancelAnimationFrame(selectionAnimationFrame);
    }
    if (connectionNoticeTimeout !== null) {
      clearTimeout(connectionNoticeTimeout);
    }
    setConnectionNotice(null);
    unobserveResize?.();
    selectionChangeDisposable?.dispose();
    lateImeInputDisposable?.dispose();
    connection?.close();
    terminal?.dispose();
    terminalRef.current = null;
    setSearchAddon(null);
    scheduleFitRef.current = null;
  };
}

export function ThreadTerminalView(props: ExperimentalTerminalRendererProps) {
  const {
    addToChat,
    appearance,
    autoFocus,
    findRequest,
    isOpen,
    openUrl,
    session,
    tapFeedback,
  } = props;
  const isTouchDevice = useMediaQuery("(pointer: coarse)");
  const [controlActive, setControlActive] = useState(false);
  const controlActiveRef = useRef(false);
  const changeControlActive = (active: boolean) => {
    controlActiveRef.current = active;
    setControlActive(active);
  };
  const [terminalReady, setTerminalReady] = useState(false);
  const [activeSelection, setActiveSelection] =
    useState<MessageProseSelection | null>(null);
  const [pendingTerminalLink, setPendingTerminalLink] =
    useState<TerminalLinkTarget | null>(null);
  const [connectionNotice, setConnectionNotice] =
    useState<TerminalConnectionNotice | null>(null);
  const [contextMenuState, setContextMenuState] =
    useState<TerminalContextMenuState>({
      link: null,
      selectionText: "",
    });
  const [searchAddon, setSearchAddon] = useState<SearchAddon | null>(null);
  const [closedFindRequest, setClosedFindRequest] = useState(findRequest);
  const isFindOpen = findRequest > closedFindRequest;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const terminalRef = useRef<XTermTerminal | null>(null);
  const hoveredTerminalLinkRef = useRef<TerminalLinkTarget | null>(null);
  const pointerIsDownRef = useRef(false);
  const pointerStartPointRef = useRef<SelectionAnchorPoint | null>(null);
  const touchFocusGestureRef = useRef<TerminalTouchFocusGesture | null>(null);
  const lastPointerReleaseAnchorRef = useRef<SelectionAnchor | null>(null);
  const scheduleFitRef = useRef<TerminalFitScheduler | null>(null);
  const propsRef = useRef(props);
  const isFindOpenRef = useRef(isFindOpen);
  useLayoutEffect(() => {
    propsRef.current = props;
    isFindOpenRef.current = isFindOpen;
  });

  const copySelectedText = useMemo(
    () =>
      createTerminalSelectionClipboardHandler((text) => {
        void copyToClipboardWithToast(text, {
          successMessage: "Selection copied",
          errorMessage: "Failed to copy selection",
        });
      }),
    [],
  );

  const reportTerminalSelection = useCallback(
    (anchor: SelectionAnchor | null) => {
      const terminal = terminalRef.current;
      const container = containerRef.current;
      if (!terminal || !container) {
        setActiveSelection(null);
        return;
      }
      if (pointerIsDownRef.current || isFindOpenRef.current) {
        return;
      }
      const text = terminal.getSelection();
      if (propsRef.current.copyOnSelect) {
        copySelectedText(text);
      }
      setActiveSelection(
        buildTerminalSelection({
          anchor,
          containerElement: container,
          text,
        }),
      );
    },
    [copySelectedText],
  );

  const clearTerminalSelection = useCallback(() => {
    terminalRef.current?.clearSelection();
    setActiveSelection(null);
  }, []);

  const closeFind = () => {
    isFindOpenRef.current = false;
    searchAddon?.clearDecorations();
    clearTerminalSelection();
    setClosedFindRequest(findRequest);
    terminalRef.current?.focus();
  };
  const updateHoveredTerminalLink = useCallback(
    (target: TerminalLinkTarget | null) => {
      hoveredTerminalLinkRef.current = target;
    },
    [],
  );

  const confirmTerminalLinkOpen = useCallback(
    (target: TerminalLinkTarget) => {
      setPendingTerminalLink(null);
      openUrl(target.uri);
    },
    [openUrl],
  );

  const requestOpenTerminalLink = useCallback((target: TerminalLinkTarget) => {
    requestTerminalLinkOpen({
      openLink: propsRef.current.openUrl,
      requestConfirmation: setPendingTerminalLink,
      target,
    });
  }, []);

  const captureTerminalContextMenu = useCallback(() => {
    setContextMenuState(
      captureTerminalContextMenuState({
        link: hoveredTerminalLinkRef.current,
        terminal: terminalRef.current,
      }),
    );
  }, []);

  const copyTerminalContextValue = useCallback(
    (text: string, successMessage: string) => {
      void copyToClipboardWithToast(text, {
        successMessage,
        errorMessage: "Failed to copy",
      });
    },
    [],
  );

  const pasteFromClipboard = useCallback(() => {
    const terminal = terminalRef.current;
    if (terminal === null || propsRef.current.session.status !== "running") {
      return;
    }
    void pasteTerminalClipboard({
      terminal,
      readText: () => navigator.clipboard.readText(),
      isActive: () =>
        terminalRef.current === terminal &&
        propsRef.current.session.status === "running",
    }).catch(() => {
      appToast.error(
        "Unable to read clipboard. Use your keyboard’s Paste action.",
      );
    });
  }, []);

  const handleSelectionAddToChat = useCallback(
    (text: string) => {
      addToChat?.(text);
      clearTerminalSelection();
    },
    [addToChat, clearTerminalSelection],
  );

  const handleTerminalPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) {
        if (event.button === 1) {
          terminalRef.current?.focus();
        }
        return;
      }
      pointerIsDownRef.current = true;
      pointerStartPointRef.current = anchorPointFromMouseEvent(event);
    },
    [],
  );

  const handleTerminalPointerRelease = useCallback(
    (event: Pick<PointerEvent, "button" | "clientX" | "clientY">) => {
      if (event.button !== 0) {
        return;
      }
      const anchor = selectionAnchorFromPointerRelease(
        pointerStartPointRef.current,
        { clientX: event.clientX, clientY: event.clientY },
      );
      lastPointerReleaseAnchorRef.current = anchor;
      pointerIsDownRef.current = false;
      pointerStartPointRef.current = null;
      window.requestAnimationFrame(() => {
        reportTerminalSelection(anchor);
      });
    },
    [reportTerminalSelection],
  );

  const handleTerminalPointerCancel = useCallback(() => {
    pointerIsDownRef.current = false;
    pointerStartPointRef.current = null;
    window.requestAnimationFrame(() => {
      reportTerminalSelection(lastPointerReleaseAnchorRef.current);
    });
  }, [reportTerminalSelection]);

  useEffect(() => {
    const release = (event: PointerEvent) => {
      if (pointerIsDownRef.current) {
        handleTerminalPointerRelease(event);
      }
    };
    const cancel = () => {
      if (pointerIsDownRef.current) {
        handleTerminalPointerCancel();
      }
    };
    document.addEventListener("pointerup", release);
    document.addEventListener("pointercancel", cancel);
    return () => {
      document.removeEventListener("pointerup", release);
      document.removeEventListener("pointercancel", cancel);
    };
  }, [handleTerminalPointerRelease, handleTerminalPointerCancel]);

  const handleTerminalTouchStart = useCallback(
    (event: ReactTouchEvent<HTMLDivElement>) => {
      touchFocusGestureRef.current = startTerminalTouchFocusGesture(
        terminalTouchPoints(event.touches),
        event.timeStamp,
      );
    },
    [],
  );

  const handleTerminalTouchMove = useCallback(
    (event: ReactTouchEvent<HTMLDivElement>) => {
      touchFocusGestureRef.current = updateTerminalTouchFocusGesture(
        touchFocusGestureRef.current,
        terminalTouchPoints(event.touches),
      );
    },
    [],
  );

  const handleTerminalTouchEnd = useCallback(
    (event: ReactTouchEvent<HTMLDivElement>) => {
      const gesture = touchFocusGestureRef.current;
      touchFocusGestureRef.current = null;
      focusTerminalFromTouchRelease({
        changedTouches: terminalTouchPoints(event.changedTouches),
        focus: () => terminalRef.current?.focus(),
        gesture,
        releasedAt: event.timeStamp,
        remainingTouchCount: event.touches.length,
      });
    },
    [],
  );

  const handleTerminalTouchCancel = useCallback(() => {
    touchFocusGestureRef.current = null;
  }, []);

  const [stateSessionId, setStateSessionId] = useState(session.id);
  if (stateSessionId !== session.id) {
    setStateSessionId(session.id);
    setActiveSelection(null);
    setPendingTerminalLink(null);
    setClosedFindRequest(findRequest);
    setContextMenuState({ link: null, selectionText: "" });
  }

  useEffect(() => {
    copySelectedText("");
    touchFocusGestureRef.current = null;
    updateHoveredTerminalLink(null);
  }, [copySelectedText, session.id, updateHoveredTerminalLink]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }

    return mountThreadTerminal({
      container,
      controlActiveRef,
      copyTerminalContextValue,
      lastPointerReleaseAnchorRef,
      pasteFromClipboard,
      pointerIsDownRef,
      propsRef,
      reportTerminalSelection,
      requestOpenTerminalLink,
      scheduleFitRef,
      setConnectionNotice,
      setControlActive,
      setSearchAddon,
      setTerminalReady,
      terminalRef,
      updateHoveredTerminalLink,
    });
  }, [
    copyTerminalContextValue,
    pasteFromClipboard,
    reportTerminalSelection,
    requestOpenTerminalLink,
    session.id,
    session.threadId,
    updateHoveredTerminalLink,
  ]);

  useEffect(() => {
    if (!isOpen || !autoFocus) {
      return;
    }
    const terminal = terminalRef.current;
    if (terminal !== null) {
      terminal.focus();
      propsRef.current.onAutoFocusHandled();
    }
    scheduleFitRef.current?.();
  }, [autoFocus, isOpen]);

  useEffect(() => {
    const terminal = terminalRef.current;
    if (!terminal) {
      return;
    }
    applyTerminalFontFamily(terminal, appearance.fontFamily, () =>
      scheduleFitRef.current?.(),
    );
    terminal.options.theme = appearance.colors;
  }, [appearance]);

  const connectionNoticeText =
    session.status === "disconnected"
      ? "Terminal disconnected"
      : connectionNotice === "reconnecting"
        ? "Reconnecting…"
        : connectionNotice === "reconnected"
          ? "Reconnected"
          : null;
  const contextMenuLink = contextMenuState.link;
  const contextMenuSelectionText = contextMenuState.selectionText;
  return (
    <div className="flex h-full min-h-0 flex-col">
      {isFindOpen && searchAddon !== null ? (
        <TerminalFindBar
          addon={searchAddon}
          focusRequest={findRequest}
          onClose={closeFind}
        />
      ) : null}
      <ContextMenu
        onOpenChange={(open) => {
          if (!open) {
            setContextMenuState({ link: null, selectionText: "" });
          }
        }}
      >
        <ContextMenuTrigger asChild>
          <div
            className="relative min-h-0 w-full flex-1 overflow-hidden bg-sidebar p-2"
            onContextMenuCapture={captureTerminalContextMenu}
            onPointerDown={handleTerminalPointerDown}
            onPointerUp={handleTerminalPointerRelease}
            onPointerCancel={handleTerminalPointerCancel}
            onTouchStart={handleTerminalTouchStart}
            onTouchMove={handleTerminalTouchMove}
            onTouchEnd={handleTerminalTouchEnd}
            onTouchCancel={handleTerminalTouchCancel}
          >
            <div
              ref={containerRef}
              className="h-full min-h-0 w-full overflow-hidden"
            />
            {connectionNoticeText !== null ? (
              <div
                role="status"
                className="pointer-events-none absolute top-2 right-2 rounded-md border border-border bg-popover px-2 py-1 text-xs text-muted-foreground shadow-sm"
              >
                {connectionNoticeText}
              </div>
            ) : null}
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent
          className="min-w-36"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            terminalRef.current?.focus();
          }}
        >
          {contextMenuLink !== null ? (
            <>
              <ContextMenuItem
                onSelect={() => requestOpenTerminalLink(contextMenuLink)}
              >
                Open Link
              </ContextMenuItem>
              <ContextMenuItem
                onSelect={() =>
                  copyTerminalContextValue(contextMenuLink.uri, "Link copied")
                }
              >
                Copy Link
              </ContextMenuItem>
            </>
          ) : null}
          {contextMenuLink !== null && contextMenuSelectionText.length > 0 ? (
            <ContextMenuSeparator />
          ) : null}
          {contextMenuSelectionText.length > 0 ? (
            <ContextMenuItem
              onSelect={() =>
                copyTerminalContextValue(
                  contextMenuSelectionText,
                  "Selection copied",
                )
              }
            >
              Copy
            </ContextMenuItem>
          ) : null}
          {contextMenuLink !== null || contextMenuSelectionText.length > 0 ? (
            <ContextMenuSeparator />
          ) : null}
          <ContextMenuItem
            disabled={session.status !== "running"}
            onSelect={pasteFromClipboard}
          >
            Paste
          </ContextMenuItem>
        </ContextMenuContent>
        <TimelineSelectionMenu
          selection={isFindOpen ? null : activeSelection}
          onAddToChat={
            addToChat === null ? undefined : handleSelectionAddToChat
          }
          onDismiss={clearTerminalSelection}
        />
        <TerminalLinkOpenDialog
          target={pendingTerminalLink}
          onConfirm={confirmTerminalLinkOpen}
          onOpenChange={(open) => {
            if (!open) {
              setPendingTerminalLink(null);
            }
          }}
        />
      </ContextMenu>
      {isTouchDevice ? (
        <TerminalMobileControls
          controlActive={controlActive}
          tapFeedback={tapFeedback}
          disabled={!terminalReady || session.status !== "running"}
          onControlChange={(active) => {
            changeControlActive(active);
            if (active) terminalRef.current?.focus();
          }}
          onArrow={(key) => {
            const terminal = terminalRef.current;
            if (!terminal) return;
            changeControlActive(false);
            terminal.input(
              encodeTerminalArrow(
                key,
                terminal.modes.applicationCursorKeysMode,
              ),
            );
          }}
          onInput={(data) => {
            changeControlActive(false);
            terminalRef.current?.input(data);
          }}
          onKeyboardToggle={() => {
            const terminal = terminalRef.current;
            if (!terminal) return;
            if (document.activeElement === terminal.textarea) terminal.blur();
            else terminal.focus();
          }}
          onPaste={() => {
            changeControlActive(false);
            pasteFromClipboard();
          }}
        />
      ) : null}
    </div>
  );
}
