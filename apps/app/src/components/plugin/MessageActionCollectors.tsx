import { useLayoutEffect, type ComponentType } from "react";
import type { ExperimentalMessageActionDataInput } from "@get-bb/plugin-sdk";
import { PluginSlotMount } from "@/components/plugin/PluginSlotMount";
import { messageActionSlotKey } from "@/lib/plugin-message-actions";
import type { PluginMessageActionSlot } from "@/lib/plugin-slots";

export type MessageActionDataSink = (
  key: string,
  collected: { data: unknown } | null,
) => void;

interface CollectorProps {
  threadId: string;
  sink: MessageActionDataSink;
}
type UseData = (input: ExperimentalMessageActionDataInput) => unknown;

const collectors = new WeakMap<
  PluginMessageActionSlot,
  ComponentType<CollectorProps>
>();

function collectorFor(
  slot: PluginMessageActionSlot,
  useData: UseData,
): ComponentType<CollectorProps> {
  const existing = collectors.get(slot);
  if (existing !== undefined) return existing;
  const key = messageActionSlotKey(slot);
  function MessageActionDataCollector({ threadId, sink }: CollectorProps) {
    const data = useData({ threadId });
    useLayoutEffect(() => sink(key, { data }), [data, sink]);
    useLayoutEffect(() => () => sink(key, null), [sink]);
    return null;
  }
  collectors.set(slot, MessageActionDataCollector);
  return MessageActionDataCollector;
}

export function MessageActionCollectors({
  slots,
  threadId,
  sink,
}: {
  slots: readonly PluginMessageActionSlot[];
  threadId: string;
  sink: MessageActionDataSink;
}) {
  return slots.map((slot) => {
    const useData = slot.experimental_useData;
    if (useData === undefined) return null;
    const Collector = collectorFor(slot, useData);
    return (
      <PluginSlotMount
        key={messageActionSlotKey(slot)}
        pluginId={slot.pluginId}
        slotKind="messageAction"
        slotId={slot.id}
        instanceId={`useData:${threadId}`}
        crashFallback={null}
        wrapRoot={false}
      >
        <Collector threadId={threadId} sink={sink} />
      </PluginSlotMount>
    );
  });
}
