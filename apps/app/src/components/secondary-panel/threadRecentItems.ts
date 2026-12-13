import { useCallback } from "react";
import { atom, useAtomValue, useSetAtom } from "jotai";
import { atomWithStorage } from "jotai/utils";
import { atomFamily } from "jotai-family";
import { z } from "zod";
import { createLocalStorageSyncStorage } from "@/lib/browser-storage";
import { hasThreadId } from "@/lib/thread-id";

const THREAD_RECENT_ITEMS_STORAGE_PREFIX = "bb.thread.recentItems";
const THREAD_RECENT_ITEMS_STORAGE_VERSION = 1;
const THREAD_RECENT_ITEMS_MAX_STORED = 24;
export const THREAD_RECENT_ITEMS_VISIBLE_LIMIT = 6;

const recentFile = z
  .object({
    path: z.string().min(1),
    openedAt: z.number().int().nonnegative(),
  })
  .strict();

const recentItemsSchema = z.array(
  z.discriminatedUnion("source", [
    recentFile.extend({
      source: z.literal("workspace"),
      environmentId: z.string().min(1).optional(),
    }),
    recentFile.extend({
      source: z.literal("host"),
      hostId: z.string().min(1).nullable(),
    }),
    recentFile.extend({ source: z.literal("thread-storage") }),
  ]),
);

export type ThreadRecentItem = z.infer<typeof recentItemsSchema>[number];

export function threadRecentTarget({
  openedAt: _,
  ...target
}: ThreadRecentItem) {
  return target;
}

export type ThreadRecentTarget = ReturnType<typeof threadRecentTarget>;

type RecordRecentItemArgs = ThreadRecentItem & {
  items: readonly ThreadRecentItem[];
  limit?: number;
};

interface ThreadRecentItemsStorageKeyArgs {
  threadId: string;
}

export function threadRecentItemKey(item: ThreadRecentItem): string {
  const scope =
    item.source === "host"
      ? item.hostId
      : item.source === "workspace"
        ? item.environmentId
        : null;
  return JSON.stringify([item.source, scope, item.path]);
}

const EMPTY_RECENT_ITEMS: readonly ThreadRecentItem[] = [];

export function recordRecentItem({
  items,
  limit = THREAD_RECENT_ITEMS_MAX_STORED,
  ...next
}: RecordRecentItemArgs): ThreadRecentItem[] {
  const key = threadRecentItemKey(next);
  const withoutExisting = items.filter(
    (item) => threadRecentItemKey(item) !== key,
  );
  return [next, ...withoutExisting].slice(0, limit);
}

const recentItemsStorage = createLocalStorageSyncStorage<
  readonly ThreadRecentItem[]
>({
  parse: (storedValue, initialValue) => {
    if (storedValue === null) {
      return initialValue;
    }
    let parsedValue: unknown;
    try {
      parsedValue = JSON.parse(storedValue);
    } catch {
      return initialValue;
    }
    const result = recentItemsSchema.safeParse(parsedValue);
    if (!result.success) {
      return initialValue;
    }
    return result.data.slice(0, THREAD_RECENT_ITEMS_MAX_STORED);
  },
  serialize: (value) => JSON.stringify(value),
});

export function getThreadRecentItemsStorageKey({
  threadId,
}: ThreadRecentItemsStorageKeyArgs): string {
  return `${THREAD_RECENT_ITEMS_STORAGE_PREFIX}-${encodeURIComponent(
    threadId,
  )}-${THREAD_RECENT_ITEMS_STORAGE_VERSION}`;
}

const disabledThreadRecentItemsAtom =
  atom<readonly ThreadRecentItem[]>(EMPTY_RECENT_ITEMS);

const threadRecentItemsAtomFamily = atomFamily((threadId: string) =>
  atomWithStorage<readonly ThreadRecentItem[]>(
    getThreadRecentItemsStorageKey({ threadId }),
    EMPTY_RECENT_ITEMS,
    recentItemsStorage,
    { getOnInit: true },
  ),
);

function getThreadRecentItemsAtom(threadId: string | null | undefined) {
  return hasThreadId(threadId)
    ? threadRecentItemsAtomFamily(threadId)
    : disabledThreadRecentItemsAtom;
}

export function useThreadRecentItems(
  threadId: string | null | undefined,
): readonly ThreadRecentItem[] {
  return useAtomValue(getThreadRecentItemsAtom(threadId));
}

export function useRecordThreadRecentItem(
  threadId: string | null | undefined,
): (args: ThreadRecentTarget) => void {
  const setRecentItems = useSetAtom(getThreadRecentItemsAtom(threadId));
  return useCallback(
    (target: ThreadRecentTarget) => {
      if (!hasThreadId(threadId)) {
        return;
      }
      setRecentItems((items) =>
        recordRecentItem({ items, ...target, openedAt: Date.now() }),
      );
    },
    [setRecentItems, threadId],
  );
}
