import { useMemo } from "react";
import { toast } from "sonner";
import type {
  Client,
  Composer,
  Navigate,
  Threads,
  ThreadsView,
} from "@get-bb/plugin";
import {
  copyToClipboard,
  showErrorToast,
  THREAD_ACTION_GROUPS as GROUPS,
  useBbContext,
  useSidebarSplitLayout,
  type ThreadAction,
  type ThreadActionTarget,
} from "@get-bb/plugin/ui";
import { useIsCompactViewport } from "@bb/shared-ui/hooks/use-compact-viewport";

type ThreadsClient = Client<typeof Threads, "app">;

interface SplitAvailability {
  available: boolean;
  focusedThreadId: string | null;
  otherPaneThreadIds: ReadonlySet<string>;
}

function useSplitAvailability(): SplitAvailability {
  const isCompact = useIsCompactViewport();
  const layout = useSidebarSplitLayout();
  const { threadId } = useBbContext();
  const panes = layout?.panes ?? [];
  const focusedPane = panes.find((pane) => pane.isFocused);
  const focusedThreadId =
    panes.length === 0 ? threadId : (focusedPane?.threadId ?? null);
  const otherPaneThreadIdsKey = panes
    .flatMap((pane) =>
      pane !== focusedPane && pane.threadId !== null ? [pane.threadId] : [],
    )
    .join("\n");
  return useMemo(
    () => ({
      available: !isCompact,
      focusedThreadId,
      otherPaneThreadIds: new Set(
        otherPaneThreadIdsKey === "" ? [] : otherPaneThreadIdsKey.split("\n"),
      ),
    }),
    [focusedThreadId, isCompact, otherPaneThreadIdsKey],
  );
}

function acceptsNewThreads(
  environment: ThreadActionTarget["environment"],
): environment is NonNullable<ThreadActionTarget["environment"]> {
  return (
    environment !== null &&
    environment.path !== null &&
    environment.hostLifecycle === "active" &&
    (environment.status === "ready" || environment.status === "provisioning")
  );
}

function afterMenuCloses(run: () => void): void {
  window.setTimeout(run, 0);
}

function describeThreadCount(count: number): string {
  return count === 1 ? "1 thread" : `${count} threads`;
}

async function runForEach(
  threads: readonly ThreadActionTarget[],
  run: (thread: ThreadActionTarget) => Promise<unknown>,
  fallbackMessage: string,
): Promise<void> {
  const results = await Promise.allSettled(threads.map(run));
  const failure = results.find((result) => result.status === "rejected");
  if (failure !== undefined) {
    showErrorToast({ error: failure.reason, fallbackMessage });
  }
}

type ParentNotifications = ThreadActionTarget["parentNotifications"];

const PARENT_NOTIFICATIONS_LABELS = {
  auto: "Auto",
  stuck: "When stuck",
  off: "Off",
} satisfies Record<ParentNotifications, string>;

function isParentNotifications(
  value: string | undefined,
): value is ParentNotifications {
  return (
    value !== undefined && Object.hasOwn(PARENT_NOTIFICATIONS_LABELS, value)
  );
}

const PARENT_NOTIFICATIONS_VALUES = Object.keys(
  PARENT_NOTIFICATIONS_LABELS,
).filter(isParentNotifications);

function parentNotificationsAction(
  threads: readonly ThreadActionTarget[],
  children: readonly ThreadActionTarget[],
  service: ThreadsClient,
): ThreadAction | null {
  const [first] = children;
  if (first === undefined) return null;
  const shared = children.every(
    (thread) => thread.parentNotifications === first.parentNotifications,
  )
    ? first.parentNotifications
    : null;
  return {
    label: "Notify parent",
    detail: shared === null ? "Mixed" : PARENT_NOTIFICATIONS_LABELS[shared],
    icon: "Megaphone02",
    choices: {
      ...(children.length < threads.length
        ? {
            hint: `Applies to ${describeThreadCount(children.length)} with a parent`,
          }
        : {}),
      items: PARENT_NOTIFICATIONS_VALUES.map((parentNotifications) => ({
        id: parentNotifications,
        label: PARENT_NOTIFICATIONS_LABELS[parentNotifications],
        selected: parentNotifications === shared,
      })),
    },
    run: async ({ value }) => {
      if (!isParentNotifications(value)) return;
      const parentNotifications = value;
      await runForEach(
        children.filter(
          (thread) => thread.parentNotifications !== parentNotifications,
        ),
        (thread) => service.update(thread.id, { parentNotifications }),
        children.length === 1
          ? "Failed to change parent notifications."
          : "Failed to change parent notifications for some threads.",
      );
    },
  };
}

