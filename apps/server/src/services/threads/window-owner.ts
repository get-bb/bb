import { getLastStoredTurnRequestEvent, type DbConnection } from "@bb/db";
import type { Principal } from "../access/principal.js";
import { parseStoredTurnRequestEvent } from "./thread-events.js";

/**
 * Whose windows move when a thread is opened. For an agent, that is the person
 * who wrote the message it works on, not everyone who has bb open.
 */
export function windowOwner(db: DbConnection, principal: Principal): string {
  if (principal.kind !== "agent") return principal.userId;
  const request = getLastStoredTurnRequestEvent(db, principal.threadId);
  const sender =
    request === null ? null : parseStoredTurnRequestEvent(request).senderUserId;
  return sender ?? principal.userId;
}
