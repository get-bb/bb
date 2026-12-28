import type { Client, Threads } from "@get-bb/plugin";
import { z } from "zod";
import type { KeyValues } from "./scoped.js";

export const notificationLevelSchema = z.enum(["all", "input-only", "muted"]);
export const ownNotificationLevelSchema = z.enum([
  "inherit",
  ...notificationLevelSchema.options,
]);
export const notificationSourceSchema = z.enum([
  "self",
  "parent",
  "ancestor",
  "global",
  "child-default",
]);

export const threadNotificationInputsSchema = z
  .object({
    own: ownNotificationLevelSchema,
    ancestorCap: z
      .object({ level: notificationLevelSchema, threadId: z.string().min(1) })
      .strict()
      .nullable(),
  })
  .strict();

export const threadNotificationsSchema = z
  .object({
    own: ownNotificationLevelSchema,
    effective: notificationLevelSchema,
    source: notificationSourceSchema,
  })
  .strict();

export type NotificationLevel = z.infer<typeof notificationLevelSchema>;
export type OwnNotificationLevel = z.infer<typeof ownNotificationLevelSchema>;
export type NotificationSource = z.infer<typeof notificationSourceSchema>;
export type ThreadNotificationInputs = z.infer<
  typeof threadNotificationInputsSchema
>;
export type ThreadNotifications = z.infer<typeof threadNotificationsSchema>;

export interface NotificationDefaults {
  defaultLevel: NotificationLevel;
  childLevel: OwnNotificationLevel;
}

export const UNSET_THREAD_NOTIFICATIONS: ThreadNotificationInputs = {
  own: "inherit",
  ancestorCap: null,
};

export const NOTIFICATION_LEVEL_LABELS: Record<OwnNotificationLevel, string> = {
  inherit: "Same as default",
  all: "All activity",
  "input-only": "Needs input only",
  muted: "Muted",
};

export type PushNotificationKind =
  | "pending-interaction"
  | "turn-finished"
  | "thread-error";

export const NOTIFICATION_KINDS_BY_LEVEL: Record<
  NotificationLevel,
  ReadonlySet<PushNotificationKind>
> = {
  all: new Set(["pending-interaction", "thread-error", "turn-finished"]),
  "input-only": new Set(["pending-interaction", "thread-error"]),
  muted: new Set(),
};

const LEVEL_RANK: Record<NotificationLevel, number> = {
  muted: 0,
  "input-only": 1,
  all: 2,
};

function isQuieter(
  candidate: NotificationLevel,
  than: NotificationLevel,
): boolean {
  return LEVEL_RANK[candidate] < LEVEL_RANK[than];
}

export function resolveThreadNotifications(
  stored: ThreadNotificationInputs,
  thread: { parentThreadId: string | null },
  defaults: NotificationDefaults,
): ThreadNotifications {
  const { own, ancestorCap } = stored;
  const base: { level: NotificationLevel; source: NotificationSource } =
    own !== "inherit"
      ? { level: own, source: "self" }
      : thread.parentThreadId !== null && defaults.childLevel !== "inherit"
        ? { level: defaults.childLevel, source: "child-default" }
        : { level: defaults.defaultLevel, source: "global" };
  if (ancestorCap === null || !isQuieter(ancestorCap.level, base.level)) {
    return { own, effective: base.level, source: base.source };
  }
  return {
    own,
    effective: ancestorCap.level,
    source:
      ancestorCap.threadId === thread.parentThreadId ? "parent" : "ancestor",
  };
}

export function describeNotificationSource(row: ThreadNotifications): string {
  if (row.source === "self") return "set on this thread";
  if (row.source === "parent") return "limited by parent";
  if (row.source === "ancestor") return "limited by an ancestor";
  if (row.source === "child-default") return "child-thread default";
  return "default";
}

function isUnset(inputs: ThreadNotificationInputs): boolean {
  return inputs.own === "inherit" && inputs.ancestorCap === null;
}

const SDK_THREAD_BATCH_MAX_IDS = 200;

function chunk<T>(items: readonly T[]): T[][] {
  const chunks: T[][] = [];
  for (let start = 0; start < items.length; start += SDK_THREAD_BATCH_MAX_IDS) {
    chunks.push(items.slice(start, start + SDK_THREAD_BATCH_MAX_IDS));
  }
  return chunks;
}

const NOTIFICATIONS_METADATA_KEY = "notifications";

const storedNotificationsMetadataSchema = z.object({
  [NOTIFICATIONS_METADATA_KEY]: z
    .object({ own: notificationLevelSchema })
    .strict(),
});

export function parseStoredNotificationLevel(
  metadata: unknown,
): NotificationLevel | null {
  const parsed = storedNotificationsMetadataSchema.safeParse(metadata);
  return parsed.success ? parsed.data[NOTIFICATIONS_METADATA_KEY].own : null;
}

interface ResolvedThreadInputs {
  inputs: ThreadNotificationInputs;
  parentThreadId: string | null;
}

export interface NotificationPreferences {
  list(
    threadIds: readonly string[],
  ): Promise<Record<string, ThreadNotificationInputs>>;
  get(threadId: string): Promise<ThreadNotifications>;
  set(
    threadId: string,
    level: OwnNotificationLevel,
  ): Promise<ThreadNotificationInputs>;
  effectiveLevel(thread: {
    id: string;
    parentThreadId: string | null;
  }): Promise<NotificationLevel>;
  publishSubtree(threadId: string): Promise<void>;
}

