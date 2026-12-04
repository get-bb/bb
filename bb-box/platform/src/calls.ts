/**
 * An operation call (docs/protocol/2-calls.md): checks 3 to 7 of Hop 1, then Hop 2, for a caller
 * already checked (check 1) in a workspace already checked (check 2). The router (http/api.ts)
 * and the MCP server (http/mcp.ts) both call through here, so that a call made either way is
 * checked, counted and answered the same.
 */
import { Context, Effect, Layer } from "effect";
import { type App, Apps } from "./apps.ts";
import { Backends } from "./backends.ts";
import { boxAppId } from "./box/api.ts";
import { Box } from "./box/box.ts";
import { type Caller, Callers } from "./callers.ts";
import {
  backendFailed,
  backendUnavailable,
  invalidInput,
  platformStopping,
  Refused,
  tooManyCalls,
  unauthenticated,
  unknownMember,
  unknownOperation,
} from "./errors.ts";
import { maxCallBytes } from "./http/common.ts";
import { personalEnded } from "./personal-tokens.ts";
import { validate } from "./schema.ts";

/** How many calls one start of a backend, or one token, may have in flight. */
export const maxCallsInFlight = 2000;

/** What a call answered: the operation's output (`200`), or an error it declares (`422`). */
export interface Answered {
  readonly status: 200 | 422;
  readonly body: unknown;
}

/**
 * The input of a call, read only once the operation is known (checks 3 to 5 come first): at most
 * `limitBytes`, as JSON, with the bytes it was read from, which are what the backend is sent.
 */
export type ReadInput = (
  limitBytes: number,
) => Effect.Effect<
  { readonly value: unknown; readonly bytes: Uint8Array<ArrayBuffer> },
  Refused
>;

export interface CallsShape {
  /** `<apiName>/<operation>` for `caller`, with checks 3 to 7, then the backend's answer. */
  readonly call: (
    caller: Caller,
    apiName: string,
    operation: string,
    readInput: ReadInput,
  ) => Effect.Effect<Answered, Refused>;
}

/** The refusal for a caller that may no longer go on (`callers.stillAllowed`). */
export const endedFor = (caller: Caller) =>
  caller.via === "browser"
    ? unauthenticated("The sign-in this token came from has ended.")
    : caller.via === "agent"
      ? unauthenticated(
          "This token has ended: it was revoked, its hour is up, or the app or the member it was for is gone.",
        )
      : caller.via === "personal"
        ? unauthenticated(personalEnded)
        : caller.running()
          ? unknownMember(
              `${caller.member?.name ?? "The member"} is no longer in this workspace.`,
            )
          : unauthenticated("This start of the calling backend has ended.");

