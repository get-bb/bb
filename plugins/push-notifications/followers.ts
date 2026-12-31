import type { Client, Person, Storage, Threads } from "@get-bb/plugin";

const WRITERS_KEY_PREFIX = "writers:";
const PAGE_SIZE = 100;

interface Writers {
  readUntil: number;
  starterId: string | null;
  ids: string[];
}

export interface Followers {
  forget(threadId: string): Promise<void>;
  follows(person: Person, threadId: string): Promise<boolean>;
}

const keyOf = (threadId: string) => WRITERS_KEY_PREFIX + threadId;

export function createFollowers(args: {
  kv: Client<typeof Storage>["kv"];
  threads: Pick<Client<typeof Threads>, "events" | "relationships">;
  owner(): Person | undefined;
}): Followers {
  const { kv, owner, threads } = args;
  const reading = new Map<string, Promise<Writers>>();

  async function readWriters(threadId: string): Promise<Writers> {
    const known = await kv.get<Writers>(keyOf(threadId));
    let readUntil = known?.readUntil ?? 0;
    let starterId = known?.starterId ?? null;
    const ids = new Set(known?.ids);
    for (;;) {
      const page = await threads.events.list(threadId, {
        afterSeq: readUntil,
        order: "asc",
        limit: PAGE_SIZE,
        types: ["client/turn/requested"],
      });
      for (const { data, seq, type } of page) {
        const opening = readUntil === 0;
        readUntil = seq;
        if (type !== "client/turn/requested" || data.initiator !== "user")
          continue;
        const writerId = data.senderUserId;
        if (!writerId) continue;
        ids.add(writerId);
        if (opening) starterId = writerId;
      }
      if (page.length < PAGE_SIZE) break;
    }
    const writers = { readUntil, starterId, ids: [...ids] };
    if (readUntil !== (known?.readUntil ?? 0))
      await kv.set(keyOf(threadId), writers);
    return writers;
  }

  function writersOf(threadId: string): Promise<Writers> {
    const running = reading.get(threadId);
    if (running !== undefined) return running;
    const started = readWriters(threadId).finally(() =>
      reading.delete(threadId),
    );
    reading.set(threadId, started);
    return started;
  }

  return {
    async forget(threadId) {
      await reading.get(threadId)?.catch(() => undefined);
      await kv.delete(keyOf(threadId));
    },
    async follows(person, threadId) {
      const { threads: found } = await threads.relationships.ancestors({
        threadIds: [threadId],
      });
      let othersStarted = false;
      for (const id of [threadId, ...(found[0]?.ancestorIds ?? [])]) {
        const { ids, starterId } = await writersOf(id);
        if (ids.includes(person.id)) return true;
        othersStarted ||= starterId !== null && starterId !== owner()?.id;
      }
      return person.isOwner && !othersStarted;
    },
  };
}
