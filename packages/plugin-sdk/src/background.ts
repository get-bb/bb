import type { PluginBackground } from "@get-bb/plugin-sdk";

type Cleanup = () => void | Promise<void>;
/** One supervised attempt or scheduled invocation, not the whole plugin lifetime. */
export interface BackgroundRun {
  readonly signal: AbortSignal;
  /** Register synchronous setup with a disposer, awaited in reverse order when the run ends. */
  effect(setup: () => Cleanup): void;
  /** Resolve on timeout or cancellation. Omit the delay to wait for cancellation. */
  sleep(ms?: number): Promise<void>;
}
type Work = (run: BackgroundRun) => void | Promise<void>;
export interface Background {
  /** Register during apply. A crash starts a fresh attempt under the host restart policy. */
  service(name: string, start: Work): void;
  /** Register during apply. Uses durable, non-overlapping cron in server-local time. */
  schedule(name: string, cron: string, work: Work): void;
}

async function execute(work: Work, parent: AbortSignal, attempt?: AbortSignal) {
  const lifetime = new AbortController();
  const signal = AbortSignal.any(
    attempt ? [parent, attempt, lifetime.signal] : [parent, lifetime.signal],
  );
  signal.throwIfAborted();
  const cleanups: Cleanup[] = [];
  const errors: unknown[] = [];
  try {
    await work({
      signal,
      effect(setup) {
        signal.throwIfAborted();
        const cleanup = setup();
        if (typeof cleanup !== "function")
          throw new TypeError("effect must return a cleanup function");
        cleanups.push(cleanup);
      },
      sleep(ms) {
        if (
          ms !== undefined &&
          (!Number.isFinite(ms) || ms < 0 || ms > 2147483647)
        )
          throw new RangeError("Invalid sleep duration");
        return new Promise((resolve) => {
          if (signal.aborted) return resolve();
          const timer = ms === undefined ? undefined : setTimeout(finish, ms);
          function finish() {
            clearTimeout(timer);
            signal.removeEventListener("abort", finish);
            resolve();
          }
          signal.addEventListener("abort", finish, { once: true });
        });
      },
    });
  } finally {
    lifetime.abort();
    for (const cleanup of cleanups.splice(0).reverse()) {
      try {
        await cleanup();
      } catch (error) {
        errors.push(error);
      }
    }
  }
  if (errors.length)
    throw new AggregateError(errors, "Background cleanup failed");
}

export function bindBackground(
  api: PluginBackground,
  signal: AbortSignal,
  registering: () => boolean,
): Background {
  function check(fn: Work) {
    signal.throwIfAborted();
    if (!registering()) throw new Error("Background registration closed");
    if (typeof fn !== "function")
      throw new TypeError("Expected background callback");
  }
  return {
    service(name, start) {
      check(start);
      api.service(name, {
        start: (attempt) => execute(start, signal, attempt),
      });
    },
    schedule(name, cron, work) {
      check(work);
      api.schedule(name, cron, () => execute(work, signal));
    },
  };
}
