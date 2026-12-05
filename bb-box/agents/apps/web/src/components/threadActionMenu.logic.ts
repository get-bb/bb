import type { ContextMenuItem } from "@bb-box/agents-shared/types";
import type { SnoozePreset } from "~/model/state/threadSettled";

export type ThreadActionMenuId =
  | "new-thread-on-branch"
  | "filter-by-project"
  | "project-settings"
  | "pin"
  | "unpin"
  | "settle"
  | "unsettle"
  | "auto-settle"
  | "auto-settle:enabled"
  | "auto-settle:disabled"
  | "snooze"
  | `snooze:${string}`
  | "unsnooze"
  | "rename"
  | "regenerate-title"
  | "mark-unread"
  | "copy"
  | "copy-path"
  | "copy-branch"
  | "copy-thread-id"
  | "archive"
  | "delete";

export type DraftActionMenuId =
  | "copy"
  | "copy-path"
  | "copy-branch"
  | "project-settings"
  | "discard";

export function buildDraftActionMenuItems(options: {
  readonly hasBranch: boolean;
}): ReadonlyArray<ContextMenuItem<DraftActionMenuId>> {
  return [
    {
      id: "copy",
      label: "Copy",
      icon: "copy",
      // agents: no project path to copy (here and in "Path" below).
      disabled: !options.hasBranch,
      children: [
        ...(options.hasBranch
          ? [
              {
                id: "copy-branch" as const,
                label: "Branch",
                icon: "git-branch",
              },
            ]
          : []),
      ],
    },
    {
      id: "discard",
      label: "Discard draft",
      icon: "trash",
      destructive: true,
      separatorBefore: true,
    },
  ];
}

export interface ThreadActionMenuState {
  readonly canOperate: boolean;
  readonly branch: string | null;
  readonly isPinned: boolean;
  readonly isSettled: boolean;
  readonly autoSettleEnabled: boolean;
  readonly isSnoozed: boolean;
  readonly canSnoozeNow: boolean;
  readonly isRegeneratingTitle: boolean;
  /** Archive rejects a thread with an attached provider, so disable it here rather than let the action fail. */
  readonly isRunning: boolean;
  readonly snoozePresets: ReadonlyArray<SnoozePreset>;
  /** agents: whether the backend serves an operation here (`served.ts`); all, if not said. */
  readonly serves?: (op: string) => boolean;
}

/** agents: the operation each action of a thread's menu calls; the rest call none. */
export const THREAD_ACTION_OPERATION: Partial<
  Record<ThreadActionMenuId, string>
> = {
  pin: "threads.pin",
  unpin: "threads.pin",
  settle: "threads.settle",
  unsettle: "threads.settle",
  "auto-settle": "threads.setAutoSettle",
  snooze: "threads.snooze",
  unsnooze: "threads.snooze",
  rename: "threads.update",
  "regenerate-title": "threads.update",
  "mark-unread": "threads.markUnread",
  archive: "threads.archive",
  delete: "threads.delete",
};

/**
 * agents: a menu without the actions whose operation is not served here. A separator before
 * an item that goes moves to the next item kept, and none starts the menu.
 */
export function withoutUnserved<Id extends string>(
  items: ReadonlyArray<ContextMenuItem<Id>>,
  operationOf: (id: Id) => string | undefined,
  serves: (op: string) => boolean,
): ReadonlyArray<ContextMenuItem<Id>> {
  const kept: ContextMenuItem<Id>[] = [];
  let separator = false;
  for (const item of items) {
    const op = operationOf(item.id);
    if (op !== undefined && !serves(op)) {
      separator ||= item.separatorBefore === true;
      continue;
    }
    const before =
      (item.separatorBefore === true || separator) && kept.length > 0;
    separator = false;
    const { separatorBefore: _, ...rest } = item;
    kept.push(
      before
        ? { ...rest, separatorBefore: true }
        : (rest as ContextMenuItem<Id>),
    );
  }
  return kept;
}

