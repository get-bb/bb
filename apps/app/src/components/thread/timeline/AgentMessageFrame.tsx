import { createContext, useContext, Suspense, type ReactNode } from "react";
import type { ThreadTimelineViewRow } from "@bb/thread-view";
import type { AgentMessageProps, AgentMessageSummary } from "@get-bb/plugin/ui";
import type { PluginProviderIconSlot } from "@/lib/plugin-slots";
import { InlineTimeContext } from "./MessageMetadata.js";
import { PluginSlotMount } from "@/components/plugin/PluginSlotMount";

type Frame = Omit<AgentMessageProps, "content" | "actions"> & {
  slot: PluginProviderIconSlot;
};
export const AgentMessageContext = createContext<
  (Frame & { messageSeq: number }) | null
>(null);
export function ImportedMessageContent({ children }: { children: ReactNode }) {
  const frame = useContext(AgentMessageContext);
  const Content = frame?.slot.importedContent;
  if (!frame || !Content || frame.message.role !== "user") return children;
  const { threadId, slot, messageSeq } = frame;
  return (
    <PluginSlotMount
      pluginId={slot.pluginId}
      slotKind="agentPresentation"
      slotId={slot.providerId}
      instanceId={threadId + ":import:" + messageSeq}
      crashResetKey={String(slot.generation)}
      crashFallback={children}
    >
      <Suspense fallback={children}>
        <Content threadId={threadId} messageSeq={messageSeq}>
          {children}
        </Content>
      </Suspense>
    </PluginSlotMount>
  );
}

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
  frame: { slot, ...props },
  content,
  actions,
  children,
}: {
  frame: Frame;
  content: ReactNode;
  actions: ReactNode;
  children: ReactNode;
}) {
  const Message = slot.message;
  if (!Message) return children;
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
          className="w-full min-w-0 text-sm leading-relaxed"
          data-message-column="assistant"
        >
          <div className="group/message contents">
            <Message
              {...props}
              content={content}
              actions={
                <InlineTimeContext.Provider value={false}>
                  {actions}
                </InlineTimeContext.Provider>
              }
            />
          </div>
        </div>
      </Suspense>
    </PluginSlotMount>
  );
}