export interface OwnLevels {
  read(threadIds: readonly string[]): Promise<Map<string, NotificationLevel>>;
  write(threadId: string, level: OwnNotificationLevel): Promise<void>;
}

type ThreadsClient = Client<typeof Threads>;

/** The owner's levels, which are kept with the thread. */
export function ownerLevels(
  service: Pick<ThreadsClient, "metadata">,
): OwnLevels {
  return {
    async read(threadIds) {
      const levels = new Map<string, NotificationLevel>();
      for (const batch of chunk(threadIds)) {
        const { threads } = await service.metadata.list({
          threadIds: batch,
        });
        for (const { threadId, metadata } of threads) {
          const level = parseStoredNotificationLevel(metadata);
          if (level !== null) levels.set(threadId, level);
        }
      }
      return levels;
    },
    async write(threadId, level) {
      await service.metadata.update(
        threadId,
        level === "inherit"
          ? { remove: [NOTIFICATIONS_METADATA_KEY] }
          : { set: { [NOTIFICATIONS_METADATA_KEY]: { own: level } } },
      );
    },
  };
}

const LEVEL_KEY_PREFIX = "level:";

/** The levels of somebody else, which the plugin keeps itself. */
export function memberLevels({ kv }: KeyValues): OwnLevels {
  return {
    async read(threadIds) {
      const levels = new Map<string, NotificationLevel>();
      for (const threadId of threadIds) {
        const level = notificationLevelSchema.safeParse(
          await kv.get(LEVEL_KEY_PREFIX + threadId),
        );
        if (level.success) levels.set(threadId, level.data);
      }
      return levels;
    },
    write: (threadId, level) =>
      level === "inherit"
        ? kv.delete(LEVEL_KEY_PREFIX + threadId)
        : kv.set(LEVEL_KEY_PREFIX + threadId, level),
  };
}

export function createNotificationPreferences(args: {
  levels: OwnLevels;
  relationships: {
    ancestors(input: {
      threadIds: readonly string[];
    }): Promise<{ threads: { threadId: string; ancestorIds: string[] }[] }>;
    descendants(
      threadId: string,
    ): Promise<{ threads: { descendantIds: string[] }[] }>;
  };
  getDefaults(): Promise<NotificationDefaults>;
  publish(threadIds: readonly string[]): void;
}): NotificationPreferences {
  const { getDefaults, publish, relationships } = args;

  async function resolveInputs(
    threadIds: readonly string[],
  ): Promise<Map<string, ResolvedThreadInputs>> {
    const ancestry: { threadId: string; ancestorIds: string[] }[] = [];
    for (const batch of chunk(threadIds)) {
      const { threads } = await relationships.ancestors({
        threadIds: batch,
      });
      ancestry.push(...threads);
    }
    const levels = await args.levels.read([
      ...new Set(
        ancestry.flatMap(({ threadId, ancestorIds }) => [
          threadId,
          ...ancestorIds,
        ]),
      ),
    ]);
    const resolved = new Map<string, ResolvedThreadInputs>();
    for (const { threadId, ancestorIds } of ancestry) {
      let ancestorCap: ThreadNotificationInputs["ancestorCap"] = null;
      for (const ancestorId of ancestorIds) {
        const level = levels.get(ancestorId);
        if (
          level !== undefined &&
          (ancestorCap === null || isQuieter(level, ancestorCap.level))
        ) {
          ancestorCap = { level, threadId: ancestorId };
        }
      }
      resolved.set(threadId, {
        inputs: { own: levels.get(threadId) ?? "inherit", ancestorCap },
        parentThreadId: ancestorIds[0] ?? null,
      });
    }
    return resolved;
  }

  async function requireInputs(
    threadId: string,
  ): Promise<ResolvedThreadInputs> {
    const resolved = (await resolveInputs([threadId])).get(threadId);
    if (resolved === undefined) throw new Error("Thread not found");
    return resolved;
  }

  async function publishSubtree(threadId: string): Promise<void> {
    const { threads } = await relationships.descendants(threadId);
    publish([threadId, ...(threads[0]?.descendantIds ?? [])]);
  }

  return {
    async list(threadIds) {
      const result: Record<string, ThreadNotificationInputs> = {};
      for (const [threadId, { inputs }] of await resolveInputs(threadIds)) {
        if (!isUnset(inputs)) result[threadId] = inputs;
      }
      return result;
    },
    async get(threadId) {
      const [{ inputs, parentThreadId }, defaults] = await Promise.all([
        requireInputs(threadId),
        getDefaults(),
      ]);
      return resolveThreadNotifications(inputs, { parentThreadId }, defaults);
    },
    async set(threadId, level) {
      await requireInputs(threadId);
      await args.levels.write(threadId, level);
      await publishSubtree(threadId);
      return (await requireInputs(threadId)).inputs;
    },
    async effectiveLevel(thread) {
      const [resolved, defaults] = await Promise.all([
        resolveInputs([thread.id]),
        getDefaults(),
      ]);
      return resolveThreadNotifications(
        resolved.get(thread.id)?.inputs ?? UNSET_THREAD_NOTIFICATIONS,
        { parentThreadId: thread.parentThreadId },
        defaults,
      ).effective;
    },
    async publishSubtree(threadId) {
      await publishSubtree(threadId);
    },
  };
}
