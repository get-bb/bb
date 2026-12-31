import { readdirSync, statSync, watch, type FSWatcher } from "node:fs";
import { join, relative, sep } from "node:path";
import { isIgnoredPluginDevPath } from "./plugin-dev-loop.js";

/**
 * Calls `onChange` with the path of each changed file, relative to `root`.
 *
 * On Linux, `watch(root, { recursive: true })` follows each file rather than
 * its name, and goes silent once an editor saves by replacing the file. One
 * plain watch per folder reports those saves too.
 */
export function watchPluginFolder(
  root: string,
  onChange: (path: string) => void,
): { close(): void } {
  if (process.platform !== "linux")
    return watch(root, { recursive: true }, (_event, path) => {
      if (path) onChange(path);
    });

  const folders = new Map<string, FSWatcher>();
  function forget(folder: string) {
    for (const [path, watcher] of folders) {
      if (path !== folder && !path.startsWith(folder + sep)) continue;
      folders.delete(path);
      watcher.close();
    }
  }
  function follow(folder: string) {
    const watcher = watch(folder, (event, name) => {
      if (!name) return;
      const path = join(folder, name);
      const changed = relative(root, path);
      if (isIgnoredPluginDevPath(changed)) return;
      if (event === "rename") {
        forget(path);
        if (statSync(path, { throwIfNoEntry: false })?.isDirectory())
          followNew(path);
      }
      onChange(changed);
    });
    folders.set(folder, watcher);
    watcher.on("error", () => forget(folder));
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (
        entry.isDirectory() &&
        !folders.has(path) &&
        !isIgnoredPluginDevPath(relative(root, path))
      )
        followNew(path);
    }
  }
  function followNew(folder: string) {
    try {
      follow(folder);
    } catch (error) {
      forget(folder);
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  follow(root);
  return { close: () => forget(root) };
}
