import type { Thread } from "@bb/domain";
import type { ThreadResponse } from "@bb/server-contract";
import type { AppDeps } from "../../types.js";
import { viewDeps, type CallerReader } from "../access/access-check.js";
import { requirePublicThread } from "../lib/entity-lookup.js";
import { toThreadResponseFromThread } from "./thread-runtime-display.js";

/** A thread as the caller has it: with their own pin, section and read state. */
export function toOwnThreadResponse(
  context: CallerReader,
  deps: AppDeps,
  thread: Thread,
): ThreadResponse {
  const view = viewDeps(context, deps);
  return toThreadResponseFromThread(view, {
    thread:
      view.db === deps.db ? thread : requirePublicThread(view.db, thread.id),
  });
}
