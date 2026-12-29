import { useMemo, useState } from "react";
import { THREAD_PAGE_PLUGIN_ID } from "@bb/domain";
import type { ExperimentalThreadRailProps } from "@get-bb/plugin-sdk";
import { useAtomValue } from "jotai";
import { useMeasuredValue } from "@bb/shared-ui/hooks/use-measured-value";
import { cn } from "@bb/shared-ui/lib/utils";
import { PluginSlotMount } from "@/components/plugin/PluginSlotMount";
import { compareGroupedPlacement } from "@/lib/grouped-placement";
import { useOrderedReveal } from "@/lib/lazy-parts";
import {
  REPLACEMENT_RULE,
  useExclusiveResolution,
  type ExclusiveResolution,
} from "@/lib/plugin-replacement-preference";
import {
  threadRailOutlineProviderAtom,
  useInstalledThreadRailOutlines,
} from "@/components/plugin/thread-rail-outline-pick";
import {
  usePluginSlotKind,
  type PluginThreadRailOutlineSlot,
  type PluginThreadRailSlot,
} from "@/lib/plugin-slots";

export const THREAD_RAIL_MIN_VISIBLE_WIDTH_PX = 56 * 16;

function contentInlineSize(element: HTMLElement): number {
  const style = window.getComputedStyle(element);
  return (
    element.clientWidth -
    (Number.parseFloat(style.paddingLeft) || 0) -
    (Number.parseFloat(style.paddingRight) || 0)
  );
}

function readRailVisible(host: HTMLElement): boolean {
  return contentInlineSize(host) >= THREAD_RAIL_MIN_VISIBLE_WIDTH_PX;
}

function useThreadRailVisible(rootElement: HTMLElement | null): boolean {
  const host =
    rootElement?.closest<HTMLElement>("[data-scroll-overlay]") ?? null;
  const visible = useMeasuredValue(host, readRailVisible, false);
  return typeof ResizeObserver === "undefined" || (host !== null && visible);
}

function sortRailItems(
  slots: readonly PluginThreadRailSlot[],
): PluginThreadRailSlot[] {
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

function useBuiltInThreadRailOutline(): PluginThreadRailOutlineSlot | null {
  return (
    usePluginSlotKind("threadRailOutlines").find(
      ({ pluginId }) => pluginId === THREAD_PAGE_PLUGIN_ID,
    ) ?? null
  );
}

export function usePluginThreadRailOutline(): ExclusiveResolution<PluginThreadRailOutlineSlot> {
  return useExclusiveResolution(
    useInstalledThreadRailOutlines(),
    useAtomValue(threadRailOutlineProviderAtom),
    REPLACEMENT_RULE,
  );
}

function useThreadRailOutline(
  builtIn: PluginThreadRailOutlineSlot | null,
): PluginThreadRailOutlineSlot | null {
  const resolution = usePluginThreadRailOutline();
  switch (resolution.kind) {
    case "plugin":
      return resolution.registration;
    case "builtin":
      return builtIn;
    case "loading":
    case "contested":
      return null;
  }
}

function BuiltInThreadRailOutline({
  slot,
  ...props
}: ExperimentalThreadRailProps & { slot: PluginThreadRailOutlineSlot }) {
  const { pluginId, id, component: Component } = slot;
  return (
    <PluginSlotMount
      pluginId={pluginId}
      slotKind="threadRailOutline"
      slotId={id}
      instanceId={props.threadId}
      crashFallback={null}
    >
      <Component {...props} />
    </PluginSlotMount>
  );
}

type RailEntry =
  | { kind: "outline"; slot: PluginThreadRailOutlineSlot }
  | { kind: "item"; slot: PluginThreadRailSlot };

const ORDERED_RAIL_ENTRIES = {
  key: (entry: RailEntry) =>
    `${entry.kind}/${entry.slot.pluginId}/${entry.slot.id}/${entry.slot.generation}`,
  parts: (entry: RailEntry) => [entry.slot.component],
};

interface PluginThreadRailProps {
  threadId: string;
  projectId: string;
  environmentId: string | null;
}

export function PluginThreadRail({
  threadId,
  projectId,
  environmentId,
}: PluginThreadRailProps) {
  const [rootElement, setRootElement] = useState<HTMLElement | null>(null);
  const visible = useThreadRailVisible(rootElement);
  const builtInOutline = useBuiltInThreadRailOutline();
  const outline = useThreadRailOutline(builtInOutline);
  const items = usePluginSlotKind("threadRails");
  const entries = useOrderedReveal<RailEntry>(
    [
      ...(outline === null
        ? []
        : [{ kind: "outline" as const, slot: outline }]),
      ...sortRailItems(items).map((slot) => ({ kind: "item" as const, slot })),
    ],
    ORDERED_RAIL_ENTRIES,
  );
  const props = useMemo<ExperimentalThreadRailProps>(
    () => ({
      threadId,
      projectId,
      environment: environmentId === null ? null : { id: environmentId },
      visible,
    }),
    [environmentId, projectId, threadId, visible],
  );
  return (
    <div
      ref={setRootElement}
      data-thread-rail=""
      className={cn(
        "pointer-events-auto my-auto flex flex-col items-end gap-2",
        !visible && "hidden",
      )}
      inert={!visible}
    >
      {entries.map((entry) =>
        entry.kind === "outline" ? (
          <PluginSlotMount
            key={`${entry.slot.pluginId}/${entry.slot.id}/${entry.slot.generation}/${threadId}`}
            pluginId={entry.slot.pluginId}
            slotKind="threadRailOutline"
            slotId={entry.slot.id}
            instanceId={threadId}
            crashFallback={
              builtInOutline === null ||
              entry.slot === builtInOutline ? null : (
                <BuiltInThreadRailOutline slot={builtInOutline} {...props} />
              )
            }
          >
            <entry.slot.component {...props} />
          </PluginSlotMount>
        ) : (
          <PluginSlotMount
            key={`${entry.slot.pluginId}/${entry.slot.id}/${entry.slot.generation}/${threadId}`}
            pluginId={entry.slot.pluginId}
            slotKind="threadRail"
            slotId={entry.slot.id}
            instanceId={threadId}
            crashFallback={null}
          >
            <entry.slot.component {...props} />
          </PluginSlotMount>
        ),
      )}
    </div>
  );
}
