/**
 * Better Auth's routes. Only these are reachable:
 *
 *   POST /shell/auth/sign-up/email      headers `bb-setup` (first account) or `bb-invitation`
 *   POST /shell/auth/sign-in/email
 *   POST /shell/auth/sign-out
 *
 * and, when a GitHub OAuth app is set (settings.ts), these three:
 *
 *   POST /shell/auth/sign-in/github     headers `bb-setup` or `bb-invitation`, as a sign-up's;
 *                                       answers { url }: GitHub's page to send the browser to.
 *                                       Body { back }, optional: the page that asks about an
 *                                       MCP client (`/approve/<id>`) to come back to
 *   POST /shell/auth/link/github        signed in: the same, to connect GitHub to the account
 *   GET  /shell/auth/callback/github    where GitHub sends the browser back
 *
 * Better Auth is handed a request built here: the URL is the platform's public address plus the
 * path this route matched, and only the headers it needs are copied, so it never parses the URL
 * the browser sent and cannot be told who the client is by `X-Forwarded-For`. The body of a
 * GitHub start is made here too: a browser cannot add to it (an id token, data to carry).
 *
 * A return from GitHub always ends on a redirect to the shell (to `/`, Settings, or the page that
 * asks about an MCP client it started from): signed in, or with `?github=<code>` (refusals.ts)
 * for the shell to say why not, whatever Better Auth answered.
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
import { isRefusalCode, refusals, type RefusalCode } from "../refusals.ts";
import { Members } from "../members.ts";
import { Settings } from "../settings.ts";
import {
  answer,
  clientAddress,
  header,
  isObject,
  readBody,
  shellRoute,
  urlOf,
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

/** What Better Auth calls a GitHub return it refuses, as the shell's codes (refusals.ts). */
const fromBetterAuth: Record<string, RefusalCode> = {
  account_not_linked: "email_taken",
  account_already_linked_to_different_user: "github_taken",
  state_mismatch: "not_started_here",
  state_not_found: "not_started_here",
  state_invalid: "not_started_here",
  state_security_mismatch: "not_started_here",
  invalid_callback_request: "not_started_here",
  no_callback_url: "not_started_here",
  access_denied: "cancelled",
};
/** The shell's page that asks a person about an MCP client (oauth.ts): `/approve/<id>`. */
const approvePage = /^\/approve\/[A-Za-z0-9_-]{43}$/;

