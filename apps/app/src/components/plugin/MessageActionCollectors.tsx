import { useLayoutEffect, type ComponentType } from "react";
import { PluginSlotMount } from "@/components/plugin/PluginSlotMount";
import {
  dropMessageActionData,
  messageActionSlotKey,
  publishMessageActionData,
} from "@/lib/message-action-data-store";
import {
  usePluginSlotKind,
  type PluginMessageActionSlot,
} from "@/lib/plugin-slots";

type UseData = () => unknown;

const collectors = new WeakMap<PluginMessageActionSlot, ComponentType>();

function collectorFor(
  slot: PluginMessageActionSlot,
  useData: UseData,
): ComponentType {
  const existing = collectors.get(slot);
  if (existing !== undefined) return existing;
  const key = messageActionSlotKey(slot);
  function MessageActionDataCollector() {
    const data = useData();
    useLayoutEffect(() => publishMessageActionData(key, data), [data]);
    useLayoutEffect(() => () => dropMessageActionData(key), []);
    return null;
  }
  collectors.set(slot, MessageActionDataCollector);
  return MessageActionDataCollector;
}

export function MessageActionCollectors() {
  const slots = usePluginSlotKind("messageActions");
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
        <Collector />
      </PluginSlotMount>
    );
  });
}
