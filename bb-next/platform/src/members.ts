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
}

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
          // Uninterruptible: a client that goes away mid-request must not leave the account
          // standing with its sessions ended, or the other way round.
          return Effect.uninterruptible(
            Effect.andThen(access.endEverything(member.id), auth.deleteUser(member.id)),
          );
        });

      return Members.of({ workspace, signUp, byId, list, invite, remove });
    }),
  );
}
