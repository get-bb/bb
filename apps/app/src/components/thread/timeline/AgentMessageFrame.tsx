import { createContext, useContext, Suspense, type ReactNode } from "react";
import type { ThreadTimelineViewRow } from "@bb/thread-view";
import type { AgentMessageProps, AgentMessageSummary } from "@get-bb/plugin/ui";
import type { PluginProviderIconSlot } from "@/lib/plugin-slots";
import { InlineTimeContext } from "./MessageMetadata.js";
import { PluginSlotMount } from "@/components/plugin/PluginSlotMount";

type Frame = Omit<AgentMessageProps, "content" | "actions" | "Original"> & {
  slot: PluginProviderIconSlot;
};
export const AgentMessageContext = createContext<Frame | null>(null);
type NativeMessage = (body?: ReactNode) => ReactNode;
const NativeContext = createContext<NativeMessage | null>(null);
function Original({ children }: { children?: ReactNode }) {
  const render = useContext(NativeContext);
  return render?.(children) ?? null;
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
  children: NativeMessage;
}) {
  const Message = slot.message;
  const native = children();
  if (!Message) return native;
  const { message, threadId } = props;
  const renderer = (
    <Message
      {...props}
      Original={Original}
      content={content}
      actions={
        <InlineTimeContext.Provider value={false}>
          {actions}
        </InlineTimeContext.Provider>
      }
    />
  );
  return (
    <PluginSlotMount
      pluginId={slot.pluginId}
      slotKind="agentPresentation"
      slotId={slot.providerId}
      instanceId={threadId + ":" + message.id}
      crashResetKey={String(slot.generation)}
      crashFallback={native}
    >
      <Suspense fallback={native}>
        <NativeContext.Provider value={children}>
          {renderer}
        </NativeContext.Provider>
      </Suspense>
    </PluginSlotMount>
  );
}
