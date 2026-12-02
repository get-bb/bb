/**
 * The platform's HTTP routes in this step: sign-in through Better Auth, the shell's own calls
 * (who am I, the members, invitations), and the shell's page. Everything here is called only by
 * the shell, with the session cookie.
 *
 *   GET    /shell/sign-up?invitation=<token>   who may sign up now
 *   POST   /shell/auth/sign-up/email           Better Auth, gated; header `bb-invitation`
 *   POST   /shell/auth/sign-in/email           Better Auth
 *   POST   /shell/auth/sign-out                Better Auth
 *   GET    /shell/me                           { me, workspace }
 *   GET    /shell/members                      { members }
 *   POST   /shell/invitations                  owner only: { token, path }
 *   DELETE /shell/members/<id>                 owner only
 *   GET    /*                                  the shell (shell/dist), index.html for any page
 */
import { Effect, Layer, Semaphore } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse, HttpStaticServer } from "effect/http";
import { Auth, authBasePath } from "./auth.ts";
import { forbidden, notFound, Refused, unauthenticated } from "./errors.ts";
import { type Member, Members } from "./members.ts";
import { Settings } from "./settings.ts";

const refusal = (error: Refused) =>
  HttpServerResponse.jsonUnsafe(
    { error: { name: error.name, message: error.message, from: "platform" } },
    { status: error.status },
  );

/** Answers a refusal with its JSON body; anything else is a bug. */
const answer = <R>(effect: Effect.Effect<HttpServerResponse.HttpServerResponse, Refused, R>) =>
  Effect.catchTag(effect, "Refused", (error) => Effect.succeed(refusal(error)));

const webHeaders = (request: HttpServerRequest.HttpServerRequest) => {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (typeof value === "string") headers.set(name, value);
  }
  return headers;
};

const header = (request: HttpServerRequest.HttpServerRequest, name: string) => {
  const value = request.headers[name];
  return typeof value === "string" && value !== "" ? value : undefined;
};

/** Better Auth's own routes. Only these three are reachable; sign-up is gated. */
const AuthRoutes = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const auth = yield* Auth;
    const members = yield* Members;
    // One sign-up at a time, so that two first sign-ups cannot both become the owner and one
    // link cannot let two people in.
    const signUpLock = yield* Semaphore.make(1);

    const toAuth = (request: HttpServerRequest.HttpServerRequest) =>
      Effect.gen(function* () {
        const webRequest = yield* HttpServerRequest.toWeb(request);
        return yield* Effect.promise(() => auth.handler(webRequest));
      }).pipe(Effect.orDie);

    // Better Auth puts the session token in the body as well as in the cookie. The shell never
    // needs it, and a token a script can read is one an injected script could take.
    const withoutToken = (response: Response, body: { token?: unknown; user?: unknown }) => {
      if (!response.ok || body.token === undefined) return response;
      const headers = new Headers(response.headers);
      headers.delete("content-length");
      return new Response(JSON.stringify({ user: body.user }), {
        status: response.status,
        headers,
      });
    };
    const fromAuth = (response: Response) =>
      Effect.promise(async () =>
        HttpServerResponse.fromWeb(
          withoutToken(response, response.ok ? await response.clone().json() : {}),
        ),
      );

    const signUp = (request: HttpServerRequest.HttpServerRequest) =>
      Effect.gen(function* () {
        const invitation = header(request, "bb-invitation");
        if (members.signUp(invitation).signUp === "closed") {
          return yield* forbidden(
            invitation === undefined
              ? "Sign-up needs an invitation link from the owner."
              : "This invitation link has been used or is not valid.",
          );
        }
        const response = yield* toAuth(request);
        if (response.ok) {
          const body = (yield* Effect.promise(() => response.clone().json())) as {
            user: { id: string; name: string };
          };
          yield* members
            .join(body.user, invitation)
            .pipe(Effect.tapError(() => auth.deleteUser(body.user.id)));
        }
        return yield* fromAuth(response);
      });

    yield* router.add("POST", `${authBasePath}/sign-up/email`, (request) =>
      answer(signUpLock.withPermits(1)(signUp(request))),
    );
    for (const path of ["/sign-in/email", "/sign-out"]) {
      yield* router.add("POST", `${authBasePath}${path}`, (request) =>
        Effect.flatMap(toAuth(request), fromAuth),
      );
    }
  }),
);

