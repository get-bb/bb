import { createContext, useContext } from "react";
import type {
  ExperimentalMessageAction,
  ExperimentalMessageActionInvocation,
  ExperimentalMessageActionItemInput,
  ExperimentalPluginActionContext,
  ExperimentalThreadChatMessageAction,
  PluginComposerApi,
  PluginMessageActionContext,
  ThreadChatMessageReference,
} from "@get-bb/plugin-sdk";
import type { PluginComposerHost } from "@/components/plugin/plugin-composer-host";
import type { ThreadTimelineMessageAction } from "@/components/thread/timeline/types";
import { createComposerHandleBinding } from "@get-bb/plugin-sdk/internal/composer-handle";
import { collectThreadChatMessageAction } from "@get-bb/plugin-sdk/internal/plugin-app-collector";
import { detachedComposerController } from "./plugin-composer-handle";
import type { PluginMessageActionSlot } from "./plugin-slots";
import { createRetiredOpenPanel } from "./plugin-panel-controller";

export function messageActionSlotKey(slot: PluginMessageActionSlot): string {
  return `${slot.pluginId}/${slot.id}/${slot.generation}`;
}

export type MessageActionData = ReadonlyMap<string, { data: unknown }>;

const NO_MESSAGE_ACTION_DATA: MessageActionData = new Map();

export const MessageActionDataContext = createContext(NO_MESSAGE_ACTION_DATA);

export interface MessageActionTarget {
  message: ThreadChatMessageReference;
  requestEdit: (() => void) | null;
}

export interface MessageActionSelection {
  text: string;
  markdown: string;
}

export interface MessageActionSource {
  slots: readonly PluginMessageActionSlot[];
  target: MessageActionTarget;
  composerHost: PluginComposerHost | null;
  actionContext: (pluginId: string) => ExperimentalPluginActionContext;
  extraActions?: readonly ThreadTimelineMessageAction[];
}

export type MessageActions =
  | readonly ThreadTimelineMessageAction[]
  | MessageActionSource;

interface BuildMessageActionsArgs extends MessageActionSource {
  data: MessageActionData;
  selection?: MessageActionSelection;
}

export function useMessageActions(
  actions: MessageActions,
): readonly ThreadTimelineMessageAction[] {
  const data = useContext(MessageActionDataContext);
  return "target" in actions
    ? buildMessageActions({ ...actions, data })
    : actions;
}

export function messageActionComposerHost(
  host: PluginComposerHost | null,
  threadId: string,
): PluginComposerHost | null {
  if (host === null) return null;
  const scope = host.scope;
  if (scope.kind !== "thread" && scope.kind !== "queued-message") return null;
  return scope.threadId === threadId ? host : null;
}

const messageActionComposers = new WeakMap<
  PluginComposerHost,
  Map<string, PluginComposerApi>
>();

function messageActionComposer(
  pluginId: string,
  threadId: string,
  composerHost: PluginComposerHost | null,
): PluginComposerApi | null {
  const host = messageActionComposerHost(composerHost, threadId);
  if (host === null) return null;
  let byPlugin = messageActionComposers.get(host);
  if (byPlugin === undefined) {
    byPlugin = new Map();
    messageActionComposers.set(host, byPlugin);
  }
  const existing = byPlugin.get(pluginId);
  if (existing !== undefined) return existing;
  const handle = createComposerHandleBinding(
    host.textEffectKey,
    detachedComposerController(pluginId, host, "a message action's"),
  ).handle;
  byPlugin.set(pluginId, handle);
  return handle;
}

type MessageActionPhase =
  | "experimental_item"
  | "experimental_selectionItem"
  | "run";

const reportedFailures = new WeakMap<
  PluginMessageActionSlot,
  Set<MessageActionPhase>
>();

function reportMessageActionFailure(
  slot: PluginMessageActionSlot,
  phase: MessageActionPhase,
  detail: unknown,
): void {
  if (phase !== "run") {
    const reported = reportedFailures.get(slot) ?? new Set();
    if (reported.has(phase)) return;
    reported.add(phase);
    reportedFailures.set(slot, reported);
  }
  console.warn(
    `[plugin:${slot.pluginId}] messageAction "${slot.id}" ${
      phase === "run" ? "failed" : `${phase} failed`
    }: ${detail instanceof Error ? detail.message : String(detail)}`,
  );
}

type ItemInput = ExperimentalMessageActionItemInput<unknown> & {
  selection?: MessageActionSelection;
};

function runOnlyItem(
  slot: PluginMessageActionSlot,
  run: NonNullable<PluginMessageActionSlot["run"]>,
  input: ItemInput,
): ExperimentalMessageAction {
  const context: PluginMessageActionContext & {
    openPanel: ReturnType<typeof createRetiredOpenPanel>;
  } = {
    sdk: input.sdk,
    navigate: input.navigate,
    panel: input.panel,
    threadRequests: input.threadRequests,
    openPanel: createRetiredOpenPanel(input.panel),
    composer: input.composer,
    threadId: input.message.threadId,
    message: input.message,
    ...(input.selection === undefined
      ? {}
      : { selectedText: input.selection.text }),
  };
  return { label: slot.title, run: () => run(context) };
}

function evaluateItem(
  slot: PluginMessageActionSlot,
  input: ItemInput,
): ExperimentalMessageAction | null {
  if (slot.run !== undefined) return runOnlyItem(slot, slot.run, input);
  const phase =
    input.selection === undefined
      ? "experimental_item"
      : "experimental_selectionItem";
  try {
    const action: unknown =
      input.selection === undefined
        ? (slot.experimental_item?.(input) ?? null)
        : (slot.experimental_selectionItem?.({
            ...input,
            selection: input.selection,
          }) ?? null);
    if (action === null) return null;
    if (isMessageAction(action)) return action;
    reportMessageActionFailure(slot, phase, "expected null or { label, run }");
  } catch (error) {
    reportMessageActionFailure(slot, phase, error);
  }
  return null;
}

