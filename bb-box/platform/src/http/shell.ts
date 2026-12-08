/**
 * The shell's own calls, with the session cookie. Never called by a frame.
 *
 *   GET    /shell/sign-up?setup=&invitation=   who may sign up now, and `github`: whether one may
 *                                               sign in (and up) with GitHub here
 *   GET    /shell/me                           { me, workspace, appearance }: appearance is
 *                                               "light", "dark" or "system" (appearance.ts)
 *   POST   /shell/appearance  { appearance }   { appearance }: keeps the person's choice
 *   GET    /shell/ways-in                      { password, github, githubOffered }: how one signs
 *                                               in; `github` is { login } or null
 *   DELETE /shell/ways-in/github               disconnects GitHub, unless it is the only way in
 *   GET    /shell/members                      { members }
 *   POST   /shell/invitations                  owner only: { token, path }
 *   DELETE /shell/members/<id>                 owner only
 *   GET    /shell/apps?after=&wait=            { apps, version }: the apps with a frontend, each
 *                                               { id, name, icon?, version } (icon: where to
 *                                               fetch it; version: the live version's number)
 *   POST   /shell/token  { app }               { token, expiresAt, workspaces } for that app's frame
 *
 * A person's own tokens (personal-tokens.ts), every member's; also refused from another origin
 * when only reading:
 *
 *   GET    /shell/tokens                       { tokens }: those that hold, newest first; the
 *                                               owner's list has every member's, a member's
 *                                               their own (never the token itself)
 *   POST   /shell/tokens  { name, days }       { token, id, name, member, madeAt, lastUsedAt,
 *                                               expiresAt }: the only answer with the token
 *   DELETE /shell/tokens/<id>                  ends it: the owner's any, a member's their own
 *
 * Installing apps (docs/installing-apps.md), owner only, thin over installs.ts:
 *
 *   GET    /shell/apps/installed               { apps }: every app, its versions and dependents
 *   POST   /shell/apps          <a .tgz>       installs it: a new app, or a new version, live
 *                                               (read as it arrives, no limit of size; cut off
 *                                               only once nothing has arrived for 30 seconds).
 *                                               With `Accept: application/x-ndjson`, a line as
 *                                               each thing happens (below)
 *   POST   /shell/apps/<id>/live  { version }  makes a version that is there live
 *   POST   /shell/apps/<id>/again              makes the version that came with bb box live again
 *   DELETE /shell/apps/<id>  { with: [ids] }   removes it and the apps named, which must be
 *                                               exactly those that depend on it (409 with
 *                                               `removes` if not)
 *   DELETE /shell/apps/<id>/data                deletes a removed app's own data, for good
 *                                               (409 while it is installed)
 *
 * Each answers { app, version, message } when it worked, and a refusal of one sentence when not.
 *
 * An upload asked for as lines (the Apps page asks, to show a build as it runs) is answered
 * `200` with `application/x-ndjson` once the archive has arrived: `{ "say": "<a line>" }` for
 * each line a build prints and each of the platform's own ("Building Jot version 3."), then one
 * last line, `{ "done": { app, version, message } }` or `{ "status": <the refusal's>, "error":
 * { name, message, from } }`. A refusal before the archive is read (not signed in, not the
 * owner) is the usual answer.
 */
