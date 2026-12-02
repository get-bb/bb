/**
 * Checks every request before any route sees it:
 *
 * - The `Host` must be one the platform answers to (settings.ts `originFor`), so a page on
 *   another name that resolves here (DNS rebinding) gets nothing.
 * - The path must be in plain form: no `;`, `\`, `//`, or `.`/`..` segments, plain or encoded.
 *   A route acts only on the path it matched, never on a raw URL parsed again later, and this
 *   makes sure the two cannot differ.
 * - Any request under `/shell/` that could change something must carry the exact origin of the
 *   shell on that host. App frames run on this host with an opaque origin (`Origin: null`), so
 *   they cannot act as the shell. `/api/` is not checked here: it trusts no cookie, only tokens.
 * - Bodies are limited to 64 KB, and `/shell/` and `/api/` answers are never cached.
 */
import { ByteSize, Effect } from "effect";
import {
  HttpIncomingMessage,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { forbidden, invalidInput } from "../errors.ts";
import { originFor, Settings } from "../settings.ts";
import { header, refusal } from "./common.ts";

const safeMethods = new Set(["GET", "HEAD", "OPTIONS"]);

export const isPlainPath = (raw: string) => {
  const end = raw.indexOf("?");
  const path = end < 0 ? raw : raw.slice(0, end);
  if (!path.startsWith("/") || /[;\\#]/.test(path) || path.includes("//")) return false;
  try {
    return new URL(path, "http://platform").pathname === path;
  } catch {
    return false;
  }
};

export const Guard = HttpRouter.middleware(
  Effect.gen(function* () {
    const settings = yield* Settings;
    return (httpEffect) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const origin = originFor(settings, header(request, "host"));
        if (origin === undefined) {
          return refusal(forbidden("The platform does not answer to this address."));
        }
        if (!isPlainPath(request.url)) {
          return refusal(invalidInput("This address is not in plain form."));
        }
        const path = request.url.split("?")[0]!;
        const shell = path.startsWith("/shell/");
        if (shell && !safeMethods.has(request.method) && header(request, "origin") !== origin) {
          return refusal(forbidden("Requests from other origins are refused."));
        }
        const response = yield* Effect.provideService(
          httpEffect,
          HttpIncomingMessage.MaxBodySize,
          ByteSize.kibibytes(64),
        );
        return shell || path.startsWith("/api/")
          ? HttpServerResponse.setHeader(response, "Cache-Control", "no-store")
          : response;
      });
  }),
  { global: true },
);
