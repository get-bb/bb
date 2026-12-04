/**
 * The shell's own calls, with the session cookie. Never called by a frame.
 *
 *   GET    /shell/sign-up?setup=&invitation=   who may sign up now
 *   GET    /shell/me                           { me, workspace }
 *   GET    /shell/members                      { members }
 *   POST   /shell/invitations                  owner only: { token, path }
 *   DELETE /shell/members/<id>                 owner only
 *   GET    /shell/apps?after=&wait=            { apps, version }: the apps with a frontend, each
 *                                               { id, name, icon?, version } (icon: where to
 *                                               fetch it; version: the live version's number)
 *   POST   /shell/token  { app }               { token, expiresAt, workspaces } for that app's frame
 *
 * Installing apps (docs/installing-apps.md), owner only, thin over installs.ts:
 *
 *   GET    /shell/apps/installed               { apps }: every app, its versions and dependents
 *   POST   /shell/apps          <a .tgz>       installs it: a new app, or a new version, live
 *                                               (read as it arrives, no limit of size; cut off
 *                                               only once nothing has arrived for 30 seconds)
 *   POST   /shell/apps/<id>/live  { version }  makes a version that is there live
 *   POST   /shell/apps/<id>/again              makes the version that came with bb box live again
 *   DELETE /shell/apps/<id>  { with: [ids] }   removes it and the apps named, which must be
 *                                               exactly those that depend on it (409 with
 *                                               `removes` if not)
 *   DELETE /shell/apps/<id>/data                deletes a removed app's own data, for good
 *                                               (409 while it is installed)
 *
 * Each answers { app, version, message } when it worked, and a refusal of one sentence when not.
 */
import { NodeHttpServerRequest } from "@effect/platform-node";
import { Effect } from "effect";
import {
  HttpRouter,
  type HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { randomBytes } from "node:crypto";
import { type App, Apps } from "../apps.ts";
import { Installs } from "../installs.ts";
import { Auth } from "../auth.ts";
import {
  forbidden,
  invalidInput,
  notFound,
  type Refused,
  removed,
  unauthenticated,
} from "../errors.ts";
import { Keys } from "../keys.ts";
import { FrontDoor } from "../live/front.ts";
import { type Member, Members } from "../members.ts";
import { Settings } from "../settings.ts";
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
    const installs = yield* Installs;
    const keys = yield* Keys;
    const settings = yield* Settings;
    const front = yield* FrontDoor;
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
                HttpServerResponse.jsonUnsafe(body),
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
          return HttpServerResponse.jsonUnsafe(
            members.signUp({
              ...(query.get("setup") ? { setup: query.get("setup")! } : {}),
              ...(query.get("invitation")
                ? { invitation: query.get("invitation")! }
                : {}),
            }),
          );
        }),
      ),
    );

    yield* route("GET", "/shell/me", (member) =>
      Effect.succeed({ me: view(member), workspace: members.workspace() }),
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
      (member, request) =>
        // The body is read as it arrives, straight into the unpacking: no limit of size, and
        // memory for none of it (docs/installing-apps.md).
        installs.install(
          NodeHttpServerRequest.toIncomingMessage(
            request,
          ) as AsyncIterable<Uint8Array>,
          member,
        ),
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

    /** For each API this app may use, the operations and topics it may use there. */
    const apisFor = (app: App) => {
      const names = new Set([
        ...app.uses,
        ...(app.api === undefined ? [] : [app.api.name]),
      ]);
      const result: Record<string, { operations: string[]; topics: string[] }> =
        {};
      for (const name of names) {
        const server = apps.serving(name);
        if (server?.api === undefined) continue;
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

    // Anything else under /shell is a JSON 404, never the shell's page.
    yield* router.add(
      "*",
      "/shell/*",
      shell(() => Effect.succeed(refusal(notFound("There is nothing here.")))),
    );
  }),
);
