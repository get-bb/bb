import { useCallback, useMemo } from "react";
import { toast } from "sonner";
import { THREAD_ACTION_GROUPS } from "@get-bb/plugin/experimental-ui";
import {
  useSettings,
  type ThreadAction,
  type ThreadActionBulkItemInput,
  type ThreadActionDataInput,
  type ThreadActionItemInput,
} from "@get-bb/plugin/ui";
import {
  useMutation,
  useObserveKeys,
  useRefresh,
  useService,
} from "@get-bb/plugin/app";
import { Notifications } from "./contract.js";
import {
  NOTIFICATION_LEVEL_LABELS,
  notificationLevelSchema,
  ownNotificationLevelSchema,
  resolveThreadNotifications,
  UNSET_THREAD_NOTIFICATIONS,
  type NotificationDefaults,
  type NotificationLevel,
  type OwnNotificationLevel,
  type ThreadNotificationInputs,
  type ThreadNotifications,
} from "./preferences.js";

export interface ThreadNotificationsData {
  levels: ReadonlyMap<string, ThreadNotificationInputs>;
  defaults: NotificationDefaults | null;
  error: string | null;
  unloadedThreadIds: ReadonlySet<string> | null;
  retry(): Promise<void>;
  setLevels(
    threadIds: readonly string[],
    level: OwnNotificationLevel,
  ): Promise<void>;
}

function parseDefaults(
  values: Record<string, string | number | boolean> | undefined,
): NotificationDefaults | null {
  const defaultLevel = notificationLevelSchema.safeParse(values?.defaultLevel);
  const childLevel = ownNotificationLevelSchema.safeParse(values?.childLevel);
  if (!defaultLevel.success || !childLevel.success) return null;
  return { defaultLevel: defaultLevel.data, childLevel: childLevel.data };
}

function selectNotificationRows(
  rows: Readonly<Record<string, ThreadNotificationInputs>>,
) {
  return {
    levels: Object.fromEntries(
      Object.entries(rows).filter(
        ([, value]) => value.own !== "inherit" || value.ancestorCap !== null,
      ),
    ),
    loaded: Object.fromEntries(Object.keys(rows).map((key) => [key, true])),
  };
}

function useThreadNotificationsData({
  threadIds,
}: ThreadActionDataInput): ThreadNotificationsData {
  const notifications = useService(Notifications);
  const { run: saveLevel } = useMutation(notifications.setLevel, {
    optimistic(predict, { threadId, level }) {
      predict(notifications.levels({ keys: [threadId] }), (rows) => {
        const current = rows[threadId];
        return current === undefined
          ? rows
          : { ...rows, [threadId]: { ...current, own: level } };
      });
    },
  });
  const { values } = useSettings();
  const query = useObserveKeys(notifications.levels, threadIds, {
    select: selectNotificationRows,
  });
  const { refresh } = useRefresh();
  const retry = useCallback(
    () => refresh(notifications.levels({ keys: [...threadIds] })),
    [refresh, notifications, threadIds],
  );
  const error = query.error?.message ?? null;
  const unloadedThreadIds = useMemo(
    () =>
      error === null
        ? null
        : new Set(threadIds.filter((id) => query.data.loaded[id] !== true)),
    [error, query.data, threadIds],
  );
  const levels = useMemo(
    () => new Map(Object.entries(query.data.levels)),
    [query.data.levels],
  );
  const setLevels = useCallback(
    async (threadIds: readonly string[], level: OwnNotificationLevel) => {
      try {
        await Promise.all(
          threadIds.map((threadId) => saveLevel({ threadId, level })),
        );
      } catch (error) {
        toast.error("Failed to update notifications", {
          description: error instanceof Error ? error.message : undefined,
        });
      }
    },
    [saveLevel],
  );

  const defaults = useMemo(() => parseDefaults(values), [values]);

  return useMemo(
    () => ({ levels, defaults, setLevels, error, unloadedThreadIds, retry }),
    [defaults, levels, setLevels, error, unloadedThreadIds, retry],
  );
}

const LEVEL_ICONS: Record<NotificationLevel, string> = {
  all: "push-notifications/ringing",
  "input-only": "BellDot",
  muted: "push-notifications/off",
};

function capHint(row: ThreadNotifications): string | undefined {
  if (row.source === "parent") return "Limited by a parent thread";
  if (row.source === "ancestor") return "Limited by an ancestor thread";
  return undefined;
}

