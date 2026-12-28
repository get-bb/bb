import type { Client, Person, Storage, Threads } from "@get-bb/plugin";

const WRITER_KEY_PREFIX = "writer:";

type Kv = Client<typeof Storage>["kv"];

export interface Followers {
  /** Remembers who writes in a thread, once several people use this bb. */
  wrote(message: {
    threadId: string;
    userId?: string | null | undefined;
    initiator: string;
    opening: boolean;
  }): void;
  forget(threadId: string): Promise<void>;
  /**
   * Whether somebody is told about a thread: they wrote in it or in one above
   * it. The owner is told about everything that nobody else started.
   */
  follows(person: Person, threadId: string): Promise<boolean>;
}

const keyOf = (threadId: string, personId = "") =>
  `${WRITER_KEY_PREFIX}${threadId}:${personId}`;

export function createFollowers(args: {
  kv: Kv;
  relationships: Client<typeof Threads>["relationships"];
  owner(): Person | undefined;
  alone(): boolean;
  onError(error: unknown): void;
}): Followers {
  const { alone, kv, onError, owner, relationships } = args;
  let saving: Promise<void> = Promise.resolve();
  return {
    wrote({ initiator, opening, threadId, userId }) {
      if (alone() || initiator !== "user" || !userId) return;
      const key = keyOf(threadId, userId);
      saving = saving
        .then(async () => {
          const known = await kv.get<{ started: boolean }>(key);
          if (known === undefined || (opening && !known.started))
            await kv.set(key, { started: opening });
        })
        .catch(onError);
    },
    async forget(threadId) {
      await saving;
      for (const key of await kv.list(keyOf(threadId))) await kv.delete(key);
    },
    async follows(person, threadId) {
      await saving;
      const { threads } = await relationships.ancestors({
        threadIds: [threadId],
      });
      let othersStarted = false;
      for (const id of [threadId, ...(threads[0]?.ancestorIds ?? [])]) {
        if ((await kv.get(keyOf(id, person.id))) !== undefined) return true;
        if (!person.isOwner || othersStarted) continue;
        for (const key of await kv.list(keyOf(id)))
          othersStarted ||=
            key !== keyOf(id, owner()?.id) &&
            (await kv.get<{ started: boolean }>(key))?.started === true;
      }
      return person.isOwner && !othersStarted;
    },
  };
}
