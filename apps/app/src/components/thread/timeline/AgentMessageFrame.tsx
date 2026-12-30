import { createContext, Suspense, useContext, type ReactNode } from "react";
import type { ThreadTimelineViewRow } from "@bb/thread-view";
import type { AgentMessageProps, AgentMessageSummary } from "@get-bb/plugin/ui";
import type { PluginProviderIconSlot } from "@/lib/plugin-slots";
import type { MessageActions } from "@/lib/plugin-message-actions";
import { PluginSlotMount } from "@/components/plugin/PluginSlotMount";
import { MessageActionBar } from "./MessageActionBar.js";
import { InlineTimeContext } from "./MessageMetadata.js";

type Frame = Omit<AgentMessageProps, "content" | "actions"> & {
  slot: PluginProviderIconSlot;
};
export const AgentMessageContext = createContext<Frame | null>(null);

export function summary(
  row: Extract<ThreadTimelineViewRow, { kind: "conversation" }>,
): AgentMessageSummary {
  return { id: row.id, role: row.role, createdAt: row.startedAt };
}

export function nearbyMessage(
  items: readonly (
    | { kind: "row"; row: ThreadTimelineViewRow }
    | { kind: "unread-divider" }
  )[],
  index: number,
  direction: 1 | -1,
) {
  for (let i = index + direction; i >= 0 && i < items.length; i += direction) {
    const item = items[i];
    if (item?.kind !== "row" || item.row.kind !== "conversation") continue;
    return item.row.role === "assistant" || item.row.initiator === "user"
      ? item.row
      : undefined;
  }
  return undefined;
}

export function AgentMessageFrame({
  content,
  actions,
  metadata,
  children,
}: {
  content: ReactNode;
  actions: MessageActions;
  metadata: ReactNode;
  children: ReactNode;
}) {
  const frame = useContext(AgentMessageContext);
  if (!frame?.slot.message) return children;
  const { slot, ...props } = frame;
  const Message = frame.slot.message;
  const { message, threadId } = props;
  return (
    <PluginSlotMount
      pluginId={slot.pluginId}
      slotKind="agentPresentation"
      slotId={slot.providerId}
      instanceId={threadId + ":" + message.id}
      crashResetKey={String(slot.generation)}
      crashFallback={children}
    >
      <Suspense fallback={children}>
        <div
          className="group/message w-full min-w-0 text-sm leading-relaxed"
          data-message-column={message.role === "assistant" ? "assistant" : ""}
        >
          <Message
            {...props}
            content={content}
            actions={
              <MessageActionBar
                timestamp={message.createdAt}
                alignment={message.role === "assistant" ? "start" : "end"}
                actions={actions}
                menuOnly
                mobileActionDisplay="overflow"
              />
            }
          />
          <InlineTimeContext.Provider value={false}>
            {metadata}
          </InlineTimeContext.Provider>
        </div>
      </Suspense>
    </PluginSlotMount>
  );
}
