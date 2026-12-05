/**
 * The one place that ends everything a member has open: their sign-in sessions, and every event
 * connection, raw response and WebSocket they hold (docs/protocol/3-live.md, "When access is
 * taken away"). What is open registers here with `track`; removing a member, signing out, and a
 * session ending all close it at once, toward the frontend and toward the backend.
 *
 * Removal ends the member's sessions and account first and closes what is open after, so nothing
 * opened in between survives: whatever opens registers here first and checks access after
 * (live/front.ts), and while a member is being removed that check fails.
 *
 * A session can also end on its own (it expires). A sweep every few seconds closes anything whose
 * session or member is gone, so nothing outlives its sign-in by more than that.
 *
 * A token that acts as a person (tokens.ts) holds things open as a session does, under
 * `token:<jti>`: removing its member closes them as above, and the token's end (revoked, its app
 * removed, its hour up) closes them by that name, or at the next sweep. A person's own token
 * (personal-tokens.ts) is the same under `token:<id>` (its id begins `pt_`): ended in Settings,
 * or its time up; and so is an MCP client's grant (oauth.ts) under `token:<grant id>` (`og_`).
 */
import { Context, Effect, Layer } from "effect";
import { Auth } from "./auth.ts";
import { Db } from "./db.ts";

/** Something a member has open. */
export interface Open {
  readonly memberId: string;
  readonly sessionId: string;
  /** An event connection, or a raw response or WebSocket: each has its own limit per sign-in. */
  readonly kind: "events" | "raw";
  /**
   * Ends it on both sides, safe to call twice. `ended`: this person's access ended (an event
   * connection says `closed`); `stopping`: the platform is stopping (it does not, so the frame
   * reconnects once the platform is back).
   */
  readonly close: (why: "ended" | "stopping") => void;
}

/** What a token's open things are tracked and counted under, as a sign-in session's are. */
export const tokenSession = (jti: string) => `token:${jti}`;

export interface AccessShape {
  /** Registers something open; the function it returns forgets it again. */
  readonly track: (open: Open) => () => void;
  /** How many things of this kind the sign-in has open now. */
  readonly count: (sessionId: string, kind: Open["kind"]) => number;
  /** True while the member's access is being taken away. */
  readonly revoking: (memberId: string) => boolean;
  /**
   * Whether the token `jti` for this member still holds (tokens.ts; a person's own token,
   * `pt_...`, personal-tokens.ts): not ended, not past its time, its member still a member.
   */
  readonly tokenHolds: (jti: string, memberId: string) => boolean;
  /**
   * Ends every session the member has, then runs `alsoThen` (removal deletes the account there),
   * then closes everything they have open.
   */
  readonly endEverything: (
    memberId: string,
    alsoThen?: Effect.Effect<void>,
  ) => Effect.Effect<void>;
  /** Closes everything opened under this session (it was signed out). */
  readonly endSession: (sessionId: string) => Effect.Effect<void>;
  /** Closes everything, when the platform stops: event connections end without `closed`. */
  readonly closeAll: () => void;
}

/** How often to look for sessions that ended on their own. */
const sweepMs = 5000;

export class Access extends Context.Service<Access, AccessShape>()(
  "bb-box/Access",
) {
  static readonly layer = Layer.effect(
    Access,
    Effect.gen(function* () {
      const auth = yield* Auth;
      const db = yield* Db;
      const open = new Set<Open>();
      const revoking = new Map<string, number>();

      const closeWhere = (
        match: (item: Open) => boolean,
        why: "ended" | "stopping" = "ended",
      ) => {
        // Deleting the current item while iterating a Set is safe.
        for (const item of open) {
          if (!match(item)) continue;
          open.delete(item);
          try {
            item.close(why);
          } catch (error) {
            console.error("Closing a connection failed:", error);
          }
        }
      };

      const tokenHolds = (jti: string, memberId: string) =>
        db.get(
          // A person's own token's id begins `pt_` (personal-tokens.ts), an MCP client's grant's
          // `og_` (oauth.ts); a backend's is its jti.
          jti.startsWith("pt_")
            ? `select 1 from personal_tokens t join "user" u on u.id = t.member
               where t.id = ? and t.member = ? and t.ended_at is null and t.expires_at > ?
                 and u.role in ('owner', 'member')`
            : jti.startsWith("og_")
              ? `select 1 from oauth_grants g join "user" u on u.id = g.member
               where g.id = ? and g.member = ? and g.ended_at is null and g.expires_at > ?
                 and u.role in ('owner', 'member')`
              : `select 1 from agent_tokens t join "user" u on u.id = t.member
               where t.jti = ? and t.member = ? and t.ended_at is null and t.expires_at > ?
                 and u.role in ('owner', 'member')`,
          jti,
          memberId,
          Date.now(),
        ) !== undefined;

      const alive = (sessionId: string, memberId: string) => {
        if (sessionId.startsWith("token:"))
          return tokenHolds(sessionId.slice("token:".length), memberId);
        const row = db.get<{ expiresAt: string | number }>(
          `select s.expiresAt from session s join "user" u on u.id = s.userId
           where s.id = ? and s.userId = ? and u.role in ('owner', 'member')`,
          sessionId,
          memberId,
        );
        return (
          row !== undefined && new Date(row.expiresAt).getTime() > Date.now()
        );
      };

      /** Closes what belongs to a session that has ended: one query per session, not per item. */
      const sweepOnce = () => {
        const known = new Map<string, boolean>();
        closeWhere((item) => {
          const key = `${item.sessionId}\n${item.memberId}`;
          let ok = known.get(key);
          if (ok === undefined) {
            ok = alive(item.sessionId, item.memberId);
            known.set(key, ok);
          }
          return !ok;
        });
      };

      const sweep = yield* Effect.acquireRelease(
        Effect.sync(() => setInterval(sweepOnce, sweepMs)),
        (timer) =>
          Effect.sync(() => {
            clearInterval(timer);
            closeWhere(() => true, "stopping");
          }),
      );
      sweep.unref();

      return Access.of({
        track: (item) => {
          open.add(item);
          return () => void open.delete(item);
        },
        count: (sessionId, kind) => {
          let n = 0;
          for (const item of open)
            if (item.sessionId === sessionId && item.kind === kind) n++;
          return n;
        },
        revoking: (memberId) => revoking.has(memberId),
        tokenHolds,
        endEverything: (memberId, alsoThen = Effect.void) =>
          Effect.acquireUseRelease(
            Effect.sync(() =>
              revoking.set(memberId, (revoking.get(memberId) ?? 0) + 1),
            ),
            () =>
              auth.endSessions(memberId).pipe(
                Effect.andThen(alsoThen),
                // Last, so anything that opened meanwhile is closed too.
                Effect.ensuring(
                  Effect.sync(() =>
                    closeWhere((item) => item.memberId === memberId),
                  ),
                ),
              ),
            () =>
              Effect.sync(() => {
                const left = (revoking.get(memberId) ?? 1) - 1;
                if (left > 0) revoking.set(memberId, left);
                else revoking.delete(memberId);
              }),
          ),
        endSession: (sessionId) =>
          Effect.sync(() => closeWhere((item) => item.sessionId === sessionId)),
        closeAll: () => closeWhere(() => true, "stopping"),
      });
    }),
  );
}
