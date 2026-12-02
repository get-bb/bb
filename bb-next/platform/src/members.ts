/**
 * The workspace, its members and invitation links. A member is a Better Auth `user` with a
 * `role`; who may become one is decided in gate.ts. A member's account exists only for this
 * workspace, so removing a member deletes it.
 */
import { Context, Effect, Layer } from "effect";
import { randomBytes } from "node:crypto";
import { Access } from "./access.ts";
import { Auth } from "./auth.ts";
import { Db } from "./db.ts";
import { invalidInput, notFound, type Refused } from "./errors.ts";
import { hash, isSetupToken, newId, type Role } from "./gate.ts";
import { Settings } from "./settings.ts";

export interface Member {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly role: Role;
}

export interface Workspace {
  readonly id: string;
  readonly name: string;
}

/** Who may sign up right now, for the shell to show the right form. */
export type SignUp =
  | { readonly signUp: "setup" }
  | { readonly signUp: "needs-setup" }
  | { readonly signUp: "invitation"; readonly workspace: string }
  | { readonly signUp: "closed" };

export interface MembersShape {
  readonly workspace: () => Workspace;
  readonly signUp: (tokens: { setup?: string; invitation?: string }) => SignUp;
  readonly byId: (id: string) => Member | undefined;
  readonly list: () => ReadonlyArray<Member>;
  /** A new single-use invitation link, as a path on the platform's address. */
  readonly invite: (by: Member) => { readonly token: string; readonly path: string };
  /** Ends everything the member has open and deletes their account, all or nothing. */
  readonly remove: (memberId: string) => Effect.Effect<void, Refused>;
  /**
   * The workspace this cookie's session was removed from, if it was, said once: the next
   * request with it is an ordinary signed-out one.
   */
  readonly removedFrom: (cookie: string | undefined) => string | undefined;
}

/** How long a removed member's session is remembered, to tell them once. */
const removedKeptMs = 30 * 24 * 60 * 60 * 1000;

/** The session token in a Better Auth session cookie (`<token>.<signature>`), if there is one. */
const sessionToken = (cookie: string | undefined) => {
  for (const part of (cookie ?? "").split(";")) {
    const [name, ...value] = part.trim().split("=");
    if (name === undefined || !/^(__Secure-)?bb-next\.session_token$/.test(name)) continue;
    try {
      return decodeURIComponent(value.join("=")).split(".")[0] || undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
};

const selectMember = `select id, name, email, role from "user" where role in ('owner', 'member')`;

export class Members extends Context.Service<Members, MembersShape>()("bb-next/Members") {
  static readonly layer = Layer.effect(
    Members,
    Effect.gen(function* () {
      const db = yield* Db;
      const auth = yield* Auth;
      const access = yield* Access;
      const settings = yield* Settings;

      const owner = () => db.get<Member>(`${selectMember} and role = 'owner'`);
      const workspace = (): Workspace => {
        const { id } = db.get<{ id: string }>("select id from workspace")!;
        const name = owner()?.name;
        return { id, name: name === undefined ? "A new workspace" : `${name}'s workspace` };
      };

      const signUp = (tokens: { setup?: string; invitation?: string }): SignUp => {
        if (owner() === undefined) {
          return isSetupToken(settings.dataDir, tokens.setup)
            ? { signUp: "setup" }
            : { signUp: "needs-setup" };
        }
        const usable =
          tokens.invitation !== undefined &&
          db.get(
            "select 1 from invitation where token_hash = ? and used_at is null",
            hash(tokens.invitation),
          ) !== undefined;
        return usable
          ? { signUp: "invitation", workspace: workspace().name }
          : { signUp: "closed" };
      };

      const byId = (id: string) => db.get<Member>(`${selectMember} and id = ?`, id);
      const list = () => db.all<Member>(`${selectMember} order by createdAt, id`);

      const invite = (by: Member) => {
        const token = randomBytes(24).toString("base64url");
        db.run(
          "insert into invitation (id, token_hash, created_by, created_at) values (?, ?, ?, ?)",
          newId("inv"),
          hash(token),
          by.id,
          Date.now(),
        );
        return { token, path: `/join/${token}` };
      };

      const remove = (memberId: string) =>
        Effect.suspend(() => {
          const member = byId(memberId);
          if (member === undefined) return Effect.fail(notFound("There is no such member."));
          if (member.role === "owner")
            return Effect.fail(invalidInput("The owner cannot be removed."));
          // Their sessions are remembered first, so that each can be told why it ended.
          const now = Date.now();
          const from = workspace().name;
          db.run("delete from removed_session where removed_at < ?", now - removedKeptMs);
          for (const { token } of db.all<{ token: string }>(
            "select token from session where userId = ?",
            member.id,
          )) {
            db.run(
              "insert or replace into removed_session (token_hash, workspace, removed_at) values (?, ?, ?)",
              hash(token),
              from,
              now,
            );
          }
          // Uninterruptible: a client that goes away mid-request must not leave the account
          // standing with its sessions ended, or the other way round.
          return Effect.uninterruptible(
            access.endEverything(member.id, auth.deleteUser(member.id)),
          );
        });

      const removedFrom = (cookie: string | undefined) => {
        const token = sessionToken(cookie);
        if (token === undefined) return undefined;
        const row = db.get<{ workspace: string }>(
          "select workspace from removed_session where token_hash = ?",
          hash(token),
        );
        if (row !== undefined)
          db.run("delete from removed_session where token_hash = ?", hash(token));
        return row?.workspace;
      };

      return Members.of({ workspace, signUp, byId, list, invite, remove, removedFrom });
    }),
  );
}
