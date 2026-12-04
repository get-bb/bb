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
import {
  HttpIncomingMessage,
  HttpRouter,
  HttpServerRequest,
} from "effect/http";
import { forbidden, invalidInput } from "../errors.ts";
import { originFor, Settings } from "../settings.ts";
import { isPlainPath } from "../plain.ts";
import { header, maxBodyKb, refusal } from "./common.ts";

export { isPlainPath } from "../plain.ts";

export const Guard = HttpRouter.middleware(
  Effect.gen(function* () {
    const settings = yield* Settings;
    return (httpEffect) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        if (originFor(settings, header(request, "host")) === undefined) {
          return refusal(
            forbidden("The platform does not answer to this address."),
          );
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
