import {
  useCallback,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import { useLocation } from "react-router-dom";
import { shellSupportsGlassChrome } from "@/lib/native-shell";
import { useIsCompactViewport } from "@bb/shared-ui/hooks/use-compact-viewport";
import type {
  NativeChromeSlotHandle,
  NativeChromeSlotSpec,
} from "./native-chrome-store";
import type { NativeDeleteSheetRequest } from "./native-chrome-runtime";

type NativeChromeRuntime = typeof import("./native-chrome-runtime");

let runtime: NativeChromeRuntime | null = null;
let runtimeFailed = false;
let pendingRuntime: Promise<NativeChromeRuntime | null> | null = null;
const runtimeListeners = new Set<() => void>();

function subscribeRuntime(listener: () => void): () => void {
  runtimeListeners.add(listener);
  return () => {
    runtimeListeners.delete(listener);
  };
}

function getRuntime(): NativeChromeRuntime | null {
  return runtime;
}

function getNoRuntime(): null {
  return null;
}

function isRuntimeFailed(): boolean {
  return runtimeFailed;
}

function notifyRuntime(): void {
  for (const listener of runtimeListeners) listener();
}

function loadNativeChromeRuntime(): Promise<NativeChromeRuntime | null> {
  if (!shellSupportsGlassChrome()) return Promise.resolve(null);
  if (runtime !== null) return Promise.resolve(runtime);
  pendingRuntime ??= import("./native-chrome-runtime")
    .then((loaded) => {
      runtime = loaded;
      runtimeFailed = false;
      notifyRuntime();
      return loaded;
    })
    .catch(() => {
      pendingRuntime = null;
      runtimeFailed = true;
      notifyRuntime();
      return null;
    });
  return pendingRuntime;
}

export function preloadNativeChrome(): void {
  void loadNativeChromeRuntime();
}

export async function presentNativeDeleteSheet(
  request: NativeDeleteSheetRequest,
): Promise<boolean | null> {
  return (await runtime?.presentDeleteActionSheet(request)) ?? null;
}

export function useNativeGlassChrome(): boolean {
  const loaded = useSyncExternalStore(
    subscribeRuntime,
    getRuntime,
    getNoRuntime,
  );
  const failed = useSyncExternalStore(
    subscribeRuntime,
    isRuntimeFailed,
    isRuntimeFailed,
  );
  const isCompactViewport = useIsCompactViewport();
  const { pathname, search } = useLocation();
  if (!isCompactViewport || !shellSupportsGlassChrome()) return false;
  return loaded === null
    ? !failed
    : loaded.isNativeChromeDocument(pathname, search);
}

export interface NativeChromeSlot<T extends HTMLElement> {
  active: boolean;
  attach(element: T | null): void;
}

export function useNativeChromeSlot<T extends HTMLElement>(
  id: string,
  spec: NativeChromeSlotSpec | null,
): NativeChromeSlot<T> {
  const active = useNativeGlassChrome() && spec !== null;
  const loaded = useSyncExternalStore(
    subscribeRuntime,
    getRuntime,
    getNoRuntime,
  );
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
    if (loaded === null) {
      void loadNativeChromeRuntime();
      return;
    }
    const handle = loaded.registerNativeChromeSlot(id, initial);
    if (handle === null) return;
    handle.setElement(elementRef.current);
    handleRef.current = handle;
    return () => {
      handle.dispose();
      handleRef.current = null;
    };
  }, [active, loaded, id]);

  const attach = useCallback((element: T | null) => {
    elementRef.current = element;
    handleRef.current?.setElement(element);
  }, []);

  return { active, attach };
}

export function observeNativeChromeLayerHost(
  element: HTMLElement | null,
): (() => void) | undefined {
  if (element === null || !shellSupportsGlassChrome()) return undefined;
  let stop: (() => void) | undefined;
  let disposed = false;
  void loadNativeChromeRuntime().then((loaded) => {
    if (!disposed) stop = loaded?.observeNativeChromeLayerHost(element);
  });
  return () => {
    disposed = true;
    stop?.();
  };
}

export const NATIVE_CHROME_PLACEHOLDER_PROPS = {
  "data-native-chrome-placeholder": "",
} as const;

export const NATIVE_CHROME_PLACEHOLDER_CLASS =
  "mx-0.5 size-10! opacity-0 [[data-native-chrome-covered]_&]:opacity-100";