/** Local navigation, read markers, and copying remain available to read-only clients. */
export function threadActionRequiresOperate(
  action: ThreadActionMenuId,
): boolean {
  return ![
    "new-thread-on-branch",
    "project-settings",
    "mark-unread",
    "copy",
    "copy-path",
    "copy-branch",
    "copy-thread-id",
  ].includes(action);
}

export function buildThreadActionMenuItems(
  state: ThreadActionMenuState,
): ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> {
  const all: ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> = [
    ...(state.branch
      ? [
          {
            id: "new-thread-on-branch" as const,
            label: `New thread on ${state.branch}`,
            icon: "message-square-plus",
          },
        ]
      : []),
    state.isPinned
      ? { id: "unpin" as const, label: "Unpin thread", icon: "pin-off" }
      : { id: "pin" as const, label: "Pin thread", icon: "pin" },
    state.isSettled
      ? {
          id: "unsettle" as const,
          label: "Un-settle thread",
          icon: "circle-check",
        }
      : { id: "settle" as const, label: "Settle thread", icon: "circle-check" },
    state.isSnoozed
      ? { id: "unsnooze" as const, label: "Wake thread", icon: "clock" }
      : {
          id: "snooze" as const,
          label: "Snooze",
          icon: "clock",
          disabled: !state.canSnoozeNow,
          children: [
            ...state.snoozePresets.map((preset) => ({
              id: `snooze:${preset.id}` as const,
              label: `${preset.label} (${preset.whenLabel})`,
            })),
            {
              id: "snooze:custom" as const,
              label: "Custom…",
              separatorBefore: true,
            },
          ],
        },
    {
      id: "rename",
      label: "Rename thread",
      icon: "pencil",
      separatorBefore: true,
    },
    {
      id: "regenerate-title" as const,
      label: state.isRegeneratingTitle ? "Regenerating…" : "Regenerate title",
      icon: "refresh-cw",
      disabled: state.isRegeneratingTitle,
    },
    { id: "mark-unread", label: "Mark unread", icon: "mail-open" },
    {
      id: "auto-settle" as const,
      label: "Auto-settle behaviour",
      icon: "timer",
      children: [
        {
          id: "auto-settle:enabled" as const,
          label: "Enabled",
          checked: state.autoSettleEnabled,
        },
        {
          id: "auto-settle:disabled" as const,
          label: "Disabled",
          checked: !state.autoSettleEnabled,
        },
      ],
    },
    {
      id: "copy",
      label: "Copy",
      icon: "copy",
      separatorBefore: true,
      children: [
        ...(state.branch
          ? [
              {
                id: "copy-branch" as const,
                label: "Branch",
                icon: "git-branch",
              },
            ]
          : []),
        { id: "copy-thread-id", label: "Thread ID", icon: "hash" },
      ],
    }, // Archive removes the thread from the sidebar while keeping its
    // conversation under Settings > Archived threads — distinct from Settle
    // (stays visible in the Settled shelf) and Delete (clears history for
    // good), so it sits beside Delete without borrowing its destructive
    // styling.
    {
      id: "archive",
      label: "Archive thread",
      icon: "archive",
      disabled: state.isRunning,
      separatorBefore: true,
    },
    {
      id: "delete",
      label: "Delete",
      destructive: true,
      icon: "trash",
    },
  ];
  const items = state.serves
    ? withoutUnserved(all, (id) => THREAD_ACTION_OPERATION[id], state.serves)
    : all;
  return state.canOperate
    ? items
    : items.map((item) =>
        threadActionRequiresOperate(item.id)
          ? {
              ...item,
              disabled: true,
              ...(item.children
                ? {
                    children: item.children.map((child) => ({
                      ...child,
                      disabled: true,
                    })),
                  }
                : {}),
            }
          : item,
      );
}
