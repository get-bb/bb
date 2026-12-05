/**
 * The checks of docs/protocol/2-calls.md that calls, subscriptions and raw routes share. Each
 * answers the value it checked or a `Refused`; nothing here is an Effect, so the routes in
 * http/ and the connections in live/ use the same checks.
 */
import { Context, Effect, Layer } from "effect";
import { randomBytes } from "node:crypto";
import { Access, tokenSession } from "./access.ts";
import { type App, Apps, everyApi, mayUseApi, platformApp } from "./apps.ts";
import { boxAppId } from "./box/api.ts";
import { Db } from "./db.ts";
import {
  forbidden,
  invalidInput,
  Refused,
  unauthenticated,
  unknownMember,
  unknownWorkspace,
} from "./errors.ts";
import { Keys } from "./keys.ts";
import { type Member, Members } from "./members.ts";
import {
  accessPrefix,
  grantEnded,
  grantTokenRow,
  markGrantUsed,
  refreshPrefix,
} from "./oauth.ts";
import {
  markUsed,
  personalEnded,
  personalPrefix,
  personalRow,
} from "./personal-tokens.ts";
import { Settings } from "./settings.ts";

/** A frame's caller: a member, signed in, in one app's frame. */
export interface FrameCaller {
  readonly via: "browser";
  readonly member: Member;
  readonly sessionId: string;
  readonly appId: string;
}

/**
 * A backend calling as itself (docs/protocol/2-calls.md, "One backend calling another"): for a
 * member it names, or for no member.
 */
export interface AppCaller {
  readonly via: "app";
  readonly member: Member | undefined;
  readonly appId: string;
  /**
   * The version whose backend is calling: the live one, or one being tried (a new version's
   * backend may call while it starts, before it is live).
   */
  readonly app: App;
  /** The `BB_APP_TOKEN` of the start of the backend that is calling. */
  readonly appToken: string;
  /** Whether that start of the backend is still the app's running one. */
  readonly running: () => boolean;
}

/**
 * An agent with a token that acts as a person (tokens.ts): a member, through the app that asked
 * for the token, from anywhere (docs/protocol/2-calls.md, "A token that acts as a person").
 */
export interface AgentCaller {
  readonly via: "agent";
  readonly member: Member;
  /** The app that asked for the token: its `uses` is the token's reach. */
  readonly appId: string;
  /** The token's `jti`. */
  readonly tokenId: string;
  /** What the app said the token is for (Do Code: the thread). */
  readonly label: string;
  /**
   * What the token holds open is tracked and counted under (`token:<jti>`, access.ts), as a
   * frame's is under its sign-in session: its limits count per token.
   */
  readonly sessionId: string;
}

/**
 * A person's own token (personal-tokens.ts), made in Settings: a member, from anywhere, through
 * no app. It reaches every public API in the workspace, as an app with `"uses": ["*"]` does; the
 * app it is told to backends as is the platform's own, `box`. An MCP client's grant (oauth.ts),
 * which a person approved, is one too, taken on `/mcp` only.
 */
export interface PersonalCaller {
  readonly via: "personal";
  readonly member: Member;
  /** `box`: no app asked for it. */
  readonly appId: typeof boxAppId;
  /** The token's id (`pt_...`), or the grant's (`og_...`), as Settings lists it. */
  readonly tokenId: string;
  /** What the person named it; for a grant, the name its client gave. */
  readonly label: string;
  /** `token:<id>`: what it holds open is tracked and counted under this, as a sign-in's is. */
  readonly sessionId: string;
}

/** A token that acts as a person: a backend's, given to an agent, or a person's own. */
export type TokenCaller = AgentCaller | PersonalCaller;

/** A caller that is a member: one in a frame, or a token that acts as one. */
export type MemberCaller = FrameCaller | TokenCaller;

/** Whoever makes a call, subscribes, or opens an event connection. */
export type Caller = FrameCaller | AppCaller | TokenCaller;

/** Whether the caller came with a token that acts as a person, of either kind. */
export const byToken = (caller: Caller): caller is TokenCaller =>
  caller.via === "agent" || caller.via === "personal";

/**
 * What a person's own token reaches: every API, as the platform's own app would with
 * `"uses": ["*"]` (it has no `uses` of its own, and never calls).
 */
const personalReach: App = { ...platformApp, uses: [everyApi] };

/**
 * The app whose `uses` is the reach of a caller that came through `appId` (`mayUseApi`): `box`
 * is a person's own token (nothing else calls as `box`: it has no page and no backend).
 */
export const reachOf = (
  appId: string,
  byId: (id: string) => App | undefined,
): App | undefined => (appId === boxAppId ? personalReach : byId(appId));

/** What may be used: an operation, a topic or a raw route. */
export interface Usable {
  readonly visibility: string;
  readonly permission: string;
}

