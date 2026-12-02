/**
 * Checks every request before any route sees it:
 *
 * - The `Host` must be one the platform answers to (settings.ts `originFor`), so a page on
 *   another name that resolves here (DNS rebinding) gets nothing.
 * - The path must be in plain form: no `;`, `\`, `#`, `//`, no `.`/`..` segments, and no
 *   percent-escape of a character that needs none (`%73hell` for `shell`). With the router
 *   matching case-sensitively and without decoding (server.ts), a path that passes here means
 *   one thing to every check and every route.
 * - Bodies are limited to 64 KB; an operation call reads its own up to 256 KB (common.ts).
 *
 * Checks that belong to a group of routes (the Origin check of the shell's routes, the
 * loopback-only `/bb/publish`) are attached to those routes, never decided here from a prefix.
 */
import { ByteSize, Effect } from "effect";
import { HttpIncomingMessage, HttpRouter, HttpServerRequest } from "effect/http";
import { forbidden, invalidInput } from "../errors.ts";
import { originFor, Settings } from "../settings.ts";
import { header, maxBodyKb, refusal } from "./common.ts";

/** A percent-escape of a letter, digit, `-`, `.`, `_` or `~`, which never need one. */
const needlessEscape = /%(2[DdEe]|3[0-9]|4[1-9A-Fa-f]|5[0-9Aa]|5[Ff]|6[1-9A-Fa-f]|7[0-9Aa]|7[Ee])/;

export const isPlainPath = (raw: string) => {
  const end = raw.indexOf("?");
  const path = end < 0 ? raw : raw.slice(0, end);
  if (!path.startsWith("/") || /[;\\#]/.test(path) || path.includes("//")) return false;
  if (needlessEscape.test(path)) return false;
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
        if (originFor(settings, header(request, "host")) === undefined) {
          return refusal(forbidden("The platform does not answer to this address."));
        }
        if (!isPlainPath(request.url)) {
          return refusal(invalidInput("This address is not in plain form."));
        }
        return yield* Effect.provideService(
          httpEffect,
          HttpIncomingMessage.MaxBodySize,
          ByteSize.kibibytes(maxBodyKb),
        );
      });
  }),
  { global: true },
);
