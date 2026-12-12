import { useMemo } from "react";
import type {
  TimelineTransform,
  TimelineTransformErrorHandler,
} from "@bb/thread-view";
import coreTimelineFolding from "@/core-contributions/timeline-folding";
import { collectCoreContributionSlots } from "@/lib/core-contributions";
import { usePluginSlotKind } from "@/lib/plugin-slots";
import {
  isPluginSlotCrashed,
  markPluginSlotCrashed,
} from "@/components/plugin/PluginSlotMount";

const SLOT_KIND = "timelineTransform";

export const CORE_TIMELINE_TRANSFORMS: readonly TimelineTransform[] =
  collectCoreContributionSlots(coreTimelineFolding, "timelineTransforms");

const guardedTransforms = new WeakMap<TimelineTransform, TimelineTransform>();

function guardCrashes(slot: TimelineTransform): TimelineTransform {
  const cached = guardedTransforms.get(slot);
  if (cached !== undefined) return cached;
  const guarded: TimelineTransform = {
    pluginId: slot.pluginId,
    id: slot.id,
    transform: (context) =>
      isPluginSlotCrashed(slot.pluginId, SLOT_KIND, slot.id)
        ? undefined
        : slot.transform(context),
  };
  guardedTransforms.set(slot, guarded);
  return guarded;
}

export function useTimelineTransforms(): readonly TimelineTransform[] {
  const pluginSlots = usePluginSlotKind("timelineTransforms");
  return useMemo(
    () => [...CORE_TIMELINE_TRANSFORMS, ...pluginSlots].map(guardCrashes),
    [pluginSlots],
  );
}

export const reportTimelineTransformError: TimelineTransformErrorHandler = (
  transform,
  error,
) => {
  markPluginSlotCrashed(transform.pluginId, SLOT_KIND, transform.id, error);
};
