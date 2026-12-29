import { useMemo } from "react";
import { savedPluginId, THREAD_PAGE_PLUGIN_ID } from "@bb/domain";
import {
  experimental_THREAD_INFO_ROW_GROUPS as ROW_GROUPS,
  type ExperimentalThreadInfoEnvironmentRowId,
  type ExperimentalThreadInfoEnvironmentRowsProps,
  type ExperimentalThreadInfoProps,
} from "@get-bb/plugin-sdk";
import { PluginSlotMount } from "@/components/plugin/PluginSlotMount";
import { compareGroupedPlacement } from "@/lib/grouped-placement";
import { usePluginSlotKind, type PluginSlotSnapshot } from "@/lib/plugin-slots";
import { PLUGIN_SLOT_REVEAL, useOrderedReveal } from "@/lib/lazy-parts";
import { InfoSectionCollapseIdContext } from "./useInfoSectionCollapse";

const PENDING_ENTRY = <span data-thread-info-pending="" hidden />;

type ThreadInfoRegistration =
  | PluginSlotSnapshot["threadInfoRows"][number]
  | PluginSlotSnapshot["threadInfoSections"][number];

type RowPart = "before" | "environment" | "after";

const NO_OMITTED_ROWS: readonly ExperimentalThreadInfoEnvironmentRowId[] = [];

function isOmitted(
  entry: ThreadInfoRegistration,
  omitRows: readonly ExperimentalThreadInfoEnvironmentRowId[],
): boolean {
  return (
    entry.pluginId === THREAD_PAGE_PLUGIN_ID &&
    omitRows.some((id) => id === entry.id)
  );
}

const ENVIRONMENT_ROW_GROUPS: ReadonlySet<string> = new Set([
  ROW_GROUPS.environment,
  ROW_GROUPS.pullRequest,
  ROW_GROUPS.git,
]);

function rowPart(group: string): RowPart {
  if (ENVIRONMENT_ROW_GROUPS.has(group)) return "environment";
  return group < ROW_GROUPS.environment ? "before" : "after";
}

function useRevealedThreadInfoEntries<Entry extends ThreadInfoRegistration>(
  registrations: readonly Entry[],
): { entries: readonly Entry[]; pending: boolean } {
  const sorted = registrations
    .map((entry, index) => ({ entry, index }))
    .sort((left, right) =>
      compareGroupedPlacement(left.entry, left.index, right.entry, right.index),
    )
    .map(({ entry }) => entry);
  const entries = useOrderedReveal(sorted, PLUGIN_SLOT_REVEAL);
  return { entries, pending: entries.length < sorted.length };
}

function ThreadInfoRowPart({
  part,
  omitRows = NO_OMITTED_ROWS,
  ...props
}: ExperimentalThreadInfoEnvironmentRowsProps & { part: RowPart }) {
  const registrations = usePluginSlotKind("threadInfoRows");
  const inPart = useMemo(
    () =>
      registrations.filter(
        (entry) => rowPart(entry.group) === part && !isOmitted(entry, omitRows),
      ),
    [omitRows, part, registrations],
  );
  const { entries, pending } = useRevealedThreadInfoEntries(inPart);
  const instanceId =
    part === "environment" && props.environment !== null
      ? `${props.threadId}/${props.environment.id}`
      : props.threadId;
  return (
    <>
      {entries.map(({ pluginId, id, generation, component: Component }) => (
        <PluginSlotMount
          key={`${pluginId}/${id}/${generation}/${instanceId}`}
          pluginId={pluginId}
          slotKind="threadInfoRow"
          slotId={id}
          instanceId={instanceId}
          crashFallback={null}
        >
          <Component {...props} />
        </PluginSlotMount>
      ))}
      {pending ? PENDING_ENTRY : null}
    </>
  );
}

export function ThreadInfoEnvironmentRows(
  props: ExperimentalThreadInfoEnvironmentRowsProps,
) {
  return <ThreadInfoRowPart {...props} part="environment" />;
}

export function ThreadInfoRows(props: ExperimentalThreadInfoProps) {
  return (
    <>
      <ThreadInfoRowPart {...props} part="before" />
      <ThreadInfoEnvironmentRows {...props} />
      <ThreadInfoRowPart {...props} part="after" />
    </>
  );
}

export function ThreadInfoSections(props: ExperimentalThreadInfoProps) {
  const { entries, pending } = useRevealedThreadInfoEntries(
    usePluginSlotKind("threadInfoSections"),
  );
  return (
    <>
      {entries.map(({ pluginId, id, generation, component: Component }) => (
        <InfoSectionCollapseIdContext.Provider
          key={`${pluginId}/${id}/${generation}/${props.threadId}`}
          value={`${savedPluginId(pluginId)}/${id}`}
        >
          <PluginSlotMount
            pluginId={pluginId}
            slotKind="threadInfoSection"
            slotId={id}
            instanceId={props.threadId}
            crashFallback={null}
          >
            <Component {...props} />
          </PluginSlotMount>
        </InfoSectionCollapseIdContext.Provider>
      ))}
      {pending ? PENDING_ENTRY : null}
    </>
  );
}
