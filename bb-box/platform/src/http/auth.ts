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
import {
  HttpRouter,
  type HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { Access } from "../access.ts";
import { Auth, authBasePath, clientIpHeader } from "../auth.ts";
import { Refused } from "../errors.ts";
import { refusalFor } from "../gate.ts";
import { Members } from "../members.ts";
import { Settings } from "../settings.ts";
import {
  answer,
  clientAddress,
  header,
  isObject,
  readBody,
  shellRoute,
  withCookies,
} from "./common.ts";

const passHeaders = [
  "content-type",
  "cookie",
  "origin",
  "user-agent",
  "bb-setup",
  "bb-invitation",
];

const names: Record<number, string> = {
  400: "InvalidInput",
  401: "Unauthenticated",
  403: "Forbidden",
  422: "InvalidInput",
  429: "TooManyRequests",
};

/**
 * Sign-in attempts allowed per address and email in a minute: the address every limit counts
 * (remote.ts: behind a proxy, with BB_BOX_TRUST_PROXY, the one the proxy saw). Keyed on both, so
 * behind a proxy without the setting (where every client is 127.0.0.1) one person's wrong guesses
 * do not lock out another.
 */
export const signInAttempts = 10;
const signInWindowMs = 60_000;

export const AuthRoutes = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const auth = yield* Auth;
    const access = yield* Access;
    const members = yield* Members;
    const settings = yield* Settings;
    const attempts = new Map<string, number[]>();

    const tooMany = (key: string) => {
      const now = Date.now();
      if (attempts.size > 10_000) attempts.clear();
      const recent = (attempts.get(key) ?? []).filter(
        (at) => at > now - signInWindowMs,
      );
      recent.push(now);
      attempts.set(key, recent);
      return recent.length > signInAttempts;
    };

    const json = (body: ArrayBuffer) => {
      try {
        const value = JSON.parse(new TextDecoder().decode(body));
        return isObject(value) ? value : {};
      } catch {
        return {};
      }
    };

    const forward = (
      request: HttpServerRequest.HttpServerRequest,
      path: string,
    ) =>
      Effect.gen(function* () {
        const body = yield* readBody(request);
        if (path === "/sign-in/email") {
          const email = String(json(body)["email"] ?? "").toLowerCase();
          if (
            tooMany(`${clientAddress(request, settings.trustProxy)}|${email}`)
          ) {
            return yield* new Refused({
              status: 429,
              name: "TooManyRequests",
              message:
                "Too many sign-in attempts. Wait a minute and try again.",
            });
          }
        }
        if (path === "/sign-up/email") {
          // Refuse before Better Auth looks the email up, so a refusal says nothing about which
          // emails have accounts. The real gate, which spends the link, is inside Better Auth's
          // user creation (gate.ts).
          const setup = header(request, "bb-setup");
          const invitation = header(request, "bb-invitation");
          const state = members.signUp({
            ...(setup === undefined ? {} : { setup }),
            ...(invitation === undefined ? {} : { invitation }),
          });
          if (state.signUp !== "setup" && state.signUp !== "invitation") {
            return yield* new Refused({
              status: 403,
              name: "Forbidden",
              message: refusalFor(state.signUp !== "needs-setup", invitation),
            });
          }
        }
        // Signing out also closes what this sign-in has open (docs/protocol/3-live.md).
        const ending =
          path === "/sign-out"
            ? (yield* auth.session(header(request, "cookie"))).signedIn
            : undefined;
        const headers = new Headers();
        for (const name of passHeaders) {
          const value = header(request, name);
          if (value !== undefined) headers.set(name, value);
        }
        headers.set(
          clientIpHeader,
          clientAddress(request, settings.trustProxy),
        );
        const response = yield* Effect.promise(() =>
          auth.handler(
            new Request(`${settings.publicUrl}${authBasePath}${path}`, {
              method: "POST",
              headers,
              body,
            }),
          ),
        );
        const answer = yield* fromAuth(response);
        if (ending !== undefined) yield* access.endSession(ending.sessionId);
        return answer;
      });

    for (const path of ["/sign-up/email", "/sign-in/email", "/sign-out"]) {
      yield* router.add(
        "POST",
        `${authBasePath}${path}`,
        shellRoute(settings)((request) =>
          answer(Effect.uninterruptible(forward(request, path))),
        ),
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
