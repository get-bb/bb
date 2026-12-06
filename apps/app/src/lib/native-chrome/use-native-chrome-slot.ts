import {
  useCallback,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import { observeSharedResize } from "@bb/shared-ui/lib/shared-resize-observer";
import { useLocation } from "react-router-dom";
import { classifyShellDocument } from "@bb/client-core";
import {
  getNativeShell,
  shellPublishChrome,
  shellSupportsGlassChrome,
} from "@/lib/native-shell";
import { useIsCompactViewport } from "@bb/shared-ui/hooks/use-compact-viewport";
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

function getStore(): NativeChromeStore | null {
  if (store !== null) return store;
  const shell = getNativeShell();
  if (shell === null || !shellSupportsGlassChrome()) return null;
  store = createNativeChromeStore({
    publish: (snapshot) => {
      shellPublishChrome(snapshot);
    },
    subscribe: (listener) => shell.subscribe(listener),
    menuTextMeasure: systemMenuTextMeasure,
    watchMenuText: watchSystemMenuText,
  });
  return store;
}

function subscribeNever(): () => void {
  return () => undefined;
}

export function useNativeGlassChrome(): boolean {
  const isCompactViewport = useIsCompactViewport();
  const supported = useSyncExternalStore(
    subscribeNever,
    shellSupportsGlassChrome,
    () => false,
  );
  const { pathname, search } = useLocation();
  const origin = window.location.origin;
  return (
    supported &&
    isCompactViewport &&
    classifyShellDocument(`${origin}${pathname}${search}`, origin) === "thread"
  );
}

export interface NativeChromeSlot<T extends HTMLElement> {
  active: boolean;
  attach(element: T | null): void;
}

export function useNativeChromeSlot<T extends HTMLElement>(
  id: string,
  spec: NativeChromeSlotSpec | null,
): NativeChromeSlot<T> {
  const glass = useNativeGlassChrome();
  const active = glass && spec !== null;
  const handleRef = useRef<NativeChromeSlotHandle | null>(null);
  const elementRef = useRef<T | null>(null);
  const specRef = useRef(spec);

  useLayoutEffect(() => {
    specRef.current = spec;
    if (spec !== null) handleRef.current?.update(spec);
  });

  useLayoutEffect(() => {
    const initial = specRef.current;
    if (!active || initial === null) return;
    const chrome = getStore();
    if (chrome === null) return;
    const handle = chrome.register(id, initial);
    handle.setElement(elementRef.current);
    handleRef.current = handle;
    return () => {
      handle.dispose();
      handleRef.current = null;
    };
  }, [active, id]);

  const attach = useCallback((element: T | null) => {
    elementRef.current = element;
    handleRef.current?.setElement(element);
  }, []);

  return { active, attach };
}

export function observeNativeChromeLayerHost(
  element: HTMLElement | null,
): (() => void) | undefined {
  if (element === null) return undefined;
  return getStore()?.observeLayerHost(element);
}

export const NATIVE_CHROME_PLACEHOLDER_PROPS = {
  "data-native-chrome-placeholder": "",
} as const;

export const NATIVE_CHROME_PLACEHOLDER_CLASS =
  "mx-0.5 size-10! opacity-0 [[data-native-chrome-covered]_&]:opacity-100";
