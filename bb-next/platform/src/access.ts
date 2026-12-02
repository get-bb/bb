/**
 * The one place that ends everything a member has open. Removing a member calls it, so their
 * very next request is refused.
 *
 * In this step a member has only sign-in sessions open (frame tokens are checked against the
 * session on every call, so ending the sessions ends them too). Event connections, raw responses and
 * WebSockets (docs/protocol/3-live.md, "When access is taken away") are closed here too, when
 * they exist.
 */
import { Context, Effect, Layer } from "effect";
import { Auth } from "./auth.ts";

export interface AccessShape {
  readonly endEverything: (userId: string) => Effect.Effect<void>;
}

export class Access extends Context.Service<Access, AccessShape>()("bb-next/Access") {
  static readonly layer = Layer.effect(
    Access,
    Effect.gen(function* () {
      const auth = yield* Auth;
      return Access.of({
        endEverything: (userId) => auth.endSessions(userId),
      });
    }),
  );
}
