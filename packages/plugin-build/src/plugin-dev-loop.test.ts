import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FSWatcher } from "chokidar";
import { assert, expect, it, vi } from "vitest";
import { watchPluginSources } from "./plugin-dev-loop.js";

it("observes edits immediately after startup, new nested sources, and replacement saves", async ({
  onTestFinished,
}) => {
  const root = await mkdtemp(join(tmpdir(), "bb-plugin-watch-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const entry = join(root, "server.ts");
  await writeFile(entry, "original");
  await mkdir(join(root, "dist"));

  const changes = new Set<string>();
  const onError = vi.fn();
  const close = await watchPluginSources(
    root,
    {
      handleChange: (file) => changes.add(file),
      dispose: () => {},
    },
    onError,
  );
  onTestFinished(close);
  expect(changes.size).toBe(0);

  await writeFile(entry, "first edit");
  await writeFile(join(root, "dist", "bundle.js"), "generated");
  const nested = join("src", "nested.ts");
  await mkdir(join(root, "src"));
  await writeFile(join(root, nested), "new file");
  await expect
    .poll(() => [...changes], { timeout: 5000 })
    .toEqual(expect.arrayContaining(["server.ts", nested]));

  expect(changes.has(join("dist", "bundle.js"))).toBe(false);

  changes.clear();
  const replacement = join(root, "dist", "replacement");
  await writeFile(replacement, "replacement content");
  await rename(replacement, entry);
  await expect
    .poll(() => changes.has("server.ts"), { timeout: 5000 })
    .toBe(true);
  expect(onError).not.toHaveBeenCalled();
}, 15000);

it("reports a watcher failure and disposes pending changes", async ({
  onTestFinished,
}) => {
  const root = await mkdtemp(join(tmpdir(), "bb-plugin-watch-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const add = vi.spyOn(FSWatcher.prototype, "add");
  onTestFinished(() => add.mockRestore());
  const dispose = vi.fn();
  const onError = vi.fn();
  const close = await watchPluginSources(
    root,
    { handleChange: vi.fn(), dispose },
    onError,
  );
  onTestFinished(close);

  const watcher = add.mock.contexts[0];
  assert(watcher instanceof FSWatcher);
  const error = new Error("ENOSPC: file watcher limit reached");
  watcher.emit("error", error);
  expect(onError).toHaveBeenCalledWith(error);
  expect(dispose).toHaveBeenCalledOnce();
  expect(watcher.closed).toBe(true);
});
