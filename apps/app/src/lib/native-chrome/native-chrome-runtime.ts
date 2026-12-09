import { classifyShellDocument } from "@bb/client-core";
import {
  parseShellToPageEvent,
  type ActionSheet,
  type ShellToPageEvent,
} from "@bb/mobile-bridge";
import { observeSharedResize } from "@bb/shared-ui/lib/shared-resize-observer";
import { formatChildThreadCount } from "@/lib/child-thread-copy";
import {
  getNativeShell,
  shellSupportsGlassChrome,
  type NativeShell,
} from "@/lib/native-shell";
import {
  createNativeChromeStore,
  type NativeChromeSlotHandle,
  type NativeChromeSlotSpec,
  type NativeChromeStore,
  type NativeMenuTextMeasure,
  type NativeMenuTextRole,
} from "./native-chrome-store";

let store: NativeChromeStore | null = null;

const CALIBRATED_BODY_SIZE = "17px";
const MENU_FONTS: Record<NativeMenuTextRole, string> = {
  row: "17px -apple-system, system-ui, sans-serif",
  subtitle: "15px -apple-system, system-ui, sans-serif",
};

let systemFontProbe: HTMLElement | null = null;

function systemFontProbeElement(): HTMLElement {
  if (systemFontProbe === null || !systemFontProbe.isConnected) {
    systemFontProbe = document.createElement("span");
    systemFontProbe.textContent = "M";
    systemFontProbe.setAttribute("aria-hidden", "true");
    Object.assign(systemFontProbe.style, {
      font: "-apple-system-body",
      position: "fixed",
      top: "0",
      left: "0",
      visibility: "hidden",
      pointerEvents: "none",
    });
    document.documentElement.append(systemFontProbe);
  }
  return systemFontProbe;
}

function systemBodyFontSize(): string {
  return window.getComputedStyle(systemFontProbeElement()).fontSize;
}

function watchSystemMenuText(onChange: () => void): () => void {
  return observeSharedResize(systemFontProbeElement(), {
    read: () => undefined,
    write: onChange,
  });
}

let calibratedMeasure: NativeMenuTextMeasure | null | undefined;

function createMenuTextMeasure(): NativeMenuTextMeasure | null {
  const context = document.createElement("canvas").getContext("2d");
  if (context === null) return null;
  return (text, role) => {
    context.font = MENU_FONTS[role];
    return context.measureText(text).width;
  };
}

function systemMenuTextMeasure(): NativeMenuTextMeasure | null {
  if (systemBodyFontSize() !== CALIBRATED_BODY_SIZE) return null;
  if (calibratedMeasure === undefined) {
    calibratedMeasure = createMenuTextMeasure();
  }
  return calibratedMeasure;
}

function subscribeShellEvents(
  shell: NativeShell,
  listener: (event: ShellToPageEvent) => void,
): () => void {
  return shell.subscribeRaw((raw) => {
    const event = parseShellToPageEvent(raw);
    if (event !== null) listener(event);
  });
}

export function getNativeChromeStore(): NativeChromeStore | null {
  if (store !== null) return store;
  const shell = getNativeShell();
  if (shell === null || !shellSupportsGlassChrome()) return null;
  store = createNativeChromeStore({
    publish: (snapshot) => {
      shell.post({ type: "chrome", snapshot });
    },
    subscribe: (listener) => subscribeShellEvents(shell, listener),
    menuTextMeasure: systemMenuTextMeasure,
    watchMenuText: watchSystemMenuText,
  });
  return store;
}

let nextActionSheetId = 0;

function presentActionSheet(
  sheet: Omit<ActionSheet, "id">,
): Promise<string | null> | null {
  const shell = getNativeShell();
  if (shell === null || !shellSupportsGlassChrome()) return null;
  const id = `sheet-${String(nextActionSheetId++)}`;
  return new Promise((resolve) => {
    const unsubscribe = subscribeShellEvents(shell, (event) => {
      if (event.type !== "action-sheet-result" || event.id !== id) return;
      unsubscribe();
      resolve(event.entryId);
    });
    shell.post({ type: "action-sheet", sheet: { ...sheet, id } });
  });
}

const DELETE_ACTION_SHEET_ENTRY = "delete";

export interface NativeDeleteSheetRequest {
  threadCount: number;
  childThreadCount: number;
}

export function presentDeleteActionSheet({
  threadCount,
  childThreadCount,
}: NativeDeleteSheetRequest): Promise<boolean> | null {
  const single = threadCount === 1;
  const label = single ? "thread" : `${String(threadCount)} threads`;
  const children =
    childThreadCount > 0
      ? `${single ? "Its" : "Their"} ${formatChildThreadCount(childThreadCount)} will be deleted too. `
      : "";
  const picked = presentActionSheet({
    title: `Delete ${label}?`,
    message: `${children}This action cannot be undone.`,
    entries: [
      {
        id: DELETE_ACTION_SHEET_ENTRY,
        label: `Delete ${label}`,
        destructive: true,
      },
    ],
  });
  return picked?.then((entry) => entry === DELETE_ACTION_SHEET_ENTRY) ?? null;
}

export function isNativeChromeDocument(
  pathname: string,
  search: string,
): boolean {
  const origin = window.location.origin;
  return (
    classifyShellDocument(`${origin}${pathname}${search}`, origin) === "thread"
  );
}

export function registerNativeChromeSlot(
  id: string,
  spec: NativeChromeSlotSpec,
): NativeChromeSlotHandle | null {
  return getNativeChromeStore()?.register(id, spec) ?? null;
}

export function observeNativeChromeLayerHost(
  element: HTMLElement,
): (() => void) | undefined {
  return getNativeChromeStore()?.observeLayerHost(element);
}
