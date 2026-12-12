import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { build } from "vite";
import { expect, it } from "vitest";
import { routeModulePreload } from "../vite-route-modulepreload";

it("preloads the route chunk and its static dependencies that boot does not already load", async () => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "bb-route-preload-")),
  );
  try {
    await Promise.all(
      Object.entries({
        "index.html": '<script type="module" src="/main.js"></script>',
        "main.js":
          'import { value } from "./shared.js"; window.value = value; window.route = import("./route.js"); window.other = () => import("./other.js"); window.thread = () => import("./thread.js");',
        "shared.js": "export const value = Math.random();",
        "route.js":
          'import { value } from "./shared.js"; import { extra } from "./route-dep.js"; export default value + extra;',
        "route-dep.js":
          'export const extra = Math.random(); window.routeDep = () => import("./route-lazy.js");',
        "route-lazy.js": "window.routeLazy = true;",
        "thread.js":
          'import "./thread.css"; import {value} from "./shared.js"; window.threadValue = value; window.more = () => import("./more.js");',
        "thread.css": ".thread { color: red }",
        "more.js": "window.moreLoaded = true;",
        "other.js": "window.other = true;",
      }).map(([name, source]) => writeFile(join(root, name), source)),
    );
    await build({
      root,
      base: "/app/",
      configFile: false,
      logLevel: "silent",
      plugins: [routeModulePreload("route.js", "thread.js")],
      build: { minify: false },
    });
    const html = await readFile(join(root, "dist/index.html"), "utf8");
    const preloaded = [
      ...html.matchAll(
        /<link rel="modulepreload" crossorigin href="([^"]+)">/g,
      ),
    ].map((match) => match[1] ?? "");
    expect(preloaded.some((href) => /\/route-[\w-]+\.js$/.test(href))).toBe(
      true,
    );
    expect(preloaded.some((href) => href.includes("route-lazy"))).toBe(false);
    expect(preloaded.some((href) => href.includes("other"))).toBe(false);
    expect(new Set(preloaded).size).toBe(preloaded.length);
    for (const href of preloaded) {
      expect(href.startsWith("/app/assets/")).toBe(true);
    }
    expect(preloaded.some((href) => href.includes("thread-"))).toBe(false);

    const script = html.match(
      /<script id="bb-thread-preload">(.*?)<\/script>/s,
    )?.[1];
    const signedIn = JSON.stringify({ authenticated: true });
    async function hints(pathname: string, access: string | null = signedIn) {
      if (!script) throw new Error("Missing thread preload script");
      const links: { href: string; rel: string; as?: string }[] = [];
      const pending = new EventTarget();
      const completed = { href: "/app/assets/already-loaded.js" };
      const finished: unknown = runInNewContext(script, {
        performance: {
          getEntriesByName: (url: string) =>
            url === completed.href ? [{}] : [],
        },
        location: { pathname },
        document: {
          getElementById: (id: string) =>
            id === "bb-access" && access !== null
              ? { textContent: access }
              : null,
          querySelectorAll: () => [completed, pending],
          createElement: () => ({}),
          head: {
            appendChild: (link: (typeof links)[number]) => links.push(link),
          },
        },
      });
      expect(links).toEqual([]);
      pending.dispatchEvent(new Event("load"));
      await finished;
      return links;
    }
    for (const path of ["/threads/thr_a", "/projects/proj_a/threads/thr_a"]) {
      expect(await hints(path)).toMatchObject([
        {
          rel: "modulepreload",
          href: expect.stringMatching(/^\/app\/assets\/thread-[\w-]+\.js$/),
        },
        {
          rel: "preload",
          as: "style",
          href: expect.stringMatching(/^\/app\/assets\/thread-[\w-]+\.css$/),
        },
      ]);
      expect(
        await hints(path, JSON.stringify({ authenticated: false })),
      ).toEqual([]);
      expect(await hints(path, null)).toEqual([]);
      expect(await hints(path, "unreadable")).toEqual([]);
    }
    for (const path of [
      "/",
      "/settings",
      "/projects/p/threads/",
      "/plugins/foo/threads/x",
    ]) {
      expect(await hints(path)).toEqual([]);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
