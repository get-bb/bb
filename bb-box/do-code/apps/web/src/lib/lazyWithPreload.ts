import { createElement, lazy, useState, type ComponentType } from "react";

type Module<P> = { readonly default: ComponentType<P> };

/**
 * A lazy component whose code can be fetched ahead of its first render. Once the code is here
 * the component renders with no Suspense fallback at all: React holds back what replaces a
 * fallback until 300 ms after the fallback was shown, so a chunk that arrives in 50 ms still
 * costs 300 ms, and an effect that asks the server for something waits that long to run.
 */
export function lazyWithPreload<P extends object>(
  load: () => Promise<Module<P>>,
) {
  let loaded: ComponentType<P> | undefined;
  let loading: Promise<Module<P>> | undefined;
  const preload = (): Promise<Module<P>> =>
    (loading ??= load().then(
      (module) => {
        loaded = module.default;
        return module;
      },
      (error: unknown) => {
        loading = undefined;
        throw error;
      },
    ));
  const Lazy = lazy(preload);
  function Preloadable(props: P) {
    // Chosen once per mount: changing the type under a mounted panel would remount it.
    const [Component] = useState<ComponentType<P>>(() => loaded ?? Lazy);
    return createElement(Component, props);
  }
  return Object.assign(Preloadable, { preload });
}

/** Runs `task` when the page has nothing else to do; returns how to call it off. */
export function whenIdle(task: () => void, timeoutMs = 2_000): () => void {
  if (typeof requestIdleCallback === "function") {
    const id = requestIdleCallback(task, { timeout: timeoutMs });
    return () => cancelIdleCallback(id);
  }
  const id = setTimeout(task, 200);
  return () => clearTimeout(id);
}

/**
 * Runs `task` once the page has settled after loading: a few seconds on, when it is idle. For
 * code that a likely next step needs, so that it is neither on the first load nor fetched when
 * that step comes.
 */
export function whenSettled(task: () => void, delayMs = 4_000): () => void {
  let cancelIdle: (() => void) | undefined;
  const timer = setTimeout(() => {
    cancelIdle = whenIdle(task);
  }, delayMs);
  return () => {
    clearTimeout(timer);
    cancelIdle?.();
  };
}