function isMessageAction(value: unknown): value is ExperimentalMessageAction {
  if (typeof value !== "object" || value === null) return false;
  return (
    "label" in value &&
    typeof value.label === "string" &&
    "run" in value &&
    typeof value.run === "function"
  );
}

async function runMessageAction(
  slot: PluginMessageActionSlot,
  action: ExperimentalMessageAction,
  invokedFrom: ExperimentalMessageActionInvocation,
  confirm: () => void,
): Promise<void> {
  try {
    await action.run({ invokedFrom, confirm });
  } catch (error) {
    reportMessageActionFailure(slot, "run", error);
  }
}

function ignoreConfirm(): void {}

export function buildMessageActions({
  slots,
  data,
  target,
  selection,
  composerHost,
  actionContext,
  extraActions,
}: BuildMessageActionsArgs): readonly ThreadTimelineMessageAction[] {
  const actions: (ThreadTimelineMessageAction & {
    group: string | null;
    order: number;
  })[] = [];
  for (const slot of slots) {
    if (
      selection === undefined
        ? slot.experimental_item === undefined && slot.run === undefined
        : slot.experimental_selectionItem === undefined &&
          slot.run === undefined
    ) {
      continue;
    }
    const key = messageActionSlotKey(slot);
    const collected =
      slot.experimental_useData === undefined
        ? { data: undefined }
        : data.get(key);
    if (collected === undefined) continue;
    const action = evaluateItem(slot, {
      ...actionContext(slot.pluginId),
      composer: messageActionComposer(
        slot.pluginId,
        target.message.threadId,
        composerHost,
      ),
      message: target.message,
      requestEdit: target.requestEdit,
      data: collected.data,
      ...(selection === undefined ? {} : { selection }),
    });
    if (action === null) continue;
    actions.push({
      key,
      pluginId: slot.pluginId,
      icon: action.icon ?? slot.icon ?? null,
      label: action.label,
      placement:
        selection === undefined ? slot.experimental_placement : "selection",
      disabled: action.disabled === true,
      group: slot.experimental_group ?? null,
      order: slot.experimental_order ?? Number.POSITIVE_INFINITY,
      run: (invokedFrom, confirm = ignoreConfirm) =>
        runMessageAction(slot, action, invokedFrom, confirm),
    });
  }
  const sorted = actions.sort(compareMessageActions);
  if (selection !== undefined || !extraActions || extraActions.length === 0) {
    return sorted;
  }
  return [...sorted, ...extraActions];
}

function compareMessageActions(
  left: { group: string | null; order: number },
  right: { group: string | null; order: number },
): number {
  if (left.group !== right.group) {
    if (left.group === null) return 1;
    if (right.group === null) return -1;
    return left.group < right.group ? -1 : 1;
  }
  return left.order === right.order ? 0 : left.order - right.order;
}

const THREAD_CHAT_ACTIONS_KIND = "ThreadChat.experimental_messageActions";
const RETIRED_THREAD_CHAT_ACTIONS_KIND = "ThreadChat.messageActions";

export interface RetiredThreadChatMessageAction {
  id: string;
  title: string;
  icon?: string;
  roles?: readonly ("user" | "assistant")[];
  run(message: ThreadChatMessageReference): void | Promise<void>;
}

const warnedRetiredThreadChatPlugins = new Set<string>();

function warnRetiredThreadChatActions(pluginId: string): void {
  if (warnedRetiredThreadChatPlugins.has(pluginId)) return;
  warnedRetiredThreadChatPlugins.add(pluginId);
  console.warn(
    `[plugin:${pluginId}] ThreadChat "messageActions" is retired; pass "experimental_messageActions" instead ({ id, title, icon, experimental_item({ message }) { return { label, run } } }).`,
  );
}

function retiredThreadChatAction(
  action: RetiredThreadChatMessageAction,
): ExperimentalThreadChatMessageAction {
  const roles = action.roles;
  return {
    id: action.id,
    title: action.title,
    ...(action.icon === undefined ? {} : { icon: action.icon }),
    experimental_item: ({ message }) =>
      roles === undefined || roles.includes(message.role)
        ? { label: action.title, run: () => action.run(message) }
        : null,
  };
}

export function collectThreadChatMessageActions({
  pluginId,
  retiredActions,
  actions,
}: {
  pluginId: string;
  retiredActions: readonly RetiredThreadChatMessageAction[] | undefined;
  actions: readonly ExperimentalThreadChatMessageAction[] | undefined;
}): readonly PluginMessageActionSlot[] {
  const seenIds = new Set<string>();
  const collect = (
    kind: string,
    action: ExperimentalThreadChatMessageAction,
  ): PluginMessageActionSlot => {
    const collected = collectThreadChatMessageAction(kind, action);
    if (seenIds.has(collected.id)) {
      throw new Error(`${kind}: duplicate id "${collected.id}"`);
    }
    seenIds.add(collected.id);
    return {
      ...collected,
      id: `thread-chat/${collected.id}`,
      pluginId,
      generation: 0,
    };
  };
  if (retiredActions !== undefined && retiredActions.length > 0) {
    warnRetiredThreadChatActions(pluginId);
  }
  return [
    ...(retiredActions ?? []).map((action) =>
      collect(
        RETIRED_THREAD_CHAT_ACTIONS_KIND,
        retiredThreadChatAction(action),
      ),
    ),
    ...(actions ?? []).map((action) =>
      collect(THREAD_CHAT_ACTIONS_KIND, action),
    ),
  ];
}