export interface CallersShape {
  /**
   * Check 1 for a member's token: a frame token this platform signed, unexpired, whose session
   * and member exist; or a token that acts as a person (a backend's JWT, or a person's own,
   * `bbx_...`), unexpired, not ended, whose member exists.
   */
  readonly fromToken: (token: string | undefined) => MemberCaller | Refused;
  /**
   * Check 1 on `/mcp` for an MCP client's access token (`bbma_`, oauth.ts): unexpired, its grant
   * not ended, its member there. Taken nowhere else: `fromToken` refuses it.
   */
  readonly fromGrant: (token: string) => PersonalCaller | Refused;
  /**
   * Check 1 for a backend, once its `BB_APP_TOKEN` named `app`: the member it names in
   * `BB-Member`, if any, exists and is not being removed.
   */
  readonly fromApp: (
    app: App,
    appToken: string,
    memberHeader: string | undefined,
    running: () => boolean,
  ) => AppCaller | Refused;
  /**
   * Whether the caller may still go on, checked again once a body has arrived or a backend has
   * answered: a frame's sign-in and member; a backend's start, and the member it named.
   */
  readonly stillAllowed: (caller: Caller) => boolean;
  /**
   * Whether this sign-in session and member still exist; for a token's `token:<jti>`, whether
   * the token still holds.
   */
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

/** What `callerOf` reads of a request. */
export interface CallerHeaders {
  readonly authorization: string | undefined;
  readonly host: string | undefined;
  readonly forwarded: boolean;
  readonly member: string | undefined;
  /**
   * For the event connection and `subscribe`/`unsubscribe`: a backend follows topics as itself,
   * so `BB-Member` there is refused by its presence, before any member is looked up.
   */
  readonly asItself?: boolean;
}

/**
 * Who is making a request to `/api`: a backend, by its `BB_APP_TOKEN` (only on the address
 * backends are given, `127.0.0.1:<port>`, never through a proxy or another name), as itself for
 * the member `BB-Member` names or for none; or else a frame, by its frame token
 * (docs/protocol/2-calls.md, "One backend calling another").
 */
export const callerOf = (
  callers: CallersShape,
  appForToken: (token: string) => App | undefined,
  port: number,
  headers: CallerHeaders,
): Caller | Refused => {
  const token = bearer(headers.authorization);
  const app = token === undefined ? undefined : appForToken(token);
  if (token === undefined || app === undefined) return callers.fromToken(token);
  const loopback = `127.0.0.1:${port}`;
  if (headers.host !== loopback || headers.forwarded) {
    return forbidden(`A backend calls only on http://${loopback}.`);
  }
  if (headers.asItself === true && headers.member !== undefined) {
    return invalidInput(
      "A backend follows topics as itself: send no BB-Member.",
    );
  }
  return callers.fromApp(
    app,
    token,
    headers.member,
    () => appForToken(token)?.id === app.id,
  );
};

export class Callers extends Context.Service<Callers, CallersShape>()(
  "bb-box/Callers",
) {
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
        if (sessionId.startsWith("token:")) {
          return (
            !access.revoking(memberId) &&
            access.tokenHolds(sessionId.slice("token:".length), memberId) &&
            members.byId(memberId) !== undefined
          );
        }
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

      /** A person's own token: its row by its hash, and "last used" written now and then. */
      const fromPersonal = (token: string): PersonalCaller | Refused => {
        const row = personalRow(db, token);
        if (row === undefined) {
          return unauthenticated(
            "This is not a token of this bb box: make one in Settings, Tokens.",
          );
        }
        const member = members.byId(row.member);
        const sessionId = tokenSession(row.id);
        if (member === undefined || !sessionAlive(sessionId, member.id)) {
          return unauthenticated(personalEnded);
        }
        markUsed(db, row);
        return {
          via: "personal",
          member,
          appId: boxAppId,
          tokenId: row.id,
          label: row.name,
          sessionId,
        };
      };

      /** An MCP client's access token: its grant by the token's hash, as a person's own token. */
      const fromGrant = (token: string): PersonalCaller | Refused => {
        const row = token.startsWith(accessPrefix)
          ? grantTokenRow(db, token)
          : undefined;
        if (row === undefined || row.expires_at <= Date.now()) {
          return unauthenticated(
            "This access token is not one this box gave, or its hour is up: the client asks for another with its refresh token.",
          );
        }
        const member = members.byId(row.member);
        const sessionId = tokenSession(row.grant_id);
        if (member === undefined || !sessionAlive(sessionId, member.id)) {
          return unauthenticated(grantEnded);
        }
        markGrantUsed(db, row);
        return {
          via: "personal",
          member,
          appId: boxAppId,
          tokenId: row.grant_id,
          label: row.client_name,
          sessionId,
        };
      };

      const fromToken = (token: string | undefined): MemberCaller | Refused => {
        if (token?.startsWith(personalPrefix)) return fromPersonal(token);
        if (
          token?.startsWith(accessPrefix) ||
          token?.startsWith(refreshPrefix)
        ) {
          return unauthenticated(
            "This token was given to an MCP client, and is taken on /mcp only: for anything else, make a token in Settings, Tokens.",
          );
        }
        const claims = token === undefined ? undefined : keys.verify(token);
        const agent = claims?.["via"] === "agent";
        if (
          claims === undefined ||
          claims["aud"] !== "bb-platform" ||
          claims["iss"] !== settings.publicUrl ||
          typeof claims["sub"] !== "string" ||
          (agent
            ? typeof claims["jti"] !== "string" ||
              typeof claims["label"] !== "string"
            : typeof claims["sid"] !== "string") ||
          typeof claims["app"] !== "string" ||
          claims["ws"] !== members.workspace().id
        ) {
          // Said so that it is true for a frame's token and for a backend's alike.
          return unauthenticated(
            "The token is missing, expired, or not one this platform gave (a backend's ends with its start).",
          );
        }
        const member = members.byId(claims["sub"]);
        if (agent) {
          const sessionId = tokenSession(claims["jti"] as string);
          if (member === undefined || !sessionAlive(sessionId, member.id)) {
            return unauthenticated(
              "This token has ended: it was revoked, its hour is up, or the app or the member it was for is gone.",
            );
          }
          return {
            via: "agent",
            member,
            appId: claims["app"],
            tokenId: claims["jti"] as string,
            label: claims["label"] as string,
            sessionId,
          };
        }
        if (
          member === undefined ||
          !sessionAlive(claims["sid"] as string, claims["sub"])
        ) {
          return unauthenticated("The sign-in this token came from has ended.");
        }
        return {
          via: "browser",
          member,
          sessionId: claims["sid"] as string,
          appId: claims["app"],
        };
      };

      const memberAlive = (memberId: string) =>
        !access.revoking(memberId) && members.byId(memberId) !== undefined;

      const fromApp = (
        app: App,
        appToken: string,
        memberHeader: string | undefined,
        running: () => boolean,
      ): AppCaller | Refused => {
        if (memberHeader === undefined) {
          return {
            via: "app",
            member: undefined,
            appId: app.id,
            app,
            appToken,
            running,
          };
        }
        if (!/^[A-Za-z0-9_-]{1,100}$/.test(memberHeader)) {
          return invalidInput("BB-Member must be a member's id.");
        }
        const member = access.revoking(memberHeader)
          ? undefined
          : members.byId(memberHeader);
        if (member === undefined) {
          return unknownMember(
            `There is no member ${memberHeader} in this workspace.`,
          );
        }
        return { via: "app", member, appId: app.id, app, appToken, running };
      };

      const stillAllowed = (caller: Caller) =>
        caller.via !== "app"
          ? sessionAlive(caller.sessionId, caller.member.id)
          : caller.running() &&
            (caller.member === undefined || memberAlive(caller.member.id));

      const workspace = (id: string) =>
        id === members.workspace().id
          ? undefined
          : unknownWorkspace("This server has no workspace by that id.");

      const mayUse = (
        caller: Caller,
        server: App,
        item: Usable,
        what: string,
      ) => {
        const app =
          caller.via === "app" ? caller.app : reachOf(caller.appId, apps.byId);
        if (app === undefined)
          return forbidden("The app holding this token is not installed.");
        const serves = server.id === app.id;
        const apiName = server.api?.name ?? "";
        if (!mayUseApi(app, apiName)) {
          return forbidden(
            `${app.name} does not list ${apiName} among the APIs it uses.`,
          );
        }
        // A token reaches public items only, its own app's included (tokens.ts).
        if (item.visibility === "private" && byToken(caller)) {
          return forbidden(
            `${what} is private to ${server.name}: a token reaches only what is public.`,
          );
        }
        if (item.visibility === "private" && !serves) {
          return forbidden(`${what} is private to ${server.name}.`);
        }
        const permissions = server.api?.permissions ?? {};
        const bundle = Object.hasOwn(permissions, item.permission)
          ? permissions[item.permission]
          : undefined;
        if (bundle === undefined)
          return forbidden(`${what} names no permission.`);
        // A backend calling with no member holds only what is granted to apps too.
        if (caller.member === undefined) {
          if (bundle.apps !== true) {
            return forbidden(
              `${app.name} calls with no member, and "${bundle.title}" is not granted to apps.`,
            );
          }
          return { app };
        }
        if (bundle.grantedTo === "owner" && caller.member.role !== "owner") {
          return forbidden(
            caller.via === "browser"
              ? `You need "${bundle.title}" for this.`
              : byToken(caller)
                ? `Only the owner has "${bundle.title}", and ${caller.member.name} is not the owner.`
                : `${caller.member.name} does not have "${bundle.title}".`,
          );
        }
        return { app };
      };

      const callerToken = (server: App, caller: Caller, op: string) => {
        const now = Math.floor(Date.now() / 1000);
        const member = caller.member;
        return keys.sign({
          iss: settings.publicUrl,
          aud: server.id,
          ...(member === undefined
            ? {}
            : {
                sub: member.id,
                name: member.name,
                email: member.email,
                role: member.role,
              }),
          ws: members.workspace().id,
          app: caller.appId,
          via: caller.via,
          op,
          jti: randomBytes(12).toString("hex"),
          iat: now,
          exp: now + callerTokenSeconds,
        });
      };

      return Callers.of({
        fromToken,
        fromGrant,
        fromApp,
        stillAllowed,
        sessionAlive,
        workspace,
        mayUse,
        callerToken,
      });
    }),
  );
}