const codeFor = (error: string): RefusalCode =>
  isRefusalCode(error) ? error : (fromBetterAuth[error] ?? "failed");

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

    if (settings.github === undefined) return;

    /**
     * Starts a trip to GitHub: to sign in (or up, with the link's header), or to connect GitHub
     * to the signed-in account. Better Auth keeps the trip's state in platform.sqlite (with the
     * setup token's or invitation's hash, auth.ts) and sets a signed cookie naming it, which the
     * return must bring: a return nobody started here, or one already used, is refused.
     */
    const startGitHub = (
      request: HttpServerRequest.HttpServerRequest,
      kind: "sign-in" | "link",
    ) =>
      Effect.gen(function* () {
        // The state's cookie is set on the address the trip starts from, and GitHub sends the
        // browser back only to the public address: started anywhere else, it could not finish.
        if (header(request, "origin") !== settings.publicUrl) {
          return yield* new Refused({
            status: 403,
            name: "Forbidden",
            message: `${kind === "link" ? "Connect GitHub" : "Sign in with GitHub"} at ${settings.publicUrl}: GitHub sends you back there, and only there.`,
          });
        }
        if (tooMany(`${clientAddress(request, settings.trustProxy)}|github`)) {
          return yield* new Refused({
            status: 429,
            name: "TooManyRequests",
            message: refusals.too_many,
          });
        }
        const headers = new Headers({ "content-type": "application/json" });
        for (const name of [
          "cookie",
          "origin",
          "user-agent",
          ...(kind === "sign-in" ? ["bb-setup", "bb-invitation"] : []),
        ]) {
          const value = header(request, name);
          if (value !== undefined) headers.set(name, value);
        }
        headers.set(
          clientIpHeader,
          clientAddress(request, settings.trustProxy),
        );
        // A sign-in started on the page that asks about an MCP client goes back to that page.
        const sent = yield* Effect.result(readBody(request));
        const asked =
          kind === "sign-in" && sent._tag === "Success"
            ? json(sent.success)["back"]
            : undefined;
        const back = `${settings.publicUrl}${
          kind === "link"
            ? "/settings/sign-in"
            : typeof asked === "string" && approvePage.test(asked)
              ? asked
              : "/"
        }`;
        const response = yield* Effect.promise(() =>
          auth.handler(
            new Request(
              `${settings.publicUrl}${authBasePath}${kind === "link" ? "/link-social" : "/sign-in/social"}`,
              {
                method: "POST",
                headers,
                body: JSON.stringify({
                  provider: "github",
                  callbackURL: back,
                  errorCallbackURL: back,
                  disableRedirect: true,
                }),
              },
            ),
          ),
        );
        if (!response.ok) return yield* fromAuth(response);
        const body = yield* Effect.promise(() =>
          response.json().catch(() => ({})),
        ) as Effect.Effect<unknown>;
        const url = isObject(body) ? body["url"] : undefined;
        if (typeof url !== "string" || !url.startsWith("https://github.com/")) {
          return yield* new Refused({
            status: 500,
            name: "Failed",
            message: refusals.failed,
          });
        }
        return withCookies(
          HttpServerResponse.jsonUnsafe({ url }),
          response.headers.getSetCookie(),
        );
      });

    yield* router.add(
      "POST",
      `${authBasePath}/sign-in/github`,
      shellRoute(settings)((request) =>
        answer(Effect.uninterruptible(startGitHub(request, "sign-in"))),
      ),
    );
    yield* router.add(
      "POST",
      `${authBasePath}/link/github`,
      shellRoute(settings)((request) =>
        answer(Effect.uninterruptible(startGitHub(request, "link"))),
      ),
    );

    /** Where the shell takes over after a return from GitHub: only the shell's own two pages. */
    const onward = (response: Response) => {
      const location = response.headers.get("location");
      if (response.status < 300 || response.status >= 400 || location === null)
        return `${settings.publicUrl}/?github=${response.status === 429 ? "too_many" : "failed"}`;
      let url: URL;
      try {
        url = new URL(location, settings.publicUrl);
      } catch {
        return `${settings.publicUrl}/?github=failed`;
      }
      const page =
        url.origin === settings.publicUrl &&
        (url.pathname === "/settings/sign-in" || approvePage.test(url.pathname))
          ? url.pathname
          : "/";
      const error = url.searchParams.get("error");
      return error === null
        ? `${settings.publicUrl}${page}`
        : `${settings.publicUrl}${page}?github=${codeFor(error)}`;
    };

    // GitHub's return: Better Auth checks the state against its cookie and spends it, exchanges
    // the code, and signs the person in, makes their account (gate.ts decides), or connects
    // GitHub. Whatever it answers, the browser is sent on to the shell.
    yield* router.add(
      "GET",
      `${authBasePath}/callback/github`,
      shellRoute(settings)((request) =>
        Effect.uninterruptible(
          Effect.gen(function* () {
            const given = urlOf(request).searchParams;
            const query = new URLSearchParams();
            for (const name of ["code", "state", "error", "iss"]) {
              const value = given.get(name);
              if (value !== null) query.set(name, value);
            }
            const headers = new Headers();
            for (const name of ["cookie", "user-agent"]) {
              const value = header(request, name);
              if (value !== undefined) headers.set(name, value);
            }
            headers.set(
              clientIpHeader,
              clientAddress(request, settings.trustProxy),
            );
            const response = yield* Effect.promise(() =>
              auth.handler(
                new Request(
                  `${settings.publicUrl}${authBasePath}/callback/github?${query}`,
                  { method: "GET", headers },
                ),
              ),
            );
            return withCookies(
              HttpServerResponse.redirect(onward(response), { status: 302 }),
              response.headers.getSetCookie(),
            );
          }),
        ),
      ),
    );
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
