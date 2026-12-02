/**
 * Better Auth's routes. Only these three are reachable:
 *
 *   POST /shell/auth/sign-up/email   headers `bb-setup` (first account) or `bb-invitation`
 *   POST /shell/auth/sign-in/email
 *   POST /shell/auth/sign-out
 *
 * Better Auth is handed a request built here: the URL is the platform's public address plus the
 * path this route matched, and only the headers it needs are copied, so it never parses the URL
 * the browser sent and cannot be told who the client is by `X-Forwarded-For`.
 */
import { Effect } from "effect";
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http";
import { Auth, authBasePath, clientIpHeader } from "../auth.ts";
import { Refused } from "../errors.ts";
import { Settings } from "../settings.ts";
import { answer, clientAddress, header, isObject, readBody, withCookies } from "./common.ts";

const passHeaders = ["content-type", "cookie", "origin", "user-agent", "bb-setup", "bb-invitation"];

const names: Record<number, string> = {
  400: "InvalidInput",
  401: "Unauthenticated",
  403: "Forbidden",
  422: "InvalidInput",
  429: "TooManyRequests",
};

export const AuthRoutes = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const auth = yield* Auth;
    const settings = yield* Settings;

    const forward = (request: HttpServerRequest.HttpServerRequest, path: string) =>
      Effect.gen(function* () {
        const body = yield* readBody(request);
        const headers = new Headers();
        for (const name of passHeaders) {
          const value = header(request, name);
          if (value !== undefined) headers.set(name, value);
        }
        headers.set(clientIpHeader, clientAddress(request));
        const response = yield* Effect.promise(() =>
          auth.handler(
            new Request(`${settings.publicUrl}${authBasePath}${path}`, {
              method: "POST",
              headers,
              body,
            }),
          ),
        );
        return yield* fromAuth(response);
      });

    for (const path of ["/sign-up/email", "/sign-in/email", "/sign-out"]) {
      yield* router.add("POST", `${authBasePath}${path}`, (request) =>
        answer(Effect.uninterruptible(forward(request, path))),
      );
    }
  }),
);

/**
 * Better Auth's answer, with its cookies, in the platform's shape. The session token Better Auth
 * also puts in the body is dropped: the shell never needs it, and a token a script can read is
 * one an injected script could take.
 */
const fromAuth = (response: Response) =>
  Effect.gen(function* () {
    const body = yield* Effect.promise(() =>
      response.json().catch(() => ({})),
    ) as Effect.Effect<unknown>;
    const setCookies = response.headers.getSetCookie();
    if (!response.ok) {
      const message =
        isObject(body) && typeof body["message"] === "string"
          ? body["message"]
          : "That did not work.";
      return yield* new Refused({
        status: response.status,
        name: names[response.status] ?? "Failed",
        message,
      });
    }
    return withCookies(
      HttpServerResponse.jsonUnsafe(
        isObject(body) && isObject(body["user"])
          ? {
              user: {
                id: body["user"]["id"],
                name: body["user"]["name"],
                email: body["user"]["email"],
              },
            }
          : {},
      ),
      setCookies,
    );
  });
