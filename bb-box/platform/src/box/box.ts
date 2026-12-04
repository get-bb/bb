/**
 * The platform's own API, `app.bb.box` (box/api.ts), served in the platform's process: no
 * backend on a port. The router (http/api.ts) makes checks 1 to 6 of docs/protocol/2-calls.md
 * for an operation, and the raw routes (live/front.ts) checks 1 to 5 for a raw route, exactly as
 * for any app's; then, where it would forward to a backend, it hands the call here with the
 * caller it checked. Thin over the installer (installs.ts), which checks again that only the
 * owner changes the apps.
 *
 *   POST .../app.bb.box/apps.list | apps.makeLive | apps.remove | apps.installAgain | guide
 *   ANY  .../raw/box/install         POST a .tgz: installed and made live (no limit of size)
 *   ANY  .../raw/box/starter.tgz     GET the starter
 *   ANY  .../raw/box/guide.md        GET the guide
 */
import { Context, Effect, Layer } from "effect";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Caller } from "../callers.ts";
import {
  forbidden,
  invalidInput,
  Refused,
  unknownOperation,
} from "../errors.ts";
import { type Asker, Installs } from "../installs.ts";
import { FrontDoor } from "../live/front.ts";
import { Members } from "../members.ts";
import { Settings } from "../settings.ts";

/** What a raw route of the platform's own answers when it worked. */
export interface OwnAnswer {
  readonly status: number;
  readonly type: string;
  readonly body: string | Uint8Array;
}

export interface BoxShape {
  /** An operation of `app.bb.box`, for a caller the router has checked, with its input checked. */
  readonly call: (
    operation: string,
    input: Record<string, unknown>,
    caller: Caller,
  ) => Effect.Effect<unknown, Refused>;
  /**
   * A raw route of `app.bb.box` (`prefix`, one the catalog declares), for a caller the raw route
   * checked; `body` is the request's body as it arrives.
   */
  readonly raw: (
    prefix: string,
    method: string,
    body: AsyncIterable<Uint8Array>,
    caller: Caller,
  ) => Effect.Effect<OwnAnswer, Refused>;
  /** The guide, with this box's address and workspace in it. */
  readonly guide: () => string;
}

/** Who asks the installer: the caller's member. A caller with no member never gets this far. */
const askerOf = (caller: Caller): Asker | Refused =>
  caller.member === undefined
    ? forbidden("Only the owner installs and removes apps.")
    : { id: caller.member.id, role: caller.member.role };

const check = <A>(result: A | Refused): Effect.Effect<A, Refused> =>
  result instanceof Refused ? Effect.fail(result) : Effect.succeed(result);

/**
 * The guide as served: the comment at its top taken out, the box's address and workspace filled
 * in, and a line that is only a gap left for a piece built elsewhere (`{{TODO: ...}}`) dropped,
 * so that no placeholder reaches a reader.
 */
export const fillGuide = (text: string, url: string, workspace: string) =>
  text
    .replace(/^<!--[\s\S]*?-->\n*/, "")
    .replace(/^\{\{TODO: [^}]*\}\}\n\n?/gm, "")
    .replaceAll("{{BOX_URL}}", url)
    .replaceAll("{{WORKSPACE}}", workspace);

export class Box extends Context.Service<Box, BoxShape>()("bb-box/Box") {
  static readonly layer = Layer.effect(
    Box,
    Effect.gen(function* () {
      const installs = yield* Installs;
      const settings = yield* Settings;
      const members = yield* Members;

      /** A file of the built starter (packages/starter/dist), or the sentence that it is missing. */
      const starterFile = (name: string) => {
        const file = join(settings.starterDir, name);
        return existsSync(file)
          ? file
          : new Refused({
              status: 500,
              name: "Failed",
              message: `This bb box has no ${name}: it was not built (pnpm build).`,
            });
      };

      const guide = () => {
        const file = starterFile("guide.md");
        if (file instanceof Refused) throw file;
        return fillGuide(
          readFileSync(file, "utf8"),
          settings.publicUrl,
          members.workspace().id,
        );
      };

      const appId = (input: Record<string, unknown>) =>
        typeof input["app"] === "string" ? input["app"] : "";

      const call = (
        operation: string,
        input: Record<string, unknown>,
        caller: Caller,
      ): Effect.Effect<unknown, Refused> =>
        Effect.gen(function* () {
          switch (operation) {
            case "apps.list":
              return { apps: installs.list() };
            case "guide":
              return {
                guide: yield* Effect.try({
                  try: guide,
                  catch: (error) =>
                    error instanceof Refused
                      ? error
                      : invalidInput(String(error)),
                }),
              };
            case "apps.makeLive":
              return yield* installs.makeLive(
                appId(input),
                input["version"] as number,
                yield* check(askerOf(caller)),
              );
            case "apps.remove":
              return yield* installs.remove(
                appId(input),
                input["with"] as string[],
                yield* check(askerOf(caller)),
              );
            case "apps.installAgain":
              return yield* installs.installAgain(
                appId(input),
                yield* check(askerOf(caller)),
              );
          }
          return yield* unknownOperation(
            `No app here serves app.bb.box/${operation}.`,
          );
        });

      const raw = (
        prefix: string,
        method: string,
        body: AsyncIterable<Uint8Array>,
        caller: Caller,
      ): Effect.Effect<OwnAnswer, Refused> =>
        Effect.gen(function* () {
          if (prefix === "/install") {
            if (method !== "POST")
              return yield* invalidInput(
                "Send the packed app with POST, as the body.",
              );
            const done = yield* installs.install(
              body,
              yield* check(askerOf(caller)),
            );
            return {
              status: 200,
              type: "application/json",
              body: JSON.stringify(done),
            };
          }
          if (method !== "GET" && method !== "HEAD")
            return yield* invalidInput(`Fetch ${prefix.slice(1)} with GET.`);
          if (prefix === "/starter.tgz") {
            const file = yield* check(starterFile("starter.tgz"));
            return {
              status: 200,
              type: "application/gzip",
              body: readFileSync(file),
            };
          }
          if (prefix === "/guide.md") {
            return {
              status: 200,
              type: "text/markdown; charset=utf-8",
              body: yield* Effect.try({
                try: guide,
                catch: (error) =>
                  error instanceof Refused
                    ? error
                    : invalidInput(String(error)),
              }),
            };
          }
          return yield* unknownOperation("No app here has that raw route.");
        });

      (yield* FrontDoor).serveOwn(raw);
      return Box.of({ call, raw, guide });
    }),
  );
}
