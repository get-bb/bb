import {
  createContext,
  useContext,
  useEffect,
  useState,
  type Key,
} from "react";

export const PanelCollapseTransitionsReadyContext = createContext(true);

export function usePanelCollapseTransitionsReadyContext(): boolean {
  return useContext(PanelCollapseTransitionsReadyContext);
}

export function getPanelCollapseTransitionClass(
  transitionsReady: boolean,
): string {
  const duration = transitionsReady ? "duration-[220ms]" : "duration-0";
  return `${duration} ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none`;
}

export function usePanelCollapseTransitionsReady(
  resetKey: Key,
  enabled: boolean,
): boolean {
  const [readyKey, setReadyKey] = useState<Key | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let secondFrame: number | null = null;
    const firstFrame = window.requestAnimationFrame(() => {
      secondFrame = window.requestAnimationFrame(() => {
        setReadyKey(resetKey);
      });
    });
    return () => {
      window.cancelAnimationFrame(firstFrame);
      if (secondFrame !== null) window.cancelAnimationFrame(secondFrame);
    };
  }, [enabled, resetKey]);

  return !enabled || readyKey === resetKey;
}

export const PANEL_RESIZE_HANDLE_LAYER_CLASS = "z-[25]";

export const PANEL_RESIZE_HIT_TARGET_CLASS =
  "absolute inset-y-0 left-1/2 z-10 w-4 -translate-x-1/2 touch-none cursor-col-resize pointer-coarse:w-8 bg-transparent";
