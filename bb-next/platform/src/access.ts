/**
 * The one place that ends everything a member has open: their sign-in sessions, and every event
 * connection, raw response and WebSocket they hold (docs/protocol/3-live.md, "When access is
 * taken away"). What is open registers here with `track`; removing a member, signing out, and a
 * session ending all close it at once, toward the frontend and toward the backend.
 *
 * A session can also end on its own (it expires). A sweep every few seconds closes anything whose
 * session or member is gone, so nothing outlives its sign-in by more than that.
 */
import { Context, Effect, Layer } from "effect";
import { Auth } from "./auth.ts";
import { Db } from "./db.ts";

/** Something a member has open. `close` must end it on both sides and be safe to call twice. */
export interface Open {
  readonly memberId: string;
  readonly sessionId: string;
  readonly close: () => void;
}

export interface AccessShape {
  /** Registers something open; the function it returns forgets it again. */
  readonly track: (open: Open) => () => void;
  /** Ends every session the member has and closes everything they have open. */
  readonly endEverything: (memberId: string) => Effect.Effect<void>;
  /** Closes everything opened under this session (it was signed out). */
  readonly endSession: (sessionId: string) => Effect.Effect<void>;
  /** Closes everything, when the platform stops. */
  readonly closeAll: () => void;
}

/** How often to look for sessions that ended on their own. */
const sweepMs = 5000;

export class Access extends Context.Service<Access, AccessShape>()("bb-next/Access") {
  static readonly layer = Layer.effect(
    Access,
    Effect.gen(function* () {
      const auth = yield* Auth;
      const db = yield* Db;
      const open = new Set<Open>();

      const closeWhere = (match: (item: Open) => boolean) => {
        // Deleting the current item while iterating a Set is safe.
        for (const item of open) {
          if (!match(item)) continue;
          open.delete(item);
          item.close();
        }
      };

      const alive = (item: Open) => {
        const row = db.get<{ expiresAt: string | number }>(
          `select s.expiresAt from session s join "user" u on u.id = s.userId
           where s.id = ? and s.userId = ? and u.role in ('owner', 'member')`,
          item.sessionId,
          item.memberId,
        );
        return row !== undefined && new Date(row.expiresAt).getTime() > Date.now();
      };

      const sweep = yield* Effect.acquireRelease(
        Effect.sync(() => setInterval(() => closeWhere((item) => !alive(item)), sweepMs)),
        (timer) =>
          Effect.sync(() => {
            clearInterval(timer);
            closeWhere(() => true);
          }),
      );
      sweep.unref();

      return Access.of({
        track: (item) => {
          open.add(item);
          return () => void open.delete(item);
        },
        endEverything: (memberId) =>
          Effect.andThen(
            Effect.sync(() => closeWhere((item) => item.memberId === memberId)),
            auth.endSessions(memberId),
          ),
        endSession: (sessionId) =>
          Effect.sync(() => closeWhere((item) => item.sessionId === sessionId)),
        closeAll: () => closeWhere(() => true),
      });
    }),
  );
}
