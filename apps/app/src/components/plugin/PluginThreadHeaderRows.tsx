import { useEffect, useMemo, useRef, useState } from "react";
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
  const settled = usePluginFrontendsSettledOnce();
  return (
    <HeaderRows
      key={threadId}
      threadId={threadId}
      ready={settled && rows.length === threadHeaderRows.length}
      rows={rows}
      props={props}
    />
  );
}

const ROW_SETTLE_TIMEOUT_MS = 45_000;

function HeaderRows({
  threadId,
  ready,
  rows,
  props,
}: {
  threadId: string;
  ready: boolean;
  rows: readonly PluginThreadHeaderRowSlot[];
  props: ExperimentalThreadHeaderRowProps;
}) {
  const content = useRef<HTMLDivElement>(null);
  const [reservedHeight, setReservedHeight] = useState(() =>
    ready || typeof window === "undefined"
      ? null
      : threadHeaderHeights.read(
          threadHeaderHeights.key(threadId, ...pluginLayoutScope()),
        ),
  );
  const hasRows = rows.length > 0;
  useEffect(() => {
    if (!ready) return;
    const element = content.current;
    const initialKey = threadHeaderHeights.key(
      threadId,
      ...pluginLayoutScope(),
    );
    if (!hasRows || !element) {
      threadHeaderHeights.remove(initialKey);
      setReservedHeight(null);
      return;
    }
    let lastKey = initialKey;
    let lastHeight = threadHeaderHeights.read(initialKey);
    let pendingHeight = 0;
    let awaitingRows = true;
    let timer: number | undefined;
    function publish(key: string, height: number) {
      awaitingRows = false;
      window.clearTimeout(timer);
      timer = undefined;
      setReservedHeight(null);
      if (key === lastKey && height === lastHeight) return;
      lastKey = key;
      lastHeight = height;
      if (height) threadHeaderHeights.write(key, height);
      else threadHeaderHeights.remove(key);
    }
    const stop = observeSharedResize(element, {
      read: () => element.getBoundingClientRect(),
      write: ({ width, height }) => {
        if (!width) return;
        const key = threadHeaderHeights.key(threadId, ...pluginLayoutScope());
        if (
          (awaitingRows || !height) &&
          key === lastKey &&
          lastHeight !== null &&
          height < lastHeight
        ) {
          pendingHeight = height;
          if (timer === undefined)
            timer = window.setTimeout(() => {
              publish(key, pendingHeight);
            }, ROW_SETTLE_TIMEOUT_MS);
          return;
        }
        publish(key, height);
      },
    });
    return () => {
      stop();
      window.clearTimeout(timer);
    };
  }, [ready, threadId, hasRows]);
  if (!hasRows && (ready || reservedHeight === null)) return null;
  return (
    <div
      style={
        reservedHeight === null ? undefined : { minHeight: reservedHeight }
      }
      data-thread-header-rows=""
      className="w-full min-w-0 shrink-0"
    >
      <div ref={content} className="flex w-full min-w-0 flex-col">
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
    </div>
  );
}
