import { createContext, useContext, useMemo, type ReactNode } from "react";
import type {
  ExperimentalPluginActionContext,
  ExperimentalReference,
  ExperimentalReferenceAction,
  ExperimentalReferenceActionSurface,
} from "@get-bb/plugin-sdk";
import coreReferenceActions from "@/core-contributions/reference-actions";
import { useThreadTimelineNavigation } from "@/components/thread/timeline/ThreadTimelineNavigationContext";
import {
  MarkdownLinkActionsContext,
  type MarkdownLinkActionGroups,
  type MarkdownLinkActionItem,
  type MarkdownLinkActionLink,
} from "@/components/ui/markdown-link-routing";
import { collectCoreContributionSlots } from "./core-contributions";
import { rewriteLocalhostLinkForCurrentPage } from "./localhost-link-rewrite-preference";
import { useSurfacePluginActionContext } from "./plugin-action-context-provider";
import {
  usePluginSlotKind,
  type PluginReferenceActionSlot,
} from "./plugin-slots";
import type { ThreadFileReference } from "./thread-local-file-links";

export const CORE_REFERENCE_ACTION_SLOTS: readonly PluginReferenceActionSlot[] =
  collectCoreContributionSlots(coreReferenceActions, "referenceActions");

export type ReferenceActionGroups = MarkdownLinkActionGroups;

interface ReferenceActionTarget {
  reference: ExperimentalReference;
  surface: ExperimentalReferenceActionSurface;
  threadId: string;
  messageId: string | null;
  label: string | null;
}

type ReferenceActionPhase = "item" | "run";

const reportedItemFailures = new WeakSet<PluginReferenceActionSlot>();

function reportReferenceActionFailure(
  slot: PluginReferenceActionSlot,
  phase: ReferenceActionPhase,
  detail: unknown,
): void {
  if (phase === "item") {
    if (reportedItemFailures.has(slot)) return;
    reportedItemFailures.add(slot);
  }
  console.warn(
    `[plugin:${slot.pluginId}] referenceAction "${slot.id}" ${
      phase === "run" ? "failed" : "item failed"
    }: ${detail instanceof Error ? detail.message : String(detail)}`,
  );
}

function isReferenceAction(
  value: unknown,
): value is ExperimentalReferenceAction {
  if (typeof value !== "object" || value === null) return false;
  return (
    "label" in value &&
    typeof value.label === "string" &&
    value.label.length > 0 &&
    "run" in value &&
    typeof value.run === "function"
  );
}

function runReferenceAction(
  slot: PluginReferenceActionSlot,
  action: ExperimentalReferenceAction,
): void {
  try {
    void Promise.resolve(action.run()).catch((error: unknown) => {
      reportReferenceActionFailure(slot, "run", error);
    });
  } catch (error) {
    reportReferenceActionFailure(slot, "run", error);
  }
}

interface SortableItem {
  item: MarkdownLinkActionItem;
  group: string | null;
  order: number;
}

function compareItems(left: SortableItem, right: SortableItem): number {
  if (left.group !== right.group) {
    if (left.group === null) return 1;
    if (right.group === null) return -1;
    return left.group < right.group ? -1 : 1;
  }
  return left.order === right.order ? 0 : left.order - right.order;
}

