import type { ServiceCaller } from "@bb/plugin-runtime";
import type {
  PluginAppBuilder,
  PluginThreadActionTarget,
  ExperimentalMessageActionItemInput,
} from "@get-bb/plugin-sdk";
import type {
  ThreadMenu,
  ThreadOption,
  ThreadTarget,
  MessageMenu,
  MessageOption,
} from "@get-bb/plugin/app-menus";
import { z } from "zod";

const text = z.string().min(1);
const item = {
  label: text,
  icon: text.optional(),
  disabled: z.boolean().optional(),
};
const option = z.object(item);
const threadOption = z.object({
  ...item,
  icon: text,
  detail: z.string().optional(),
  variant: z.enum(["default", "destructive"]).optional(),
  choices: z
    .object({
      heading: z.string().optional(),
      hint: z.string().optional(),
      items: z.array(
        z.object({ ...item, id: text, selected: z.boolean().optional() }),
      ),
    })
    .optional(),
});
export async function runScoped(
  caller: ServiceCaller,
  run: (check: () => void) => void | Promise<void>,
) {
  let live = true;
  const check = () => {
    caller.signal.throwIfAborted();
    if (!live || !caller.committed) throw Error("Menu invocation ended");
  };
  try {
    check();
    const result = run(check);
    if (result !== undefined) await result;
    check();
  } finally {
    live = false;
  }
}
function threadTarget(thread: PluginThreadActionTarget): ThreadTarget {
  const {
    id: threadId,
    projectId,
    parentThreadId,
    environment,
    sectionId,
    pinnedAt,
    archivedAt,
    isUnread,
    isHidden,
  } = thread;
  return Object.freeze({
    threadId,
    projectId,
    parentThreadId,
    environmentId: environment?.id ?? null,
    sectionId,
    pinnedAt,
    archivedAt,
    isUnread,
    isHidden,
  });
}
function threadAction(
  caller: ServiceCaller,
  targets: readonly ThreadTarget[],
  value: ThreadOption | null,
) {
  if (value === null) return null;
  const model = threadOption.parse(value);
  const { run } = value;
  if (typeof run !== "function") throw Error("Expected a thread action");
  const choices = model.choices?.items;
  if (choices && new Set(choices.map((row) => row.id)).size !== choices.length)
    throw Error("Duplicate menu choice");
  return {
    ...model,
    run(input: { value?: string; requestRename(id: string): void }) {
      return runScoped(caller, (check) => {
        const { value } = input;
        if (
          model.disabled ||
          (value !== undefined &&
            !choices?.some((row) => row.id === value && !row.disabled))
        )
          throw Error("Unavailable menu item");
        return run({
          value,
          requestRename(threadId) {
            check();
            if (!targets.some((target) => target.threadId === threadId))
              throw Error("Expected a selected thread");
            input.requestRename(threadId);
          },
        });
      });
    },
  };
}
export function installThreadMenu(
  app: PluginAppBuilder,
  caller: ServiceCaller,
  value: ThreadMenu,
) {
  const { id, title, group, order, icon, placement, item, bulkItem } = value;
  if (
    typeof item !== "function" ||
    (bulkItem !== undefined && typeof bulkItem !== "function")
  )
    throw Error("Expected thread menu callbacks");
  app.slots.experimental_threadAction({
    id,
    title,
    group,
    order,
    icon,
    placement,
    item({ thread }) {
      if (!caller.committed) return null;
      const target = threadTarget(thread);
      return threadAction(caller, [target], item(target));
    },
    experimental_bulkItem: bulkItem
      ? ({ threads }) => {
          if (!caller.committed) return null;
          const targets = Object.freeze(threads.map(threadTarget));
          return threadAction(caller, targets, bulkItem(targets));
        }
      : undefined,
  });
}
function messageTarget({
  message,
  requestEdit,
}: ExperimentalMessageActionItemInput<unknown>) {
  const {
    id: messageId,
    threadId,
    role,
    text,
    sourceSeqEnd,
    experimental_messageSeq: messageSeq,
    experimental_settled: settled,
  } = message;
  return Object.freeze({
    messageId,
    threadId,
    role,
    text,
    sourceSeqEnd,
    messageSeq,
    settled,
    canEdit: typeof requestEdit === "function",
  });
}
function messageAction(
  caller: ServiceCaller,
  edit: (() => void) | null,
  value: MessageOption | null,
) {
  if (value === null) return null;
  const model = option.parse(value);
  const { run } = value;
  if (typeof run !== "function") throw Error("Expected a message action");
  return {
    ...model,
    run({
      invokedFrom,
      confirm,
    }: {
      invokedFrom: "button" | "menu" | "selection";
      confirm(): void;
    }) {
      return runScoped(caller, (check) => {
        if (model.disabled) throw Error("Unavailable menu item");
        return run({
          invokedFrom,
          confirm() {
            check();
            confirm();
          },
          ...(edit
            ? {
                requestEdit() {
                  check();
                  edit();
                },
              }
            : {}),
        });
      });
    },
  };
}
export function installMessageMenu(
  app: PluginAppBuilder,
  caller: ServiceCaller,
  value: MessageMenu,
) {
  const {
    id,
    title,
    group,
    order,
    icon,
    placement,
    surfaces,
    item,
    selectionItem,
  } = value;
  if (
    (item !== undefined && typeof item !== "function") ||
    (selectionItem !== undefined && typeof selectionItem !== "function")
  )
    throw Error("Expected message menu callbacks");
  app.slots.messageAction({
    id,
    title,
    icon,
    experimental_order: order,
    experimental_group: group,
    experimental_placement: placement,
    experimental_surfaces: surfaces,
    experimental_item: item
      ? (input) =>
          caller.committed
            ? messageAction(
                caller,
                input.requestEdit,
                item(messageTarget(input)),
              )
            : null
      : undefined,
    experimental_selectionItem: selectionItem
      ? (input) => {
          if (!caller.committed) return null;
          const { text, markdown } = input.selection;
          return messageAction(
            caller,
            input.requestEdit,
            selectionItem(
              Object.freeze({
                ...messageTarget(input),
                selection: Object.freeze({ text, markdown }),
              }),
            ),
          );
        }
      : undefined,
  });
}