/** The shell's own calls. */
const ShellRoutes = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const auth = yield* Auth;
    const members = yield* Members;

    const signedIn = (request: HttpServerRequest.HttpServerRequest) =>
      Effect.gen(function* () {
        const session = yield* auth.session(webHeaders(request));
        if (session === undefined) return yield* unauthenticated();
        const member = members.byUser(session.userId);
        if (member === undefined) {
          return yield* unauthenticated("This account is no longer in the workspace.");
        }
        return member;
      });

    const asOwner = (request: HttpServerRequest.HttpServerRequest) =>
      Effect.flatMap(signedIn(request), (member) =>
        member.role === "owner"
          ? Effect.succeed(member)
          : Effect.fail(forbidden("Only the owner can do this.")),
      );

    const view = (member: Member) => ({
      id: member.id,
      name: member.name,
      email: member.email,
      role: member.role,
    });

    yield* router.add("GET", "/shell/sign-up", (request) =>
      Effect.sync(() => {
        const invitation = new URL(request.url, "http://x").searchParams.get("invitation");
        return HttpServerResponse.jsonUnsafe(members.signUp(invitation ?? undefined));
      }),
    );

    yield* router.add("GET", "/shell/me", (request) =>
      answer(
        Effect.map(signedIn(request), (member) =>
          HttpServerResponse.jsonUnsafe({ me: view(member), workspace: members.workspace() }),
        ),
      ),
    );

    yield* router.add("GET", "/shell/members", (request) =>
      answer(
        Effect.map(signedIn(request), () =>
          HttpServerResponse.jsonUnsafe({
            members: members
              .list()
              .map((member) => ({ ...view(member), joinedAt: member.joinedAt })),
          }),
        ),
      ),
    );

    yield* router.add("POST", "/shell/invitations", (request) =>
      answer(
        Effect.map(asOwner(request), (owner) =>
          HttpServerResponse.jsonUnsafe(members.invite(owner)),
        ),
      ),
    );

    yield* router.add("DELETE", "/shell/members/:id", (request) =>
      answer(
        Effect.gen(function* () {
          yield* asOwner(request);
          const { id } = yield* HttpRouter.params;
          yield* members.remove(id ?? "");
          return HttpServerResponse.jsonUnsafe({});
        }),
      ),
    );

    // Anything else under /shell is a JSON 404, never the shell's page.
    yield* router.add("*", "/shell/*", () =>
      Effect.succeed(refusal(notFound("There is nothing here."))),
    );
  }),
);

/** The shell's built page and its assets, with index.html for any other path. */
const ShellPage = Layer.unwrap(
  Effect.gen(function* () {
    const settings = yield* Settings;
    return HttpStaticServer.layer({ root: settings.shellDir, spa: true });
  }),
);

const safeMethods = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Refuses any request that could change something unless the browser says it comes from the
 * platform's own page: its `Origin` must name the host the request was sent to. A missing
 * `Origin` is refused too; browsers send one on every such request. App frames will run on this
 * host with an opaque origin (`Origin: null`), so they cannot act as the shell.
 */
const OriginGuard = HttpRouter.middleware(
  (httpEffect) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      if (!safeMethods.has(request.method) && !sameOrigin(request)) {
        return refusal(forbidden("Requests from other origins are refused."));
      }
      return yield* httpEffect;
    }),
  { global: true },
);

const sameOrigin = (request: HttpServerRequest.HttpServerRequest) => {
  const origin = header(request, "origin");
  const host = header(request, "host");
  if (origin === undefined || host === undefined) return false;
  try {
    const url = new URL(origin);
    return (url.protocol === "http:" || url.protocol === "https:") && url.host === host;
  } catch {
    return false;
  }
};

export const Routes = Layer.mergeAll(AuthRoutes, ShellRoutes, ShellPage, OriginGuard);