function childThreads(
  threads: readonly ThreadActionTarget[],
): ThreadActionTarget[] {
  return threads.filter((thread) => thread.parentThreadId !== null);
}

export function addThreadActions({
  composer,
  navigate,
  threads: service,
  threadsView,
}: {
  composer: Client<typeof Composer, "app">;
  navigate: Client<typeof Navigate, "app">;
  threads: ThreadsClient;
  threadsView: Client<typeof ThreadsView, "app">;
}): void {
  threadsView.action.add({
    id: "split",
    group: GROUPS.open,
    order: 10,
    title: "Open in split",
    icon: "Columns2",
    useData: useSplitAvailability,
    item: ({ thread, data }) =>
      !data.available || data.focusedThreadId === thread.id
        ? null
        : {
            label: data.otherPaneThreadIds.has(thread.id)
              ? "Focus split"
              : "Open in split",
            icon: "Columns2",
            run: () => navigate.toThread(thread.id, { split: true }),
          },
  });
  threadsView.action.add({
    id: "newThreadInEnvironment",
    group: GROUPS.open,
    order: 30,
    title: "New thread in environment",
    icon: "MessageSquarePlus",
    item: ({ thread }) => {
      const environment = thread.environment;
      if (!acceptsNewThreads(environment)) return null;
      return {
        label: "New thread in environment",
        icon: "MessageSquarePlus",
        run: () =>
          composer.open({
            projectId: thread.projectId,
            environmentId: environment.id,
            placement: {
              sectionId: thread.sectionId,
              pinned: thread.pinnedAt !== null,
            },
            focusPrompt: true,
          }),
      };
    },
  });
  threadsView.action.add({
    id: "copyLink",
    group: GROUPS.open,
    order: 20,
    title: "Copy link",
    icon: "Copy",
    item: ({ thread }) => ({
      label: "Copy link",
      icon: "Copy",
      run: async () => {
        const url = new URL(
          navigate.threadHref(thread.id),
          window.location.origin,
        ).toString();
        if (await copyToClipboard({ text: url })) {
          toast.success("Thread link copied");
        } else {
          toast.error("Failed to copy thread link");
        }
      },
    }),
  });
  threadsView.action.add({
    id: "read",
    group: GROUPS.state,
    order: 30,
    title: "Mark read / unread",
    icon: "MailOpen",
    item: ({ thread }) => ({
      label: thread.isUnread ? "Mark read" : "Mark unread",
      icon: thread.isUnread ? "MailOpen" : "Mail",
      run: async () => {
        try {
          if (thread.isUnread) {
            await service.markRead(thread.id);
          } else {
            await service.markUnread(thread.id);
          }
        } catch (error) {
          showErrorToast({
            error,
            fallbackMessage: thread.isUnread
              ? "Failed to mark thread read"
              : "Failed to mark thread unread",
          });
        }
      },
    }),
    bulkItem: ({ threads }) => {
      const anyUnread = threads.some((thread) => thread.isUnread);
      return {
        label: anyUnread ? "Mark read" : "Mark unread",
        icon: anyUnread ? "MailOpen" : "Mail",
        run: () =>
          runForEach(
            threads,
            (thread) =>
              anyUnread
                ? service.markRead(thread.id)
                : service.markUnread(thread.id),
            anyUnread
              ? "Failed to mark threads read"
              : "Failed to mark threads unread",
          ),
      };
    },
  });
  threadsView.action.add({
    id: "pin",
    group: GROUPS.state,
    order: 20,
    title: "Pin",
    icon: "Pin",
    item: ({ thread }) => {
      const isPinned = thread.pinnedAt !== null;
      if (thread.isHidden && !isPinned) return null;
      return {
        label: isPinned ? "Unpin" : "Pin",
        icon: isPinned ? "PinOff" : "Pin",
        run: async () => {
          try {
            if (isPinned) {
              await service.unpin(thread.id);
            } else {
              await service.pin(thread.id);
            }
          } catch (error) {
            showErrorToast({
              error,
              fallbackMessage: isPinned
                ? "Failed to unpin thread."
                : "Failed to pin thread.",
            });
          }
        },
      };
    },
    bulkItem: ({ threads }) => {
      const allPinned = threads.every((thread) => thread.pinnedAt !== null);
      return {
        label: allPinned ? "Unpin" : "Pin",
        icon: allPinned ? "PinOff" : "Pin",
        run: async () => {
          if (allPinned) {
            await runForEach(
              threads,
              (thread) => service.unpin(thread.id),
              "Failed to unpin threads.",
            );
            return;
          }
          try {
            for (const thread of threads
              .filter((candidate) => candidate.pinnedAt === null)
              .reverse()) {
              await service.pin(thread.id);
            }
          } catch (error) {
            showErrorToast({
              error,
              fallbackMessage: "Failed to pin threads.",
            });
          }
        },
      };
    },
  });
  threadsView.action.add({
    id: "parentNotifications",
    group: GROUPS.state,
    order: 60,
    title: "Notify parent",
    icon: "Megaphone02",
    item: ({ thread }) =>
      parentNotificationsAction([thread], childThreads([thread]), service),
    bulkItem: ({ threads }) =>
      parentNotificationsAction(threads, childThreads(threads), service),
  });
  threadsView.action.add({
    id: "rename",
    group: GROUPS.organize,
    order: 10,
    title: "Rename",
    icon: "Edit",
    item: ({ thread }) => ({
      label: "Rename",
      icon: "Edit",
      run: ({ requestRename }) => requestRename(thread.id),
    }),
  });
  threadsView.action.add({
    id: "regenerateTitle",
    group: GROUPS.organize,
    order: 20,
    title: "Regenerate title",
    icon: "RotateCcw",
    item: ({ thread }) => ({
      label: "Regenerate title",
      icon: "RotateCcw",
      run: async () => {
        const toastId = toast.loading("Regenerating title");
        try {
          await service.regenerateTitle(thread.id);
          toast.dismiss(toastId);
        } catch (error) {
          toast.dismiss(toastId);
          showErrorToast({
            error,
            fallbackMessage: "Failed to regenerate title.",
          });
        }
      },
    }),
  });
  threadsView.action.add({
    id: "archive",
    group: GROUPS.lifecycle,
    title: "Archive",
    icon: "Archive",
    item: ({ thread }) => {
      const isArchived = thread.archivedAt !== null;
      return {
        label: isArchived ? "Unarchive" : "Archive",
        icon: isArchived ? "ArchiveRestore" : "Archive",
        run: async () => {
          if (!isArchived) {
            afterMenuCloses(() => void threadsView.requestArchive([thread.id]));
            return;
          }
          try {
            await service.unarchive(thread.id);
          } catch (error) {
            showErrorToast({
              error,
              fallbackMessage: "Failed to unarchive thread.",
            });
          }
        },
      };
    },
    bulkItem: ({ threads }) => {
      const active = threads.filter((thread) => thread.archivedAt === null);
      if (active.length > 0) {
        return {
          label: `Archive ${describeThreadCount(active.length)}`,
          icon: "Archive",
          run: () =>
            afterMenuCloses(
              () =>
                void threadsView.requestArchive(
                  active.map((thread) => thread.id),
                ),
            ),
        };
      }
      return {
        label: `Unarchive ${describeThreadCount(threads.length)}`,
        icon: "ArchiveRestore",
        run: async () => {
          try {
            for (const thread of threads) {
              await service.unarchive(thread.id);
            }
          } catch (error) {
            showErrorToast({
              error,
              fallbackMessage: "Failed to unarchive threads.",
            });
          }
        },
      };
    },
  });
  threadsView.action.add({
    id: "delete",
    group: GROUPS.lifecycle,
    title: "Delete",
    icon: "Trash2",
    item: ({ thread }) => ({
      label: "Delete",
      icon: "Trash2",
      variant: "destructive",
      run: () =>
        afterMenuCloses(() => void threadsView.requestDelete([thread.id])),
    }),
    bulkItem: ({ threads }) => ({
      label: `Delete ${describeThreadCount(threads.length)}`,
      icon: "Trash2",
      variant: "destructive",
      run: () =>
        afterMenuCloses(
          () =>
            void threadsView.requestDelete(threads.map((thread) => thread.id)),
        ),
    }),
  });
}
