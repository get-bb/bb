import { useLayoutEffect, type ComponentProps } from "react";
import { CORE_PLUGIN_ID } from "@bb/domain";
import {
  makeProviderInfo,
  makeThreadWithRuntime,
} from "@bb/test-helpers/domain-fixtures";
import { ConversationMessageContent } from "./ConversationMessageContent";
import { useAppNavigationHost } from "@/lib/app-navigation-host";
import { useBindPluginActionContext } from "@/lib/plugin-action-context-provider";
import {
  dropMessageActionData,
  messageActionSlotKey,
  publishMessageActionData,
} from "@/lib/message-action-data-store";
import { toExperimentalThread } from "@/lib/thread-state";
import { buildMessageActions } from "@/lib/plugin-message-actions";
import {
  EMPTY_PLUGIN_SLOT_SNAPSHOT,
  usePluginSlotKind,
  type PluginMessageActionSlot,
} from "@/lib/plugin-slots";
import type { PluginComposerHost } from "@/components/plugin/plugin-composer-host";
import { STORY_THREAD_ID } from "./StoryDraftPromptBox";
import type { ThreadTimelineMessageAction } from "./types";

export function storyMessageActionThread(id: string) {
  return toExperimentalThread(makeThreadWithRuntime({ id }));
}

const STORY_THREAD = storyMessageActionThread(STORY_THREAD_ID);

function storyProviders(canFork: boolean) {
  return {
    status: "ready" as const,
    providers: [
      makeProviderInfo({
        id: STORY_THREAD.providerId,
        capabilities: { supportsFork: canFork },
      }),
    ],
  };
}

export function StoryForkableProviders() {
  const slots = usePluginSlotKind("messageActions");
  useLayoutEffect(() => {
    const providers = storyProviders(true);
    const keys = slots
      .filter(
        (slot) =>
          slot.pluginId === CORE_PLUGIN_ID &&
          slot.experimental_useData !== undefined,
      )
      .map(messageActionSlotKey);
    for (const key of keys) publishMessageActionData(key, providers);
    return () => {
      for (const key of keys) dropMessageActionData(key);
    };
  }, [slots]);
  return null;
}

interface StoryPluginAction {
  key: string;
  icon: string;
  label: string;
  onSelect: () => void;
}

interface StoryMessageActionsArgs {
  role: "user" | "assistant";
  text: string;
  composerHost?: PluginComposerHost;
  onEdit?: () => void;
  canFork?: boolean;
  pluginActions?: readonly StoryPluginAction[];
}

function storyPluginSlot(action: StoryPluginAction): PluginMessageActionSlot {
  return {
    id: action.key.replace(/\W/gu, "-"),
    title: action.label,
    icon: action.icon,
    experimental_surfaces: ["thread-view", "embedded-chat"],
    experimental_placement: "inline",
    run: action.onSelect,
    pluginId: "story",
    generation: 0,
  };
}

export function useStoryMessageActions({
  role,
  text,
  composerHost,
  onEdit,
  canFork = false,
  pluginActions = [],
}: StoryMessageActionsArgs): readonly ThreadTimelineMessageAction[] {
  const bind = useBindPluginActionContext();
  const host = useAppNavigationHost();
  const slots = [
    ...EMPTY_PLUGIN_SLOT_SNAPSHOT.messageActions,
    ...pluginActions.map(storyPluginSlot),
  ];
  const providers = storyProviders(canFork);
  return buildMessageActions({
    slots,
    data: new Map(
      slots
        .filter((slot) => slot.experimental_useData !== undefined)
        .map((slot) => [messageActionSlotKey(slot), { data: providers }]),
    ),
    thread: STORY_THREAD,
    target: {
      message: {
        id: "msg_story",
        threadId: STORY_THREAD_ID,
        role,
        text,
        sourceSeqEnd: 1,
        experimental_messageSeq: 1,
        experimental_settled: true,
        experimental_attachments: [],
        experimental_imageUrls: [],
      },
      requestEdit: onEdit ?? null,
    },
    composerHost: composerHost ?? null,
    actionContext: (pluginId) => bind(pluginId, () => host),
  });
}

type ConversationMessageContentProps = ComponentProps<
  typeof ConversationMessageContent
>;

type StoryConversationMessageProps = ConversationMessageContentProps &
  Omit<StoryMessageActionsArgs, "role" | "text">;

export function StoryConversationMessage({
  composerHost,
  onEdit,
  canFork,
  pluginActions,
  ...props
}: StoryConversationMessageProps) {
  const actions = useStoryMessageActions({
    role: props.role,
    text: props.text,
    ...(composerHost === undefined ? {} : { composerHost }),
    ...(onEdit === undefined ? {} : { onEdit }),
    ...(canFork === undefined ? {} : { canFork }),
    ...(pluginActions === undefined ? {} : { pluginActions }),
  });
  return <ConversationMessageContent {...props} actions={actions} />;
}
