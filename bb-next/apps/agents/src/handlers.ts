/**
 * The operations of the Agents API. The caller is the one app-kit verified from the caller
 * token; nothing in the input says who is calling.
 *
 * A mutation with a `requestId` lands once per member: the store keeps what each request made,
 * written in the same transaction as the thing itself, and a retry that arrives while the first
 * is still being handled waits for it here.
 */
import { AppError, type Caller, type Handlers } from "@bb-next/app-kit";
import type { Agent } from "./agent.ts";
import type { AgentsApi } from "./api.ts";
import type { Live } from "./live.ts";
import type { Store } from "./store.ts";

const unknownThread = () => new AppError("UnknownThread", "There is no such thread.");

export const handlers = (store: Store, agent: Agent, live: Live): Handlers<AgentsApi> => {
  const inFlight = new Map<string, Promise<unknown>>();
  /** `make` runs once per member, operation and request id; a retry gets what it made. */
  const once = <T>(
    caller: Caller,
    op: string,
    requestId: string,
    found: (id: string) => T,
    make: () => Promise<T>,
  ): Promise<T> => {
    const key = JSON.stringify([caller.id, op, requestId]);
    const running = inFlight.get(key);
    if (running !== undefined) return running as Promise<T>;
    const made = store.request(caller.id, op, requestId);
    if (made !== undefined) return Promise.resolve(found(made));
    const result = make().finally(() => inFlight.delete(key));
    inFlight.set(key, result);
    return result;
  };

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

    "threads.create": ({ title, requestId }, caller) =>
      once(
        caller,
        "threads.create",
        requestId,
        (id) => store.thread(id)!,
        async () => {
          const conversation = await agent.newConversation();
          const thread = store.createThread({
            conversation,
            title,
            by: { id: caller.id, name: caller.name },
            requestId,
            now: Date.now(),
          });
          live.changed(thread.id);
          return thread;
        },
      ),

    "messages.send": ({ thread, text, requestId }, caller) =>
      once(
        caller,
        "messages.send",
        requestId,
        (id) => ({ message: store.message(id)! }),
        async () => {
          if (store.thread(thread) === undefined) throw unknownThread();
          const added = store.addMemberMessage({
            thread,
            by: { id: caller.id, name: caller.name },
            text,
            requestId,
            now: Date.now(),
          });
          live.message(added.message);
          live.changed(thread);
          await agent.submit(added.message);
          return { message: added.message };
        },
      ),
  };
};
