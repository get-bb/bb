/**
 * The workspace, its members and invitation links, kept in platform.sqlite beside Better Auth's
 * tables (schema in db.ts).
 *
 * - The first person to sign up becomes the owner, and the one workspace is made then.
 * - After that, sign-up needs an invitation link. A link works once; only a hash of its token is
 *   kept.
 * - A member's account exists only for this workspace, so removing a member deletes it.
 */
import { Context, Effect, Layer } from "effect";
import { createHash, randomBytes } from "node:crypto";
import { Access } from "./access.ts";
import { Auth } from "./auth.ts";
import { Db } from "./db.ts";
import { forbidden, invalidInput, notFound, type Refused } from "./errors.ts";

export type Role = "owner" | "member";

export interface Member {
  readonly id: string;
  readonly userId: string;
  readonly name: string;
  readonly email: string;
  readonly role: Role;
  readonly joinedAt: number;
}

export interface Workspace {
  readonly id: string;
  readonly name: string;
}

/** Who may sign up right now: the first person, someone holding a usable link, or nobody. */
export type SignUp =
  | { readonly signUp: "first-run" }
  | { readonly signUp: "invitation"; readonly workspace: string }
  | { readonly signUp: "closed" };

export interface MembersShape {
  readonly workspace: () => Workspace | undefined;
  readonly signUp: (invitation: string | undefined) => SignUp;
  /** Records a user Better Auth has just made as the owner or, with a link, a member. */
  readonly join: (
    user: { readonly id: string; readonly name: string },
    invitation: string | undefined,
  ) => Effect.Effect<Member, Refused>;
  readonly byUser: (userId: string) => Member | undefined;
  readonly list: () => ReadonlyArray<Member>;
  /** A new single-use invitation link, as a path on the platform's address. */
  readonly invite: (by: Member) => { readonly token: string; readonly path: string };
  readonly remove: (memberId: string) => Effect.Effect<void, Refused>;
}

interface MemberRow {
  readonly id: string;
  readonly userId: string;
  readonly name: string;
  readonly email: string;
  readonly role: Role;
  readonly joinedAt: number;
}

const selectMember = `
  select m.id, m.user_id as userId, u.name, u.email, m.role, m.joined_at as joinedAt
  from member m join "user" u on u.id = m.user_id`;

const newId = (prefix: string) => `${prefix}_${randomBytes(8).toString("hex")}`;
const hash = (token: string) => createHash("sha256").update(token).digest("hex");

export class Members extends Context.Service<Members, MembersShape>()("bb-next/Members") {
  static readonly layer = Layer.effect(
    Members,
    Effect.gen(function* () {
      const db = yield* Db;
      const auth = yield* Auth;
      const access = yield* Access;

      const workspace = () => db.get<Workspace>("select id, name from workspace limit 1");

      const usableInvitation = (token: string | undefined) =>
        token === undefined || token === ""
          ? undefined
          : db.get<{ id: string }>(
              "select id from invitation where token_hash = ? and used_at is null",
              hash(token),
            );

      const signUp = (invitation: string | undefined): SignUp => {
        const ws = workspace();
        if (ws === undefined) return { signUp: "first-run" };
        if (usableInvitation(invitation) !== undefined) {
          return { signUp: "invitation", workspace: ws.name };
        }
        return { signUp: "closed" };
      };

      const byId = (id: string) => db.get<MemberRow>(`${selectMember} where m.id = ?`, id);

      const join = (user: { id: string; name: string }, invitation: string | undefined) =>
        Effect.suspend(() => {
          const now = Date.now();
          const memberId = newId("mem");
          const joined = db.transaction(() => {
            if (workspace() === undefined) {
              db.run(
                "insert into workspace (id, name, created_at) values (?, ?, ?)",
                newId("ws"),
                `${user.name}'s workspace`,
                now,
              );
              db.run(
                "insert into member (id, user_id, role, joined_at) values (?, ?, 'owner', ?)",
                memberId,
                user.id,
                now,
              );
              return true;
            }
            const link = usableInvitation(invitation);
            if (link === undefined) return false;
            db.run(
              "insert into member (id, user_id, role, joined_at) values (?, ?, 'member', ?)",
              memberId,
              user.id,
              now,
            );
            const claimed = db.run(
              "update invitation set used_at = ?, used_by = ? where id = ? and used_at is null",
              now,
              memberId,
              link.id,
            );
            if (claimed !== 1)
              throw new Error("The invitation was used while it was being claimed.");
            return true;
          });
          return joined
            ? Effect.succeed(byId(memberId)!)
            : Effect.fail(forbidden("Sign-up needs an invitation link from the owner."));
        });

      const byUser = (userId: string) =>
        db.get<MemberRow>(`${selectMember} where m.user_id = ?`, userId);

      const list = () => db.all<MemberRow>(`${selectMember} order by m.joined_at, m.id`);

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

      const remove = Effect.fn("Members.remove")(function* (memberId: string) {
        const member = byId(memberId);
        if (member === undefined) return yield* notFound("There is no such member.");
        if (member.role === "owner") return yield* invalidInput("The owner cannot be removed.");
        yield* access.endEverything(member.userId);
        yield* auth.deleteUser(member.userId);
      });

      return Members.of({ workspace, signUp, join, byUser, list, invite, remove });
    }),
  );
}