export function resolveReferenceActions({
  slots,
  target,
  actionContext,
}: {
  slots: readonly PluginReferenceActionSlot[];
  target: ReferenceActionTarget;
  actionContext: (pluginId: string) => ExperimentalPluginActionContext;
}): ReferenceActionGroups {
  const items: SortableItem[] = [];
  for (const slot of slots) {
    let action: unknown;
    try {
      action = slot.item({ ...actionContext(slot.pluginId), ...target });
    } catch (error) {
      reportReferenceActionFailure(slot, "item", error);
      continue;
    }
    if (action === null) continue;
    if (!isReferenceAction(action)) {
      reportReferenceActionFailure(
        slot,
        "item",
        "expected null or { label, run }",
      );
      continue;
    }
    items.push({
      item: {
        key: `${slot.pluginId}:${slot.id}`,
        label: action.label,
        icon: action.icon ?? slot.icon ?? null,
        disabled: action.disabled === true,
        run: () => runReferenceAction(slot, action),
      },
      group: slot.group ?? null,
      order: slot.order ?? Number.POSITIVE_INFINITY,
    });
  }
  items.sort(compareItems);
  const groups: MarkdownLinkActionItem[][] = [];
  let currentGroup: string | null = null;
  for (const { item, group } of items) {
    const last = groups.at(-1);
    if (last === undefined || group !== currentGroup) {
      groups.push([item]);
      currentGroup = group;
    } else {
      last.push(item);
    }
  }
  return groups;
}

export function toExperimentalReference(
  file: ThreadFileReference,
): ExperimentalReference {
  return {
    kind: "file",
    hostId: file.hostId,
    path: file.path,
    ...(file.lineRange === null
      ? {}
      : {
          lineRange: {
            startLine: file.lineRange.startLineNumber,
            endLine: file.lineRange.endLineNumber,
          },
        }),
  };
}

type ReferenceActionsResolver = (
  target: Omit<ReferenceActionTarget, "threadId">,
) => ReferenceActionGroups;

const ReferenceActionsContext = createContext<ReferenceActionsResolver | null>(
  null,
);

export function ReferenceActionsProvider({
  threadId,
  children,
}: {
  threadId: string;
  children: ReactNode;
}) {
  const pluginSlots = usePluginSlotKind("referenceActions");
  const surfaceActionContext = useSurfacePluginActionContext();
  const resolve = useMemo<ReferenceActionsResolver>(() => {
    const slots = [...CORE_REFERENCE_ACTION_SLOTS, ...pluginSlots];
    const actionContext = (
      pluginId: string,
    ): ExperimentalPluginActionContext => {
      const context = surfaceActionContext(pluginId);
      return {
        ...context,
        navigate: {
          ...context.navigate,
          openUrl: (url) =>
            context.navigate.openUrl(rewriteLocalhostLinkForCurrentPage(url)),
        },
      };
    };
    return (target) =>
      resolveReferenceActions({
        slots,
        target: { ...target, threadId },
        actionContext,
      });
  }, [pluginSlots, surfaceActionContext, threadId]);
  return (
    <ReferenceActionsContext.Provider value={resolve}>
      {children}
    </ReferenceActionsContext.Provider>
  );
}

export function useFilePreviewReferenceActions(
  file: ThreadFileReference | null,
): ReferenceActionGroups {
  const resolve = useContext(ReferenceActionsContext);
  return useMemo(
    () =>
      resolve === null || file === null
        ? []
        : resolve({
            reference: toExperimentalReference(file),
            surface: "file-preview",
            messageId: null,
            label: null,
          }),
    [file, resolve],
  );
}

export function ChatLinkReferenceActions({
  messageId,
  children,
}: {
  messageId: string | null;
  children: ReactNode;
}) {
  const resolve = useContext(ReferenceActionsContext);
  const resolveLocalFileReference =
    useThreadTimelineNavigation()?.resolveLocalFileReference;
  const resolveLink = useMemo(() => {
    if (resolve === null) return null;
    return (link: MarkdownLinkActionLink): ReferenceActionGroups => {
      if (link.kind === "url") {
        return resolve({
          reference: { kind: "url", url: link.url },
          surface: "chat-link",
          messageId,
          label: link.label,
        });
      }
      const file = resolveLocalFileReference?.(link.link) ?? null;
      return file === null
        ? []
        : resolve({
            reference: toExperimentalReference(file),
            surface: "chat-link",
            messageId,
            label: link.label,
          });
    };
  }, [messageId, resolve, resolveLocalFileReference]);
  return (
    <MarkdownLinkActionsContext.Provider value={resolveLink}>
      {children}
    </MarkdownLinkActionsContext.Provider>
  );
}
