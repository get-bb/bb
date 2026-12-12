import type { HtmlTagDescriptor, Plugin, Rollup } from "vite";

function staticClosure(
  bundle: Rollup.OutputBundle,
  fileName: string,
): Set<string> {
  const files = new Set<string>();
  const visit = (name: string) => {
    if (files.has(name)) return;
    files.add(name);
    const chunk = bundle[name];
    if (chunk?.type === "chunk") chunk.imports.forEach(visit);
  };
  visit(fileName);
  return files;
}

function threadPreloadScript(urls: string[]): HtmlTagDescriptor {
  return {
    tag: "script",
    injectTo: "body",
    attrs: { id: "bb-thread-preload" },
    children: `(async function () {
      if (!/^\\/(?:projects\\/[^/]+\\/)?threads\\/[^/]+/i.test(location.pathname)) return;
      var access = document.getElementById("bb-access");
      try {
        if (!access || JSON.parse(access.textContent).authenticated !== true) return;
      } catch { return; }
      var shell = document.querySelectorAll('link[rel="modulepreload"]');
      await Promise.all(Array.from(shell, function (link) {
        if (performance.getEntriesByName(link.href).length) return;
        return new Promise(function (resolve) {
          link.addEventListener("load", resolve, { once: true });
          link.addEventListener("error", resolve, { once: true });
        });
      }));
      for (var url of ${JSON.stringify(urls).replaceAll("<", "\\u003c")}) {
        var link = document.createElement("link");
        link.rel = url.endsWith(".css") ? "preload" : "modulepreload";
        if (link.rel === "preload") link.as = "style";
        link.crossOrigin = "anonymous";
        link.fetchPriority = "low";
        link.href = url;
        document.head.appendChild(link);
      }
    })();`,
  };
}

export function routeModulePreload(
  modulePath: string,
  threadModulePath: string,
): Plugin {
  let base = "/";
  return {
    name: "bb:route-modulepreload",
    apply: "build",
    configResolved(config) {
      base = config.base;
    },
    transformIndexHtml: {
      order: "post",
      handler(_html, { bundle }) {
        if (bundle === undefined) return [];
        const chunks = Object.values(bundle).filter(
          (output): output is Rollup.OutputChunk => output.type === "chunk",
        );
        function findRoute(path: string) {
          const route = chunks.find((chunk) =>
            Object.keys(chunk.modules).some((module) =>
              module.endsWith(`/${path}`),
            ),
          );
          if (route === undefined)
            throw new Error(`Missing route chunk for ${path}`);
          return route.fileName;
        }
        const entry = chunks.find((chunk) => chunk.isEntry);
        const boot =
          entry === undefined
            ? new Set<string>()
            : staticClosure(bundle, entry.fileName);
        const workspace = staticClosure(bundle, findRoute(modulePath));
        const tags: HtmlTagDescriptor[] = [...workspace]
          .filter((file) => !boot.has(file))
          .map((file) => ({
            tag: "link",
            attrs: {
              rel: "modulepreload",
              crossorigin: true,
              href: `${base}${file}`,
            },
            injectTo: "head" as const,
          }));
        const threadFiles = new Set<string>();
        for (const file of staticClosure(bundle, findRoute(threadModulePath))) {
          if (boot.has(file) || workspace.has(file)) continue;
          threadFiles.add(base + file);
          const chunk = bundle[file];
          if (chunk?.type === "chunk") {
            chunk.viteMetadata?.importedCss.forEach((css) =>
              threadFiles.add(base + css),
            );
          }
        }
        if (threadFiles.size > 0)
          tags.push(threadPreloadScript([...threadFiles]));
        return tags;
      },
    },
  };
}
