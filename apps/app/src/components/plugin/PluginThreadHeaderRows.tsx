import { useEffect, useMemo, useRef } from "react";
import { observeSharedResize } from "@bb/shared-ui/lib/shared-resize-observer";
import { usePluginFrontendsSettledOnce } from "@/lib/plugin-frontend-boot-state";
import { pluginLayoutScope, threadHeaderHeights } from "@/lib/plugin-layout";
import { PLUGIN_SLOT_REVEAL, useOrderedReveal } from "@/lib/lazy-parts";
import type { ExperimentalThreadHeaderRowProps } from "@get-bb/plugin-sdk";
import { PluginSlotMount } from "@/components/plugin/PluginSlotMount";
import { compareGroupedPlacement } from "@/lib/grouped-placement";
import {
  usePluginSlotKind,
  type PluginThreadHeaderRowSlot,
} from "@/lib/plugin-slots";

function sortThreadHeaderRows(
  slots: readonly PluginThreadHeaderRowSlot[],
): PluginThreadHeaderRowSlot[] {
  return slots
    .map((slot, index) => ({ slot, index }))
    .sort((left, right) =>
      compareGroupedPlacement(
        { group: "", order: left.slot.order },
        left.index,
        { group: "", order: right.slot.order },
        right.index,
      ),
    )
    .map(({ slot }) => slot);
}

interface PluginThreadHeaderRowsProps {
  threadId: string;
  projectId: string;
  environmentId: string | null;
}

export function PluginThreadHeaderRows({
  threadId,
  projectId,
  environmentId,
}: PluginThreadHeaderRowsProps) {
  const threadHeaderRows = usePluginSlotKind("threadHeaderRows");
  const props = useMemo<ExperimentalThreadHeaderRowProps>(
    () => ({
      threadId,
      projectId,
      environment: environmentId === null ? null : { id: environmentId },
    }),
    [environmentId, projectId, threadId],
  );
  const rows = useOrderedReveal(
    sortThreadHeaderRows(threadHeaderRows),
    PLUGIN_SLOT_REVEAL,
  );
  const container = useRef<HTMLDivElement>(null);
  const settled = usePluginFrontendsSettledOnce();
  const ready = settled && rows.length === threadHeaderRows.length;
  const reservedHeight = useMemo(() => {
    if (ready || typeof window === "undefined") return null;
    return threadHeaderHeights.read(
      threadHeaderHeights.key(threadId, ...pluginLayoutScope()),
    );
  }, [ready, threadId]);
  const hasRows = rows.length > 0;
  useEffect(() => {
    if (!ready) return;
    const element = container.current;
    if (!hasRows || !element) {
      threadHeaderHeights.remove(
        threadHeaderHeights.key(threadId, ...pluginLayoutScope()),
      );
      return;
    }
    return observeSharedResize(element, {
      read: () => element.getBoundingClientRect(),
      write: ({ width, height }) => {
        if (!width) return;
        const key = threadHeaderHeights.key(threadId, ...pluginLayoutScope());
        if (height) threadHeaderHeights.write(key, height);
        else threadHeaderHeights.remove(key);
      },
    });
  }, [ready, threadId, hasRows]);
  if (!hasRows && reservedHeight === null) return null;
  return (
    <div
      ref={container}
      style={
        reservedHeight === null ? undefined : { minHeight: reservedHeight }
      }
      data-thread-header-rows=""
      className="flex w-full min-w-0 shrink-0 flex-col"
    >
      {rows.map(({ pluginId, id, generation, component: Component }) => (
        <PluginSlotMount
          key={`${pluginId}/${id}/${generation}/${threadId}`}
          pluginId={pluginId}
          slotKind="threadHeaderRow"
          slotId={id}
          instanceId={threadId}
          crashFallback={null}
        >
          <Component {...props} />
        </PluginSlotMount>
      ))}
    </div>
  );
}
