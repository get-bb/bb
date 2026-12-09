import { once } from "node:events";
import { realpath } from "node:fs/promises";
import { relative } from "node:path";
import { watch } from "chokidar";

const DEBOUNCE_MS = 300;
const IGNORED_SEGMENTS = new Set([
  "dist",
  "node_modules",
  ".git",
  ".bundled-runtime",
  ".turbo",
]);

export function isIgnoredPluginDevPath(relativePath: string): boolean {
  return relativePath
    .split(/[\\/]/)
    .some((segment) => IGNORED_SEGMENTS.has(segment));
}

export interface PluginDevLoopTargets {
  hasApp: boolean;
  hasHost: boolean;
}

interface PluginDevLoopDeps {
  pluginId: string;
  targets: () => Promise<PluginDevLoopTargets>;
  buildApp: () => Promise<void>;
  buildHost: () => Promise<void>;
  reloadPlugin: () => Promise<void>;
  log: (line: string) => void;
}

interface PluginDevLoop {
  handleChange: (relativePath: string) => void;
  settled: () => Promise<void>;
  dispose: () => void;
}

export async function watchPluginSources(
  rootDir: string,
  loop: Pick<PluginDevLoop, "handleChange" | "dispose">,
  onError: (error: Error) => void,
): Promise<() => Promise<void>> {
  const root = await realpath(rootDir);
  const watcher = watch(root, {
    ignoreInitial: true,
    followSymlinks: false,
    ignored: (file) => isIgnoredPluginDevPath(relative(root, file)),
    usePolling: process.platform === "darwin",
    interval: 1000,
    binaryInterval: 1000,
  });
  const close = () => {
    loop.dispose();
    return watcher.close();
  };
  watcher.on("all", (_event, file) =>
    loop.handleChange(relative(root, file) || "."),
  );
  try {
    await once(watcher, "ready");
  } catch (error) {
    await close();
    throw error;
  }
  watcher.on("error", (error) => {
    void close();
    onError(error instanceof Error ? error : new Error(String(error)));
  });
  return close;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createPluginDevLoop(deps: PluginDevLoopDeps): PluginDevLoop {
  const pending = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  let queueTail: Promise<void> = Promise.resolve();
  async function runCycle(files: readonly string[]): Promise<void> {
    if (disposed) return;
    const parts = [
      `${files.length} file${files.length === 1 ? "" : "s"} changed`,
    ];
    let targets: PluginDevLoopTargets;
    try {
      targets = await deps.targets();
    } catch (error) {
      parts.push(`manifest read failed: ${errorMessage(error)}`);
      deps.log(`${parts.join(" · ")} — fix and save to retry`);
      return;
    }
    if (targets.hasApp) {
      const startedAt = Date.now();
      try {
        await deps.buildApp();
        parts.push(
          `rebuilt app in ${Math.max(0, Math.round(Date.now() - startedAt))}ms`,
        );
      } catch (error) {
        parts.push(`build failed: ${errorMessage(error)}`);
        deps.log(`${parts.join(" · ")} — fix and save to retry`);
        return;
      }
    }
    if (targets.hasHost) {
      const startedAt = Date.now();
      try {
        await deps.buildHost();
        parts.push(
          `rebuilt host in ${Math.max(0, Math.round(Date.now() - startedAt))}ms`,
        );
      } catch (error) {
        parts.push(`host build failed: ${errorMessage(error)}`);
        deps.log(`${parts.join(" · ")} — fix and save to retry`);
        return;
      }
    }
    try {
      await deps.reloadPlugin();
      parts.push(`reloaded ${deps.pluginId}`);
    } catch (error) {
      parts.push(`reload failed: ${errorMessage(error)}`);
    }
    deps.log(parts.join(" · "));
  }
  function flush(): void {
    timer = null;
    if (pending.size === 0) return;
    const files = [...pending];
    pending.clear();
    queueTail = queueTail.then(() => runCycle(files));
  }
  return {
    handleChange(relativePath) {
      if (disposed || isIgnoredPluginDevPath(relativePath)) return;
      pending.add(relativePath);
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(flush, DEBOUNCE_MS);
    },
    settled: () => queueTail,
    dispose() {
      disposed = true;
      if (timer !== null) clearTimeout(timer);
      timer = null;
      pending.clear();
    },
  };
}