import { NodeHttpServerRequest } from "@effect/platform-node";
import { Effect, Exit, Queue, Stream } from "effect";
import {
  HttpRouter,
  type HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { randomBytes } from "node:crypto";
import { type App, Apps, usableServers } from "../apps.ts";
import { appearanceOf, isAppearance, keepAppearance } from "../appearance.ts";
import { Db } from "../db.ts";
import { Calls } from "../calls.ts";
import { boxAppId } from "../box/api.ts";
import { Installs } from "../installs.ts";
import { Auth } from "../auth.ts";
import {
  forbidden,
  invalidInput,
  notFound,
  Refused,
  removed,
  unauthenticated,
} from "../errors.ts";
import { Keys } from "../keys.ts";
import { FrontDoor } from "../live/front.ts";
import { type Member, Members } from "../members.ts";
import { askEnded, mcpResource, OAuth } from "../oauth.ts";
import { PersonalTokens } from "../personal-tokens.ts";
import { originFor, Settings } from "../settings.ts";
import {
  answer,
  header,
  isObject,
  readJson,
  refusal,
  shellRoute,
  urlOf,
  withCookies,
} from "./common.ts";

export const ShellRoutes = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const auth = yield* Auth;
    const members = yield* Members;
    const apps = yield* Apps;
    const calls = yield* Calls;
    const installs = yield* Installs;
    const keys = yield* Keys;
    const settings = yield* Settings;
    const front = yield* FrontDoor;
    const personal = yield* PersonalTokens;
    const oauth = yield* OAuth;
    const db = yield* Db;
    const shell = shellRoute(settings);

    /** The signed-in member, and the refreshed session cookie to send back if there is one. */
    const signedIn = (request: HttpServerRequest.HttpServerRequest) =>
      Effect.gen(function* () {
        const cookie = header(request, "cookie");
        const { signedIn, setCookies } = yield* auth.session(cookie);
        if (signedIn === undefined) {
          const from = members.removedFrom(cookie);
          return yield* from === undefined ? unauthenticated() : removed(from);
        }
        const member = members.byId(signedIn.userId);
        if (member === undefined) {
          return yield* unauthenticated(
            "This account is no longer in the workspace.",
          );
        }
        return { member, sessionId: signedIn.sessionId, setCookies };
      });

    /** A route for a signed-in member, optionally only the owner. */
    const route = (
      method: "GET" | "POST" | "DELETE",
      path: `/shell/${string}`,
      handle: (
        member: Member,
        request: HttpServerRequest.HttpServerRequest,
        sessionId: string,
      ) => Effect.Effect<unknown, Refused, HttpRouter.RouteContext>,
      ownerOnly = false,
    ) =>
      router.add(
        method,
        path,
        shell((request) =>
          answer(
            Effect.gen(function* () {
              const { member, sessionId, setCookies } =
                yield* signedIn(request);
              if (ownerOnly && member.role !== "owner") {
                return withCookies(
                  refusal(forbidden("Only the owner can do this.")),
                  setCookies,
                );
              }
              const body = yield* handle(member, request, sessionId);
              return withCookies(
                HttpServerResponse.isHttpServerResponse(body)
                  ? body
                  : HttpServerResponse.jsonUnsafe(body),
                setCookies,
              );
            }),
          ),
        ),
      );

    const view = (member: Member) => ({
      id: member.id,
      name: member.name,
      email: member.email,
      role: member.role,
    });

    yield* router.add(
      "GET",
      "/shell/sign-up",
      shell((request) =>
        Effect.sync(() => {
          const query = urlOf(request).searchParams;
          return HttpServerResponse.jsonUnsafe({
            ...members.signUp({
              ...(query.get("setup") ? { setup: query.get("setup")! } : {}),
              ...(query.get("invitation")
                ? { invitation: query.get("invitation")! }
                : {}),
            }),
            github: settings.github !== undefined,
          });
        }),
      ),
    );

    yield* route("GET", "/shell/me", (member) =>
      Effect.sync(() => ({
        me: view(member),
        workspace: members.workspace(),
        appearance: appearanceOf(db, member.id),
      })),
    );

    yield* route("POST", "/shell/appearance", (member, request) =>
      Effect.gen(function* () {
        const body = yield* readJson(request);
        const appearance = isObject(body) ? body["appearance"] : undefined;
        if (!isAppearance(appearance))
          return yield* invalidInput(
            'Send { "appearance": "light" }, "dark" or "system".',
          );
        keepAppearance(db, member.id, appearance);
        return { appearance };
      }),
    );

    // No operation, arguments or member supplied by the page. The normal router checks the
    // member's permission and signs the caller for this one public query.
    yield* route("POST", "/shell/items/:id", (member, request, sessionId) =>
      Effect.gen(function* () {
        const { id } = yield* HttpRouter.params;
        const app = apps.byId(id ?? "");
        if (!app?.api || !app.itemQuery)
          return yield* notFound("This app does not list workspace items.");
        const result = yield* calls.call(
          { via: "browser", appId: boxAppId, member, sessionId },
          app.api.name,
          app.itemQuery,
          () =>
            Effect.succeed({
              value: {},
              bytes: new TextEncoder().encode("{}"),
            }),
        );
        yield* signedIn(request);
        return HttpServerResponse.jsonUnsafe(result.body, {
          status: result.status,
        });
      }),
    );
    yield* route("GET", "/shell/ways-in", (member) =>
      Effect.sync(() => ({
        ...auth.waysIn(member.id),
        githubOffered: settings.github !== undefined,
      })),
    );

    yield* route("DELETE", "/shell/ways-in/github", (member) =>
      Effect.suspend(() => {
        if (auth.waysIn(member.id).github === null)
          return Effect.fail(notFound("No GitHub account is connected."));
        if (!auth.disconnectGitHub(member.id))
          return Effect.fail(
            invalidInput(
              "GitHub is the only way you sign in here, so it stays connected.",
            ),
          );
        return Effect.succeed({ ...auth.waysIn(member.id) });
      }),
    );

    // With `after` (the version of the list the page has) and `wait` (seconds, 25 at most), the
    // answer waits until the list is another than that one: someone joined or was removed.
    yield* route("GET", "/shell/members", (_member, request) =>
      Effect.gen(function* () {
        const query = urlOf(request).searchParams;
        const after = query.get("after");
        const given = query.get("wait") ?? "";
        const wait = /^\d{1,3}$/.test(given) ? Math.min(Number(given), 25) : 0;
        if (after === members.version() && wait > 0) {
          yield* Effect.callback<void>((resume) => {
            const ends: Array<() => void> = [];
            let done = false;
            const finish = () => {
              if (done) return;
              done = true;
              for (const end of ends) end();
              resume(Effect.void);
            };
            const timer = setTimeout(finish, wait * 1000);
            ends.push(
              () => clearTimeout(timer),
              members.onJoined(finish),
              members.onRemoved(finish),
            );
            ends.push(front.untilStop(finish));
            return Effect.sync(finish);
          });
          // Asked again after the wait: a person removed (or signed out) meanwhile is told so.
          yield* signedIn(request);
        }
        return {
          members: members.list().map(view),
          version: members.version(),
        };
      }),
    );

    yield* route(
      "POST",
      "/shell/invitations",
      (member) => Effect.succeed(members.invite(member)),
      true,
    );

    yield* route(
      "DELETE",
      "/shell/members/:id",
      () =>
        Effect.gen(function* () {
          const { id } = yield* HttpRouter.params;
          yield* members.remove(id ?? "");
          return {};
        }),
      true,
    );

    // With `after` (the version of the list the page has) and `wait` (seconds, 25 at most), the
    // answer waits until the list is another than that one: an app was installed, replaced or
    // removed. So the rail follows the apps, as Settings follows the members.
    yield* route("GET", "/shell/apps", (_member, request) =>
      Effect.gen(function* () {
        const query = urlOf(request).searchParams;
        const after = query.get("after");
        const given = query.get("wait") ?? "";
        const wait = /^\d{1,3}$/.test(given) ? Math.min(Number(given), 25) : 0;
        if (after === apps.version() && wait > 0) {
          yield* Effect.callback<void>((resume) => {
            const ends: Array<() => void> = [];
            let done = false;
            const finish = () => {
              if (done) return;
              done = true;
              for (const end of ends) end();
              resume(Effect.void);
            };
            const timer = setTimeout(finish, wait * 1000);
            ends.push(
              () => clearTimeout(timer),
              apps.onChange(finish),
              front.untilStop(finish),
            );
            return Effect.sync(finish);
          });
          // Asked again after the wait: a person removed (or signed out) meanwhile is told so.
          yield* signedIn(request);
        }
        return {
          apps: apps.all
            .filter((app) => app.frontend !== undefined)
            .map((app) => ({
              id: app.id,
              name: app.name,
              ...(app.icon === undefined ? {} : { icon: `/icons/${app.id}` }),
              ...(app.api?.description
                ? { description: app.api.description }
                : {}),
              ...(app.itemQuery === undefined ? {} : { hasItems: true }),
              version: app.version,
            })),
          version: apps.version(),
        };
      }),
    );

    yield* route(
      "GET",
      "/shell/apps/installed",
      () => Effect.sync(() => ({ apps: installs.list() })),
      true,
    );

    yield* route(
      "POST",
      "/shell/apps",
      (member, request) => {
        // The body is read as it arrives, straight into the unpacking: no limit of size, and
        // memory for none of it (docs/installing-apps.md).
        const archive = NodeHttpServerRequest.toIncomingMessage(
          request,
        ) as AsyncIterable<Uint8Array>;
        if (!(header(request, "accept") ?? "").includes("application/x-ndjson"))
          return installs.install(archive, member);
        // As lines: what is said as it happens, then how it ended. The first line goes once the
        // archive has arrived, so nothing is answered while it is still being sent. Whoever
        // asked going away calls the install off, as for any install.
        const lines = Stream.callback<Uint8Array>((queue) =>
          Effect.gen(function* () {
            const send = (value: unknown) =>
              Queue.offerUnsafe(
                queue,
                new TextEncoder().encode(`${JSON.stringify(value)}\n`),
              );
            const exit = yield* Effect.exit(
              installs.install(archive, member, undefined, (line) =>
                send({ say: line }),
              ),
            );
            if (Exit.isSuccess(exit)) send({ done: exit.value });
            else {
              const failed = exit.cause.reasons.find(
                (reason) => reason._tag === "Fail",
              );
              const error =
                failed !== undefined && failed.error instanceof Refused
                  ? failed.error
                  : new Refused({
                      status: 500,
                      name: "Failed",
                      message: "bb box could not install this.",
                    });
              if (failed === undefined)
                console.error(
                  "An upload failed inside the platform:",
                  exit.cause,
                );
              send({
                status: error.status,
                error: {
                  ...error.details,
                  name: error.name,
                  message: error.message,
                  from: "platform",
                },
              });
            }
            yield* Queue.end(queue);
          }),
        );
        return Effect.succeed(
          HttpServerResponse.stream(lines, {
            contentType: "application/x-ndjson",
            headers: { "cache-control": "no-cache" },
          }),
        );
      },
      true,
    );

    yield* route(
      "POST",
      "/shell/apps/:id/live",
      (member, request) =>
        Effect.gen(function* () {
          const { id } = yield* HttpRouter.params;
          const body = yield* readJson(request);
          const version = isObject(body) ? body["version"] : undefined;
          if (
            typeof version !== "number" ||
            !Number.isSafeInteger(version) ||
            version < 1
          ) {
            return yield* invalidInput(
              'Send { "version": <the number of a version> }.',
            );
          }
          return yield* installs.makeLive(id ?? "", version, member);
        }),
      true,
    );

    yield* route(
      "POST",
      "/shell/apps/:id/again",
      (member) =>
        Effect.gen(function* () {
          const { id } = yield* HttpRouter.params;
          return yield* installs.installAgain(id ?? "", member);
        }),
      true,
    );

    yield* route(
      "DELETE",
      "/shell/apps/:id",
      (member, request) =>
        Effect.gen(function* () {
          const { id } = yield* HttpRouter.params;
          const body = yield* readJson(request);
          const along = isObject(body) ? body["with"] : undefined;
          if (
            !Array.isArray(along) ||
            !along.every((other) => typeof other === "string")
          ) {
            return yield* invalidInput(
              'Send { "with": [...] }: the ids of the apps that are removed with it, [] for none.',
            );
          }
          return yield* installs.remove(id ?? "", along as string[], member);
        }),
      true,
    );

    yield* route(
      "DELETE",
      "/shell/apps/:id/data",
      (member) =>
        Effect.gen(function* () {
          const { id } = yield* HttpRouter.params;
          return yield* installs.deleteData(id ?? "", member);
        }),
      true,
    );

    yield* route("POST", "/shell/token", (member, request, sessionId) =>
      Effect.gen(function* () {
        const body = yield* readJson(request);
        const app =
          isObject(body) && typeof body["app"] === "string"
            ? apps.byId(body["app"])
            : undefined;
        if (app === undefined || app.frontend === undefined) {
          return yield* notFound("There is no such app here.");
        }
        const workspace = members.workspace();
        // Five minutes (docs/protocol/2-calls.md), unless a test says less.
        const { frameTokenSeconds } = settings;
        const expiresAt = Math.floor(Date.now() / 1000) + frameTokenSeconds;
        const token = keys.sign({
          iss: settings.publicUrl,
          aud: "bb-platform",
          sub: member.id,
          app: app.id,
          ws: workspace.id,
          sid: sessionId,
          jti: randomBytes(8).toString("hex"),
          iat: expiresAt - frameTokenSeconds,
          exp: expiresAt,
        });
        return {
          token,
          expiresAt,
          workspaces: [
            { id: workspace.id, name: workspace.name, apis: apisFor(app) },
          ],
        };
      }),
    );

    /** For each API this app may use (every API, with `*`), the operations and topics there. */
    const apisFor = (app: App) => {
      const result: Record<string, { operations: string[]; topics: string[] }> =
        {};
      for (const server of usableServers(app, apps.all)) {
        if (server.api === undefined) continue;
        const name = server.api.name;
        const allowed = (item: { visibility: string }) =>
          item.visibility === "public" || server.id === app.id;
        result[name] = {
          operations: Object.entries(server.api.operations)
            .filter(([, op]) => allowed(op))
            .map(([n]) => n),
          topics: Object.entries(server.api.topics)
            .filter(([, t]) => allowed(t))
            .map(([n]) => n),
        };
      }
      return result;
    };

    /**
     * A person's own tokens are refused from another origin even to be read: a page elsewhere
     * could not read the answer, but nor should it be able to ask.
     */
    const ownOrigin = (request: HttpServerRequest.HttpServerRequest) => {
      const origin = header(request, "origin");
      return origin === undefined ||
        origin === originFor(settings, header(request, "host"))
        ? Effect.void
        : forbidden("Requests from other origins are refused.");
    };

    yield* route("GET", "/shell/tokens", (member, request) =>
      Effect.gen(function* () {
        yield* ownOrigin(request);
        return { tokens: personal.list(member) };
      }),
    );

    yield* route("POST", "/shell/tokens", (member, request) =>
      Effect.gen(function* () {
        yield* ownOrigin(request);
        const body = yield* readJson(request);
        const input = isObject(body) ? body : {};
        return yield* personal.make(member, input["name"], input["days"]);
      }),
    );

    yield* route("DELETE", "/shell/tokens/:id", (member, request) =>
      Effect.gen(function* () {
        yield* ownOrigin(request);
        const { id } = yield* HttpRouter.params;
        yield* personal.end(member, id ?? "");
        return {};
      }),
    );

    // An MCP client asking for a grant (oauth.ts): the question on the page `/approve/<id>`, and
    // the person's answer. A question that was refused (a client this server cannot send the
    // person back to) is said to anyone, signed in or not: it names nothing of theirs.
    yield* router.add(
      "GET",
      "/shell/approvals/:id",
      shell((request) =>
        answer(
          Effect.gen(function* () {
            yield* ownOrigin(request);
            const { id } = yield* HttpRouter.params;
            const asked = oauth.ask(id ?? "");
            if (asked === undefined) return yield* notFound(askEnded);
            if ("refused" in asked) return yield* invalidInput(asked.refused);
            const { setCookies } = yield* signedIn(request);
            return withCookies(
              HttpServerResponse.jsonUnsafe(asked),
              setCookies,
            );
          }),
        ),
      ),
    );

    yield* route("POST", "/shell/approvals/:id", (member, request) =>
      Effect.gen(function* () {
        yield* ownOrigin(request);
        const { id } = yield* HttpRouter.params;
        const body = yield* readJson(request);
        const approve = isObject(body) ? body["approve"] : undefined;
        if (typeof approve !== "boolean")
          return yield* invalidInput(
            "approve must be true or false: the person's answer.",
          );
        return yield* oauth.answer(id ?? "", member, approve);
      }),
    );

    // The MCP clients a person approved (oauth.ts), every member's; as tokens, refused from
    // another origin even when only reading.
    yield* route("GET", "/shell/clients", (member, request) =>
      Effect.gen(function* () {
        yield* ownOrigin(request);
        return { clients: oauth.grants(member), mcp: mcpResource(settings) };
      }),
    );

    yield* route("DELETE", "/shell/clients/:id", (member, request) =>
      Effect.gen(function* () {
        yield* ownOrigin(request);
        const { id } = yield* HttpRouter.params;
        yield* oauth.end(member, id ?? "");
        return {};
      }),
    );

    // Anything else under /shell is a JSON 404, never the shell's page.
    yield* router.add(
      "*",
      "/shell/*",
      shell(() => Effect.succeed(refusal(notFound("There is nothing here.")))),
    );
  }),
);
