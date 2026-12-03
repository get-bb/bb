import {
  useCallback,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from "react";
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
} from "./native-chrome-store";

let store: NativeChromeStore | null = null;

function getStore(): NativeChromeStore | null {
  if (store !== null) return store;
  const shell = getNativeShell();
  if (shell === null || !shellSupportsGlassChrome()) return null;
  store = createNativeChromeStore({
    publish: (snapshot) => {
      shellPublishChrome(snapshot);
    },
    subscribe: (listener) => shell.subscribe(listener),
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
  return supported && isCompactViewport;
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

export const NATIVE_CHROME_PLACEHOLDER_CLASS = "mx-0.5 size-10! opacity-0";
