import { z } from "zod";
import { isOn } from "./access.js";
import type { AccessStore } from "./access.js";

export const threadOnSchema = z.strictObject({
  id: z.string(),
  title: z.string(),
});
export type ThreadOn = z.infer<typeof threadOnSchema>;

const SIDE_CHAT_PLUGIN_ID = "side-chat";

const threadSchema = z.looseObject({
  projectId: z.string(),
  title: z.string().nullable().optional(),
  titleFallback: z.string().nullable().optional(),
  archivedAt: z.number().nullable().optional(),
  sourceThreadId: z.string().nullable().optional(),
  originKind: z.string().nullable().optional(),
  originPluginId: z.string().nullable().optional(),
  visibility: z.string().nullable().optional(),
});

type LiveThread = z.infer<typeof threadSchema>;

function ownTitle(thread: LiveThread): string | null {
  return thread.title?.trim() || thread.titleFallback?.trim() || null;
}

function isSideChat(thread: LiveThread): boolean {
  return (
    thread.originKind === "fork" &&
    thread.originPluginId === SIDE_CHAT_PLUGIN_ID &&
    thread.visibility === "hidden"
  );
}

export async function threadsOn(input: {
  switches: Pick<AccessStore, "overrides" | "rows">;
  connectionIds: readonly string[];
  thread(threadId: string): Promise<unknown>;
}): Promise<Record<string, ThreadOn[]>> {
  const read = new Map<string, Promise<LiveThread | null>>();
  const fetched = (threadId: string): Promise<LiveThread | null> => {
    const known = read.get(threadId);
    if (known !== undefined) return known;
    const found = Promise.resolve()
      .then(() => input.thread(threadId))
      .then(
        (value) => {
          const parsed = threadSchema.safeParse(value);
          return parsed.success ? parsed.data : null;
        },
        () => null,
      );
    read.set(threadId, found);
    return found;
  };
  const live = async (threadId: string): Promise<LiveThread | null> => {
    const thread = await fetched(threadId);
    return thread !== null && thread.archivedAt == null ? thread : null;
  };
  const nameOf = async (thread: LiveThread): Promise<string> => {
    const own = ownTitle(thread);
    if (own !== null) return own;
    if (!isSideChat(thread)) return "Untitled thread";
    const source =
      thread.sourceThreadId == null
        ? null
        : await fetched(thread.sourceThreadId);
    const sourceTitle = source === null ? null : ownTitle(source);
    return sourceTitle === null ? "Side chat" : `Side chat in ${sourceTitle}`;
  };
  const result: Record<string, ThreadOn[]> = {};
  for (const connectionId of input.connectionIds) {
    const listed: ThreadOn[] = [];
    for (const { threadId, enabled } of input.switches.overrides(connectionId)
      .threads) {
      if (!enabled) continue;
      const thread = await live(threadId);
      if (thread === null) continue;
      const scope = { threadId, projectId: thread.projectId };
      const row = input.switches
        .rows(scope)
        .find((entry) => entry.connectionId === connectionId);
      if (
        row === undefined ||
        !isOn(row, scope) ||
        isOn({ ...row, thread: null }, scope)
      ) {
        continue;
      }
      listed.push({ id: threadId, title: await nameOf(thread) });
    }
    if (listed.length > 0) result[connectionId] = listed;
  }
  return result;
}
