import { Effect, Option } from "effect";
import { Cookies, HttpServerRequest, HttpServerResponse } from "effect/http";
import { invalidInput, Refused } from "../errors.ts";

export const refusal = (error: Refused, headers?: Record<string, string>) =>
  HttpServerResponse.jsonUnsafe(
    { error: { name: error.name, message: error.message, from: "platform" } },
    { status: error.status, ...(headers === undefined ? {} : { headers }) },
  );

/** Answers a refusal with its JSON body; anything else is a bug. */
export const answer = <R>(
  effect: Effect.Effect<HttpServerResponse.HttpServerResponse, Refused, R>,
  headers?: Record<string, string>,
) => Effect.catchTag(effect, "Refused", (error) => Effect.succeed(refusal(error, headers)));

export const header = (request: HttpServerRequest.HttpServerRequest, name: string) => {
  const value = request.headers[name];
  return typeof value === "string" && value !== "" ? value : undefined;
};

/** The request's path and query, already checked to be in plain form (guard.ts). */
export const urlOf = (request: HttpServerRequest.HttpServerRequest) =>
  new URL(request.url, "http://platform");

export const clientAddress = (request: HttpServerRequest.HttpServerRequest) =>
  Option.getOrElse(request.remoteAddress, () => "unknown");

/** The body, at most 64 KB (the limit is set in guard.ts). */
export const readBody = (request: HttpServerRequest.HttpServerRequest) =>
  Effect.mapError(request.arrayBuffer, () =>
    invalidInput("The request body could not be read, or is larger than 64 KB."),
  );

export const readJson = (request: HttpServerRequest.HttpServerRequest) =>
  Effect.flatMap(readBody(request), (bytes) => {
    try {
      return Effect.succeed(JSON.parse(new TextDecoder().decode(bytes)) as unknown);
    } catch {
      return Effect.fail(invalidInput("The body must be JSON."));
    }
  });

export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Adds `Set-Cookie` lines from Better Auth to a response. */
export const withCookies = (
  response: HttpServerResponse.HttpServerResponse,
  setCookies: ReadonlyArray<string>,
) =>
  setCookies.length === 0
    ? response
    : HttpServerResponse.mergeCookies(response, Cookies.fromSetCookie(setCookies));
