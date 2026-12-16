import type { KeepAwakeConfiguration } from "./preferences.js";
const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 30_000;
type ReconcileOutcome = "settled" | "retry";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface Reconciler {
  configuration(): KeepAwakeConfiguration;
  hosts(
    signal: AbortSignal,
  ): Promise<readonly { id: string; status: string }[]>;
  apply(
    hostId: string,
    enabled: boolean,
    signal: AbortSignal,
  ): Promise<{ enabled: boolean; supported: boolean }>;
  warn(message: string): void;
}

export function createReconciler(deps: Reconciler) {
  let reconcileRequested = true;
  let retryRequested = false;
  let wakeWaiter: (() => void) | null = null;
  function requestReconcile(): void {
    reconcileRequested = true;
    wakeWaiter?.();
  }

  function workerExited(hostId: string): void {
    deps.warn(
      `Keep Awake host worker exited unexpectedly on host ${hostId}; retrying`,
    );
    retryRequested = true;
    wakeWaiter?.();
  }

  async function reconcile(signal: AbortSignal): Promise<ReconcileOutcome> {
    try {
      const desiredConfiguration = deps.configuration();
      const availableHosts = await deps.hosts(signal);
      if (signal.aborted || desiredConfiguration !== deps.configuration())
        return "settled";
      const selectedHostIds = new Set(
        desiredConfiguration.selection.mode === "selected"
          ? desiredConfiguration.selection.hostIds
          : [],
      );
      const outcomes = await Promise.all(
        availableHosts
          .filter((availableHost) => availableHost.status === "connected")
          .map(async (availableHost): Promise<ReconcileOutcome> => {
            const desired =
              desiredConfiguration.enabled &&
              (desiredConfiguration.selection.mode === "all" ||
                selectedHostIds.has(availableHost.id));
            try {
              const actual = await deps.apply(
                availableHost.id,
                desired,
                signal,
              );
              if (!actual.supported) {
                if (desired) {
                  deps.warn(
                    `Keep Awake is enabled but host ${availableHost.id} is not macOS or Windows`,
                  );
                }
                return "settled";
              }
              if (actual.enabled !== desired) {
                deps.warn(
                  `Keep Awake did not reach its configured state on host ${availableHost.id}; retrying`,
                );
                return "retry";
              }
              return "settled";
            } catch (error) {
              if (signal.aborted) return "settled";
              deps.warn(
                `Could not reconcile Keep Awake on host ${availableHost.id}: ${errorMessage(error)}`,
              );
              return "retry";
            }
          }),
      );
      return outcomes.includes("retry") ? "retry" : "settled";
    } catch (error) {
      if (signal.aborted) return "settled";
      deps.warn(`Could not load Keep Awake state: ${errorMessage(error)}`);
      return "retry";
    }
  }

  function waitForReconcile(
    signal: AbortSignal,
    options: { readonly retryDelayMs: number; readonly retryPending: boolean },
  ): Promise<void> {
    if (signal.aborted || reconcileRequested) return Promise.resolve();
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        if (timer !== null) clearTimeout(timer);
        if (wakeWaiter === wake) wakeWaiter = null;
        signal.removeEventListener("abort", finish);
        resolve();
      };
      const armRetry = (): void => {
        if (timer !== null) return;
        timer = setTimeout(finish, options.retryDelayMs);
      };
      const wake = (): void => {
        if (signal.aborted || reconcileRequested) {
          finish();
          return;
        }
        if (retryRequested) armRetry();
      };
      wakeWaiter = wake;
      signal.addEventListener("abort", finish, { once: true });
      if (options.retryPending) armRetry();
      wake();
    });
  }

  async function run(signal: AbortSignal) {
    let retryMs = RETRY_MIN_MS;
    while (!signal.aborted) {
      reconcileRequested = false;
      retryRequested = false;
      const outcome = await reconcile(signal);
      if (signal.aborted) break;
      if (reconcileRequested) continue;
      const retryPending = outcome === "retry" || retryRequested;
      if (!retryPending) retryMs = RETRY_MIN_MS;
      await waitForReconcile(signal, {
        retryDelayMs: retryMs,
        retryPending,
      });
      if (retryPending || retryRequested) {
        retryMs = Math.min(retryMs * 2, RETRY_MAX_MS);
      }
    }
  }
  return { run, requestReconcile, workerExited };
}
