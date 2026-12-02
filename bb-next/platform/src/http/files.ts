/**
 * Files: each app's frontend under `/apps/<app-id>/`, served as docs/protocol/4-frames.md says,
 * and the shell's own page for every other path.
 *
 * An app's HTML carries the sandbox header, so the browser gives it an opaque origin; every file
 * allows any origin, which module scripts need when the page's origin is opaque; a path that is
 * not a file is the app's `index.html`; and a request for an app's page that is not from a frame
 * is sent to `/a/<app-id>/<path>`, where the shell can hand the app a token.
 */
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse, HttpStaticServer } from "effect/http";
import { readFileSync, statSync } from "node:fs";
import { extname, join, relative, sep } from "node:path";
import { Apps } from "../apps.ts";
import { notFound } from "../errors.ts";
import { Settings } from "../settings.ts";
import { header, refusal } from "./common.ts";

export const sandbox = "sandbox allow-scripts allow-forms allow-popups allow-downloads";

const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json",
};

const isFile = (file: string) => {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
};

export const AppFiles = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const apps = yield* Apps;
    yield* router.add("GET", "/apps/*", (request) =>
      Effect.sync(() => {
        // The path was checked to be in plain form (guard.ts).
        const [path, query] = request.url.split("?") as [string, string | undefined];
        const [, , id, ...rest] = path.split("/");
        const app = apps.byId(id ?? "");
        if (app?.frontend === undefined) return refusal(notFound("There is no such app here."));
        if (header(request, "sec-fetch-dest") === "document") {
          const target = `/a/${app.id}/${rest.join("/")}${query === undefined ? "" : `?${query}`}`;
          return HttpServerResponse.redirect(target, { status: 302 });
        }
        let segments: string[];
        try {
          segments = rest.map((segment) => decodeURIComponent(segment));
        } catch {
          return refusal(notFound("There is no such file."));
        }
        let file = join(app.frontend, ...segments);
        const rel = relative(app.frontend, file);
        if (rel.startsWith("..") || segments.some((s) => s.includes(sep) || s === "..")) {
          return refusal(notFound("There is no such file."));
        }
        if (!isFile(file)) file = join(app.frontend, "index.html");
        const type = types[extname(file)] ?? "application/octet-stream";
        return HttpServerResponse.uint8Array(readFileSync(file), {
          contentType: type,
          headers: {
            "access-control-allow-origin": "*",
            "cache-control": "no-cache",
            "x-content-type-options": "nosniff",
            ...(type.startsWith("text/html") ? { "content-security-policy": sandbox } : {}),
          },
        });
      }),
    );
  }),
);

/** The shell's built page and its assets, with index.html for any other page. */
export const ShellPage = Layer.unwrap(
  Effect.gen(function* () {
    const settings = yield* Settings;
    return HttpStaticServer.layer({ root: settings.shellDir, spa: true });
  }),
);
