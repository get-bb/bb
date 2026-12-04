import { WorkerPoolContext, useWorkerPool } from "@pierre/diffs/react";
import { WorkerPoolManager } from "@pierre/diffs/worker";
import DiffsWorker from "@pierre/diffs/worker/worker.js?worker";
import * as Schema from "effect/Schema";
import {
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useStableCallback } from "../hooks/useStableCallback";
import { useRenderedAppearance } from "../hooks/useTheme";
import { resolveDiffThemeName, type DiffThemeName } from "../lib/diffRendering";
import { whenIdle } from "../lib/lazyWithPreload"; // do-code
import { PREFERRED_HIGHLIGHTER } from "../lib/syntaxHighlighting";
import "../lib/doCodeSyntaxTheme"; // do-code: registers the syntax themes before the pool resolves it

export class DiffWorkerError extends Schema.TaggedError<DiffWorkerError>()(
  "DiffWorkerError",
  {
    operation: Schema.Literals([
      "create-worker",
      "get-render-options",
      "set-render-options",
    ]),
    themeName: Schema.Literals(["do-code-light", "do-code-dark"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Diff worker operation ${this.operation} failed for theme ${this.themeName}.`;
  }
}

const DIFF_WORKER_IDLE_TTL_MS = 30_000;

/**
 * do-code: whether this page can start Pierre's worker, which Vite loads by its address. A page
 * with an opaque origin cannot (bb box's sandboxed frame: Chromium refuses a worker script from
 * another origin, Firefox and WebKit fail to start it), and there the viewers highlight on the
 * page's own thread, as they do where a pool could not start. With an origin of its own for the
 * app, or a worker started from a Blob, the pool comes back (the port's report).
 */
const canStartWorkers = () =>
  typeof window !== "undefined" && window.origin !== "null";
function resolveDiffWorkerPoolSize() {
  const cores =
    typeof navigator === "undefined"
      ? 4
      : Math.max(1, navigator.hardwareConcurrency || 4);
  return Math.max(2, Math.min(6, Math.floor(cores / 2)));
}
let sharedWorkerPool:
  | {
      readonly pool: WorkerPoolManager;
      consumers: number;
      idleTimer: ReturnType<typeof setTimeout> | undefined;
    }
  | undefined;

function acquireDiffWorkerPool(themeName: DiffThemeName, poolSize: number) {
  const entry = (sharedWorkerPool ??= {
    pool: new WorkerPoolManager(
      {
        workerFactory: () => {
          try {
            return new DiffsWorker();
          } catch (cause) {
            throw new DiffWorkerError({
              operation: "create-worker",
              themeName,
              cause,
            });
          }
        },
        poolSize,
        totalASTLRUCacheSize: 240,
      },
      {
        theme: themeName,
        preferredHighlighter: PREFERRED_HIGHLIGHTER,
        tokenizeMaxLineLength: 1_000,
        useTokenTransformer: true,
      },
    ),
    consumers: 0,
    idleTimer: undefined,
  });
  clearTimeout(entry.idleTimer);
  entry.idleTimer = undefined;
  entry.consumers += 1;
  return entry;
}

// do-code: the provider's own release, shared with useWarmDiffWorkerPool (which sizes its pool
// with the same resolveDiffWorkerPoolSize).
function releaseDiffWorkerPool(entry: NonNullable<typeof sharedWorkerPool>) {
  entry.consumers -= 1;
  if (entry.consumers !== 0) return;
  entry.idleTimer = setTimeout(() => {
    entry.idleTimer = undefined;
    entry.pool.terminate();
    if (sharedWorkerPool === entry) sharedWorkerPool = undefined;
  }, DIFF_WORKER_IDLE_TTL_MS);
}

// do-code: a hook of Do Code's own.
/**
 * Holds the shared pool while a surface that will show code is open, and starts it once the
 * page is idle: the theme, the highlighter and the workers are then there before the first
 * file is asked for, instead of being fetched and started after its contents have arrived.
 */
export function useWarmDiffWorkerPool(enabled = true) {
  const resolvedTheme = useRenderedAppearance();
  const diffThemeName = resolveDiffThemeName(resolvedTheme);
  const [workerPoolSize] = useState(resolveDiffWorkerPoolSize);
  useEffect(() => {
    if (!enabled || !canStartWorkers()) return;
    let entry: NonNullable<typeof sharedWorkerPool> | undefined;
    const cancel = whenIdle(() => {
      entry = acquireDiffWorkerPool(diffThemeName, workerPoolSize);
      // A pool that cannot start is found out by the viewer, which then highlights by itself.
      void entry.pool.initialize().catch(() => undefined);
    });
    return () => {
      cancel();
      if (entry) releaseDiffWorkerPool(entry);
    };
  }, [diffThemeName, enabled, workerPoolSize]);
}

function DiffWorkerThemeSync({ themeName }: { themeName: DiffThemeName }) {
  const workerPool = useWorkerPool();

  useEffect(() => {
    if (!workerPool) {
      return;
    }

    let operation: DiffWorkerError["operation"] = "get-render-options";
    void (async () => {
      try {
        const current = workerPool.getDiffRenderOptions();
        if (current.theme === themeName) {
          return;
        }

        operation = "set-render-options";
        await workerPool.setRenderOptions({
          ...current,
          theme: themeName,
        });
      } catch (cause) {
        console.error(new DiffWorkerError({ operation, themeName, cause }));
      }
    })();
  }, [themeName, workerPool]);

  return null;
}

// Plain-text views do not queue a highlight task that could retry a blank first render.
function DiffWorkerReady({ children }: { children?: ReactNode }) {
  const workerPool = useWorkerPool();
  const [readyPool, setReadyPool] = useState<WorkerPoolManager>();
  const ready = workerPool
    ? readyPool === workerPool ||
      workerPool.isInitialized() ||
      !workerPool.isWorkingPool()
    : typeof window === "undefined";

  useEffect(() => {
    if (ready || !workerPool) return;

    let mounted = true;
    const finish = () => {
      if (mounted) setReadyPool(workerPool);
    };
    void workerPool.initialize().then(finish, finish);
    return () => {
      mounted = false;
    };
  }, [ready, workerPool]);

  return ready ? (
    children
  ) : (
    <div
      role="status"
      className="flex min-h-0 flex-1 items-center justify-center p-4 text-xs text-muted-foreground"
    >
      Loading code...
    </div>
  );
}

export function DiffWorkerPoolProvider({ children }: { children?: ReactNode }) {
  return canStartWorkers() ? (
    <PooledDiffWorkers>{children}</PooledDiffWorkers>
  ) : (
    children
  );
}

function PooledDiffWorkers({ children }: { children?: ReactNode }) {
  const resolvedTheme = useRenderedAppearance();
  const diffThemeName = resolveDiffThemeName(resolvedTheme);
  const [workerPoolSize] = useState(resolveDiffWorkerPoolSize);
  // A new subscribe identity makes React release and reacquire the shared pool on every render.
  const subscribe = useStableCallback((onStoreChange: () => void) => {
    if (typeof window === "undefined") return () => {};
    const entry = acquireDiffWorkerPool(diffThemeName, workerPoolSize);
    onStoreChange();
    return () => releaseDiffWorkerPool(entry); // do-code: lifted out above
  });
  const workerPool = useSyncExternalStore(
    subscribe,
    () => sharedWorkerPool?.pool,
    () => undefined,
  );

  return (
    <WorkerPoolContext value={workerPool}>
      <DiffWorkerThemeSync themeName={diffThemeName} />
      <DiffWorkerReady>{children}</DiffWorkerReady>
    </WorkerPoolContext>
  );
}
