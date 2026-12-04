import { ByteSize, Effect, Option } from "effect";
import {
  Cookies,
  HttpIncomingMessage,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { forbidden, invalidInput, Refused } from "../errors.ts";
import { remoteAddress } from "../remote.ts";
import { originFor, type SettingsShape } from "../settings.ts";

export const refusal = (error: Refused, headers?: Record<string, string>) =>
  HttpServerResponse.jsonUnsafe(
    {
      error: {
        ...error.details,
        name: error.name,
        message: error.message,
        from: "platform",
      },
    },
    { status: error.status, ...(headers === undefined ? {} : { headers }) },
  );

/** Answers a refusal with its JSON body; anything else is a bug. */
export const answer = <R>(
  effect: Effect.Effect<HttpServerResponse.HttpServerResponse, Refused, R>,
  headers?: Record<string, string>,
) =>
  Effect.catchTag(effect, "Refused", (error) =>
    Effect.succeed(refusal(error, headers)),
  );

export const header = (
  request: HttpServerRequest.HttpServerRequest,
  name: string,
) => {
  const value = request.headers[name];
  return typeof value === "string" && value !== "" ? value : undefined;
};

/** The request's path and query, already checked to be in plain form (guard.ts). */
export const urlOf = (request: HttpServerRequest.HttpServerRequest) =>
  new URL(request.url, "http://platform");

/** Where a request comes from, as every limit counts it (remote.ts). */
export const clientAddress = (
  request: HttpServerRequest.HttpServerRequest,
  trustProxy: boolean,
) =>
  remoteAddress(
    Option.getOrUndefined(request.remoteAddress),
    header(request, "x-forwarded-for"),
    trustProxy,
  );

/**
 * A body may be at most 64 KB, and an operation call's input 256 KB unless the operation declares
 * its own limit, up to 2 MB (docs/protocol/2-calls.md).
 */
export const maxBodyKb = 64;
export const maxCallBytes = 256 * 1024;

/** A size as a person reads it: `2 MB`, `256 KB`, `1000000 bytes`. */
export const sizeOf = (bytes: number) =>
  bytes % (1024 * 1024) === 0
    ? `${bytes / (1024 * 1024)} MB`
    : bytes % 1024 === 0
      ? `${bytes / 1024} KB`
      : `${bytes} bytes`;

/** The body, at most `limitBytes` (64 KB unless an operation call asks for more). */
export const readBody = (
  request: HttpServerRequest.HttpServerRequest,
  limitBytes = maxBodyKb * 1024,
) =>
  Effect.mapError(
    Effect.provideService(
      request.arrayBuffer,
      HttpIncomingMessage.MaxBodySize,
      ByteSize.bytes(limitBytes),
    ),
    () =>
      invalidInput(
        `The request body could not be read, or is larger than ${sizeOf(limitBytes)}.`,
      ),
  );

/** Whether every number in a parsed JSON value is finite (`1e999` parses to infinity). */
const finite = (value: unknown, depth = 0): boolean => {
  if (depth > 256) return false;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value))
    return value.every((item) => finite(item, depth + 1));
  if (typeof value === "object" && value !== null) {
    return Object.values(value).every((item) => finite(item, depth + 1));
  }
  return true;
};

/** The body as JSON, and the bytes it was read from (to send on as they are). */
export const readJsonBytes = (
  request: HttpServerRequest.HttpServerRequest,
  limitBytes = maxBodyKb * 1024,
) =>
  Effect.flatMap(readBody(request, limitBytes), (bytes) => {
    let value: unknown;
    try {
      // A byte order mark is kept (`ignoreBOM`), so JSON.parse refuses it here as a backend
      // reading the same bytes would.
      value = JSON.parse(
        new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
          bytes,
        ),
      );
    } catch {
      return Effect.fail(invalidInput("The body must be JSON."));
    }
    return finite(value)
      ? Effect.succeed({ value, bytes: new Uint8Array(bytes) })
      : Effect.fail(
          invalidInput(
            "Every number must be finite, and nesting at most 256 deep.",
          ),
        );
  });

export const readJson = (
  request: HttpServerRequest.HttpServerRequest,
  limitBytes = maxBodyKb * 1024,
) => Effect.map(readJsonBytes(request, limitBytes), ({ value }) => value);

export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Adds `Set-Cookie` lines from Better Auth to a response. */
export const withCookies = (
  response: HttpServerResponse.HttpServerResponse,
  setCookies: ReadonlyArray<string>,
) =>
  setCookies.length === 0
    ? response
    : HttpServerResponse.mergeCookies(
        response,
        Cookies.fromSetCookie(setCookies),
      );

const safeMethods = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Wraps a route of the shell's own (cookie) API. A request that could change something must
 * carry the exact origin of the shell on the host it came to: app frames run on this host with
 * an opaque origin (`Origin: null`), so they cannot act as the shell. Answers are never cached.
 * Attached to each route, so it holds for exactly the requests that route answers.
 */
export const shellRoute =
  (settings: SettingsShape) =>
  <E, R>(
    handle: (
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
  ) =>
  (request: HttpServerRequest.HttpServerRequest) =>
    Effect.map(
      !safeMethods.has(request.method) &&
        header(request, "origin") !==
          originFor(settings, header(request, "host"))
        ? Effect.succeed(
            refusal(forbidden("Requests from other origins are refused.")),
          )
        : handle(request),
      (response) =>
        HttpServerResponse.setHeader(response, "cache-control", "no-store"),
    );
