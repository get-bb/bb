import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { watchPluginFolder } from "./watch-plugin-folder.js";

let stop: (() => void) | undefined;
afterEach(() => stop?.());

async function start() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bb-plugin-watch-")));
  mkdirSync(join(root, "ui"));
  mkdirSync(join(root, "node_modules"));
  writeFileSync(join(root, "app.tsx"), "0");
  const changed = new Set<string>();
  const watcher = watchPluginFolder(root, (path) => changed.add(path));
  stop = () => {
    watcher.close();
    rmSync(root, { recursive: true, force: true });
  };
  await new Promise((resolve) => setTimeout(resolve, 200));
  return {
    root,
    changed,
    async sees(path: string, change: () => void) {
      changed.clear();
      change();
      await vi.waitFor(() => expect([...changed]).toContain(path), 5_000);
    },
  };
}

it("reports each save of a file that an editor replaces", async () => {
  const { root, sees } = await start();
  for (const text of ["1", "2", "3"])
    await sees("app.tsx", () => {
      writeFileSync(join(root, "app.tsx.tmp"), text);
      renameSync(join(root, "app.tsx.tmp"), join(root, "app.tsx"));
    });
  await sees("app.tsx", () => writeFileSync(join(root, "app.tsx"), "4"));
});

it("follows folders that are added later or replaced", async () => {
  const { root, sees } = await start();
  const page = join("ui", "pages", "home.tsx");
  await sees(join("ui", "pages"), () => mkdirSync(join(root, "ui", "pages")));
  await sees(page, () => writeFileSync(join(root, page), "1"));
  rmSync(join(root, "ui"), { recursive: true });
  await sees("ui", () =>
    mkdirSync(join(root, "ui", "pages"), { recursive: true }),
  );
  await sees(page, () => writeFileSync(join(root, page), "2"));
});
