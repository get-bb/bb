// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  document.head.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("uses preload links, cleans them up, and does not block an active import", async () => {
  vi.resetModules();
  const { downloadSplit, prepareSplitImport } =
    await import("./split-prefetch");
  const manifest = document.createElement("script");
  manifest.id = "bb-prefetch-example";
  manifest.textContent = JSON.stringify(["/example.mjs", "/example.css"]);
  document.head.append(manifest);
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const pending = downloadSplit("example");
  const links = [...document.head.querySelectorAll("link")];
  expect(links.map((link) => [link.rel, link.as])).toEqual([
    ["modulepreload", undefined],
    ["preload", "style"],
  ]);
  await expect(prepareSplitImport("example")).resolves.toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
  links[0]!.dispatchEvent(new Event("load"));
  links[1]!.dispatchEvent(new Event("error"));
  await pending;
  expect(document.head.querySelectorAll("link")).toHaveLength(0);
});

it("releases a preload when the browser never sends a link event", async () => {
  vi.useFakeTimers();
  vi.resetModules();
  const { downloadSplit } = await import("./split-prefetch");
  const manifest = document.createElement("script");
  manifest.id = "bb-prefetch-no-event";
  manifest.textContent = JSON.stringify(["/no-event.js"]);
  document.head.append(manifest);
  const pending = downloadSplit("no-event");
  await vi.advanceTimersByTimeAsync(10000);
  await expect(pending).resolves.toBeUndefined();
  expect(document.head.querySelectorAll("link")).toHaveLength(0);
});

it("bounds idle warmers and yields before starting more", async () => {
  vi.useFakeTimers();
  vi.resetModules();
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
    setTimeout(callback, 0),
  );
  vi.stubGlobal("requestIdleCallback", (callback: () => void) =>
    setTimeout(callback, 0),
  );
  const { queueSplitPreload, startSplitPreloading } =
    await import("./split-prefetch");
  const finish: Array<() => void> = [];
  const warm = vi.fn(
    () => new Promise<void>((resolve) => finish.push(resolve)),
  );
  for (let i = 0; i < 7; i++) queueSplitPreload(() => warm());
  startSplitPreloading();
  await vi.runAllTimersAsync();
  expect(warm).toHaveBeenCalledTimes(4);
  finish[0]!();
  await vi.runAllTimersAsync();
  expect(warm).toHaveBeenCalledTimes(5);
});

it.each([
  { saveData: true },
  { effectiveType: "2g" },
  { effectiveType: "slow-2g" },
])("skips idle work on constrained connections: %o", async (connection) => {
  vi.useFakeTimers();
  vi.resetModules();
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
    setTimeout(callback, 0),
  );
  vi.stubGlobal("requestIdleCallback", (callback: () => void) =>
    setTimeout(callback, 0),
  );
  vi.stubGlobal("navigator", { connection });
  const { queueSplitPreload, startSplitPreloading } =
    await import("./split-prefetch");
  const warm = vi.fn(async () => {});
  queueSplitPreload(warm);
  startSplitPreloading();
  await vi.runAllTimersAsync();
  expect(warm).not.toHaveBeenCalled();
});
