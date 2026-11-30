import { useLayoutEffect, useSyncExternalStore } from "react";

export interface WindowCounter {
  useCount(active: boolean): void;
  useIsCounted(): boolean;
}

export function createWindowCounter(
  countKey: symbol,
  changeEvent: string,
): WindowCounter {
  function readCount(): number {
    const count: unknown = Reflect.get(window, countKey);
    return typeof count === "number" ? count : 0;
  }

  function changeCount(delta: number): void {
    Reflect.set(window, countKey, readCount() + delta);
    window.dispatchEvent(new Event(changeEvent));
  }

  function isCounted(): boolean {
    return readCount() > 0;
  }

  function subscribe(listener: () => void): () => void {
    window.addEventListener(changeEvent, listener);
    return () => window.removeEventListener(changeEvent, listener);
  }

  return {
    useCount(active) {
      useLayoutEffect(() => {
        if (!active) return;
        changeCount(1);
        return () => changeCount(-1);
      }, [active]);
    },
    useIsCounted() {
      return useSyncExternalStore(subscribe, isCounted, () => false);
    },
  };
}
