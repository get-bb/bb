import { useLayoutEffect, type ComponentType } from "react";
import type { ExperimentalMessageActionDataInput } from "@get-bb/plugin-sdk";
import { PluginSlotMount } from "@/components/plugin/PluginSlotMount";
import {
  dropMessageActionData,
  messageActionSlotKey,
  publishMessageActionData,
  useMessageActionThreadIds,
} from "@/lib/message-action-data-store";
import {
  usePluginSlotKind,
  type PluginMessageActionSlot,
} from "@/lib/plugin-slots";

type CollectorProps = { threadIds: readonly string[] };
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
  function MessageActionDataCollector({ threadIds }: CollectorProps) {
    const data = useData({ threadIds });
    useLayoutEffect(() => publishMessageActionData(key, data), [data]);
    useLayoutEffect(() => () => dropMessageActionData(key), []);
    return null;
  }
  collectors.set(slot, MessageActionDataCollector);
  return MessageActionDataCollector;
}

export function MessageActionCollectors() {
  const threadIds = useMessageActionThreadIds();
  const slots = usePluginSlotKind("messageActions");
  if (threadIds.length === 0) return null;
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
        instanceId="useData"
        crashFallback={null}
        wrapRoot={false}
      >
        <Collector threadIds={threadIds} />
      </PluginSlotMount>
    );
  });
}
