/**
 * Files: each app's frontend under `/apps/<app-id>/`, served as docs/protocol/4-frames.md says,
 * each app's icon at `/icons/<app-id>`, and the shell's own page for every other path.
 *
 * Every answer carries the sandbox header, so the browser gives anything it renders an opaque
 * origin, whatever its type (an SVG with a script, say); every file
 * allows any origin, which module scripts need when the page's origin is opaque; a path that is
 * not a file is the app's `index.html`; and a request for an app's page that is not from a frame
 * is sent to `/a/<app-id>/<path>`, where the shell can hand the app a token.
 */
import { Effect, Exit, Layer } from "effect";
import {
  HttpRouter,
  type HttpServerRequest,
  HttpServerRespondable,
  HttpServerResponse,
  HttpStaticServer,
} from "effect/http";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { extname, isAbsolute, join, relative } from "node:path";
import { appearanceOf, shellPageAs } from "../appearance.ts";
import { Apps } from "../apps.ts";
import { Auth } from "../auth.ts";
import { Db } from "../db.ts";
import { notFound } from "../errors.ts";
import { sandboxPolicy } from "../frame.ts";
import { Settings } from "../settings.ts";
import { header, refusal } from "./common.ts";

/** On every app file: the frame's sandbox (frame.ts), and framed by the shell only. */
export const sandbox = `${sandboxPolicy}; frame-ancestors 'self'`;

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

/** The real path of `file` if it is a file inside `root` (a real path), links resolved. */
export const realFileInside = (root: string, file: string) => {
  try {
    const real = realpathSync(file);
    const rel = relative(root, real);
    if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return undefined;
    return statSync(real).isFile() ? real : undefined;
  } catch {
    return undefined;
  }
};

const noFile = () => refusal(notFound("There is no such file."));

export const AppFiles = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const apps = yield* Apps;
    yield* router.add("GET", "/apps/*", (request) =>
      Effect.sync(() => {
        // The path was checked to be in plain form (guard.ts).
        const [path, query] = request.url.split("?") as [
          string,
          string | undefined,
        ];
        const [, , id, ...rest] = path.split("/");
        const app = apps.byId(id ?? "");
        if (app?.frontend === undefined)
          return refusal(notFound("There is no such app here."));
        if (header(request, "sec-fetch-dest") === "document") {
          const target = `/a/${app.id}/${rest.join("/")}${query === undefined ? "" : `?${query}`}`;
          return HttpServerResponse.redirect(target, { status: 302 });
        }
        let segments: string[];
        try {
          segments = rest.map((segment) => decodeURIComponent(segment));
        } catch {
          return noFile();
        }
        if (
          segments.some(
            (s) => s.includes("/") || s.includes("\\") || s === "..",
          )
        ) {
          return noFile();
        }
        // Links are followed only within the app's own folder.
        const file =
          realFileInside(app.realDir, join(app.frontend, ...segments)) ??
          realFileInside(app.realDir, join(app.frontend, "index.html"));
        if (file === undefined) return noFile();
        return appFile(file);
      }),
    );
    // An app's icon (docs/protocol/1-manifest.md), drawn by the shell's rail as an image: a file
    // of the app's like any other, with the same headers.
    yield* router.add("GET", "/icons/:id", (request) =>
      Effect.sync(() => {
        const app = apps.byId(
          request.url.split("?")[0]!.slice("/icons/".length),
        );
        const file =
          app?.icon === undefined
            ? undefined
            : realFileInside(app.realDir, app.icon);
        return file === undefined
          ? refusal(notFound("This app has no icon."))
          : appFile(file);
      }),
    );
  }),
);

/** One of an app's files, as every app file is answered. */
const appFile = (file: string) =>
  HttpServerResponse.uint8Array(readFileSync(file), {
    contentType: types[extname(file)] ?? "application/octet-stream",
    headers: {
      "access-control-allow-origin": "*",
      "cache-control": "no-cache",
      "x-content-type-options": "nosniff",
      // On every answer, whatever its type: an SVG or any other document the browser
      // renders must get an opaque origin too, not the platform's.
      "content-security-policy": sandbox,
    },
  });

/**
 * The shell's built page and its assets, with index.html for any other page. The shell's HTML
 * allows frames from this server only: a frame cannot be taken to another site (by a link in an
 * app's page, say), where it could pose as the app and ask the shell for a token.
 */
export const shellPolicy = "frame-src 'self'; frame-ancestors 'none'";
/**
 * And it is the only page in its browsing context group: a tab an app's frame opens has no
 * `opener` (the browser opens it as `noopener`, because the frame is not of the shell's origin),
 * so a page in it, now outside the sandbox, cannot navigate the shell's tab.
 */
const shellHeaders = {
  "content-security-policy": shellPolicy,
  "cross-origin-opener-policy": "same-origin",
};

export const ShellPage = Layer.unwrap(
  Effect.gen(function* () {
    const settings = yield* Settings;
    const auth = yield* Auth;
    const db = yield* Db;
    return HttpRouter.use((router) =>
      Effect.gen(function* () {
        const serve = (yield* HttpStaticServer.make({
          root: settings.shellDir,
          spa: true,
        })).pipe(Effect.catch(HttpServerRespondable.toResponse));
        const isPage = (response: HttpServerResponse.HttpServerResponse) =>
          String(response.headers["content-type"] ?? "").startsWith(
            "text/html",
          );
        const index = join(settings.shellDir, "index.html");
        /**
         * The shell's page, drawn from its first paint as the person signed in chose
         * (appearance.ts); as the system is for anyone else. Not kept by the browser.
         */
        const page = (request: HttpServerRequest.HttpServerRequest) =>
          Effect.gen(function* () {
            if (!existsSync(index))
              return refusal(notFound("The shell is not built."));
            const session = yield* Effect.exit(
              auth.session(header(request, "cookie")),
            );
            const member = Exit.isSuccess(session)
              ? session.value.signedIn?.userId
              : undefined;
            const html = shellPageAs(
              readFileSync(index, "utf8"),
              member === undefined ? "system" : appearanceOf(db, member),
            );
            return HttpServerResponse.uint8Array(
              new TextEncoder().encode(html),
              {
                contentType: "text/html; charset=utf-8",
                headers: { "cache-control": "no-cache", ...shellHeaders },
              },
            );
          });
        // Every address of an app in the shell is the shell's page, whatever it looks like.
        yield* router.add("GET", "/a/*", page);
        yield* router.add("GET", "/*", (request) =>
          Effect.flatMap(serve, (response) =>
            isPage(response) ? page(request) : Effect.succeed(response),
          ),
        );
      }),
    );
  }),
);
