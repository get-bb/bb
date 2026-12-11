import { z } from "zod";
import { isOn } from "./access.js";
import type { AccessStore } from "./access.js";

export const threadOnSchema = z.strictObject({
  id: z.string(),
  title: z.string(),
});
export type ThreadOn = z.infer<typeof threadOnSchema>;

const threadSchema = z.looseObject({
  projectId: z.string(),
  title: z.string().nullable().optional(),
  titleFallback: z.string().nullable().optional(),
  archivedAt: z.number().nullable().optional(),
});

type LiveThread = z.infer<typeof threadSchema>;

export async function threadsOn(input: {
  switches: Pick<AccessStore, "overrides" | "rows">;
  connectionIds: readonly string[];
  thread(threadId: string): Promise<unknown>;
}): Promise<Record<string, ThreadOn[]>> {
  const read = new Map<string, Promise<LiveThread | null>>();
  const live = (threadId: string): Promise<LiveThread | null> => {
    const known = read.get(threadId);
    if (known !== undefined) return known;
    const found = Promise.resolve()
      .then(() => input.thread(threadId))
      .then(
        (value) => {
          const parsed = threadSchema.safeParse(value);
          return parsed.success && parsed.data.archivedAt == null
            ? parsed.data
            : null;
        },
        () => null,
      );
    read.set(threadId, found);
    return found;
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
      listed.push({
        id: threadId,
        title: thread.title ?? thread.titleFallback ?? "Untitled thread",
      });
    }
    if (listed.length > 0) result[connectionId] = listed;
  }
  return result;
}
