import { AsyncLocalStorage } from "node:async_hooks";
import type { DbConnection } from "@bb/db";
import { callerOf } from "../access/access-check.js";
import { principalOf, type ActingFor } from "../access/principal.js";

/**
 * Who a plugin works for right now. All plugin code runs in this process, and
 * whatever it starts during a call keeps the caller: later requests, timers
 * and calls to other plugins. Without one, a plugin works on its own.
 */
const actors = new AsyncLocalStorage<ActingFor | null>();

export function currentActor(): ActingFor | null {
  return actors.getStore() ?? null;
}

/** The same as a plugin's code sees it. */
export interface CurrentCall {
  user: string | null;
  thread: string | null;
}

export function currentCallFor(db: DbConnection): CurrentCall {
  const actor = currentActor();
  if (actor === null) return { user: null, thread: null };
  if (actor.kind === "person") return { user: actor.userId, thread: null };
  const { limited, principal } = callerOf(db, principalOf(db, actor));
  return { user: limited ? null : principal.userId, thread: actor.threadId };
}

export function runFor<T>(actor: ActingFor | null, run: () => T): T {
  return actors.run(actor, run);
}
