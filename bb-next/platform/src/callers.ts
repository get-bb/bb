/**
 * The checks of docs/protocol/2-calls.md that calls, subscriptions and raw routes share. Each
 * answers the value it checked or a `Refused`; nothing here is an Effect, so the routes in
 * http/ and the connections in live/ use the same checks.
 */
import { Context, Effect, Layer } from "effect";
import { randomBytes } from "node:crypto";
import { Access } from "./access.ts";
import { type App, Apps } from "./apps.ts";
import { Db } from "./db.ts";
import { forbidden, type Refused, unauthenticated, unknownWorkspace } from "./errors.ts";
import { Keys } from "./keys.ts";
import { type Member, Members } from "./members.ts";
import { Settings } from "./settings.ts";

export interface Caller {
  readonly member: Member;
  readonly sessionId: string;
  readonly appId: string;
}

/** What may be used: an operation, a topic or a raw route. */
export interface Usable {
  readonly visibility: string;
  readonly permission: string;
}

export interface CallersShape {
  /** Check 1: a frame token this platform signed, unexpired, whose session and member exist. */
  readonly fromToken: (token: string | undefined) => Caller | Refused;
  /** Whether this sign-in session and member still exist. */
  readonly sessionAlive: (sessionId: string, memberId: string) => boolean;
  /** Check 2: the workspace in the path is one this server reaches for this member. */
  readonly workspace: (id: string) => Refused | undefined;
  /**
   * Checks 4 and 5: the calling app may use `item`, which `server` serves under `apiName`, and
   * the member has its permission. `what` names it in a refusal.
   */
  readonly mayUse: (
    caller: Caller,
    server: App,
    item: Usable,
    what: string,
  ) => { readonly app: App } | Refused;
  /** A caller token for one call to `server`'s backend (hop 2): `op` names what is called. */
  readonly callerToken: (server: App, caller: Caller, op: string) => string;
}

/** A caller token lives 60 seconds and is made for one call. */
const callerTokenSeconds = 60;

/** The bearer token of an `Authorization` header. */
export const bearer = (header: string | undefined) =>
  /^Bearer ([A-Za-z0-9._-]+)$/.exec(header ?? "")?.[1];

export class Callers extends Context.Service<Callers, CallersShape>()("bb-next/Callers") {
  static readonly layer = Layer.effect(
    Callers,
    Effect.gen(function* () {
      const keys = yield* Keys;
      const members = yield* Members;
      const apps = yield* Apps;
      const settings = yield* Settings;
      const db = yield* Db;
      const access = yield* Access;

      const sessionAlive = (sessionId: string, memberId: string) => {
        const session = db.get<{ userId: string; expiresAt: number | string }>(
          `select userId, expiresAt from session where id = ?`,
          sessionId,
        );
        return (
          !access.revoking(memberId) &&
          session !== undefined &&
          session.userId === memberId &&
          new Date(session.expiresAt).getTime() > Date.now() &&
          members.byId(memberId) !== undefined
        );
      };

      const fromToken = (token: string | undefined): Caller | Refused => {
        const claims = token === undefined ? undefined : keys.verify(token);
        if (
          claims === undefined ||
          claims["aud"] !== "bb-platform" ||
          claims["iss"] !== settings.publicUrl ||
          typeof claims["sub"] !== "string" ||
          typeof claims["sid"] !== "string" ||
          typeof claims["app"] !== "string" ||
          claims["ws"] !== members.workspace().id
        ) {
          return unauthenticated("The frame token is missing, expired or not from here.");
        }
        const member = members.byId(claims["sub"]);
        if (member === undefined || !sessionAlive(claims["sid"], claims["sub"])) {
          return unauthenticated("The sign-in this token came from has ended.");
        }
        return { member, sessionId: claims["sid"], appId: claims["app"] };
      };

      const workspace = (id: string) =>
        id === members.workspace().id
          ? undefined
          : unknownWorkspace("This server has no workspace by that id.");

      const mayUse = (caller: Caller, server: App, item: Usable, what: string) => {
        const app = apps.byId(caller.appId);
        if (app === undefined) return forbidden("The app holding this token is not installed.");
        const serves = server.id === app.id;
        const apiName = server.api?.name ?? "";
        if (!serves && !app.uses.includes(apiName)) {
          return forbidden(`${app.name} does not list ${apiName} among the APIs it uses.`);
        }
        if (item.visibility === "private" && !serves) {
          return forbidden(`${what} is private to ${server.name}.`);
        }
        const permissions = server.api?.permissions ?? {};
        const bundle = Object.hasOwn(permissions, item.permission)
          ? permissions[item.permission]
          : undefined;
        if (bundle === undefined) return forbidden(`${what} names no permission.`);
        if (bundle.grantedTo === "owner" && caller.member.role !== "owner") {
          return forbidden(`You need "${bundle.title}" for this.`);
        }
        return { app };
      };

      const callerToken = (server: App, caller: Caller, op: string) => {
        const now = Math.floor(Date.now() / 1000);
        return keys.sign({
          iss: settings.publicUrl,
          aud: server.id,
          sub: caller.member.id,
          name: caller.member.name,
          email: caller.member.email,
          role: caller.member.role,
          ws: members.workspace().id,
          app: caller.appId,
          via: "browser",
          op,
          jti: randomBytes(12).toString("hex"),
          iat: now,
          exp: now + callerTokenSeconds,
        });
      };

      return Callers.of({ fromToken, sessionAlive, workspace, mayUse, callerToken });
    }),
  );
}