const check = <A>(result: A | Refused): Effect.Effect<A, Refused> =>
  result instanceof Refused ? Effect.fail(result) : Effect.succeed(result);

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export class Calls extends Context.Service<Calls, CallsShape>()(
  "bb-box/Calls",
) {
  static readonly layer = Layer.effect(
    Calls,
    Effect.gen(function* () {
      const apps = yield* Apps;
      const backends = yield* Backends;
      const callers = yield* Callers;
      const box = yield* Box;

      /** Calls in flight from each start of a backend, by its token, and from each token. */
      const callsInFlight = new Map<string, number>();

      const call = (
        caller: Caller,
        apiName: string,
        operation: string,
        readInput: ReadInput,
      ): Effect.Effect<Answered, Refused> =>
        Effect.gen(function* () {
          // 3: an installed app serves the API, and it has the operation.
          const server = apps.serving(apiName);
          const op = server?.api?.operations[operation];
          if (
            server?.api === undefined ||
            op === undefined ||
            !Object.hasOwn(server.api.operations, operation)
          ) {
            return yield* unknownOperation(
              `No app here serves ${apiName}/${operation}.`,
            );
          }
          // 4 and 5: the calling app may use it, and the member has its permission.
          yield* check(
            callers.mayUse(caller, server, op, `${apiName}/${operation}`),
          );
          // 6: the body is JSON, no larger than the operation allows, and fits the input schema.
          const { value: input, bytes } = yield* readInput(
            op.maxInputBytes ?? maxCallBytes,
          );
          const problem = validate(op.input, input, server.api.$defs);
          if (problem !== undefined) return yield* invalidInput(problem);
          // Access again, now that the body has arrived: a slow body must not outlive a removal.
          if (!callers.stillAllowed(caller)) return yield* endedFor(caller);
          // The platform's own API: answered here, in process (box/box.ts).
          if (server.id === boxAppId) {
            return {
              status: 200,
              body: yield* box.call(
                operation,
                input as Record<string, unknown>,
                caller,
              ),
            } as const;
          }
          // 7: the backend is running.
          const port = backends.port(server.id);
          if (port === undefined) {
            return yield* backendUnavailable(
              `${server.name} is not running right now.`,
            );
          }
          // The bytes that were checked, as they came: written again, they could be larger.
          const sent = forward(port, server, op.errors, operation, bytes, {
            token: callers.callerToken(
              server,
              caller,
              `${apiName}/${operation}`,
            ),
          });
          if (caller.via === "browser") return yield* sent;
          // A start of a backend may have so many calls in flight and no more: what bounds a loop
          // of calls between backends (A calls B calls A), far above anything real. A token's
          // calls are counted per token, with the same bound.
          const counted =
            caller.via === "app" ? caller.appToken : caller.sessionId;
          const inFlight = callsInFlight.get(counted) ?? 0;
          if (inFlight >= maxCallsInFlight) {
            return yield* tooManyCalls(
              caller.via === "app"
                ? `This start of the backend already has ${maxCallsInFlight} calls in flight; a loop of calls between backends, perhaps.`
                : `This token already has ${maxCallsInFlight} calls in flight.`,
            );
          }
          callsInFlight.set(counted, inFlight + 1);
          return yield* Effect.ensuring(
            sent,
            Effect.sync(() => {
              const left = (callsInFlight.get(counted) ?? 1) - 1;
              if (left === 0) callsInFlight.delete(counted);
              else callsInFlight.set(counted, left);
            }),
          );
        });

      /** Hop 2: the call to the backend, with a caller token made for it. */
      const forward = (
        port: number,
        server: App,
        declared: ReadonlyArray<string>,
        operation: string,
        input: Uint8Array<ArrayBuffer>,
        { token }: { token: string },
      ): Effect.Effect<Answered, Refused> =>
        Effect.gen(function* () {
          const result = yield* Effect.tryPromise({
            try: async (signal) => {
              const response = await fetch(
                `http://127.0.0.1:${port}/bb/op/${operation}`,
                {
                  method: "POST",
                  headers: {
                    "bb-caller": token,
                    "content-type": "application/json",
                  },
                  body: input,
                  signal: AbortSignal.any([
                    signal,
                    backends.stopping,
                    AbortSignal.timeout(60_000),
                  ]),
                  // A redirect is not followed (it would carry BB-Caller elsewhere); it is a failure.
                  redirect: "manual",
                },
              );
              return { status: response.status, text: await response.text() };
            },
            catch: () =>
              backends.stopping.aborted
                ? platformStopping()
                : backendUnavailable(`${server.name} did not answer.`),
          });
          let body: unknown;
          try {
            body = JSON.parse(result.text);
          } catch {
            return yield* backendFailed(
              `${server.name} answered with something that is not JSON.`,
            );
          }
          if (result.status === 200) return { status: 200, body } as const;
          const error =
            isObject(body) && isObject(body["error"])
              ? body["error"]
              : undefined;
          if (
            result.status === 422 &&
            error !== undefined &&
            typeof error["name"] === "string" &&
            declared.includes(error["name"])
          ) {
            const message =
              typeof error["message"] === "string"
                ? error["message"]
                : error["name"];
            return {
              status: 422,
              body: { error: { name: error["name"], message, from: "app" } },
            } as const;
          }
          return yield* backendFailed(`${server.name} could not do this.`);
        });

      return Calls.of({ call });
    }),
  );
}
