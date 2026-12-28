import { AsyncLocalStorage } from "node:async_hooks";
import type { ActingFor } from "../access/principal.js";

/**
 * Who a plugin works for right now. All plugin code runs in this process, and
 * whatever it starts during a call keeps the caller: later requests, timers
 * and calls to other plugins. Without one, a plugin works on its own.
 */
const actors = new AsyncLocalStorage<ActingFor | null>();

export function currentActor(): ActingFor | null {
  return actors.getStore() ?? null;
}

export function runFor<T>(actor: ActingFor | null, run: () => T): T {
  return actors.run(actor, run);
}