export const notificationsThreadAction = {
  id: "notifications",
  title: "Notifications",
  icon: "BellDot",
  group: THREAD_ACTION_GROUPS.state,
  order: 50,
  useData: useThreadNotificationsData,
  item: ({
    thread,
    data,
  }: ThreadActionItemInput<ThreadNotificationsData>): ThreadAction | null => {
    if (thread.archivedAt !== null) return null;
    const stored = data.levels.get(thread.id) ?? UNSET_THREAD_NOTIFICATIONS;
    const resolved =
      data.defaults === null
        ? null
        : resolveThreadNotifications(
            stored,
            { parentThreadId: thread.parentThreadId },
            data.defaults,
          );
    const unavailable = data.unloadedThreadIds?.has(thread.id) ?? false;
    const hint =
      data.error ?? (resolved === null ? undefined : capHint(resolved));
    return {
      label: "Notifications",
      ...(unavailable
        ? { detail: "Notifications unavailable" }
        : resolved === null
          ? {}
          : { detail: NOTIFICATION_LEVEL_LABELS[resolved.effective] }),
      icon: resolved === null ? "BellDot" : LEVEL_ICONS[resolved.effective],
      choices: {
        ...(hint === undefined ? {} : { hint }),
        items: [
          ...(unavailable
            ? []
            : ownNotificationLevelSchema.options.map((id) => ({
                id,
                label: NOTIFICATION_LEVEL_LABELS[id],
                selected: id === stored.own,
              }))),
          ...(data.error === null ? [] : [{ id: "retry", label: "Retry" }]),
        ],
      },
      run: async ({ value }) => {
        if (value === "retry") {
          await data.retry();
          return;
        }
        const level = ownNotificationLevelSchema.safeParse(value);
        if (!level.success) return;
        await data.setLevels([thread.id], level.data);
      },
    };
  },
  bulkItem: ({
    threads,
    data,
  }: ThreadActionBulkItemInput<ThreadNotificationsData>): ThreadAction | null => {
    const active = threads.filter((thread) => thread.archivedAt === null);
    const [first] = active;
    if (first === undefined) return null;
    const stored = active.map(
      (thread) => data.levels.get(thread.id) ?? UNSET_THREAD_NOTIFICATIONS,
    );
    const sharedOwn = stored.every((row) => row.own === stored[0]?.own)
      ? (stored[0]?.own ?? null)
      : null;
    const defaults = data.defaults;
    const resolved =
      defaults === null
        ? null
        : active.map((thread, index) =>
            resolveThreadNotifications(
              stored[index] ?? UNSET_THREAD_NOTIFICATIONS,
              { parentThreadId: thread.parentThreadId },
              defaults,
            ),
          );
    const sharedEffective =
      resolved !== null &&
      resolved.every((row) => row.effective === resolved[0]?.effective)
        ? (resolved[0]?.effective ?? null)
        : null;
    const unavailable = active.some(
      (thread) => data.unloadedThreadIds?.has(thread.id) ?? false,
    );
    const capped = resolved?.some((row) => capHint(row) !== undefined);
    const hint =
      data.error ??
      (capped ? "Some threads are limited by a parent thread" : undefined);
    return {
      label: "Notifications",
      ...(unavailable
        ? { detail: "Notifications unavailable" }
        : resolved === null
          ? {}
          : {
              detail:
                sharedEffective === null
                  ? "Mixed"
                  : NOTIFICATION_LEVEL_LABELS[sharedEffective],
            }),
      icon: sharedEffective === null ? "BellDot" : LEVEL_ICONS[sharedEffective],
      choices: {
        ...(hint === undefined ? {} : { hint }),
        items: [
          ...(unavailable
            ? []
            : ownNotificationLevelSchema.options.map((id) => ({
                id,
                label: NOTIFICATION_LEVEL_LABELS[id],
                selected: id === sharedOwn,
              }))),
          ...(data.error === null ? [] : [{ id: "retry", label: "Retry" }]),
        ],
      },
      run: async ({ value }) => {
        if (value === "retry") {
          await data.retry();
          return;
        }
        const level = ownNotificationLevelSchema.safeParse(value);
        if (!level.success) return;
        await data.setLevels(
          active.map((thread) => thread.id),
          level.data,
        );
      },
    };
  },
};
