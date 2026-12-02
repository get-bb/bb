/**
 * The operations of the Agents API. The caller is the one app-kit verified from the caller
 * token; nothing in the input says who is calling.
 *
 * A mutation with a `requestId` lands once per member: the store remembers each request, with a
 * hash of its input, in the same transaction as the thing it made. The same id with the same input
 * is a retry, answered with that thing as it is now; with other input it is `RequestIdReused`.
 * node:sqlite is synchronous and nothing here waits, so two arriving together cannot both make.
 *
 * Storing a member's message is accepting it: the call answers from then on, and the thread's
 * worker hands it to pi.
 */
import { AppError, type Caller, type Handlers } from "@bb-next/app-kit";
import { createHash } from "node:crypto";
import type { Agent } from "./agent.ts";
import type { AgentsApi } from "./api.ts";
import type { Live } from "./live.ts";
import type { Request, Store } from "./store.ts";

const unknownThread = () => new AppError("UnknownThread", "There is no such thread.");
const reused = () =>
  new AppError("RequestIdReused", "This requestId was used before, for something else.");

export const handlers = (store: Store, agent: Agent, live: Live): Handlers<AgentsApi> => {
  /** `make` runs once per member, operation and request id; a retry gets what it made, as it is now. */
  const once = <T>(
    caller: Caller,
    op: string,
    request: Request,
    found: (id: string) => T,
    make: () => T,
  ): T => {
    const earlier = store.request(caller.id, op, request.id);
    if (earlier === undefined) return make();
    if (earlier.input !== request.input) throw reused();
    return found(earlier.result);
  };
  const requestOf = (id: string, ...input: unknown[]): Request => ({
    id,
    input: createHash("sha256").update(JSON.stringify(input)).digest("base64url"),
  });

  return {
    "threads.list": ({ before, limit }) => store.threads(before, limit ?? 50),

    "threads.get": ({ thread }) => {
      const found = store.thread(thread);
      if (found === undefined) throw unknownThread();
      return found;
    },

    "messages.list": ({ thread, before, limit }) => {
      if (store.thread(thread) === undefined) throw unknownThread();
      return { messages: store.messages(thread, before, limit ?? 50) };
    },

    "threads.create": ({ title, requestId }, caller) => {
      const request = requestOf(requestId, title ?? null);
      return once(
        caller,
        "threads.create",
        request,
        (id) => store.thread(id)!,
        () => {
          const thread = store.createThread({
            title,
            by: { id: caller.id, name: caller.name },
            request,
            now: Date.now(),
          });
          live.changed(thread.id);
          return thread;
        },
      );
    },

    "messages.send": ({ thread, text, requestId }, caller) => {
      const request = requestOf(requestId, thread, text);
      return once(
        caller,
        "messages.send",
        request,
        (id) => ({ message: store.message(id)! }),
        () => {
          if (store.thread(thread) === undefined) throw unknownThread();
          const added = store.addMemberMessage({
            thread,
            by: { id: caller.id, name: caller.name },
            text,
            request,
            now: Date.now(),
          });
          live.message(thread, added.message.id);
          live.changed(thread);
          agent.wake(thread);
          return { message: added.message };
        },
      );
    },
  };
};
