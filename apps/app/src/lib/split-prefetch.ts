const requested = new Set<string>();

async function downloadSplitAssets(id: string): Promise<void> {
  const data = document.getElementById(`bb-prefetch-${id}`)?.textContent;
  if (!data) return;
  const urls: unknown = JSON.parse(data);
  if (!Array.isArray(urls) || !urls.every((url) => typeof url === "string"))
    return;
  await Promise.all(
    urls.map((path: string) => {
      const url = new URL(path, document.baseURI);
      const isScript = /\.(?:m?js)$/i.test(url.pathname);
      const isStyle = /\.css$/i.test(url.pathname);
      if (
        (!isScript && !isStyle) ||
        requested.has(url.href) ||
        performance.getEntriesByName(url.href).length > 0
      )
        return Promise.resolve();
      requested.add(url.href);
      return new Promise<void>((resolve) => {
        const link = document.createElement("link");
        link.rel = isScript ? "modulepreload" : "preload";
        if (isStyle) link.as = "style";
        if ("fetchPriority" in link) link.fetchPriority = "low";
        link.href = url.href;
        const finish = (failed: boolean) => {
          clearTimeout(timeout);
          link.onload = null;
          link.onerror = null;
          link.remove();
          if (failed) requested.delete(url.href);
          resolve();
        };
        const timeout = setTimeout(() => finish(true), 10000);
        link.onload = () => finish(false);
        link.onerror = () => finish(true);
        document.head.appendChild(link);
      });
    }),
  );
}

const importing = new Set<string>();
const downloads = new Map<string, Promise<void>>();

export function prepareSplitImport(id: string): Promise<void> {
  importing.add(id);
  return Promise.resolve();
}

export async function downloadSplit(id: string): Promise<void> {
  if (importing.has(id)) return;
  let pending = downloads.get(id);
  if (pending === undefined) {
    pending = downloadSplitAssets(id).catch(() => undefined);
    downloads.set(id, pending);
  }
  await pending;
}

const preloadQueue = new Set<() => Promise<void>>();
let preloadingStarted = false;
let drainScheduled = false;
let pendingCriticalLoads = 0;
let preloadHolds = 0;
const settledWaiters: Array<() => void> = [];

function resolveSettledWaitersAfterRender() {
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      if (pendingCriticalLoads > 0) return;
      for (const resolve of settledWaiters.splice(0)) resolve();
    });
  });
}

export function trackCriticalLoad<T>(load: Promise<T>): Promise<T> {
  pendingCriticalLoads += 1;
  const settle = () => {
    pendingCriticalLoads -= 1;
    if (pendingCriticalLoads > 0) return;
    resolveSettledWaitersAfterRender();
    if (preloadingStarted) scheduleDrain();
  };
  load.then(settle, settle);
  return load;
}

export function whenCriticalLoadsSettled(): Promise<void> {
  const settled = new Promise<void>((resolve) => settledWaiters.push(resolve));
  if (pendingCriticalLoads === 0) resolveSettledWaitersAfterRender();
  return settled;
}

export function holdSplitPreloads(): () => void {
  preloadHolds += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    preloadHolds -= 1;
    if (preloadHolds === 0 && preloadingStarted) scheduleDrain();
  };
}

let activePreloads = 0;

function drainPreloadQueue() {
  drainScheduled = false;
  const connection = Reflect.get(navigator, "connection");
  if (
    connection &&
    typeof connection === "object" &&
    (Reflect.get(connection, "saveData") === true ||
      ["2g", "slow-2g"].includes(Reflect.get(connection, "effectiveType")))
  )
    return;
  if (pendingCriticalLoads > 0 || preloadHolds > 0) return;
  while (activePreloads < 4 && preloadQueue.size > 0) {
    const warm = preloadQueue.values().next().value;
    if (!warm) break;
    preloadQueue.delete(warm);
    activePreloads += 1;
    void Promise.resolve()
      .then(warm)
      .catch(() => undefined)
      .finally(() => {
        activePreloads -= 1;
        scheduleDrain();
      });
  }
}

function scheduleDrain() {
  if (drainScheduled || preloadQueue.size === 0 || activePreloads >= 4) return;
  drainScheduled = true;
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      if (typeof window.requestIdleCallback === "function") {
        window.requestIdleCallback(drainPreloadQueue, { timeout: 1000 });
      } else {
        window.setTimeout(drainPreloadQueue, 1000);
      }
    });
  });
}

export function queueSplitPreload(warm: () => Promise<void>): void {
  preloadQueue.add(warm);
  if (preloadingStarted) scheduleDrain();
}

export function queueSplitDownload(id: string): void {
  queueSplitPreload(() => downloadSplit(id));
}

export function startSplitPreloading(): void {
  if (preloadingStarted) return;
  preloadingStarted = true;
  scheduleDrain();
}
